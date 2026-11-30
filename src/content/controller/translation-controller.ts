import type {
  AdvancedPageConfig,
  AdvancedPageRule,
  AdvancedParagraph,
  PageTranslationState,
} from "../../shared/j-types";
import {
  connectTranslatePort,
  sendToBackground,
  type ContentTranslatePort,
  type ParagraphTranslationResult,
  type TranslatePortMessage,
  type TranslateResultMessage,
} from "../../shared/messages";
import type { TranslationHistoryInput } from "../../shared/translation-history";
import { normalizeLang } from "../../shared/lang";
import type {
  Config,
  Paragraph,
  Rule,
  TranslationMode,
  TranslationPriority,
} from "../../shared/types";
import {
  detectPageLanguage,
  detectTextLanguage,
  isParagraphTargetLanguage,
} from "../extract/language";
import { findMainContent } from "../extract/main-area";
import { joinPreLikeTranslation, splitPreLikeText } from "../extract/pre-like";
import { extractParagraphs, extractTitle } from "../extract/scanner";
import type { SubtitleBatchOptions } from "../features/context";
import { observeMutations } from "../observe/mutation";
import { translateImmediately } from "../observe/immediate";
import { observeViewport, type ViewportObserver } from "../observe/viewport";
import { decodePlaceholders } from "../extract/placeholder";
import {
  injectStyles,
  markTranslated,
  removeAll as removeRenderedTranslations,
  removeTranslation,
  renderTranslation,
  setError,
  setLoading,
  setMask as setRenderedMask,
  setMode as setRenderedMode,
} from "../render/inject";
import { controllerT } from "./i18n";
import {
  installEditableTranslations,
  TranslationOverrideStore,
} from "./editable";
import { installDirectHoverTranslation } from "./hover-directly";
import { buildPageContext } from "./page-context";
import {
  glossaryForDomain,
  resolveTranslationMode,
  resolveTranslationTheme,
  shouldAutoTranslatePage,
} from "./patterns";
import { pageTranslationState } from "./page-state";
import type { PageControllerActions } from "./commands";

const PLACEHOLDER_STYLE = { open: "{", close: "}" } as const;
const RECONNECT_DELAY_MS = 250;
type HistoryContext = Omit<
  TranslationHistoryInput,
  "paragraph_id" | "paragraph_index" | "source_text" | "translated_text"
>;

function watchCacheScope(location: Location): string | undefined {
  if (
    location.pathname !== "/watch" ||
    !/(^|\.)youtube\.com$/.test(location.hostname)
  )
    return undefined;
  const videoId = new URLSearchParams(location.search).get("v");
  return videoId ? `youtube-watch:${videoId}` : undefined;
}

interface PendingRequest {
  message: TranslatePortMessage;
  historyContext?: HistoryContext;
  remaining: Set<string>;
  resolve(): void;
}

interface TextWaiter {
  resolve(text: string): void;
  reject(error: Error): void;
}

export interface TranslationControllerOptions {
  reportState?(state: PageTranslationState): void;
}

/** Owns page extraction, scheduling, rendering, runtime modes, and state. */
export class TranslationController implements PageControllerActions {
  config: AdvancedPageConfig;
  rule: AdvancedPageRule;

  private active = false;
  private navigating = false;
  private scope: "main" | "whole";
  private immediate: boolean;
  private mask: boolean;
  private hoverDirectly: boolean;
  private videoSubtitlePreTranslation: boolean;
  private runtimeService?: string;
  private runtimeMode?: TranslationMode;
  private destroyed = false;
  private sequence = 0;
  private generation = 0;
  private pageLanguage = detectPageLanguage(document);
  private port?: ContentTranslatePort;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private viewport?: ViewportObserver;
  private stopMutation?: () => void;
  private stopEditing?: () => void;
  private stopDirectHover?: () => void;
  private readonly paragraphs = new Map<string, AdvancedParagraph>();
  private readonly pendingIds = new Set<string>();
  private readonly renderedIds = new Set<string>();
  private readonly errorIds = new Set<string>();
  private readonly requests = new Map<string, PendingRequest>();
  private readonly textWaiters = new Map<string, TextWaiter>();
  private overrideStore = new TranslationOverrideStore(
    window.location.hostname,
  );
  private readonly reportState?: (state: PageTranslationState) => void;

