import {
  ERROR_CODES,
  sanitizeIncidentalText,
  sanitizeIncidentalValue,
} from '../../../protocol/src/index.js';
import {
  getErrorMessage,
  isUnavailableDocumentError,
  normalizeRuntimeErrorMessage,
} from './background-helpers.js';
import { getMainWorldInstrumentationKey } from './background-main-world-instrumentation.js';
import { withScriptingDeadline } from './background-scripting.js';
import { parseConsoleLocation, parseV8Stack } from './console-stack.js';

/** Entry as buffered in the page. stack is raw V8 text, parsed and bounded
again by the service worker because the page can rewrite this buffer. */
export type PageConsoleEntry = { level: string; args: string[]; ts: number; stack?: string };

export type ConsoleEntry = import('../../../protocol/src/types.js').ConsoleEntry;

export type ConsoleInstrumentationRecord = {
  enabled: boolean;
  buffer: PageConsoleEntry[];
  dropped: number;
  levels: string[];
  originals: Record<string, (...args: unknown[]) => void>;
  wrappers: Record<string, (...args: unknown[]) => void>;
  onError: (event: ErrorEvent) => void;
  onRejection: (event: PromiseRejectionEvent) => void;
  listenersAttached: boolean;
};

export type ChromeWithScripting = {
  scripting: {
    executeScript: <Args extends unknown[], Result>(
      config: chrome.scripting.ScriptInjection<Args, Result>
    ) => Promise<unknown[]>;
  };
  storage?: {
    session?: {
      get: (key: string) => Promise<Record<string, unknown>>;
      set: (value: Record<string, unknown>) => Promise<void>;
    };
  };
};

type Grant = import('./background-access.js').EnabledWindowState;

/** `when-stopped` preserves only a running capture under the same owner. */
export type ConsoleReset = boolean | 'when-stopped';

export type ConsoleCaptureOptions = {
  grant?: Grant | null;
  renewing?: Grant | null;
  resetBuffer?: ConsoleReset;
  /** Checked right before Chrome gets the script. Capture that starts after
   * access was turned off would outlive its cleanup. */
  mayStart?: () => boolean;
};

/** Tabs whose page may be capturing: it was sent capture and not told to stop
 * since. Listing a window misses a tab whose move Chrome has yet to report. */
const capturingTabs = new Set<number>();

export function getCapturingTabs(): number[] {
  return [...capturingTabs];
}

/** For tabs that are gone or show a page that cannot be scripted. */
export function forgetCapturingTab(tabId: number): void {
  capturingTabs.delete(tabId);
}

