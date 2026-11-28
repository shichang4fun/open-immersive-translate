import type {
  BilingualSubtitleCue,
  SubtitleCue,
} from "../../../shared/subtitle-types";
import type { SubtitleTranslationContext } from "../context";

export const MAX_CUES_PER_BATCH = 16;
export const MAX_CHARS_PER_BATCH = 4_000;
export const DEFAULT_ROLLING_WINDOW_SECONDS = 60;
export const MAX_DISPLAY_CHARS = 80;
export const MAX_DISPLAY_SECONDS = 6;

const SENTENCE_END = /[.!?。！？…][\]})"'”’]*$/;

function validCue(cue: SubtitleCue): boolean {
  return (
    Number.isFinite(cue.start) &&
    Number.isFinite(cue.end) &&
    cue.end > cue.start &&
    cue.text.trim().length > 0
  );
}

function splitLongCue(cue: SubtitleCue, maxChars: number): SubtitleCue[] {
  const text = cue.text.trim();
  if (text.length <= maxChars) return [{ ...cue, text }];
  const pieces: SubtitleCue[] = [];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    const space = remaining.lastIndexOf(" ", maxChars);
    const end = space >= maxChars / 2 ? space : maxChars;
    chunks.push(remaining.slice(0, end));
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) chunks.push(remaining);
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const duration = cue.end - cue.start;
  let offset = 0;
  for (const chunk of chunks) {
    pieces.push({
      ...cue,
      id: undefined,
      start: cue.start + (duration * offset) / total,
      end: cue.start + (duration * (offset + chunk.length)) / total,
      text: chunk,
    });
    offset += chunk.length;
  }
  return pieces;
}

/** Join nearby fragments for display, independently of API batch limits. */
export function batchCueSentences(
  input: readonly SubtitleCue[],
  maxCues = 3,
  maxChars = MAX_DISPLAY_CHARS,
): SubtitleCue[] {
  const cues = input
    .filter(validCue)
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .flatMap((cue) => splitLongCue(cue, maxChars));
  const batches: SubtitleCue[] = [];
  let current: SubtitleCue[] = [];
  let chars = 0;

  const flush = (): void => {
    if (!current.length) return;
    batches.push({
      id: current.length === 1 ? current[0].id : undefined,
      start: current[0].start,
      end: Math.max(...current.map((cue) => cue.end)),
      text: current.map((cue) => cue.text.trim()).join(" "),
    });
    current = [];
    chars = 0;
  };

  for (const cue of cues) {
    const nextChars = chars + (current.length ? 1 : 0) + cue.text.length;
    if (
      current.length &&
      (current.length >= maxCues ||
        nextChars > maxChars ||
        cue.end - current[0].start > MAX_DISPLAY_SECONDS ||
        cue.start - current[current.length - 1].end > 0.75)
    ) {
      flush();
    }
    current.push(cue);
    chars += (current.length > 1 ? 1 : 0) + cue.text.length;
    if (SENTENCE_END.test(cue.text.trim())) flush();
  }
  flush();
  return batches;
}

export interface SubtitleEngineOptions {
  preTranslation?: boolean;
  rollingWindowSeconds?: number;
  cache?: Map<string, string>;
  visible?: boolean;
}

/** Translate and cache a timed cue stream for live rendering. */
export class SubtitleEngine {
  private readonly cache: Map<string, string>;
  private readonly listeners = new Set<
    (cues: readonly BilingualSubtitleCue[]) => void
  >();
  private cues: BilingualSubtitleCue[] = [];
  private run?: { controller: AbortController; done: Promise<void> };
  private currentTime = 0;
  private disposed = false;
  private preTranslation: boolean;
  private visible: boolean;
  private readonly rollingWindowSeconds: number;

  constructor(
    private readonly ctx: SubtitleTranslationContext,
    options: SubtitleEngineOptions = {},
  ) {
    this.preTranslation = options.preTranslation ?? true;
    this.visible = options.visible ?? true;
    this.rollingWindowSeconds =
      options.rollingWindowSeconds ?? DEFAULT_ROLLING_WINDOW_SECONDS;
    this.cache = options.cache ?? new Map();
  }

  get bilingualCues(): readonly BilingualSubtitleCue[] {
    return this.cues.map((cue) => ({ ...cue }));
  }

  get isPreTranslationEnabled(): boolean {
    return this.preTranslation;
  }