  constructor(
    config: Config,
    rule: Rule,
    options: TranslationControllerOptions = {},
  ) {
    this.config = config as AdvancedPageConfig;
    this.rule = rule as AdvancedPageRule;
    this.scope = this.config.translateMainOnly === false ? "whole" : "main";
    this.immediate = this.config.translateToPageEndImmediately === true;
    this.mask = this.config.translationMask === true;
    this.hoverDirectly = this.config.hoverTranslateDirectly === true;
    this.videoSubtitlePreTranslation = this.config.subtitle.preTranslation;
    this.reportState = options.reportState;
    this.injectPageStyles();
    setRenderedMask(document, this.mask);
    this.connect();
    this.installMutationObserver();
    this.installEditing();
    this.installDirectHover();
    this.emitState();
  }

  isTranslated(): boolean {
    return this.active;
  }

  shouldAutoTranslate(): boolean {
    return shouldAutoTranslatePage(
      this.config,
      this.rule,
      window.location.hostname,
      this.pageLanguage,
    );
  }

  toggleTranslate(scope: "main" | "whole" = this.scope): void {
    if (this.active) this.removeAll();
    else this.start(scope);
  }

  togglePage(): void {
    this.toggleTranslate(this.scope);
  }

  toggleWholePage(): void {
    this.toggleTranslate("whole");
  }

  toggleMainPage(): void {
    this.toggleTranslate("main");
  }

  start(scope: "main" | "whole" = this.scope): void {
    if (this.active || this.destroyed) return;
    this.active = true;
    this.scope = scope;
    this.injectPageStyles();
    this.scanActivePage();
  }

  suspendForNavigation(): void {
    if (this.navigating) return;
    this.navigating = true;
    this.clearPage();
  }

  resumeAfterNavigation(): void {
    if (!this.navigating) return;
    this.navigating = false;
    this.scanActivePage();
  }

  private scanActivePage(): void {
    if (!this.active || this.navigating) return;
    if (!this.immediate) {
      this.viewport = observeViewport([], (ids) => {
        void this.translateParagraphIds(ids, "viewport");
      });
    }
    void this.rescan();
  }

  setMode(mode: TranslationMode): void {
    this.runtimeMode = mode;
    this.config = { ...this.config, translationMode: mode };
    setRenderedMode(document, mode);
  }

  toggleOnlyTranslation(): void {
    const current = this.currentMode();
    this.setMode(current === "translation" ? "dual" : "translation");
  }

  togglePageEndImmediately(): void {
    if (this.active && this.immediate) {
      this.removeAll();
      return;
    }
    this.immediate = true;
    this.viewport?.disconnect();
    this.viewport = undefined;
    if (!this.active) this.start(this.scope);
    else void this.translateAllPending();
  }

  toggleMask(): void {
    this.mask = !this.mask;
    setRenderedMask(document, this.mask);
  }

  toggleHoverDirectly(): void {
    this.hoverDirectly = !this.hoverDirectly;
    this.installDirectHover();
  }

  toggleVideoSubtitlePreTranslation(): void {
    this.videoSubtitlePreTranslation = !this.videoSubtitlePreTranslation;
    document.dispatchEvent(
      new CustomEvent("imt:video-subtitle-pretranslation", {
        detail: { enabled: this.videoSubtitlePreTranslation },
      }),
    );
  }

  translateWithService(serviceId: string): void {
    const scope = this.scope;
    this.removeAll();
    this.runtimeService = serviceId;
    this.start(scope);
  }

