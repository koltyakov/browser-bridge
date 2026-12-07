import test from 'node:test';
import assert from 'node:assert/strict';
import { createFocusReturnTracker, type FocusSwitch } from '../src/background-focus-return.js';

const grant = { session: 'a', windowId: 7, enabledAt: 100 };
const restoreQuery = (tabId: number, activeTabId?: number) => ({ ...grant, tabId, activeTabId });
const switchTo = (fromTabId: number, toTabId: number): FocusSwitch => ({
  ...grant,
  fromTabId,
  toTabId,
});

test('an agent switch remembers the user tab until the agent switches back', () => {
  const tracker = createFocusReturnTracker();
  const focus = tracker.begin();
  // Chrome reports the agent's own activation before the API call resolves.
  tracker.observeActivated(20, 7);
  focus.commitSwitch(switchTo(10, 20));
  assert.equal(tracker.canRestore(restoreQuery(10, 20)), true);
  assert.equal(
    tracker.canRestore(restoreQuery(10, 30)),
    false,
    'the agent tab must still be in front'
  );
  assert.equal(tracker.canRestore(restoreQuery(30, 20)), false, 'only the remembered tab');
  assert.equal(tracker.canRestore({ ...restoreQuery(10, 20), session: 'b' }), false);
  assert.equal(tracker.canRestore({ ...restoreQuery(10, 20), enabledAt: 200 }), false);

  const back = tracker.begin();
  tracker.observeActivated(10, 7);
  back.commitRestore();
  assert.equal(tracker.current(), null, 'a restore is single-use');
});

test('hopping between agent tabs keeps the original user tab', () => {
  const tracker = createFocusReturnTracker();
  tracker.begin().commitSwitch(switchTo(10, 20));
  tracker.observeActivated(20, 7);
  const hop = tracker.begin();
  tracker.observeActivated(21, 7);
  hop.commitSwitch(switchTo(20, 21));
  assert.deepEqual(tracker.current(), switchTo(10, 21));
  assert.equal(tracker.canRestore(restoreQuery(10, 21)), true);
});

test('any user tab change forgets the record, even a return to the agent tab', () => {
  const tracker = createFocusReturnTracker();
  tracker.begin().commitSwitch(switchTo(10, 20));
  tracker.observeActivated(20, 9);
  assert.notEqual(tracker.current(), null, 'other windows do not count');
  tracker.observeActivated(30, 7);
  tracker.observeActivated(20, 7);
  assert.equal(tracker.current(), null);
  assert.equal(tracker.canRestore(restoreQuery(10, 20)), false);
});

test('a user change during an agent switch is judged after the switch settles', () => {
  const tracker = createFocusReturnTracker();
  const focus = tracker.begin();
  tracker.observeActivated(20, 7);
  tracker.observeActivated(30, 7);
  focus.commitSwitch(switchTo(10, 20));
  assert.equal(tracker.current(), null);

  const kept = createFocusReturnTracker();
  kept.begin().commitSwitch(switchTo(10, 20));
  const failed = kept.begin();
  kept.observeActivated(30, 7);
  failed.abort();
  assert.equal(kept.current(), null, 'an aborted switch does not hide user activity');
});
