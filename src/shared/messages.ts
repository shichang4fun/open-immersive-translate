import browser from "webextension-polyfill";
import type {
  TranslationHistoryInput,
  TranslationHistoryFormat,
  TranslationHistoryExport,
  WeeklyExportState,
} from "./translation-history";

import type { PageCommandId } from "./j-types";
import type { AssistantRequest } from "./k-assistant";
import type {
  Config,
  ConfigPatch,
  GlossaryEntry,
  JsonValue,
  LangCode,
  PlaceholderStyle,
  Rule,
  ServiceConfig,
  ServiceKind,
  TranslateError,
  TranslateParagraph,
  TranslationContext,
} from "./types";

/** Request the merged rule for a document URL. */
export interface GetRuleMessage {
  type: "getRule";
  url: string;
}

/** Submit serializable paragraphs for scheduled translation. */
export interface TranslateMessage {
  type: "translate";
  requestId: string;
  tabId: number;
  paragraphs: TranslateParagraph[];
  from: LangCode;
  to: LangCode;
  service?: string;
  glossary?: GlossaryEntry[];
  context?: TranslationContext;
  /** Stable page identity when its live prompt context can vary between visits. */
  cacheScope?: string;
  priority?: "normal" | "viewport" | "interactive";
}

/** One streamed paragraph result. */
export interface ParagraphTranslationResult {
  id: string;
  text?: string;
  error?: TranslateError;
}

/** A partial or terminal result batch pushed to a content script. */
export interface TranslateResultMessage {
  type: "translateResult";
  requestId: string;
  results: ParagraphTranslationResult[];
  done: boolean;
}

/** Cancel all work for a tab, or one request when requestId is present. */
export interface CancelMessage {
  type: "cancel";
  tabId: number;
  requestId?: string;
}

/** Read the complete local configuration. */
export interface GetConfigMessage {
  type: "getConfig";
}

/** Validate and persist a top-level configuration patch. */
export interface SetConfigMessage {
  type: "setConfig";
  patch: ConfigPatch;
}

/** Notify extension contexts that configuration changed. */
export interface ConfigChangedMessage {
  type: "configChanged";
  config?: Config;
}

/** Toggle content translation for the main region or whole page. */
export interface ToggleTranslateMessage {
  type: "toggleTranslate";
  tabId: number;
  scope?: "main" | "whole";
}

/** Ask a content script to translate the active editable field. */
export interface TranslateInputMessage {
  type: "translateInput";
  tabId: number;
}

/** Translate text supplied by the browser selection context menu. */
export interface TranslateSelectionMessage {
  type: "translateSelection";
  tabId: number;
  text: string;
}

/** List translation services available to the current configuration. */
export interface GetServicesMessage {
  type: "getServices";
}

export interface ServiceInfo {
  id: string;
  name: string;
  kind: ServiceKind;
  enabled: boolean;
  placeholder: PlaceholderStyle;
}

/** Check one adapter with its unsaved or persisted settings. */
export interface TestServiceMessage {
  type: "testService";
  serviceId: string;
  config?: ServiceConfig;
}

export interface ChatgptOauthAccount {
  accountId?: string;
  email?: string;
  planType?: string;
  expiresAt?: number;
}

export type ChatgptOauthStatus =
  | { state: "logged_out" }
  | {
      state: "pending";
      userCode: string;
      verificationUrl: string;
      startedAt: number;
      expiresAt: number;
      nextPollAt: number;
    }
  | { state: "authenticated"; account: ChatgptOauthAccount }
  | { state: "error"; error: string; retryAfter?: number };

export interface ChatgptOauthStartMessage {
  type: "chatgptOauth.start";
}

export interface ChatgptOauthStatusMessage {
  type: "chatgptOauth.status";
}

export interface ChatgptModelsMessage {
  type: "chatgptOauth.models";
  force?: boolean;
}

export interface ChatgptOauthCancelMessage {
  type: "chatgptOauth.cancel";
}

export interface ChatgptOauthLogoutMessage {
  type: "chatgptOauth.logout";
}

export interface ChatgptOauthImportCliMessage {
  type: "chatgptOauth.importCli";
  json: string;
}

export type ServiceTestResult =
  | { ok: true; latencyMs: number; sample: string }
  | { ok: false; latencyMs: number; error: string };

/** Read and clear translation-cache metadata. */
export interface GetCacheStatsMessage {
  type: "getCacheStats";
}

export interface SaveTranslationHistoryMessage {
  type: "saveTranslationHistory";
  record: TranslationHistoryInput;
}