  update(config: Config, rule: Rule): void {
    const wasActive = this.active;
    const scope = this.scope;
    this.removeAll();
    this.config = config as AdvancedPageConfig;
    this.rule = rule as AdvancedPageRule;
    this.overrideStore = new TranslationOverrideStore(window.location.hostname);
    this.pageLanguage = detectPageLanguage(document);
    this.immediate = this.config.translateToPageEndImmediately === true;
    this.mask = this.config.translationMask === true;
    this.hoverDirectly = this.config.hoverTranslateDirectly === true;
    this.videoSubtitlePreTranslation = this.config.subtitle.preTranslation;
    this.runtimeMode = undefined;
    this.runtimeService = undefined;
    this.injectPageStyles();
    setRenderedMask(document, this.mask);
    this.installMutationObserver();
    this.installEditing();
    this.installDirectHover();
    if (wasActive) this.start(scope);
  }

  async translateParagraph(container: Element): Promise<void> {
    if (this.navigating) return;
    const paragraph = extractParagraphs(container, this.extractionRule()).find(
      (candidate) => candidate.container === container,
    ) as AdvancedParagraph | undefined;
    if (!paragraph || !this.registerParagraph(paragraph)) return;
    const override = await this.overrideStore.get(paragraph.id);
    if (this.paragraphs.get(paragraph.id) !== paragraph) return;
    if (override !== undefined) {
      this.renderText(paragraph, override, false);
      return;
    }
    await this.translateParagraphIds([paragraph.id], "interactive");
  }

  translateText(text: string, from: string, to: string): Promise<string> {
    return this.requestText(text, from, to, "interactive");
  }

  async translateSubtitleBatch(
    texts: readonly string[],
    from: string,
    to: string,
    { signal, onResult }: SubtitleBatchOptions,
  ): Promise<void> {
    if (!texts.length || signal.aborted) return;
    await Promise.all(
      this.requestTexts(texts, from, to, "normal", signal).map((promise, index) =>
        promise.then(
          (value) => onResult(index, { status: "fulfilled", value }),
          (reason: unknown) => onResult(index, { status: "rejected", reason }),
        ),
      ),
    );
  }

  translateActiveInput(): void {
    const field = document.activeElement;
    if (!(
      field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement ||
      (field instanceof HTMLElement && field.isContentEditable)
    ))
      return;
    const text =
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? field.value
        : (field.textContent ?? "");
    if (!text.trim()) return;
    void this.translateText(
      text,
      this.config.sourceLanguage,
      this.config.input.targetLanguage ?? this.config.targetLanguage,
    )
      .then((translation) => {
        if (
          field instanceof HTMLInputElement ||
          field instanceof HTMLTextAreaElement
        ) {
          field.value = translation;
        } else {
          field.textContent = translation;
        }
        field.dispatchEvent(new InputEvent("input", { bubbles: true }));
      })
      .catch(() => undefined);
  }

  removeAll(): void {
    this.active = false;
    this.clearPage();
  }

  private clearPage(): void {
    this.generation += 1;
    this.viewport?.disconnect();
    this.viewport = undefined;
    for (const [requestId, request] of this.requests) {
      this.post({ type: "cancel", requestId });
      request.resolve();
      for (const id of request.remaining) {
        this.textWaiters.get(id)?.reject(new Error("Translation cancelled."));
        this.textWaiters.delete(id);
      }
    }
    this.requests.clear();
    this.pendingIds.clear();
    this.renderedIds.clear();
    this.errorIds.clear();
    for (const paragraph of this.paragraphs.values()) {
      removeTranslation(paragraph);
    }
    this.paragraphs.clear();
    removeRenderedTranslations(document);
    this.injectPageStyles();
    setRenderedMask(document, this.mask);
    this.emitState();
  }

  destroy(): void {
    this.destroyed = true;
    this.removeAll();
    this.stopMutation?.();
    this.stopEditing?.();
    this.stopDirectHover?.();
    if (this.reconnectTimer !== undefined) clearTimeout(this.reconnectTimer);
    this.port?.disconnect();
    this.port = undefined;
  }

  state(): PageTranslationState {
    return pageTranslationState({
      active: this.active,
      total: this.paragraphs.size,
      pending: this.pendingIds.size,
      translated: this.renderedIds.size,
      errors: this.errorIds.size,
    });
  }

  private extractionRule(): AdvancedPageRule {
    return this.scope === "whole" ? { ...this.rule, selectors: [] } : this.rule;
  }

