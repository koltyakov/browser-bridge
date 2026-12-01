import test from 'node:test';
import assert from 'node:assert/strict';
import { getProtocolVersion } from '../../../protocol/src/index.js';
import type { BridgeResponse } from '../../../protocol/src/types.js';

import {
  cloneJsonValue,
  estimateResponseTokens,
  createCdpKeyPressEventPair,
  enforceTokenBudget,
  getErrorMessage,
  getErrorMessageWithCauses,
  getResponseDiagnostics,
  matchesConsoleLevel,
  normalizeRuntimeErrorMessage,
  safeOrigin,
  shouldLogAction,
  simplifyAXNode,
  summarizeActionResult,
  summarizeTabResult,
} from '../src/background-helpers.js';

type CloneFixture = {
  count: number;
  nested: { values: [number, { count: number }, null] };
};
type NodesResult = { nodes: Array<{ elementRef?: string; text?: string; tag?: string }> };
type ScreenshotResult = { rect: { width: number; height: number; scale: number }; image: string };
type BudgetedNodesResult = {
  nodes: unknown[];
  truncated?: boolean;
  count?: number;
  total?: number;
};
type BudgetedSectionResult = {
  section: { entries: unknown[]; count?: number; total?: number; truncated?: boolean };
  truncated?: boolean;
};
type OversizedResult = { value: string; extra: string };

function tab(fields: Record<string, unknown>): chrome.tabs.Tab {
  return fields as unknown as chrome.tabs.Tab;
}

function successResponse(id: string, result: unknown): BridgeResponse {
  return {
    id,
    ok: true,
    result,
    error: null,
    meta: { protocol_version: getProtocolVersion() },
  };
}

function failureResponse(id: string, code: string, message: string): BridgeResponse {
  return {
    id,
    ok: false,
    result: null,
    error: { code, message, details: null } as BridgeResponse extends infer Response
      ? Response extends { ok: false; error: infer Failure }
        ? Failure
        : never
      : never,
    meta: { protocol_version: getProtocolVersion() },
  };
}

test('scoped outline token budgets preserve complete metadata and whole refs or fail atomically', () => {
  for (const format of ['tree', 'outline']) {
    const response = successResponse('scoped-budget', {
      source: 'dom',
      format,
      count: 30,
      scanned: 30,
      truncated: false,
      ...(format === 'tree'
        ? {
            nodes: Array.from({ length: 30 }, (_, index) => ({
              ref: `el_${index}`,
              role: 'button',
              name: 'Save '.repeat(20),
            })),
          }
        : { outline: '- button "Save" [el_1] [match]\n'.repeat(30) }),
      scope: { requested: 'auto', resolved: 'main', boundary: 'document', scanned: 30 },
      completeness: { complete: true, reasons: [] },
    });
    assert.equal(enforceTokenBudget('dom.get_accessibility_tree', response, 10000), response);
    assert.equal(enforceTokenBudget('dom.get_accessibility_tree', response, undefined), response);
    const denied = enforceTokenBudget('dom.get_accessibility_tree', response, 20);
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.error.code, 'RESULT_TOO_LARGE');
      assert.equal(denied.result, null);
      assert.match(denied.error.message, /Narrow scope/);
    }
  }
});

test('an oversized filtered tab list cannot report partial matches as complete', () => {
  const response = successResponse('tab-budget', {
    filtered: true,
    tabs: [{ tabId: 1, url: `https://example.com/${'a'.repeat(500)}` }],
  });
  const small = enforceTokenBudget('tabs.list', response, 20);
  assert.equal(small.ok, false);
  assert.equal(small.error.code, 'RESULT_TOO_LARGE');
  assert.equal(enforceTokenBudget('tabs.list', response, 200).ok, true);
});

test('background helpers normalize runtime errors', () => {
  assert.equal(normalizeRuntimeErrorMessage('No tab with id: 7.'), 'TAB_MISMATCH');
  assert.equal(normalizeRuntimeErrorMessage('Error: No tab with id: 7.'), 'TAB_MISMATCH');
  assert.equal(normalizeRuntimeErrorMessage('Error: boom'), 'boom');
  assert.equal(normalizeRuntimeErrorMessage('boom'), 'boom');
});

