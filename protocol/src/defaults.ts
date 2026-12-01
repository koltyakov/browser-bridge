import { BRIDGE_METHODS, BRIDGE_METHOD_REGISTRY } from './registry.js';

/**
 * Shared Browser Bridge defaults used by the protocol, MCP layer, and runtime
 * guidance. Keep this as the source of truth for default limits and presets.
 */

export const DEFAULT_MAX_NODES = 25;
export const DEFAULT_MAX_DEPTH = 4;
export const DEFAULT_TEXT_BUDGET = 600;
export const DEFAULT_PAGE_TEXT_BUDGET = 8000;
/** Idle time after which an agent-opened tab is closed (tabs.create idleTtlMs). */
export const DEFAULT_AGENT_TAB_IDLE_TTL_MS = 15 * 60_000;
export const MIN_AGENT_TAB_IDLE_TTL_MS = 5 * 60_000;
export const MAX_AGENT_TAB_IDLE_TTL_MS = 24 * 60 * 60_000;
export const DEFAULT_EXTRACT_SETTLE_TIMEOUT_MS = 2000;
export const MAX_EXTRACT_SETTLE_TIMEOUT_MS = 10_000;
export const DEFAULT_WAIT_TIMEOUT_MS = 5000;
export const DEFAULT_EVAL_TIMEOUT_MS = 5000;
export const DEFAULT_NAV_TIMEOUT_MS = 15000;
export const DEFAULT_MAX_HTML_LENGTH = 2000;
export const DEFAULT_A11Y_MAX_NODES = 500;
export const DEFAULT_A11Y_MAX_DEPTH = 6;
export const DEFAULT_NETWORK_LIMIT = 50;
export const DEFAULT_HAR_LIMIT = 50;
export const MAX_HAR_ENTRIES = 200;
export const HAR_AUTO_INLINE_BYTES = 262_144;
export const DEFAULT_CONSOLE_LIMIT = 50;
export const DEFAULT_VIEWPORT_WIDTH = 1280;
export const DEFAULT_VIEWPORT_HEIGHT = 720;
export const DEFAULT_DEVICE_SCALE_FACTOR = 0;

export const DEFAULT_NETWORK_INTERCEPT_ACTION: 'continue' = 'continue';

/** Maximum size of a Chrome native messaging message in bytes. */
export const MAX_NATIVE_MESSAGE_BYTES = 1_048_576;

/** Maximum size of one newline-delimited daemon socket message in bytes. */
export const MAX_JSON_LINE_BYTES = MAX_NATIVE_MESSAGE_BYTES;

/** Maximum UTF-8 size of an exact sensitive value returned atomically. */
export const MAX_SENSITIVE_VALUE_BYTES = 262_144;

/** Chrome per-resource response-body buffer cap for opt-in CDP body capture. */
export const MAX_CDP_BODY_RESOURCE_BYTES = 5_242_880;

/** Chrome per-tab response-body buffer cap for opt-in CDP body capture. */
export const MAX_CDP_BODY_TOTAL_BYTES = 52_428_800;

/** Maximum calls accepted by any read-only batch surface. */
export const MAX_BATCH_CALLS = 20;

/** Maximum read-only batch calls executing concurrently. */
export const MAX_BATCH_CONCURRENCY = 5;

/** Maximum press-and-hold time for one pointer, key, or touch action (ms). */
export const MAX_INPUT_HOLD_MS = 10_000;
export const DEFAULT_INPUT_WAIT_MS = 2_500;
export const MAX_INPUT_WAIT_MS = 15_000;
export const DEFAULT_OBSERVE_SETTLE_MS = 500;
export const MAX_OBSERVE_SETTLE_MS = 5_000;
export const INPUT_HOLD_TIMEOUT_MARGIN_MS = 5_000;

/** Default contact time for an input.touch gesture without explicit holdMs (ms). */
export const DEFAULT_TOUCH_HOLD_MS = 50;

/** Maximum simultaneous touch points in one input.touch gesture. */
export const MAX_TOUCH_POINTS = 10;

/** Maximum steps accepted by one input.perform sequence. */
export const MAX_PERFORM_STEPS = 200;
export const MAX_PERFORM_CAPTURES = 16;
export const MAX_PERFORM_CHOICE_CASES = 8;
export const MAX_PERFORM_CAPTURE_CHARS = 512;

/** Maximum UTF-8 JSON bytes retained from the final input.perform step. */
export const MAX_PERFORM_RESULT_BYTES = 16_384;

/** Default and maximum total budget for one input.perform sequence (ms). */
export const DEFAULT_PERFORM_TIMEOUT_MS = 30_000;
export const MAX_PERFORM_TIMEOUT_MS = 120_000;
export const MAX_INTERCEPT_RULES_PER_TAB = 32;
export const MAX_INTERCEPT_URL_PATTERN_LENGTH = 2_048;
export const MAX_INTERCEPT_BODY_BYTES = 262_144;
export const MAX_INTERCEPT_HEADERS = 64;
export const MAX_INTERCEPT_HEADER_VALUE_BYTES = 8_192;
export const MAX_INTERCEPT_HEADER_BYTES = 65_536;
export const SCREENSHOT_AUTO_INLINE_BYTES = 262_144;
export const SCREENSHOT_MAX_INLINE_BYTES = 524_288;
export const ARTIFACT_CHUNK_BYTES = 196_608;
export const MAX_ARTIFACT_BYTES = 33_554_432;
export const MAX_ARTIFACT_CLIENT_BYTES = 67_108_864;
export const MAX_ARTIFACT_TOTAL_BYTES = 268_435_456;
export const MAX_ARTIFACTS_PER_CLIENT = 16;
export const ARTIFACT_TTL_MS = 300_000;