  private currentMode(): TranslationMode {
    return (
      this.runtimeMode ??
      resolveTranslationMode(
        this.config,
        this.rule,
        window.location.href,
        this.pageLanguage,
      )
    );
  }

  private currentTheme(): string {
    return resolveTranslationTheme(
      this.config,
      this.rule,
      window.location.href,
    );
  }

  private injectPageStyles(): void {
    injectStyles(
      document,
      [
        ...(this.rule.injectedCss ?? []),
        this.config.globalCustomCss ?? "",
      ].filter(Boolean),
    );
  }

  private installMutationObserver(): void {
    this.stopMutation?.();
    if (!document.body) return;
    this.stopMutation = observeMutations(
      document.body,
      () => {
        if (this.active) void this.rescan();
      },
      {
        excludeSelectors: this.rule.mutationExcludeSelectors,
        attributeFilter:
          this.rule.id === "youtube" ? ["hidden", "is-expanded"] : undefined,
      },
    );
  }

  private installEditing(): void {
    this.stopEditing?.();
    this.stopEditing = installEditableTranslations(document, {
      enabled: this.config.enableEditTranslation === true,
      save: (id, translation) => this.overrideStore.set(id, translation),
    });
  }

  private installDirectHover(): void {
    this.stopDirectHover?.();
    this.stopDirectHover = undefined;
    if (!this.hoverDirectly) return;
    this.stopDirectHover = installDirectHoverTranslation(
      (container) => this.translateParagraph(container),
      this.rule.allBlockTags ?? [],
    );
  }

  private scanRoot(): Node {
    if (this.scope === "whole" || this.rule.selectors?.length)
      return document.body;
    return findMainContent(document) ?? document.body;
  }

  private async rescan(): Promise<void> {
    if (!this.active || this.navigating || !document.body) return;
    const generation = this.generation;
    const found = extractParagraphs(
      this.scanRoot(),
      this.extractionRule(),
    ) as AdvancedParagraph[];
    const title = extractTitle(document, this.extractionRule());
    if (title) found.unshift(title as AdvancedParagraph);
    this.retireReplacedParagraphs(found);
    const queued: AdvancedParagraph[] = [];
    for (const paragraph of found) {
      if (!this.registerParagraph(paragraph)) continue;
      const override = await this.overrideStore.get(paragraph.id);
      if (generation !== this.generation) return;
      if (this.paragraphs.get(paragraph.id) !== paragraph) continue;
      if (override !== undefined) this.renderText(paragraph, override, false);
      else queued.push(paragraph);
    }
    const current = queued.filter(
      (paragraph) => this.paragraphs.get(paragraph.id) === paragraph,
    );
    if (this.immediate) {
      await this.translateIdsImmediately(current.map(({ id }) => id));
    } else {
      for (const { id, container } of current) {
        this.viewport?.add([id, container]);
      }
    }
    this.emitState();
  }

  private retireReplacedParagraphs(found: readonly AdvancedParagraph[]): void {
    const byId = new Map(found.map((paragraph) => [paragraph.id, paragraph]));
    // In translation-only mode the scanner can skip source text we hid.
    const scanned =
      this.currentMode() === "translation"
        ? new Set<Element>()
        : new Set(found.map(({ container }) => container));
    const retired = new Set<string>();
    for (const [id, paragraph] of this.paragraphs) {
      const replacement = byId.get(id);
      if (
        paragraph.container.isConnected &&
        (replacement
          ? replacement.container === paragraph.container &&
            replacement.text === paragraph.text
          : !scanned.has(paragraph.container))
      )
        continue;
      retired.add(id);
      this.paragraphs.delete(id);
      this.pendingIds.delete(id);
      this.renderedIds.delete(id);
      this.errorIds.delete(id);
      this.viewport?.remove(id);
      removeTranslation(paragraph);
    }
    if (!retired.size) return;
    for (const [requestId, request] of this.requests) {
      for (const id of request.remaining) {
        if (retired.has(id)) request.remaining.delete(id);
      }
      if (request.remaining.size) continue;
      this.requests.delete(requestId);
      this.post({ type: "cancel", requestId });
      request.resolve();
    }
  }