test('background helpers build CDP keyDown/keyUp events for Escape', () => {
  assert.deepEqual(createCdpKeyPressEventPair({ key: 'Escape' }), [
    {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
      modifiers: 0,
    },
    {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
      modifiers: 0,
    },
  ]);
});

test('background helpers support CDP printable keys and modifiers', () => {
  assert.deepEqual(createCdpKeyPressEventPair({ key: 'a', code: 'KeyA', modifiers: ['Shift'] }), [
    {
      type: 'keyDown',
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      nativeVirtualKeyCode: 65,
      modifiers: 8,
      text: 'a',
      unmodifiedText: 'a',
    },
    {
      type: 'keyUp',
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      nativeVirtualKeyCode: 65,
      modifiers: 8,
    },
  ]);
});

test('background helpers reject invalid CDP key input', () => {
  assert.throws(() => createCdpKeyPressEventPair({ key: '' }), /key must be a non-empty string\./);
  assert.throws(
    () => createCdpKeyPressEventPair({ key: 'Escape', modifiers: ['Shift', 'Ctrl'] }),
    /modifiers must contain only Alt, Control, Meta, or Shift\./
  );
  assert.throws(
    () => createCdpKeyPressEventPair({ key: 'Escape', modifiers: 16 }),
    /modifiers must be an array of Alt, Control, Meta, Shift or a bitmask 0-15\./
  );
});

test('error details retain nested cleanup causes and bound cyclic or oversized trees', () => {
  const cause = new Error('Storage unavailable');
  const resource = new Error('Could not clear downloads for tab 41', { cause });
  const nested = new AggregateError(
    [new AggregateError([resource], 'Tab cleanup failed')],
    'Access is disabled, but some cleanup could not finish.'
  );
  assert.equal(
    getErrorMessageWithCauses(nested),
    'Access is disabled, but some cleanup could not finish. Could not clear downloads for tab 41: Storage unavailable'
  );
  assert.equal(getErrorMessageWithCauses('failure'), 'failure');
  assert.equal(
    getErrorMessageWithCauses(new AggregateError([], 'Empty aggregate')),
    'Empty aggregate'
  );
  const cycle = new Error('Cycle');
  cycle.cause = cycle;
  assert.equal(getErrorMessageWithCauses(cycle), 'Cycle');
  const large = new AggregateError(
    Array.from({ length: 100 }, () => new Error('x'.repeat(10_000))),
    'Cleanup'
  );
  assert(getErrorMessageWithCauses(large).length <= 1_000);
  let deep = new Error('Leaf');
  for (let i = 0; i < 30; i++) deep = new Error('Wrapper', { cause: deep });
  assert.doesNotThrow(() => getErrorMessageWithCauses(deep));
});

test('getErrorMessage returns string, Error message, and sentinel fallback', () => {
  assert.equal(getErrorMessage('explicit failure'), 'explicit failure');
  assert.equal(getErrorMessage(new Error('boom')), 'boom');
  assert.equal(getErrorMessage({ code: 'mystery' }), 'Unexpected extension error.');
});

test('background helpers summarize responses and tabs', () => {
  assert.deepEqual(
    summarizeTabResult(
      tab({
        id: 7,
        windowId: 3,
        url: 'https://example.com',
        title: 'Example',
        status: 'complete',
      }),
      'navigation.navigate'
    ),
    {
      method: 'navigation.navigate',
      tabId: 7,
      windowId: 3,
      url: 'https://example.com',
      title: 'Example',
      status: 'complete',
    }
  );

  assert.equal(
    summarizeActionResult(successResponse('req_1', { patchId: 'patch_1' })),
    'Patch patch_1 applied.'
  );
  assert.equal(
    summarizeActionResult(failureResponse('req_2', 'ACCESS_DENIED', 'Denied')),
    'Denied'
  );
});

test('background helpers normalize accessibility nodes', () => {
  assert.deepEqual(
    simplifyAXNode({
      nodeId: 5,
      role: { value: 'button' },
      name: { value: 'Save' },
      focused: { value: true },
      required: { value: false },
      checked: { value: 'mixed' },
      disabled: { value: false },
      focusable: { value: true },
      childIds: [1, 2],
    }),
    {
      nodeId: '5',
      role: 'button',
      name: 'Save',
      description: '',
      value: '',
      focused: true,
      required: false,
      checked: 'mixed',
      disabled: false,
      interactive: true,
      semanticInteractive: true,
      focusable: true,
      focusableAndEnabled: true,
      ignored: false,
      childIds: ['1', '2'],
    }
  );
});