export interface GetTranslationHistoryStatsMessage {
  type: "getTranslationHistoryStats";
}

export interface ExportTranslationHistoryMessage {
  type: "exportTranslationHistory";
  format: TranslationHistoryFormat;
}

export interface RunWeeklyTranslationExportMessage {
  type: "runWeeklyTranslationExport";
}

export interface GetWeeklyTranslationExportStateMessage {
  type: "getWeeklyTranslationExportState";
}

export interface ClearCacheMessage {
  type: "clearCache";
}

export interface CacheStatsResult {
  count: number;
}

export interface ClearCacheResult {
  cleared: number;
}

/** Validate one site-rule object or JSON string. */
export interface ValidateRuleMessage {
  type: "validateRule";
  rule: JsonValue | string;
}

export interface RuleValidationResult {
  ok: boolean;
  errors: string[];
}

/** Open the extension options page from a content or UI context. */
export interface OpenOptionsMessage {
  type: "openOptions";
}

export interface OpenOptionsResult {
  opened: boolean;
}

export interface AssistantRequestMessage {
  type: "assistantRequest";
  request: AssistantRequest;
}

export interface AssistantResponse {
  text: string;
}

export interface GetAssistantCapabilitiesMessage {
  type: "getAssistantCapabilities";
  serviceId: string;
}

export interface AssistantCapabilities {
  streaming: boolean;
}

export interface OpenSidePanelMessage {
  type: "openSidePanel";
  tabId: number;
}

export interface OpenSidePanelResult {
  opened: boolean;
}

export interface OpenAiWritingMessage {
  type: "openAiWriting";
}

export interface GetPageStateMessage {
  type: "getPageState";
}

export interface GetSelectionTextMessage {
  type: "getSelectionText";
}

export interface SidePanelSelectionMessage {
  type: "sidePanelSelection";
  text: string;
}

export interface ToggleVideoSubtitlePreTranslationMessage {
  type: "toggleVideoSubtitlePreTranslation";
  tabId: number;
}

export type PageTranslationStatus = "idle" | "translating" | "done" | "error";

export interface PageTranslationState {
  status: PageTranslationStatus;
  total: number;
  pending: number;
  translated: number;
  errors: number;
}

export interface PageTranslationStateMessage {
  type: "pageTranslationState";
  state: PageTranslationState;
}

export interface PageTranslationStateAcknowledgement {
  received: true;
}

export interface ControllerCommandMessage {
  type: "pageControllerCommand";
  command: PageCommandId;
}

/** Content-to-background port request; the tab id comes from Port.sender. */
export type TranslatePortMessage = Omit<TranslateMessage, "tabId">;

/** Content-to-background port cancellation; the tab id comes from Port.sender. */
export type CancelPortMessage = Omit<CancelMessage, "tabId">;

/** Every runtime and port message in the extension protocol. */
export type Msg =
  | RunWeeklyTranslationExportMessage
  | GetWeeklyTranslationExportStateMessage
  | GetRuleMessage
  | TranslateMessage
  | TranslateResultMessage
  | CancelMessage
  | GetConfigMessage
  | SetConfigMessage
  | ConfigChangedMessage
  | ToggleTranslateMessage
  | TranslateInputMessage
  | TranslateSelectionMessage
  | GetServicesMessage
  | TestServiceMessage
  | ChatgptOauthStartMessage
  | ChatgptOauthStatusMessage
  | ChatgptModelsMessage
  | ChatgptOauthCancelMessage
  | ChatgptOauthLogoutMessage
  | ChatgptOauthImportCliMessage
  | GetCacheStatsMessage
  | ClearCacheMessage
  | ValidateRuleMessage
  | OpenOptionsMessage
  | AssistantRequestMessage
  | GetAssistantCapabilitiesMessage
  | OpenSidePanelMessage
  | OpenAiWritingMessage
  | GetPageStateMessage
  | GetSelectionTextMessage
  | SidePanelSelectionMessage
  | ToggleVideoSubtitlePreTranslationMessage
  | PageTranslationStateMessage
  | ControllerCommandMessage
  | TranslatePortMessage
  | CancelPortMessage;