/** Inject the console interceptor into the page's main world if not already
present. The interceptor patches console methods and captures unhandled
errors into a bounded in-page buffer. `resetBuffer` drops what was buffered
before, in the same script, so output that follows is never lost. */
export async function ensureConsoleInterceptor(
  tabId: number,
  chromeObj: ChromeWithScripting,
  { resetBuffer = false, mayStart = () => true, grant, renewing }: ConsoleCaptureOptions = {}
): Promise<void> {
  const instrumentationKey = await getMainWorldInstrumentationKey(chromeObj);
  if (grant === null || !mayStart()) return;
  capturingTabs.add(tabId);
  // A renewal leaves the old grant active until validation succeeds. Either
  // outcome must keep output collected during that uninterrupted access.
  const owners = grant && (renewing ? [grant.enabledAt, renewing.enabledAt] : [grant.enabledAt]);
  const injection = chromeObj.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: (
      recordKey: string = '__bbx_instrumentation_test',
      reset: ConsoleReset = false,
      current?: number[]
    ) => {
      const page = globalThis as Record<string, unknown>;
      const root =
        page[recordKey] && typeof page[recordKey] === 'object'
          ? (page[recordKey] as Record<string, unknown>)
          : (page[recordKey] = {});
      const consoleMethods = console as unknown as Record<string, (...args: unknown[]) => void>;
      // Adopt what the document_start hook captured during page load, and
      // unhook it first so the regular wrappers wrap the real methods.
      const early = page.__bbx_console_early__ as
        | {
            buffer?: unknown;
            dropped?: unknown;
            adopted?: boolean;
            release?: () => void;
          }
        | undefined;
      const earlyEntries: PageConsoleEntry[] = [];
      let earlyDropped = 0;
      if (early && typeof early === 'object' && Array.isArray(early.buffer)) {
        early.adopted = true;
        for (const entry of early.buffer.slice(-200)) {
          if (
            entry &&
            typeof entry === 'object' &&
            typeof (entry as { level?: unknown }).level === 'string' &&
            Array.isArray((entry as { args?: unknown }).args)
          ) {
            const typed = entry as {
              level: string;
              args: unknown[];
              ts?: unknown;
              stack?: unknown;
            };
            const adopted: PageConsoleEntry = {
              level: typed.level.slice(0, 20),
              args: typed.args.slice(0, 20).map((arg) => String(arg).slice(0, 500)),
              ts: typeof typed.ts === 'number' ? typed.ts : Date.now(),
            };
            if (typeof typed.stack === 'string' && typed.stack) {
              adopted.stack = typed.stack.slice(0, 1_500);
            }
            earlyEntries.push(adopted);
          }
        }
        earlyDropped = typeof early.dropped === 'number' ? early.dropped : 0;
        try {
          early.release?.();
        } catch {
          // A page that tampered with the hook keeps its own state.
        }
      }
      const existing = root.console;
      const running =
        Boolean(existing) &&
        typeof existing === 'object' &&
        (existing as ConsoleInstrumentationRecord).enabled;
      // Chrome may have refused an earlier stop, so running capture alone does
      // not prove that what the page holds belongs to this grant.
      const previous = Array.isArray(root.owners) ? (root.owners as unknown[]) : [];
      const foreign = Boolean(current) && !current?.some((id) => previous.includes(id));
      if (current && (foreign || current.length === 2)) root.owners = current;
      const network = root.network as
        | import('./background-network.js').NetworkInstrumentationRecord
        | undefined;
      if (foreign && Array.isArray(network?.buffer)) {
        network.buffer.length = 0;
        network.dropped = 0;
        network.generation += 1;
      }
      const startEmpty = (running && foreign) || (reset === 'when-stopped' ? !running : reset);
      if (startEmpty) {
        earlyEntries.length = 0;
        earlyDropped = 0;
      }
      const adoptEarly = (record: ConsoleInstrumentationRecord): void => {
        if (!earlyEntries.length && !earlyDropped) return;
        record.buffer.unshift(...earlyEntries);
        const excess = Math.max(0, record.buffer.length - 200);
        if (excess) record.buffer.splice(0, excess);
        record.dropped += earlyDropped + excess;
        globalThis.__bb_console_dropped = record.dropped;
      };
      if (existing && typeof existing === 'object') {
        const record = existing as ConsoleInstrumentationRecord;
        if (!record.enabled || startEmpty) {
          record.buffer.length = 0;
          record.dropped = 0;
        }
        record.enabled = true;
        for (const level of record.levels) {
          if (consoleMethods[level] === record.originals[level]) {
            consoleMethods[level] = record.wrappers[level];
          }
        }
        if (!record.listenersAttached) {
          globalThis.addEventListener('error', record.onError);
          globalThis.addEventListener('unhandledrejection', record.onRejection);
          record.listenersAttached = true;
        }
        globalThis.__bb_console_installed = true;
        globalThis.__bb_console_buffer = record.buffer;
        globalThis.__bb_console_dropped = record.dropped;
        adoptEarly(record);
        return;
      }

      const buffer: PageConsoleEntry[] = [];
      const levels = ['log', 'warn', 'error', 'info', 'debug'];
      const record: ConsoleInstrumentationRecord = {
        enabled: false,
        buffer,
        dropped: 0,
        levels,

        originals: {},

        wrappers: {},

        onError: (): void => {},

        onRejection: (): void => {},
        listenersAttached: false,
      };
      root.console = record;
      globalThis.__bb_console_installed = true;
      globalThis.__bb_console_buffer = buffer;
      globalThis.__bb_console_dropped = 0;
      const MAX = 200;
      const MAX_ARG_CHARS = 500;
      const MAX_STACK_CHARS = 1_500;
      let readingStack = false;

      /** Read a thrown value's V8 stack text. The page owns the value, so a
throwing or re-entrant stack getter yields no stack instead of an error. */
      const readStack = (value: unknown): string | undefined => {
        if (readingStack || !value || typeof value !== 'object') return undefined;
        readingStack = true;
        try {
          const stack = (value as { stack?: unknown }).stack;
          return typeof stack === 'string' && stack ? stack.slice(0, MAX_STACK_CHARS) : undefined;
        } catch {
          return undefined;
        } finally {
          readingStack = false;
        }
      };
      const isErrorLike = (value: unknown): boolean => {
        try {
          return (
            value instanceof Error || Object.prototype.toString.call(value) === '[object Error]'
          );
        } catch {
          return false;
        }
      };

      /** Serialize one console argument into a bounded string. Uses a budgeted
JSON walk that prunes subtrees once the budget is spent, so logging a
huge state tree stays cheap for the page. Errors keep their message
(their fields are non-enumerable, so plain stringify yields "{}"). */
      const serializeArg = (value: unknown): string => {
        try {
          if (value instanceof Error) {
            return String(value).slice(0, MAX_ARG_CHARS);
          }
          if (typeof value !== 'object' || value === null) {
            return String(value).slice(0, MAX_ARG_CHARS);
          }
          let budget = MAX_ARG_CHARS;
          const seen = new WeakSet();
          const json = JSON.stringify(value, (_key, val) => {
            if (budget <= 0) {
              return undefined;
            }
            if (val instanceof Error) {
              const text = String(val).slice(0, MAX_ARG_CHARS);
              budget -= text.length + 2;
              return text;
            }
            if (typeof val === 'object' && val !== null) {
              if (seen.has(val)) {
                return '[Circular]';
              }
              seen.add(val);
              return val;
            }
            if (typeof val === 'string') {
              const text = val.length > MAX_ARG_CHARS ? val.slice(0, MAX_ARG_CHARS) : val;
              budget -= text.length + 2;
              return text;
            }
            budget -= 8;
            return val;
          });
          return String(json).slice(0, MAX_ARG_CHARS);
        } catch {
          try {
            return String(value).slice(0, MAX_ARG_CHARS);
          } catch {
            return '[unserializable]';
          }
        }
      };

      const pushEntry = (level: string, args: string[], stack?: string): void => {
        if (!record.enabled) return;
        const entry: PageConsoleEntry = { level, args, ts: Date.now() };
        if (stack) entry.stack = stack;
        buffer.push(entry);
        if (buffer.length > MAX) {
          record.dropped =
            (typeof globalThis.__bb_console_dropped === 'number'
              ? globalThis.__bb_console_dropped
              : record.dropped) +
            (buffer.length - MAX);
          globalThis.__bb_console_dropped = record.dropped;
          buffer.splice(0, buffer.length - MAX);
        }
      };

      for (const level of levels) {
        record.originals[level] = consoleMethods[level];
        const keepsStack = level === 'error' || level === 'warn';
        record.wrappers[level] = (...args) => {
          const error = keepsStack ? args.find(isErrorLike) : undefined;
          pushEntry(
            level,
            args.map((a) => serializeArg(a)),
            error === undefined ? undefined : readStack(error)
          );
          record.originals[level].apply(console, args);
        };
        consoleMethods[level] = record.wrappers[level];
      }
      record.onError = (e) => {
        pushEntry(
          'exception',
          [e.message || 'Unknown error', e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : ''],
          readStack(e.error)
        );
      };
      record.onRejection = (e) => {
        pushEntry('rejection', [String(e.reason).slice(0, MAX_ARG_CHARS)], readStack(e.reason));
      };
      globalThis.addEventListener('error', record.onError);
      globalThis.addEventListener('unhandledrejection', record.onRejection);
      record.listenersAttached = true;
      record.enabled = true;
      adoptEarly(record);
    },
    args: owners
      ? [instrumentationKey, resetBuffer, owners]
      : resetBuffer
        ? [instrumentationKey, resetBuffer]
        : [instrumentationKey],
  });
  await withScriptingDeadline(injection, 'console capture setup');
}