test('cloneJsonValue preserves shape, severs aliasing, and passes through nullish values', () => {
  const original: CloneFixture = {
    count: 3,
    nested: {
      values: [1, { count: 2 }, null],
    },
  };

  const cloned = cloneJsonValue(original) as CloneFixture;
  assert.deepEqual(cloned, original);
  assert.notStrictEqual(cloned, original);
  assert.notStrictEqual(cloned.nested, original.nested);
  assert.notStrictEqual(cloned.nested.values, original.nested.values);

  cloned.count = 9;
  cloned.nested.values[1].count = 7;
  cloned.nested.values.push(4);

  assert.deepEqual(original, {
    count: 3,
    nested: {
      values: [1, { count: 2 }, null],
    },
  });
  assert.equal(cloneJsonValue(null), null);
  assert.equal(cloneJsonValue(undefined), undefined);
});

test('background helpers expose log and origin helpers', () => {
  assert.equal(shouldLogAction('dom.query'), true);
  assert.equal(shouldLogAction('health.ping'), true);
  assert.equal(matchesConsoleLevel('all', 'debug'), true);
  assert.equal(matchesConsoleLevel('warn', 'warn'), true);
  assert.equal(matchesConsoleLevel('warn', 'error'), true);
  assert.equal(matchesConsoleLevel('warn', 'exception'), true);
  assert.equal(matchesConsoleLevel('warn', 'rejection'), true);
  assert.equal(matchesConsoleLevel('warn', 'info'), false);
  assert.equal(matchesConsoleLevel('error', 'exception'), true);
  assert.equal(matchesConsoleLevel('error', 'rejection'), true);
  assert.equal(matchesConsoleLevel('exception', 'error'), false);
  assert.equal(matchesConsoleLevel('exception', 'exception'), true);
  assert.equal(matchesConsoleLevel('rejection', 'exception'), false);
  assert.equal(matchesConsoleLevel('bogus', 'error'), false);
  assert.equal(safeOrigin('https://example.com/path?q=1'), 'https://example.com');
  assert.equal(safeOrigin('not-a-url'), '');
});

test('estimateResponseTokens computes metrics for success responses', () => {
  const nodesResponse = successResponse('req_nodes', { nodes: [{ tag: 'div' }, { tag: 'span' }] });
  const estimate = estimateResponseTokens(nodesResponse);
  const expectedBytes = new TextEncoder().encode(JSON.stringify(nodesResponse.result)).length;
  assert.equal(estimate.responseBytes, expectedBytes);
  assert.equal(estimate.approxTokens, Math.ceil(expectedBytes / 4));
  assert.equal(estimate.textBytes, expectedBytes);
  assert.equal(estimate.textApproxTokens, Math.ceil(expectedBytes / 4));
  assert.equal(estimate.imageApproxTokens, 0);
  assert.equal(estimate.imageBytes, 0);
  assert.equal(estimate.hasScreenshot, false);
  assert.equal(estimate.nodeCount, 2);
});

test('estimateResponseTokens separates screenshot image bytes from text tokens', () => {
  const screenshotResult: ScreenshotResult = {
    rect: { width: 10, height: 10, scale: 2 },
    image: 'data:image/png;base64,AAAA',
  };
  const screenshotResponse = successResponse('req_screenshot', screenshotResult);
  const estimate = estimateResponseTokens(screenshotResponse);
  assert.equal(estimate.hasScreenshot, true);
  assert.equal(estimate.nodeCount, null);
  const expectedBytes = new TextEncoder().encode(JSON.stringify(screenshotResponse.result)).length;
  const expectedTextBytes = new TextEncoder().encode(
    JSON.stringify({ rect: screenshotResult.rect })
  ).length;
  const expectedImageTransportBytes = expectedBytes - expectedTextBytes;
  assert.equal(estimate.responseBytes, expectedBytes);
  assert.equal(estimate.approxTokens, Math.ceil(expectedBytes / 4));
  assert.equal(estimate.textBytes, expectedTextBytes);
  assert.equal(estimate.textApproxTokens, Math.ceil(expectedTextBytes / 4));
  assert.equal(estimate.imageApproxTokens, Math.ceil(expectedImageTransportBytes / 4));
  assert.equal(estimate.imageBytes, 3);
});

