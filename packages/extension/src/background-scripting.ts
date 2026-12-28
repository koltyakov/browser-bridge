import { BridgeError, ERROR_CODES } from '../../../protocol/src/index.js';

/** Longest one script injection may take before it counts as hung. */
export const SCRIPT_INJECTION_TIMEOUT_MS = 10_000;

/** Longest an access change waits for one page. A responsive page answers in
milliseconds; a sleeping one may not answer for hours. */
export const PAGE_RESPONSE_GRACE_MS = 1_000;

/** executeScript never settles for a hung renderer or a tab the browser put to
sleep, and callers share coalesced promises or queues, so one stuck injection
would block every later request. Chrome still runs the script if the page
recovers; only the wait ends here. */
export function withScriptingDeadline<T>(
  operation: Promise<T>,
  stage: string,
  timeoutMs = SCRIPT_INJECTION_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new BridgeError(
            ERROR_CODES.TIMEOUT,
            `Chrome did not finish ${stage} within ${timeoutMs} ms. The page may be asleep, busy or blocked by a dialog; the next request tries again.`,
            { stage }
          )
        ),
      timeoutMs
    );
  });
  operation.catch(() => {});
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

export function isScriptingTimeout(error: unknown): boolean {
  return error instanceof BridgeError && error.code === ERROR_CODES.TIMEOUT;
}

/** Wait briefly for an operation that may finish later. Resolves to whether it
settled in time, successfully or not, and never rejects. */
export async function settlesWithin(
  operation: Promise<unknown>,
  timeoutMs = PAGE_RESPONSE_GRACE_MS
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const settled = operation.then(
    () => true,
    () => true
  );
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
}
