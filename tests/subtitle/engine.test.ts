import { describe, expect, it, vi } from "vitest";

import {
  batchCueSentences,
  SubtitleEngine,
  MAX_CUES_PER_BATCH,
  MAX_DISPLAY_CHARS,
  MAX_DISPLAY_SECONDS,
} from "../../src/content/features/subtitle/engine";
import type { SubtitleTranslationContext } from "../../src/content/features/context";

type TranslateBatch = SubtitleTranslationContext["translateSubtitleBatch"];

function context(
  translateText: (text: string) => Promise<string> = vi.fn(
    async (text: string) => `译:${text}`,
  ),
): SubtitleTranslationContext {
  return {
    config: {
      sourceLanguage: "en",
      targetLanguage: "zh-CN",
    } as SubtitleTranslationContext["config"],
    translateSubtitleBatch: async (texts, _from, _to, { onResult }) => {
      await Promise.all(
        texts.map((text, index) =>
          translateText(text).then(
            (value) => onResult(index, { status: "fulfilled", value }),
            (reason: unknown) =>
              onResult(index, { status: "rejected", reason }),
          ),
        ),
      );
    },
  };
}

describe("SubtitleEngine", () => {
  it("sends distinct subtitle fragments in one provider batch and maps replies by index", async () => {
    const translateSubtitleBatch = vi.fn<TranslateBatch>(
      async (texts, _from, _to, { onResult }) => {
        onResult(1, { status: "fulfilled", value: `译:${texts[1]}` });
        onResult(0, { status: "fulfilled", value: `译:${texts[0]}` });
      },
    );
    const engine = new SubtitleEngine({ ...context(), translateSubtitleBatch });
    await engine.load([
      { start: 0, end: 1, text: "First." },
      { start: 2, end: 3, text: "Second." },
      { start: 4, end: 5, text: "First." },
    ]);
    expect(translateSubtitleBatch).toHaveBeenCalledOnce();
    expect(translateSubtitleBatch.mock.calls[0][0]).toEqual([
      "First.",
      "Second.",
    ]);
    expect(engine.bilingualCues.map((cue) => cue.translation)).toEqual([
      "译:First.",
      "译:Second.",
      "译:First.",
    ]);
  });

  it("starts no background batches, cancels when hidden and resumes from current playback", async () => {
    const translateSubtitleBatch = vi.fn<TranslateBatch>(
      async (_texts, _from, _to, { signal }) => {
        await new Promise<void>((done) =>
          signal.addEventListener("abort", () => done(), { once: true }),
        );
      },
    );
    const engine = new SubtitleEngine(
      { ...context(), translateSubtitleBatch },
      { visible: false },
    );
    await engine.load([
      { start: 0, end: 1, text: "First." },
      { start: 18, end: 19, text: "Current." },
    ]);
    expect(translateSubtitleBatch).not.toHaveBeenCalled();
    const initial = engine.setVisible(true, 0);
    const signal = translateSubtitleBatch.mock.calls[0][3].signal;
    await engine.setVisible(false, 1);
    expect(signal.aborted).toBe(true);
    await initial;
    const resumed = engine.setVisible(true, 18);
    expect(translateSubtitleBatch.mock.calls[1][0]).toEqual([
      "Current.",
      "First.",
    ]);
    engine.dispose();
    await resumed;
  });

  it("publishes each translation without waiting for a slow neighbour", async () => {
    let finish!: (value: string) => void;
    const slow = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const translateText = vi.fn((text: string) =>
      text === "Slow." ? slow : Promise.resolve("快。"),
    );
    const engine = new SubtitleEngine(context(translateText));
    const listener = vi.fn();
    engine.subscribe(listener);
    const loaded = engine.load([
      { start: 0, end: 1, text: "Fast." },
      { start: 2, end: 3, text: "Slow." },
    ]);
    await vi.waitFor(() =>
      expect(listener).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ translation: "快。" }),
        ]),
      ),
    );
    finish("慢。");
    await loaded;
  });

  it("starts pre-translation at the playback position", async () => {
    const translateText = vi.fn(async (text: string) => `译:${text}`);
    const engine = new SubtitleEngine(context(translateText));
    await engine.load(
      Array.from({ length: 80 }, (_, i) => ({
        start: i * 2,
        end: i * 2 + 2,
        text: `Sentence ${i}.`,
      })),
      120,
    );
    expect(translateText.mock.calls[0][0]).toBe("Sentence 60.");
  });

  it("exposes failed cues so the renderer can explain missing translations", async () => {
    const engine = new SubtitleEngine(
      context(
        vi.fn(async () => {
          throw new Error("service unavailable");
        }),
      ),
    );
    await engine.load([{ start: 0, end: 1, text: "Hello." }]);
    expect(engine.bilingualCues[0]).toMatchObject({ translationError: true });
  });
  it("joins cues at sentence boundaries and enforces cue and character limits", () => {
    const sentences = batchCueSentences([
      { start: 0, end: 1, text: "Hello" },
      { start: 1, end: 2, text: "world." },
      { start: 2, end: 3, text: "Next!" },
    ]);
    expect(sentences.map((cue) => cue.text)).toEqual(["Hello world.", "Next!"]);

    const many = batchCueSentences(
      Array.from({ length: 51 }, (_, index) => ({
        start: index,
        end: index + 0.5,
        text: "word",
      })),
    );
    expect(many.length).toBeGreaterThan(2);
    expect(
      many.every((cue) => cue.end - cue.start <= MAX_DISPLAY_SECONDS),
    ).toBe(true);
    expect(
      batchCueSentences([{ start: 0, end: 1, text: "a".repeat(4001) }]),
    ).toHaveLength(Math.ceil(4001 / MAX_DISPLAY_CHARS));
  });

  it("keeps unpunctuated automatic captions short without filling silent gaps", () => {
    const input = Array.from({ length: 50 }, (_, index) => ({
      start: index * 2,
      end: index * 2 + 2,
      text: `caption ${index} has no sentence ending punctuation`,
    }));
    const output = batchCueSentences(input);
    expect(output.every((cue) => cue.text.length <= MAX_DISPLAY_CHARS)).toBe(
      true,
    );
    expect(
      output.every((cue) => cue.end - cue.start <= MAX_DISPLAY_SECONDS),
    ).toBe(true);
    expect(output.map((cue) => cue.text).join(" ")).toBe(
      input.map((cue) => cue.text).join(" "),
    );
    expect(
      batchCueSentences([
        { start: 0, end: 1, text: "before" },
        { start: 10, end: 11, text: "after" },
      ]),
    ).toHaveLength(2);
  });

  it("stops queued translation batches and ignores late results after disposal", async () => {
    let resolve!: (value: string) => void;
    const pending = new Promise<string>((done) => {
      resolve = done;
    });
    const translateText = vi.fn(() => pending);
    const engine = new SubtitleEngine(context(translateText));
    const listener = vi.fn();
    engine.subscribe(listener);
    const loaded = engine.load(
      Array.from({ length: 80 }, (_, i) => ({
        start: i,
        end: i + 1,
        text: `Sentence ${i}.`,
      })),
    );
    expect(translateText).toHaveBeenCalledTimes(MAX_CUES_PER_BATCH);
    engine.dispose();
    listener.mockClear();
    resolve("译文");
    await loaded;
    await engine.updateCurrentTime(65);
    expect(translateText).toHaveBeenCalledTimes(MAX_CUES_PER_BATCH);
    expect(listener).not.toHaveBeenCalled();
  });

  it("pre-translates the whole track and reuses in-flight cache entries", async () => {
    const translateText = vi.fn(async (text: string) => `译:${text}`);
    const engine = new SubtitleEngine(context(translateText), {
      preTranslation: true,
    });
    await engine.load([
      { start: 0, end: 1, text: "Repeat." },
      { start: 2, end: 3, text: "Repeat." },
    ]);
    expect(engine.bilingualCues.map((cue) => cue.translation)).toEqual([
      "译:Repeat.",
      "译:Repeat.",
    ]);
    expect(translateText).toHaveBeenCalledTimes(1);
  });

  it("translates only the rolling window until pre-translation is enabled", async () => {
    const translateText = vi.fn(async (text: string) => `译:${text}`);
    const engine = new SubtitleEngine(context(translateText), {
      preTranslation: false,
      rollingWindowSeconds: 10,
    });
    await engine.load([
      { start: 0, end: 2, text: "Now." },
      { start: 8, end: 10, text: "Soon." },
      { start: 30, end: 32, text: "Later." },
    ]);
    expect(translateText).not.toHaveBeenCalled();
    await engine.updateCurrentTime(1);
    expect(engine.bilingualCues.map((cue) => cue.translation)).toEqual([
      "译:Now.",
      "译:Soon.",
      undefined,
    ]);
    await engine.setPreTranslation(true);
    expect(engine.bilingualCues[2].translation).toBe("译:Later.");
    expect(engine.activeCue(31)?.text).toBe("Later.");
  });
});