test('estimateResponseTokens records artifact screenshot bytes without model image tokens', () => {
  const response = successResponse('req_artifact_screenshot', {
    delivery: 'artifact',
    byteLength: 300_000,
    artifact: { artifactId: `art_${'a'.repeat(43)}`, kind: 'screenshot' },
  });
  const estimate = estimateResponseTokens(response);
  assert.equal(estimate.hasScreenshot, true);
  assert.equal(estimate.imageBytes, 300_000);
  assert.equal(estimate.imageApproxTokens, 0);
  assert.equal(estimate.textBytes, estimate.responseBytes);
});

test('estimateResponseTokens counts failure payloads', () => {
  const failResponse = failureResponse('req_fail', 'ACCESS_DENIED', 'Denied');
  const estimate = estimateResponseTokens(failResponse);
  const expectedBytes = new TextEncoder().encode(
    JSON.stringify({ error: failResponse.error })
  ).length;
  assert.equal(estimate.responseBytes, expectedBytes);
  assert.equal(estimate.approxTokens, Math.ceil(expectedBytes / 4));
  assert.equal(estimate.textBytes, expectedBytes);
  assert.equal(estimate.textApproxTokens, Math.ceil(expectedBytes / 4));
  assert.equal(estimate.imageApproxTokens, 0);
  assert.equal(estimate.imageBytes, 0);
  assert.equal(estimate.hasScreenshot, false);
  assert.equal(estimate.nodeCount, null);
});

test('estimateResponseTokens uses UTF-8 byte length for unicode payloads', () => {
  const response = successResponse('req_unicode', { value: 'こんにちは' });
  const estimate = estimateResponseTokens(response);
  const expectedBytes = new TextEncoder().encode(JSON.stringify(response.result)).length;
  assert.equal(estimate.responseBytes, expectedBytes);
  assert.ok(expectedBytes > JSON.stringify(response.result).length);
});

test('getResponseDiagnostics marks debugger-backed heavy responses', () => {
  const diagnostics = getResponseDiagnostics(
    'page.evaluate',
    successResponse('req_diagnostics', { value: 'x'.repeat(5000) })
  );
  assert.equal(diagnostics.debuggerBacked, true);
  assert.equal(diagnostics.costClass, 'heavy');
});

test('getResponseDiagnostics honors actual execution metadata over method defaults', () => {
  for (const [method, debuggerBacked] of [
    ['dom.get_accessibility_tree', false],
    ['input.click', true],
  ] as const) {
    const response = successResponse('req_actual_execution', { count: 1 });
    response.meta.debugger_backed = debuggerBacked;
    assert.equal(getResponseDiagnostics(method, response).debuggerBacked, debuggerBacked);
  }
});

test('enforceTokenBudget truncates oversized responses deterministically', () => {
  const result: NodesResult = {
    nodes: Array.from({ length: 12 }, (_, index) => ({
      elementRef: `el_${index}`,
      text: `Node ${index} ${'x'.repeat(120)}`,
    })),
  };
  const response = successResponse('req_budget_nodes', result);

  const originalBytes = new TextEncoder().encode(JSON.stringify(response.result)).length;
  const budgeted = enforceTokenBudget('dom.query', response, 120);
  const budgetedResult = budgeted.result as BudgetedNodesResult;
  const budgetedBytes = new TextEncoder().encode(JSON.stringify(budgeted.result)).length;

  assert.equal(budgeted.ok, true);
  assert.equal(budgeted.meta.budget_applied, true);
  assert.equal(budgeted.meta.budget_truncated, true);
  assert.match(String(budgeted.meta.continuation_hint), /larger token budget|tighter params/);
  assert.ok(Array.isArray(budgetedResult.nodes));
  assert.ok(budgetedResult.nodes.length < result.nodes.length);
  assert.equal(budgetedResult.count, result.nodes.length);
  assert.equal(budgetedResult.total, result.nodes.length);
  assert.equal(budgetedResult.truncated, true);
  assert.ok(budgetedBytes < originalBytes);
  assert.ok(budgetedBytes <= 480);
});