/** Stop console collection, clear buffered data, and restore BBX-owned hooks.
Repeated calls are safe, including after partial restoration failures. */
export async function disableConsoleInterceptor(
  tabId: number,
  chromeObj: ChromeWithScripting
): Promise<void> {
  const instrumentationKey = await getMainWorldInstrumentationKey(chromeObj);
  capturingTabs.delete(tabId);
  const injection = sendConsoleStop(tabId, chromeObj, instrumentationKey);
  injection.catch((error: unknown) => {
    // Losing permission to script a page does not remove its existing hooks.
    const message = getErrorMessage(error);
    if (!/^(?:Error: )?No tab with id[: ]/iu.test(message) && !isUnavailableDocumentError(message))
      capturingTabs.add(tabId);
  });
  await withScriptingDeadline(injection, 'console capture cleanup');
}

/** A synchronous throw and a rejected script both reach the same handler. */
async function sendConsoleStop(
  tabId: number,
  chromeObj: ChromeWithScripting,
  instrumentationKey: string
): Promise<void> {
  await chromeObj.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: (_shouldClear: boolean, recordKey: string = '__bbx_instrumentation_test') => {
      const page = globalThis as Record<string, unknown>;
      const root = page[recordKey];
      const consoleRecord =
        root && typeof root === 'object'
          ? (root as { console?: ConsoleInstrumentationRecord }).console
          : null;
      if (consoleRecord && typeof consoleRecord === 'object') {
        const consoleMethods = console as unknown as Record<string, (...args: unknown[]) => void>;
        consoleRecord.enabled = false;
        consoleRecord.buffer.length = 0;
        consoleRecord.dropped = 0;
        if (consoleRecord.listenersAttached) {
          globalThis.removeEventListener('error', consoleRecord.onError);
          globalThis.removeEventListener('unhandledrejection', consoleRecord.onRejection);
          consoleRecord.listenersAttached = false;
        }
        for (const level of consoleRecord.levels) {
          if (consoleMethods[level] === consoleRecord.wrappers[level]) {
            consoleMethods[level] = consoleRecord.originals[level];
          }
        }
      }
      if (Array.isArray(globalThis.__bb_console_buffer)) {
        globalThis.__bb_console_buffer.length = 0;
      }
      globalThis.__bb_console_dropped = 0;
      globalThis.__bb_console_installed = false;
    },
    args: [true, instrumentationKey],
  });
}

