import test from 'node:test';
import assert from 'node:assert/strict';

import { createRequest } from '../../../protocol/src/index.js';
import { createRequestLifetimes } from '../src/background-request-lifetime.js';

test('nothing acts for a request once it has answered', () => {
  const lifetimes = createRequestLifetimes();
  const finish = lifetimes.begin(createRequest({ id: 'done', method: 'navigation.navigate' }));
  const assertActive = lifetimes.guard('done');
  assertActive();
  finish();
  assert.throws(assertActive, { code: 'TIMEOUT' });
});

test('a finished step stops its own work without ending the sequence', () => {
  const lifetimes = createRequestLifetimes();
  const finish = lifetimes.begin(
    createRequest({
      id: 'seq',
      method: 'input.perform',
      params: { steps: [{ method: 'page.wait_for_load_state' }] },
    })
  );
  const canceled: string[] = [];

  const endFirst = lifetimes.beginStep('seq#0:load');
  const first = lifetimes.guard('seq#0:load');
  lifetimes.track('seq#0:load', () => canceled.push('waiting'));
  lifetimes.track('seq#0:load', () => canceled.push('settled'))();
  first();
  endFirst();
  assert.throws(first, { code: 'TIMEOUT' });
  assert.deepEqual(canceled, ['waiting']);

  // A sequence can dispatch the same step ID again.
  const endAgain = lifetimes.beginStep('seq#0:load');
  lifetimes.guard('seq#0:load')();
  lifetimes.guard('seq#1')();
  lifetimes.guard('seq')();
  assert.equal(lifetimes.isActive('seq'), true);
  endAgain();
  finish();
});