  subscribe(
    listener: (cues: readonly BilingualSubtitleCue[]) => void,
  ): () => void {
    this.listeners.add(listener);
    listener(this.bilingualCues);
    return () => this.listeners.delete(listener);
  }

  async load(input: readonly SubtitleCue[], currentTime = 0): Promise<void> {
    if (this.disposed) return;
    this.cancel();
    this.currentTime = currentTime;
    this.cues = batchCueSentences(input).map((cue, index) => ({
      ...cue,
      id: cue.id ?? `subtitle-${index + 1}`,
    }));
    this.emit();
    if (this.preTranslation) await this.schedule();
  }

  async setPreTranslation(enabled: boolean): Promise<void> {
    if (this.disposed || this.preTranslation === enabled) return;
    this.preTranslation = enabled;
    this.cancel();
    await this.schedule();
  }

  async setVisible(visible: boolean, currentTime: number): Promise<void> {
    this.currentTime = currentTime;
    if (this.disposed || this.visible === visible) return;
    this.visible = visible;
    if (visible) await this.schedule();
    else this.cancel();
  }

  async updateCurrentTime(currentTime: number): Promise<void> {
    this.currentTime = currentTime;
    if (!this.preTranslation) await this.schedule();
  }

  activeCue(currentTime: number): BilingualSubtitleCue | undefined {
    const cue = this.cues.find(
      (item) => item.start <= currentTime && currentTime < item.end,
    );
    return cue ? { ...cue } : undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    this.listeners.clear();
  }

  private cancel(): void {
    const run = this.run;
    this.run = undefined;
    run?.controller.abort();
  }

  private schedule(): Promise<void> | undefined {
    if (this.disposed || !this.visible) return;
    if (this.run) return this.run.done;
    const controller = new AbortController();
    const done = this.translateAvailable(controller.signal).finally(() => {
      if (this.run?.controller === controller) this.run = undefined;
    });
    this.run = { controller, done };
    return done;
  }

  private async translateAvailable(signal: AbortSignal): Promise<void> {
    const from = this.ctx.config.sourceLanguage;
    const to = this.ctx.config.targetLanguage;
    const key = (text: string): string => `${from}\u0000${to}\u0000${text}`;
    const failed = new Set<string>();
    while (!signal.aborted) {
      const currentTime = this.currentTime;
      const upcoming = this.cues.filter((cue) => cue.end > currentTime);
      const eligible = this.preTranslation
        ? [...upcoming, ...this.cues.filter((cue) => cue.end <= currentTime)]
        : upcoming.filter(
            (cue) => cue.start <= currentTime + this.rollingWindowSeconds,
          );
      const batch = new Map<string, BilingualSubtitleCue[]>();
      let chars = 0;
      let restored = false;
      for (const cue of eligible) {
        if (cue.translation !== undefined) continue;
        const cached = this.cache.get(key(cue.text));
        if (cached !== undefined) {
          cue.translation = cached;
          cue.translationError = false;
          restored = true;
          continue;
        }
        if (failed.has(cue.text)) continue;
        const copies = batch.get(cue.text);
        if (copies) copies.push(cue);
        else if (
          batch.size < MAX_CUES_PER_BATCH &&
          chars + cue.text.length <= MAX_CHARS_PER_BATCH
        ) {
          batch.set(cue.text, [cue]);
          chars += cue.text.length;
        }
      }
      if (restored) this.emit();
      if (signal.aborted || !batch.size) return;

      const texts = [...batch.keys()];
      const onResult = (
        index: number,
        result: PromiseSettledResult<string>,
      ): void => {
        if (signal.aborted) return;
        const text = texts[index];
        const cues = batch.get(text);
        if (!cues) return;
        batch.delete(text);
        if (result.status === "fulfilled") {
          this.cache.set(key(text), result.value);
          for (const cue of cues) {
            cue.translation = result.value;
            cue.translationError = false;
          }
        } else {
          failed.add(text);
          for (const cue of cues) cue.translationError = true;
        }
        this.emit();
      };
      try {
        await this.ctx.translateSubtitleBatch(texts, from, to, {
          signal,
          onResult,
        });
      } finally {
        // If the transport stopped early, settle the remaining cues as failed.
        texts.forEach((_, index) =>
          onResult(index, {
            status: "rejected",
            reason: "Missing subtitle result",
          }),
        );
      }
    }
  }

  private emit(): void {
    const snapshot = this.bilingualCues;
    for (const listener of this.listeners) listener(snapshot);
  }
}