/** Messages accepted through runtime.sendMessage by the background worker. */
export type BackgroundRequest =
  | RunWeeklyTranslationExportMessage
  | GetWeeklyTranslationExportStateMessage
  | SaveTranslationHistoryMessage
  | GetTranslationHistoryStatsMessage
  | ExportTranslationHistoryMessage
  | GetRuleMessage
  | TranslateMessage
  | CancelMessage
  | GetConfigMessage
  | SetConfigMessage
  | GetServicesMessage
  | TestServiceMessage
  | ChatgptOauthStartMessage
  | ChatgptOauthStatusMessage
  | ChatgptModelsMessage
  | ChatgptOauthCancelMessage
  | ChatgptOauthLogoutMessage
  | ChatgptOauthImportCliMessage
  | GetCacheStatsMessage
  | ClearCacheMessage
  | ValidateRuleMessage
  | OpenOptionsMessage
  | AssistantRequestMessage
  | GetAssistantCapabilitiesMessage
  | OpenSidePanelMessage
  | PageTranslationStateMessage;

/** Acknowledgement for work submitted to a scheduler. */
export interface TranslateAcknowledgement {
  accepted: boolean;
  error?: TranslateError;
  responses?: TranslateResultMessage[];
}

/** Acknowledgement for cancellation requests. */
export interface CancelAcknowledgement {
  cancelled: boolean;
}

/** Response type selected from a concrete background request. */
export type BackgroundResponse<T extends BackgroundRequest> =
  T extends RunWeeklyTranslationExportMessage
    ? WeeklyExportState
    : T extends GetWeeklyTranslationExportStateMessage
      ? WeeklyExportState | undefined
      : T extends GetRuleMessage
        ? Rule
        : T extends TranslateMessage
          ? TranslateAcknowledgement
          : T extends CancelMessage
            ? CancelAcknowledgement
            : T extends GetConfigMessage
              ? Config
              : T extends SetConfigMessage
                ? Config
                : T extends GetServicesMessage | ChatgptModelsMessage
                  ? T extends ChatgptModelsMessage
                    ? readonly string[]
                    : ServiceInfo[]
                  : T extends TestServiceMessage
                    ? ServiceTestResult
                    : T extends
                          | ChatgptOauthStartMessage
                          | ChatgptOauthStatusMessage
                          | ChatgptOauthCancelMessage
                          | ChatgptOauthLogoutMessage
                          | ChatgptOauthImportCliMessage
                      ? ChatgptOauthStatus
                      : T extends GetCacheStatsMessage
                        ? CacheStatsResult
                        : T extends ClearCacheMessage
                          ? ClearCacheResult
                          : T extends ValidateRuleMessage
                            ? RuleValidationResult
                            : T extends OpenOptionsMessage
                              ? OpenOptionsResult
                              : T extends AssistantRequestMessage
                                ? AssistantResponse
                                : T extends GetAssistantCapabilitiesMessage
                                  ? AssistantCapabilities
                                  : T extends OpenSidePanelMessage
                                    ? OpenSidePanelResult
                                    : T extends PageTranslationStateMessage
                                      ? PageTranslationStateAcknowledgement
                                      : T extends SaveTranslationHistoryMessage
                                        ? { saved: boolean }
                                        : T extends GetTranslationHistoryStatsMessage
                                          ? { count: number }
                                          : T extends ExportTranslationHistoryMessage
                                            ? TranslationHistoryExport
                                            : never;

/** Messages sent directly to a tab's content script. */
export type TabMessage =
  | TranslateResultMessage
  | ConfigChangedMessage
  | ToggleTranslateMessage
  | TranslateInputMessage
  | TranslateSelectionMessage
  | OpenAiWritingMessage
  | GetPageStateMessage
  | GetSelectionTextMessage
  | ToggleVideoSubtitlePreTranslationMessage
  | ControllerCommandMessage;

/** Send a request to the background worker with an inferred response type. */
export async function sendToBackground<T extends BackgroundRequest>(
  message: T,
): Promise<BackgroundResponse<T>> {
  return (await browser.runtime.sendMessage(message)) as BackgroundResponse<T>;
}

/** Send a typed one-off message to a tab. */
export async function sendToTab<T extends TabMessage>(
  tabId: number,
  message: T,
): Promise<void> {
  await browser.tabs.sendMessage(tabId, message);
}

/** Stable name used to identify streaming translation ports. */
export const TRANSLATE_PORT_NAME = "imt:translate";

/** Messages sent from a content script over the translation port. */
export type TranslatePortRequest = TranslatePortMessage | CancelPortMessage;

/** Messages sent from the background over the translation port. */
export type TranslatePortResponse = TranslateResultMessage;