/** Read and optionally clear the console buffer from the page's main world. */
export async function readConsoleBuffer(
  tabId: number,
  clear: boolean,
  chromeObj: ChromeWithScripting,
  grant?: Grant | null
): Promise<{
  entries: ConsoleEntry[];
  dropped: number;
  provenance: 'page_main_world';
  integrity: 'untrusted';
}> {
  if (grant === null)
    return { entries: [], dropped: 0, provenance: 'page_main_world', integrity: 'untrusted' };
  const instrumentationKey = await getMainWorldInstrumentationKey(chromeObj);
  const injection = chromeObj.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: (shouldClear: boolean, recordKey: string, current?: number) => {
      const root = (globalThis as Record<string, unknown>)[recordKey] as
        | { owners?: unknown; console?: ConsoleInstrumentationRecord }
        | undefined;
      const record = root && typeof root === 'object' ? root.console : null;
      // Installation is best effort. If it was refused, never fall back to
      // another grant's buffer or clear its output.
      if (current !== undefined && !(Array.isArray(root?.owners) && root.owners.includes(current)))
        return { entries: [], dropped: 0 };
      const buf = Array.isArray(record?.buffer)
        ? record.buffer
        : Array.isArray(globalThis.__bb_console_buffer)
          ? globalThis.__bb_console_buffer
          : [];
      const dropped =
        typeof record?.dropped === 'number'
          ? record.dropped
          : typeof globalThis.__bb_console_dropped === 'number'
            ? globalThis.__bb_console_dropped
            : 0;
      // The page can replace this buffer. Bound the cross-world clone before
      // Chrome serializes it back to the extension.
      const copy = buf.slice(-200);
      const boundedDropped =
        (typeof dropped === 'number' && Number.isFinite(dropped) && dropped >= 0 ? dropped : 0) +
        Math.max(0, buf.length - copy.length);
      if (shouldClear) {
        buf.length = 0;
        if (record) record.dropped = 0;
        globalThis.__bb_console_buffer = buf;
        globalThis.__bb_console_dropped = 0;
      }
      return { entries: copy, dropped: boundedDropped };
    },
    args: grant ? [clear, instrumentationKey, grant.enabledAt] : [clear, instrumentationKey],
  });
  const results = await withScriptingDeadline(injection, 'the console read');
  const result = (results?.[0] as { result?: { entries?: unknown; dropped?: unknown } } | undefined)
    ?.result || { entries: [], dropped: 0 };
  return {
    entries: Array.isArray(result.entries)
      ? result.entries
          .slice(-200)
          .map(normalizeConsoleEntry)
          .filter((entry) => entry !== null)
      : [],
    dropped: normalizeConsoleCount(result.dropped),
    provenance: 'page_main_world',
    integrity: 'untrusted',
  };
}

const CONSOLE_LEVELS = new Set(['log', 'warn', 'error', 'info', 'debug', 'exception', 'rejection']);

function normalizeConsoleCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(1_000_000, Math.trunc(value))
    : 0;
}

function normalizeConsoleTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(value))
    : 0;
}