  private registerParagraph(paragraph: AdvancedParagraph): boolean {
    if (
      this.paragraphs.has(paragraph.id) ||
      this.pendingIds.has(paragraph.id) ||
      this.renderedIds.has(paragraph.id)
    )
      return false;
    const detected = detectTextLanguage(paragraph.text);
    paragraph.lang = detected;
    if (
      this.rule.sameLangCheck !== false &&
      isParagraphTargetLanguage(paragraph.text, this.config.targetLanguage)
    )
      return false;
    this.paragraphs.set(paragraph.id, paragraph);
    return true;
  }

  private async translateAllPending(): Promise<void> {
    const ids = [...this.paragraphs.keys()].filter(
      (id) => !this.pendingIds.has(id) && !this.renderedIds.has(id),
    );
    await this.translateIdsImmediately(ids);
  }

  private translateIdsImmediately(ids: readonly string[]): Promise<void> {
    const generation = this.generation;
    return translateImmediately(
      ids,
      (id) =>
        generation === this.generation
          ? this.translateParagraphIds([id], "normal")
          : Promise.resolve(),
      { concurrency: this.config.immediateTranslationConcurrency ?? 4 },
    );
  }

  private async translateParagraphIds(
    ids: readonly string[],
    priority: TranslationPriority,
  ): Promise<void> {
    const paragraphs = ids.flatMap((id) => {
      const paragraph = this.paragraphs.get(id);
      return paragraph && !this.pendingIds.has(id) && !this.renderedIds.has(id)
        ? [paragraph]
        : [];
    });
    if (!paragraphs.length) return;
    const preformatted = paragraphs.filter(
      (paragraph) => paragraph.preformatted,
    );
    const regular = paragraphs.filter((paragraph) => !paragraph.preformatted);
    await Promise.all([
      regular.length
        ? this.requestParagraphs(regular, priority)
        : Promise.resolve(),
      ...preformatted.map((paragraph) =>
        this.translatePreformatted(paragraph, priority),
      ),
    ]);
  }

  private requestParagraphs(
    paragraphs: readonly AdvancedParagraph[],
    priority: TranslationPriority,
  ): Promise<void> {
    for (const paragraph of paragraphs) {
      this.pendingIds.add(paragraph.id);
      this.errorIds.delete(paragraph.id);
      setLoading(paragraph);
    }
    const requestId = this.newRequestId();
    const message: TranslatePortMessage = {
      type: "translate",
      requestId,
      paragraphs: paragraphs.map(({ id, text, legacyEncoding }) => ({
        id,
        text,
        priority,
        ...(legacyEncoding && { legacyEncoding }),
      })),
      from: this.config.sourceLanguage,
      to: this.config.targetLanguage,
      service: this.runtimeService ?? this.rule.service ?? this.config.service,
      glossary: this.glossary(),
      context: this.context(),
      cacheScope: watchCacheScope(window.location),
      priority,
    };
    this.emitState();
    return new Promise((resolve) => {
      this.requests.set(requestId, {
        message,
        historyContext: this.historyContext(),
        remaining: new Set(paragraphs.map(({ id }) => id)),
        resolve,
      });
      this.post(message);
    });
  }

  private async translatePreformatted(
    paragraph: AdvancedParagraph,
    priority: TranslationPriority,
  ): Promise<void> {
    const generation = this.generation;
    const historyContext = this.historyContext();
    this.pendingIds.add(paragraph.id);
    this.errorIds.delete(paragraph.id);
    setLoading(paragraph);
    this.emitState();
    try {
      const lines = splitPreLikeText(paragraph.text);
      const sources = lines
        .filter((line) => line.text)
        .map((line) => line.text);
      const translations = new Array<string>(sources.length);
      await translateImmediately(
        sources.map((source, index) => ({ source, index })),
        async ({ source, index }) => {
          translations[index] = await this.requestText(
            source,
            this.config.sourceLanguage,
            this.config.targetLanguage,
            priority,
          );
        },
        { concurrency: this.config.immediateTranslationConcurrency ?? 4 },
      );
      if (
        generation !== this.generation ||
        this.paragraphs.get(paragraph.id) !== paragraph
      )
        return;
      this.renderText(
        paragraph,
        joinPreLikeTranslation(lines, translations),
        false,
        historyContext,
      );
    } catch {
      if (
        generation !== this.generation ||
        this.paragraphs.get(paragraph.id) !== paragraph
      )
        return;
      this.pendingIds.delete(paragraph.id);
      this.errorIds.add(paragraph.id);
      setError(paragraph, controllerT("translationFailed"), () => {
        void this.translateParagraphIds([paragraph.id], "interactive");
      });
      this.emitState();
    }
  }