test('enforceTokenBudget shrinks nested arrays through recursive object traversal', () => {
  const result = {
    section: {
      entries: Array.from({ length: 40 }, (_, index) => ({
        elementRef: `el_${index}`,
        role: 'button',
        name: `Action ${index}`,
      })),
      summary: 'Primary actions',
    },
  };
  const response = successResponse('req_budget_nested', result);

  const originalLength = result.section.entries.length;
  const budgeted = enforceTokenBudget('dom.query', response, 90);
  const budgetedResult = budgeted.result as BudgetedSectionResult;

  assert.equal(budgeted.ok, true);
  assert.equal(budgeted.meta.budget_applied, true);
  assert.equal(budgeted.meta.budget_truncated, true);
  assert.ok(Array.isArray(budgetedResult.section.entries));
  assert.ok(budgetedResult.section.entries.length < originalLength);
  assert.equal(budgetedResult.section.count, originalLength);
  assert.equal(budgetedResult.section.total, originalLength);
  assert.equal(budgetedResult.section.truncated, true);
  assert.equal(budgetedResult.truncated, true);
  assert.equal(result.section.entries.length, originalLength);
});

test('enforceTokenBudget leaves already-shrunk results stable on a second pass', () => {
  const response = successResponse('req_budget_stable', {
    nodes: Array.from({ length: 12 }, (_, index) => ({
      elementRef: `el_${index}`,
      text: `Node ${index} ${'x'.repeat(120)}`,
    })),
  });

  const firstPass = enforceTokenBudget('dom.query', response, 120);
  const secondPass = enforceTokenBudget('dom.query', firstPass, 120);

  assert.deepEqual(secondPass.result, firstPass.result);
  assert.equal(secondPass.meta.budget_applied, false);
  assert.equal(secondPass.meta.budget_truncated, false);
  assert.equal(secondPass.meta.continuation_hint, null);
});

test('enforceTokenBudget preserves exact semantic baseline counts while bounding evidence', () => {
  const counts = { added: 20, removed: 10, changed: 15, moved: 5, unchanged: 3, total: 53 };
  const evidence = Array.from({ length: 20 }, (_, index) => ({
    tag: 'div',
    role: null,
    name: `Node ${index}`,
    text: 'x'.repeat(160),
    attributes: { 'data-testid': `item-${index}` },
    depth: 2,
  }));
  const response = successResponse('req_baseline_budget', {
    baselineId: `baseline_${'a'.repeat(43)}`,
    equal: false,
    comparedAt: new Date().toISOString(),
    counts,
    returnedCounts: { added: 20, removed: 10, changed: 15, moved: 5, total: 50 },
    added: evidence,
    removed: evidence.slice(0, 10),
    changed: evidence.slice(0, 15).map((node) => ({ fields: ['text'], before: node, after: node })),
    moved: evidence.slice(0, 5).map((node) => ({
      node,
      from: { ancestry: [], order: 0 },
      to: { ancestry: [], order: 1 },
    })),
    truncated: false,
    omittedChanges: 0,
    ambiguity: { count: 0, examples: [] },
    guidance: '',
  });

  const budgeted = enforceTokenBudget('dom.baseline.compare', response, 300);
  const result = budgeted.result as {
    counts: typeof counts;
    returnedCounts: { total: number };
    omittedChanges: number;
    truncated: boolean;
  };
  assert.deepEqual(result.counts, counts);
  assert.equal(result.truncated, true);
  assert.equal(result.omittedChanges, 50 - result.returnedCounts.total);
});

test('enforceTokenBudget preserves baseline lifecycle handles atomically', () => {
  const response = successResponse('req_baseline_handle', {
    baselineId: `baseline_${'c'.repeat(43)}`,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    scope: { selector: 'x'.repeat(2048) },
    options: { maxNodes: 100 },
    snapshot: { nodeCount: 1, byteLength: 200, digest: 'digest' },
  });
  assert.equal(enforceTokenBudget('dom.baseline.create', response, 1), response);
  assert.equal(enforceTokenBudget('dom.baseline.describe', response, 1), response);
});

