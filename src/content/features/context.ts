import type { Config, Rule } from "../../shared/types";

/** Dependencies shared by page interaction features. */
export interface FeatureContext {
  config: Config;
  rule: Rule;
  translateText(text: string, from: string, to: string): Promise<string>;
  translateParagraph(container: Element): Promise<void>;
  toggleTranslate(): void;
  isTranslated(): boolean;
}

export interface SubtitleBatchOptions {
  signal: AbortSignal;
  onResult(index: number, result: PromiseSettledResult<string>): void;
}

export interface SubtitleTranslationContext {
  config: Config;
  translateSubtitleBatch(
    texts: readonly string[],
    from: string,
    to: string,
    options: SubtitleBatchOptions,
  ): Promise<void>;
}