  private requestText(
    text: string,
    from: string,
    to: string,
    priority: TranslationPriority,
  ): Promise<string> {
    return this.requestTexts([text], from, to, priority)[0];
  }

  private requestTexts(
    texts: readonly string[],
    from: string,
    to: string,
    priority: TranslationPriority,
    signal?: AbortSignal,
  ): Promise<string>[] {
    const requestId = this.newRequestId();
    const paragraphs = texts.map((text, index) => ({
      id: `${requestId}-text-${index}`,
      text,
      priority,
    }));
    const message: TranslatePortMessage = {
      type: "translate",
      requestId,
      paragraphs,
      from: normalizeLang(from),
      to: normalizeLang(to),
      service: this.runtimeService ?? this.rule.service ?? this.config.service,
      glossary: this.glossary(),
      context: this.context(),
      priority,
    };
    const remaining = new Set(paragraphs.map(({ id }) => id));
    const promises = paragraphs.map(
      ({ id }) =>
        new Promise<string>((resolve, reject) => {
          this.textWaiters.set(id, { resolve, reject });
        }),
    );
    const cancel = (): void => {
      this.requests.delete(requestId);
      this.post({ type: "cancel", requestId });
      for (const id of remaining) {
        this.textWaiters.get(id)?.reject(new Error("Translation cancelled."));
        this.textWaiters.delete(id);
      }
    };
    this.requests.set(requestId, {
      message,
      remaining,
      resolve: () => signal?.removeEventListener("abort", cancel),
    });
    signal?.addEventListener("abort", cancel, { once: true });
    this.post(message);
    return promises;
  }

  private glossary(): Array<{ k: string; v: string }> {
    return glossaryForDomain(
      [...this.config.glossaries, ...(this.rule.glossaries ?? [])],
      window.location.hostname,
    ).map(({ k, v }) => ({ k, v }));
  }

  private context() {
    return buildPageContext(
      document,
      [...this.paragraphs.values()].map((paragraph) => paragraph.text),
      this.config.contextWordLimit ?? 80,
    );
  }

  private newRequestId(): string {
    return `request-${Date.now().toString(36)}-${++this.sequence}`;
  }