function normalizeConsoleEntry(value: unknown): ConsoleEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  const args = Array.isArray(entry.args)
    ? entry.args.slice(0, 20).map((argument) => sanitizeConsoleArgument(argument))
    : [];
  const normalized: ConsoleEntry = {
    level: typeof entry.level === 'string' && CONSOLE_LEVELS.has(entry.level) ? entry.level : 'log',
    args,
    ts: normalizeConsoleTimestamp(entry.ts),
  };
  // Only raw stack text is accepted. Page-supplied frame objects or other
  // shapes are dropped rather than trusted.
  const stack = parseV8Stack(entry.stack);
  if (stack.length) normalized.stack = stack;
  // V8's first frame points at `new Error`; the ErrorEvent can point at `throw`.
  // Both capture hooks put the event's generated position in the second argument.
  if (normalized.level === 'exception' && stack.length && Array.isArray(entry.args)) {
    const site = parseConsoleLocation(entry.args[1]);
    const [top] = stack;
    if (site && (site.url !== top.url || site.line !== top.line || site.column !== top.column)) {
      normalized.exceptionLocation = site;
    }
  }
  return normalized;
}

function sanitizeConsoleArgument(value: unknown) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  if (text.trimStart().startsWith('{') || text.trimStart().startsWith('[')) {
    try {
      return JSON.stringify(sanitizeIncidentalValue(JSON.parse(text)));
    } catch {
      // Fall through to text sanitization for malformed JSON-looking values.
    }
  }
  return sanitizeIncidentalText(text, 500);
}

export function isRecoverableInstrumentationError(error: unknown): boolean {
  if (
    error &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE
  ) {
    return true;
  }
  const message = normalizeRuntimeErrorMessage(getErrorMessage(error));
  return (
    message === ERROR_CODES.TAB_MISMATCH ||
    isUnavailableDocumentError(message) ||
    /Cannot access contents of/i.test(message) ||
    /The extensions gallery cannot be scripted/i.test(message) ||
    /Cannot access a chrome:\/\//i.test(message) ||
    /Cannot script/i.test(message) ||
    /CONTENT_SCRIPT_UNAVAILABLE/i.test(message) ||
    /No tab with id/i.test(message) ||
    /Cannot attach to this target/i.test(message) ||
    /Another debugger is already attached/i.test(message)
  );
}

const EARLY_CONSOLE_SCRIPT_ID = 'bbx-console-early';

type ChromeWithContentScriptRegistration = {
  scripting?: {
    registerContentScripts?: (scripts: chrome.scripting.RegisteredContentScript[]) => Promise<void>;
    unregisterContentScripts?: (filter?: { ids?: string[] }) => Promise<void>;
    getRegisteredContentScripts?: (filter?: {
      ids?: string[];
    }) => Promise<chrome.scripting.RegisteredContentScript[]>;
  };
};

/** Register the document_start console hook while access is on, so output
from page load is not lost before the tab finishes loading; unregister it
when access is off. Best effort: older engines keep load-time capture off. */
export async function syncEarlyConsoleCapture(
  enabled: boolean,
  chromeObj: ChromeWithContentScriptRegistration
): Promise<void> {
  const scripting = chromeObj.scripting;
  if (
    typeof scripting?.registerContentScripts !== 'function' ||
    typeof scripting.unregisterContentScripts !== 'function' ||
    typeof scripting.getRegisteredContentScripts !== 'function'
  ) {
    return;
  }
  try {
    const registered = await scripting.getRegisteredContentScripts({
      ids: [EARLY_CONSOLE_SCRIPT_ID],
    });
    if (enabled && !registered.length) {
      await scripting.registerContentScripts([
        {
          id: EARLY_CONSOLE_SCRIPT_ID,
          js: ['src/console-early.js'],
          matches: ['<all_urls>'],
          runAt: 'document_start',
          world: 'MAIN',
          allFrames: false,
          persistAcrossSessions: false,
        },
      ]);
    } else if (!enabled && registered.length) {
      await scripting.unregisterContentScripts({ ids: [EARLY_CONSOLE_SCRIPT_ID] });
    }
  } catch {
    // Registration is an optimization; regular capture still starts on load.
  }
}

/** Best-effort console capture installation for enabled tabs. Some URLs cannot
be scripted; those failures should not block enablement or navigation. */
export async function primeTabConsoleCapture(
  tabId: number,
  chromeObj: ChromeWithScripting,
  resetBuffer: ConsoleReset = false,
  mayStart?: (tabId: number) => boolean,
  grant?: Grant | null,
  renewing?: Grant | null
): Promise<void> {
  try {
    await ensureConsoleInterceptor(tabId, chromeObj, {
      grant,
      renewing,
      resetBuffer,
      mayStart: mayStart && (() => mayStart(tabId)),
    });
  } catch (error) {
    if (isRecoverableInstrumentationError(error)) {
      return;
    }
    throw error;
  }
}
