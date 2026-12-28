import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, type TestContext } from 'node:test';

const STEP_MS = 5;

/** Let promise chains and `setImmediate` callbacks run without moving the clock. */
export const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

// Node 22 reports through console.error, once per process, that mock timers are
// experimental. Let that happen before a test counts calls of console.error.
mock.timers.reset();
await settle();

/**
 * Run one test, or without an argument every test of the calling file, on a
 * simulated clock. Production timeouts keep their order and length, but waiting
 * for them takes no real time. The clock moves only inside the functions below.
 * `performance.now()` stays real.
 */
export function useVirtualTime(t?: TestContext): void {
  const enable = () => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const reset = () => mock.timers.reset();
  if (t) {
    enable();
    t.after(reset);
  } else {
    beforeEach(enable);
    afterEach(reset);
  }
}

/** Let simulated time pass in small steps, so that work can react in between. */
export async function pass(ms: number): Promise<void> {
  await settle();
  for (let left = ms; left > 0; left -= STEP_MS) {
    mock.timers.tick(Math.min(STEP_MS, left));
    await settle();
  }
}

/** Let simulated time pass until the condition holds. */
export async function until(condition: () => boolean, what: string, ms = 6_000): Promise<void> {
  await settle();
  for (let left = ms; !condition(); left -= STEP_MS) {
    assert(left > 0, `Timed out waiting until ${what}`);
    await pass(STEP_MS);
  }
}

/** Await work that itself waits for timers. */
export async function finish<T>(work: Promise<T>, what = 'the work is done'): Promise<T> {
  let done = false;
  const mark = () => void (done = true);
  work.then(mark, mark);
  await until(() => done, what, 60_000);
  return work;
}