/** A typed facade over the untyped WebExtension Port API. */
export interface TypedTranslatePort<Outbound, Inbound> {
  readonly sender?: browser.Runtime.MessageSender;
  postMessage(message: Outbound): void;
  onMessage(listener: (message: Inbound) => void): () => void;
  onDisconnect(listener: () => void): () => void;
  disconnect(): void;
}

/** Content-side translation port. */
export type ContentTranslatePort = TypedTranslatePort<
  TranslatePortRequest,
  TranslatePortResponse
>;

/** Background-side translation port. */
export type BackgroundTranslatePort = TypedTranslatePort<
  TranslatePortResponse,
  TranslatePortRequest
>;

function wrapPort<Outbound, Inbound>(
  port: browser.Runtime.Port,
): TypedTranslatePort<Outbound, Inbound> {
  return {
    sender: port.sender,
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) => {
      const rawListener = (message: unknown): void =>
        listener(message as Inbound);
      port.onMessage.addListener(rawListener);
      return () => port.onMessage.removeListener(rawListener);
    },
    onDisconnect: (listener) => {
      port.onDisconnect.addListener(listener);
      return () => port.onDisconnect.removeListener(listener);
    },
    disconnect: () => port.disconnect(),
  };
}

/** Open the content-side port used for streamed translation results. */
export function connectTranslatePort(): ContentTranslatePort {
  // Safari can unload its event page without disconnecting existing Ports.
  // One-off messages wake it reliably; results still arrive incrementally.
  if (browser.runtime.getURL("").startsWith("safari-web-extension:")) {
    return connectSafariTranslation();
  }
  return wrapPort<TranslatePortRequest, TranslatePortResponse>(
    browser.runtime.connect({ name: TRANSLATE_PORT_NAME }),
  );
}

function connectSafariTranslation(): ContentTranslatePort {
  const requests = new Map<
    string,
    {
      request: TranslatePortMessage;
      received: Set<string>;
    }
  >();
  const listeners = new Set<(message: TranslatePortResponse) => void>();
  let disconnected = false;
  const receive = (value: unknown): void => {
    const message = value as Partial<TranslatePortResponse> | null;
    if (
      message?.type !== "translateResult" ||
      !message.requestId ||
      !requests.has(message.requestId)
    )
      return;
    const state = requests.get(message.requestId)!;
    if (!Array.isArray(message.results)) return;
    const results = message.results.filter(
      (result) => !state.received.has(result.id),
    );
    for (const result of results) state.received.add(result.id);
    const done =
      message.done === true &&
      state.request.paragraphs.every(({ id }) => state.received.has(id));
    // A premature terminal push must not discard the reliable reply below.
    if (!results.length && !done) return;
    for (const listener of listeners)
      listener({ ...message, results, done } as TranslatePortResponse);
    if (done) requests.delete(message.requestId);
  };
  browser.runtime.onMessage.addListener(receive);
  return {
    postMessage(message) {
      if (disconnected) throw new Error("Translation channel is disconnected.");
      if (message.type === "translate")
        requests.set(message.requestId, {
          request: message,
          received: new Set(),
        });
      else if (message.requestId) requests.delete(message.requestId);
      else requests.clear();
      void browser.runtime
        .sendMessage(message)
        .then((value: unknown) => {
          const reply = value as TranslateAcknowledgement | undefined;
          for (const response of reply?.responses ?? []) receive(response);
        })
        .catch((error: unknown) => {
          if (
            disconnected ||
            message.type !== "translate" ||
            !requests.has(message.requestId)
          )
            return;
          receive({
            type: "translateResult",
            requestId: message.requestId,
            done: true,
            results: message.paragraphs.map(({ id }) => ({
              id,
              error: {
                code: "network",
                message: error instanceof Error ? error.message : String(error),
                retryable: true,
              },
            })),
          });
        });
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // There is no long-lived native connection to reconnect in Safari.
    onDisconnect: () => () => undefined,
    disconnect() {
      disconnected = true;
      browser.runtime.onMessage.removeListener(receive);
      listeners.clear();
      requests.clear();
    },
  };
}

/** Subscribe to background-side translation ports; returns an unsubscribe function. */
export function onTranslatePort(
  handler: (port: BackgroundTranslatePort) => void,
): () => void {
  const listener = (port: browser.Runtime.Port): void => {
    if (port.name !== TRANSLATE_PORT_NAME) return;
    handler(wrapPort<TranslatePortResponse, TranslatePortRequest>(port));
  };

  browser.runtime.onConnect.addListener(listener);
  return () => browser.runtime.onConnect.removeListener(listener);
}