  private connect(): void {
    if (this.destroyed || this.port) return;
    try {
      const port = connectTranslatePort();
      this.port = port;
      port.onMessage((message) => this.handleResult(message));
      port.onDisconnect(() => {
        if (this.port !== port) return;
        this.port = undefined;
        if (!this.destroyed) this.scheduleReconnect();
      });
      for (const request of this.requests.values()) {
        const paragraphs = request.message.paragraphs.filter(({ id }) =>
          request.remaining.has(id),
        );
        if (paragraphs.length)
          port.postMessage({ ...request.message, paragraphs });
      }
    } catch {
      this.port = undefined;
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer !== undefined) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, RECONNECT_DELAY_MS);
  }

  private post(
    message: Parameters<ContentTranslatePort["postMessage"]>[0],
  ): void {
    if (!this.port) {
      if (message.type === "translate") this.connect();
      return;
    }
    try {
      this.port.postMessage(message);
    } catch {
      this.port = undefined;
      if (message.type === "translate") this.scheduleReconnect();
    }
  }

  private handleResult(message: TranslateResultMessage): void {
    const request = this.requests.get(message.requestId);
    if (!request) return;
    for (const result of message.results) {
      if (!request.remaining.delete(result.id)) continue;
      const waiter = this.textWaiters.get(result.id);
      if (waiter) {
        this.textWaiters.delete(result.id);
        if (result.error) waiter.reject(new Error(result.error.message));
        else waiter.resolve(result.text ?? "");
      } else {
        this.renderResult(result, request.historyContext);
      }
    }
    if (!request.remaining.size) {
      this.requests.delete(message.requestId);
      request.resolve();
      return;
    }
    if (!message.done) return;
    for (const id of request.remaining) {
      this.pendingIds.delete(id);
      const waiter = this.textWaiters.get(id);
      if (waiter) {
        waiter.reject(new Error("Translation ended without a result."));
        this.textWaiters.delete(id);
      } else {
        const paragraph = this.paragraphs.get(id);
        if (paragraph) {
          this.errorIds.add(id);
          setError(paragraph, controllerT("translationFailed"), () => {
            void this.translateParagraphIds([id], "interactive");
          });
        }
      }
    }
    this.requests.delete(message.requestId);
    request.resolve();
    this.emitState();
  }

  private renderResult(
    result: ParagraphTranslationResult,
    historyContext?: HistoryContext,
  ): void {
    this.pendingIds.delete(result.id);
    const paragraph = this.paragraphs.get(result.id);
    if (!paragraph) return;
    if (result.error) {
      this.errorIds.add(result.id);
      setError(paragraph, controllerT("translationFailed"), () => {
        void this.translateParagraphIds([result.id], "interactive");
      });
      this.emitState();
      return;
    }
    this.renderText(paragraph, result.text ?? "", true, historyContext);
  }

  private renderText(
    paragraph: AdvancedParagraph,
    text: string,
    decode: boolean,
    historyContext: HistoryContext = this.historyContext(),
  ): void {
    try {
      const fragment = decode
        ? decodePlaceholders(text, paragraph.placeholders, PLACEHOLDER_STYLE)
        : document.createDocumentFragment();
      if (!decode) fragment.append(text);
      const sourceText = paragraph.nodes
        .map((node) => node.textContent ?? "")
        .join("");
      const translatedText = fragment.textContent ?? "";
      renderTranslation(paragraph as Paragraph, fragment, {
        mode: this.currentMode(),
        theme: this.currentTheme(),
        wrapperTag: "font",
        prefix:
          this.rule.wrapperPrefix === "block" ||
          this.rule.wrapperPrefix === "inline"
            ? this.rule.wrapperPrefix
            : "smart",
        preformatted: paragraph.preformatted,
        style: {
          font: this.config.font,
          fontSize:
            typeof this.config.translationFontSize === "number"
              ? `${this.config.translationFontSize}px`
              : this.config.translationFontSize,
          color: this.config.translationColor,
          lineHeight: this.config.translationLineHeight,
        },
      });
      markTranslated(paragraph.container, paragraph.id);
      this.pendingIds.delete(paragraph.id);
      this.errorIds.delete(paragraph.id);
      this.renderedIds.add(paragraph.id);
      if (
        this.config.saveTranslationHistory &&
        sourceText.trim() &&
        translatedText.trim()
      ) {
        void sendToBackground({
          type: "saveTranslationHistory",
          record: {
            ...historyContext,
            paragraph_id: paragraph.id,
            paragraph_index: Array.from(this.paragraphs.keys()).indexOf(
              paragraph.id,
            ),
            source_text: sourceText,
            translated_text: translatedText,
          },
        }).catch((error: unknown) => {
          console.warn("[imt] Translation history was not saved", error);
          document.dispatchEvent(new Event("imt-history-save-error"));
        });
      }
    } catch {
      this.pendingIds.delete(paragraph.id);
      this.errorIds.add(paragraph.id);
      setError(paragraph, controllerT("invalidTranslation"), () => {
        void this.translateParagraphIds([paragraph.id], "interactive");
      });
    }
    this.emitState();
  }

  private emitState(): void {
    this.reportState?.(this.state());
  }

  private historyContext(): HistoryContext {
    return {
      url: window.location.href,
      title: document.title,
      source_language: this.config.sourceLanguage,
      target_language: this.config.targetLanguage,
      requested_service:
        this.runtimeService ?? this.rule.service ?? this.config.service,
    };
  }
}