/** DOM baseline retention and storage limits. */
export const DOM_BASELINE_TTL_MS = 300_000;
export const MAX_DOM_BASELINES_PER_TAB = 8;
export const MAX_DOM_BASELINES_GLOBAL = 32;
export const MAX_DOM_BASELINE_BYTES_PER_TAB = 1_048_576;
export const MAX_DOM_BASELINE_BYTES_GLOBAL = 4_194_304;
export const MAX_DOM_BASELINE_BYTES = 262_144;

/** Visual baselines are explicit, memory-only, lossless, and never collected by normal reads. */
export const VISUAL_BASELINE_TTL_MS = 300_000;
export const MAX_VISUAL_BASELINE_PIXELS = 4_000_000;
export const MAX_VISUAL_BASELINES_GLOBAL = 8;
export const MAX_VISUAL_BASELINES_PER_TAB = 2;
export const MAX_VISUAL_BASELINE_BYTES_GLOBAL = 67_108_864;

/** Default timeout for a bridge request awaiting an extension response (ms). */
export const DEFAULT_DAEMON_PENDING_TIMEOUT_MS = 30_000;

/** Transport allowance added after an operation's own normalized timeout. */
export const DAEMON_PENDING_TIMEOUT_MARGIN_MS = 2_000;

/** Upper bound for a daemon request awaiting an extension response. */
export const MAX_DAEMON_PENDING_TIMEOUT_MS = 122_000;

/** Upper bound for a client request, kept beyond the daemon's maximum deadline. */
export const MAX_CLIENT_REQUEST_TIMEOUT_MS = 124_000;

/** Maximum number of recent log entries retained by the daemon. */
export const DAEMON_RECENT_LOG_LIMIT = 200;

/** Number of recent daemon log entries returned by `log.tail`. */
export const DEFAULT_LOG_TAIL_LIMIT = 20;

export type BudgetPresetName = 'quick' | 'normal' | 'deep';

export const BUDGET_PRESETS: Readonly<
  Record<
    BudgetPresetName,
    { maxNodes: number; maxDepth: number; textBudget: number; tokenBudget: number }
  >
> = Object.freeze({
  quick: { maxNodes: 5, maxDepth: 2, textBudget: 300, tokenBudget: 500 },
  normal: {
    maxNodes: DEFAULT_MAX_NODES,
    maxDepth: DEFAULT_MAX_DEPTH,
    textBudget: DEFAULT_TEXT_BUDGET,
    tokenBudget: 1500,
  },
  deep: { maxNodes: 100, maxDepth: 8, textBudget: 2000, tokenBudget: 4000 },
});

const LEGACY_DEBUGGER_BACKED_METHOD_ORDER: readonly import('./types.js').BridgeMethod[] = [
  'page.evaluate',
  'dom.get_accessibility_tree',
  'viewport.resize',
  'performance.get_metrics',
  'screenshot.capture_element',
  'screenshot.capture_region',
  'screenshot.capture_full_page',
  'network.intercept.add',
  'network.intercept.remove',
  'network.intercept.list',
  'network.intercept.clear',
  'cdp.get_document',
  'cdp.get_dom_snapshot',
  'cdp.get_box_model',
  'cdp.get_computed_styles_for_node',
  'cdp.dispatch_key_event',
];

const LEGACY_DEBUGGER_BACKED_METHODS = new Set(LEGACY_DEBUGGER_BACKED_METHOD_ORDER);

export const DEBUGGER_BACKED_METHODS: ReadonlySet<string> = new Set([
  ...LEGACY_DEBUGGER_BACKED_METHOD_ORDER.filter(
    (method) => BRIDGE_METHOD_REGISTRY[method].debuggerBacked
  ),
  ...BRIDGE_METHODS.filter(
    (method) =>
      BRIDGE_METHOD_REGISTRY[method].debuggerBacked && !LEGACY_DEBUGGER_BACKED_METHODS.has(method)
  ),
]);

export function isBudgetPresetName(value: unknown): value is BudgetPresetName {
  return value === 'quick' || value === 'normal' || value === 'deep';
}

export function getBudgetPreset(presetName: BudgetPresetName | null | undefined): {
  maxNodes: number;
  maxDepth: number;
  textBudget: number;
  tokenBudget: number;
} {
  if (presetName && isBudgetPresetName(presetName)) {
    return BUDGET_PRESETS[presetName];
  }
  return BUDGET_PRESETS.normal;
}

export function getCostClass(approxTokens: number): 'cheap' | 'moderate' | 'heavy' | 'extreme' {
  if (approxTokens <= 250) {
    return 'cheap';
  }
  if (approxTokens <= 1000) {
    return 'moderate';
  }
  if (approxTokens <= 3000) {
    return 'heavy';
  }
  return 'extreme';
}

export function isDebuggerBackedMethod(method: string): boolean {
  return DEBUGGER_BACKED_METHODS.has(method);
}

/** dom.get_html character limits; pruned reads feed server-side extraction. */
export const MAX_HTML_LENGTH = 50_000;
export const MAX_PRUNED_HTML_LENGTH = 400_000;