test('perform budgets omit final evidence atomically without changing progress or outcomes', () => {
  const controls = {
    performed: true,
    completed: 3,
    total: 3,
    elapsedMs: 50,
    startedAtMs: [0, 20, 40],
    failures: [{ index: 1, method: 'dom.wait_for', code: 'TIMEOUT', message: 'Not found' }],
    verified: true,
    outcomes: [{ kind: 'url', status: 'matched', finalUrl: 'https://example.test/done' }],
  };
  const response = successResponse('perform-budget', {
    ...controls,
    lastResult: {
      index: 2,
      method: 'page.get_text',
      byteLength: 8000,
      truncated: false,
      result: { value: 'x'.repeat(8000), truncated: false },
    },
  });
  const bounded = enforceTokenBudget('input.perform', response, 500);
  const { lastResult, ...progress } = bounded.result as Record<string, unknown>;
  assert.deepEqual(progress, controls);
  assert.deepEqual(lastResult, {
    index: 2,
    method: 'page.get_text',
    byteLength: 8000,
    truncated: true,
    maxBytes: (lastResult as { maxBytes: number }).maxBytes,
  });
  assert.equal(bounded.meta.budget_truncated, true);
  assert.match(String(bounded.meta.continuation_hint ?? ''), /do not replay/);
  assert.doesNotMatch(String(bounded.meta.continuation_hint ?? ''), /Retry/);
  assert.equal(
    (response.result as { lastResult: { result: { value: string } } }).lastResult.result.value
      .length,
    8000,
    'budgeting must not mutate the original result'
  );
  const envelope = successResponse('perform-controls', controls);
  assert.equal(enforceTokenBudget('input.perform', envelope, 1), envelope);
});

test('enforceTokenBudget never generically truncates HAR structure or strings', () => {
  const response = successResponse('req_har_budget', {
    delivery: 'inline',
    har: {
      log: {
        version: '1.2',
        entries: [{ request: { url: `https://example.test/${'x'.repeat(1_000)}` } }],
      },
    },
  });

  assert.equal(enforceTokenBudget('network.export_har', response, 1), response);
});

test('enforceTokenBudget falls back to a compact continuation payload when fields remain oversized', () => {
  const result: OversizedResult = {
    value: 'x'.repeat(5000),
    extra: 'y'.repeat(5000),
  };
  const response = successResponse('req_budget_compact', result);

  const budgeted = enforceTokenBudget('page.evaluate', response, 1);
  const budgetedBytes = new TextEncoder().encode(JSON.stringify(budgeted.result)).length;

  assert.deepEqual(budgeted.result, {
    truncated: true,
    continuationHint: 'Retry page.evaluate with a larger token budget or tighter params.',
  });
  assert.equal(budgeted.meta.budget_applied, true);
  assert.equal(budgeted.meta.budget_truncated, true);
  assert.equal(
    budgeted.meta.continuation_hint,
    'Retry page.evaluate with a larger token budget or tighter params.'
  );
  assert.ok(budgetedBytes <= 128);
  assert.equal(result.extra.length, 5000);
  assert.equal(result.value.length, 5000);
});

test('enforceTokenBudget returns RESULT_TRUNCATED when even the compact fallback exceeds budget', () => {
  const method = `page.evaluate.${'x'.repeat(160)}`;
  const result: OversizedResult = {
    value: 'x'.repeat(5000),
    extra: 'y'.repeat(5000),
  };
  const response = successResponse('req_tiny_budget', result);

  const budgeted = enforceTokenBudget(method, response, 0.25);

  assert.equal(budgeted.ok, false);
  assert.equal(budgeted.result, null);
  assert.equal(budgeted.error.code, 'RESULT_TRUNCATED');
  assert.equal(budgeted.error.message, 'Result was truncated to fit the response budget.');
  assert.deepEqual(budgeted.error.details, {
    method,
    tokenBudget: 0.25,
  });
  assert.equal(budgeted.meta.protocol_version, getProtocolVersion());
  assert.equal(budgeted.meta.budget_applied, true);
  assert.equal(budgeted.meta.budget_truncated, true);
  assert.equal(
    budgeted.meta.continuation_hint,
    `Retry ${method} with a larger token budget or tighter params.`
  );
  assert.match(
    String(budgeted.error.recovery?.hint),
    /Narrow the query or raise the relevant budget/
  );
  assert.equal(result.extra.length, 5000);
  assert.equal(result.value.length, 5000);
});
