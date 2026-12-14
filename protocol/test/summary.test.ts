import test from 'node:test';
import assert from 'node:assert/strict';

import { summarizeBridgeResponse } from '../src/index.js';
import { assertSummary } from '../../tests/_helpers/protocolSummary.ts';
import {
  makeFailure as fail,
  makeMeta,
  makeSuccess as ok,
} from '../../tests/_helpers/protocolFactories.ts';
import type { BridgeMethod, BridgeResponse } from '../src/types.js';

// --- summarizeBridgeResponse: error path ---

test('input summaries retain effects and distinguish observation from application verification', () => {
  for (const status of ['not_requested', 'completed', 'failed', 'unavailable', 'interrupted']) {
    const aftermath = {
      dispatch: 'completed',
      observation: { status },
      verification: 'not_requested',
    };
    const effects = { changed: true, dom: { added: 1, removed: 0 } };
    for (const [method, action] of [
      ['input.click', { clicked: true }],
      ['input.hover', { hovered: true }],
      ['input.focus', { focused: true }],
      ['input.type', { typed: 1, value: 'x' }],
      ['input.press_key', { pressed: true }],
      ['input.set_checked', { checked: true }],
      ['input.select_option', { selectedValues: ['x'] }],
      ['input.drag', { dragged: true }],
      ['input.touch', { touched: true }],
    ] as const) {
      const summary = summarizeBridgeResponse(
        ok({
          elementRef: 'el_1',
          ...action,
          effects,
          aftermath,
          execution: { actualMode: 'dom' },
        }),
        method
      );
      const evidence = summary.evidence as Record<string, unknown>;
      assert.deepEqual(evidence.aftermath, aftermath);
      assert.deepEqual(evidence.effects, effects);
      assert.equal(evidence.verified, undefined);
      assert.equal(summary.ok, true);
      assert.equal(
        summary.summary.includes('application outcome unverified'),
        ['failed', 'unavailable', 'interrupted'].includes(status)
      );
    }
  }
});

test('attribute summaries retain values without interpreting attribute names as result metadata', () => {
  for (const attributes of [
    { id: 'send-email', type: 'checkbox' },
    { id: 'fileTitle', type: 'text', value: '' },
    { title: 'A title', width: '100', height: '40', hidden: '' },
    {},
  ]) {
    const result = summarizeBridgeResponse(ok(attributes), 'dom.get_attributes');
    assert.deepEqual(result.evidence, attributes);
    assert.equal(result.summary, `Read ${Object.keys(attributes).length} attribute(s).`);
  }
});

test('native download and paste summaries preserve control handles and dispatch evidence', () => {
  const download = {
    downloadId: 'download_secret',
    state: 'in_progress',
    bytesReceived: 123,
    totalBytes: 456,
  };
  for (const method of [
    'download.start',
    'download.status',
    'download.pause',
    'download.resume',
    'download.cancel',
  ] as const) {
    assert.deepEqual(summarizeBridgeResponse(ok(download), method).evidence, download);
  }
  const released = { released: true, fileDeleted: false };
  assert.deepEqual(summarizeBridgeResponse(ok(released), 'download.release').evidence, released);
  const pasted = { dispatched: true, clipboardChanged: true, mimeType: 'image/png' };
  assert.deepEqual(summarizeBridgeResponse(ok(pasted), 'input.paste_image').evidence, pasted);
});

test('summarizes error responses with code and message', () => {
  const summary = summarizeBridgeResponse(fail('ACCESS_DENIED', 'Denied'));
  assert.equal(summary.ok, false);
  assert.match(summary.summary, /ACCESS_DENIED/);
  assert.match(summary.summary, /Denied/);
});

test('summarizes ELEMENT_STALE errors with recovery hint', () => {
  const summary = summarizeBridgeResponse(fail('ELEMENT_STALE', 'stale'));
  assert.match(summary.summary, /Re-query/);
});

test('preserves wire recovery metadata in error summaries', () => {
  const response = fail('TIMEOUT', 'Remote timeout', {
    details: { phase: 'extension' },
  });
  if (response.ok) assert.fail('Expected failure response');
  response.error.recovery = {
    retry: false,
    retryAfterMs: 4321,
    alternativeMethod: 'page.get_state',
    hint: 'Use the remote recovery contract.',
  };
  const summary = summarizeBridgeResponse(response);
  assert.match(summary.summary, /Use the remote recovery contract/);
  assert.deepEqual(summary.recovery, response.error.recovery);
  assert.deepEqual(summary.evidence, { phase: 'extension' });
});

test('summarizes RESULT_TRUNCATED errors with budget recovery hint', () => {
  const summary = summarizeBridgeResponse(fail('RESULT_TRUNCATED', 'trimmed'));
  assert.match(summary.summary, /RESULT_TRUNCATED/);
  assert.match(summary.summary, /raise the relevant budget|Narrow the query/);
});

test('includes protocol warning when present', () => {
  const resp = fail('TIMEOUT', 'slow');
  resp.meta = makeMeta({ protocol_warning: 'version mismatch' });
  const summary = summarizeBridgeResponse(resp);
  assert.match(summary.summary, /Protocol warning: version mismatch/);
});

// --- summarizeBridgeResponse: daemon/health result ---

test('summarizes daemon health check result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      daemon: 'ok',
      extensionConnected: true,
      access: { enabled: true, routeReady: true, routeTabId: 7 },
    })
  );
  assert.equal(summary.ok, true);
  assert.match(summary.summary, /Daemon: ok/);
  assert.match(summary.summary, /Extension: connected/);
  assert.match(summary.summary, /ready on tab 7/);
});

test('health names the responding connection without inferring one for older daemons', () => {
  const health = {
    daemon: 'ok',
    extensionConnected: true,
    connectedExtensions: [
      { extensionId: 'first', accessEnabled: true },
      { extensionId: 'second', accessEnabled: true },
    ],
    access: { enabled: true, routeReady: true, routeTabId: 7 },
  };
  const current = summarizeBridgeResponse(ok({ ...health, extensionId: 'second' }));
  assert.match(current.summary, /extensionId=second.*ready on tab 7/);
  const legacy = summarizeBridgeResponse(ok(health));
  assert.doesNotMatch(legacy.summary, /extensionId=/);
  assert.match(legacy.summary, /tabId alone/);
});

test('summarizes daemon health check with access disabled', () => {
  const summary = summarizeBridgeResponse(
    ok({
      daemon: 'ok',
      extensionConnected: true,
      access: { enabled: false },
    })
  );
  assert.match(summary.summary, /Access: disabled/);
});

test('summarizes daemon health check with access enabled but not ready', () => {
  const summary = summarizeBridgeResponse(
    ok({
      daemon: 'ok',
      extensionConnected: false,
      access: { enabled: true, routeReady: false, reason: 'waiting' },
    })
  );
  assert.match(summary.summary, /Extension: disconnected/);
  assert.match(summary.summary, /enabled/);
});

// --- summarizeBridgeResponse: setup status ---

test('summarizes setup status with mcpClients and skillTargets', () => {
  const summary = summarizeBridgeResponse(
    ok({
      mcpClients: [{ configured: true }, { configured: false }],
      skillTargets: [{ installed: true }],
    })
  );
  assert.match(summary.summary, /Setup:/);
  assert.match(summary.summary, /MCP configured for 1\/2/);
  assert.match(summary.summary, /skill installed for 1\/1/);
});

// --- summarizeBridgeResponse: page state ---

test('summarizes page state with url, title, and origin', () => {
  const summary = summarizeBridgeResponse(
    ok({
      url: 'https://example.com/page',
      title: 'Example Page',
      origin: 'https://example.com',
      hints: { hasDialog: true, hasPassword: false },
    })
  );
  assert.match(summary.summary, /Page: Example Page/);
  assert.match(summary.summary, /hasDialog/);
  assert.ok(!summary.summary.includes('hasPassword'));
});

test('summarizes dialog actions as non-atomic command dispatches', () => {
  const summary = summarizeBridgeResponse(
    ok({
      commandDispatched: true,
      action: 'dismiss',
      dialogId: 'observation-1',
      atomicDialogBinding: false,
    }),
    'page.handle_dialog'
  );
  assert.match(summary.summary, /command dispatched/);
  assert.match(summary.summary, /did not atomically bind/);
  assert.doesNotMatch(summary.summary, /handled|completed/);
});

test('summarizes DOM baseline creation and description', () => {
  const result = {
    baselineId: `baseline_${'a'.repeat(32)}`,
    createdAt: '2026-07-23T00:00:00.000Z',
    expiresAt: '2026-07-23T00:05:00.000Z',
    scope: {},
    options: {},
    snapshot: { nodeCount: 12, byteLength: 345, digest: 'digest' },
  };
  const created = summarizeBridgeResponse(ok(result), 'dom.baseline.create');
  const described = summarizeBridgeResponse(ok(result), 'dom.baseline.describe');
  assert.match(created.summary, /DOM baseline .* created: 12 node\(s\), 345 bytes/);
  assert.match(described.summary, /DOM baseline .* described: 12 node\(s\), 345 bytes/);
  assert.deepEqual(created.evidence, result);
});

test('summarizes equal, changed, and released DOM baselines', () => {
  const baselineId = `baseline_${'b'.repeat(32)}`;
  const equal = summarizeBridgeResponse(
    ok({ baselineId, equal: true, counts: {}, omittedChanges: 0 }),
    'dom.baseline.compare'
  );
  const changed = summarizeBridgeResponse(
    ok({
      baselineId,
      equal: false,
      counts: { added: 2, removed: 1, changed: 3, moved: 4 },
      truncated: true,
      omittedChanges: 5,
    }),
    'dom.baseline.compare'
  );
  const released = summarizeBridgeResponse(
    ok({ baselineId, released: true }),
    'dom.baseline.release'
  );
  assert.match(equal.summary, /matches the current DOM/);
  assert.match(changed.summary, /2 added, 1 removed, 3 changed, 4 moved; 5 omitted/);
  assert.match(released.summary, /released/);
});

// --- summarizeBridgeResponse: text result ---

test('summarizes page text result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      text: 'Hello world content here',
      truncated: true,
      length: 5000,
    })
  );
  assert.match(summary.summary, /Page text: 24\/5000 chars/);
  assert.match(summary.summary, /truncated/);
});

test('text summaries distinguish returned UTF-16 characters from source length', () => {
  for (const method of ['page.get_text', 'dom.get_text']) {
    const summary = summarizeBridgeResponse(
      ok({ value: '😀abc', length: 3015, truncated: true }),
      method
    );
    assert.match(summary.summary, /text: 5\/3015 chars \(truncated\)\./);
  }
});

test('summarizes semantic content with source and format metadata', () => {
  const summary = summarizeBridgeResponse(
    ok({
      content: '# Guide',
      format: 'markdown',
      source: 'readability',
      truncated: false,
      length: 7,
    }),
    'page.extract_content'
  );
  assert.match(summary.summary, /Extracted readability markdown: 7 chars/);
  assert.deepEqual(summary.evidence, {
    content: '# Guide',
    format: 'markdown',
    source: 'readability',
    length: 7,
    truncated: false,
    settlement: undefined,
  });
});

test('summarizes element text result with dom.get_text method', () => {
  const summary = summarizeBridgeResponse(
    ok({
      value: 'element text',
      truncated: false,
      length: 12,
    }),
    'dom.get_text'
  );
  assert.match(summary.summary, /Element text:/);
});

// --- summarizeBridgeResponse: tabs list ---

test('page state summaries retain scroll targets and ambiguity candidates', () => {
  for (const scroll of [
    { x: 0, y: 0, container: { elementRef: 'el_main', y: 200, maxY: 2400 } },
    {
      x: 0,
      y: 0,
      ambiguous: true,
      candidates: [
        { elementRef: 'el_left', y: 0 },
        { elementRef: 'el_right', y: 0 },
      ],
    },
  ]) {
    const viewport = { width: 1200, height: 800 };
    const summary = summarizeBridgeResponse(
      ok({
        url: 'https://example.com',
        origin: 'https://example.com',
        title: 'Example',
        scroll,
        viewport,
      }),
      'page.get_state'
    );
    const evidence = summary.evidence as { scroll: unknown; viewport: unknown };
    assert.deepEqual(evidence.scroll, scroll);
    assert.deepEqual(evidence.viewport, viewport);
  }
});

test('summarizes tabs list', () => {
  const summary = summarizeBridgeResponse(
    ok({
      tabs: [
        { tabId: 1, active: true, origin: 'https://a.com', title: 'A' },
        { tabId: 2, active: false, origin: 'https://b.com', title: 'B' },
      ],
    })
  );
  assert.match(summary.summary, /Bridge listed 2 tab/);
});

// --- summarizeBridgeResponse: accessibility tree ---

test('summarizes accessibility tree with interactive nodes', () => {
  const summary = summarizeBridgeResponse(
    ok({
      nodes: [
        { role: 'button', name: 'Submit', interactive: true },
        { role: 'generic', name: '', interactive: false },
        { role: 'link', name: 'Home', interactive: true },
      ],
      total: 3,
      count: 3,
    })
  );
  assert.match(summary.summary, /Accessibility tree: 3 nodes/);
  assert.match(summary.summary, /2 interactive/);
});

test('summarizes DOM-source accessibility trees as actionable outlines, not DOM queries', () => {
  const summary = summarizeBridgeResponse(
    ok({
      source: 'dom',
      format: 'tree',
      count: 2,
      scanned: 9,
      truncated: true,
      nodes: [
        { ref: 'el_1', role: 'link', name: '', depth: 0, states: [] },
        { ref: 'el_2', role: 'heading', name: 'Pricing', depth: 1, states: ['level=2'] },
      ],
    }),
    'dom.get_accessibility_tree'
  );
  assert.equal(
    summary.summary,
    'Accessibility tree (DOM): 2 node(s), truncated; refs work as input targets.'
  );
  assert.deepEqual(summary.evidence, [
    { ref: 'el_1', role: 'link' },
    { ref: 'el_2', role: 'heading', name: 'Pricing', states: ['level=2'] },
  ]);
});

test('scoped DOM summaries retain scope, search, and extraction versus delivery completeness', () => {
  const scope = {
    requested: 'auto',
    resolved: 'document',
    boundary: 'document',
    frameId: 7,
    scanned: 10,
    fallbackReason: 'main_ambiguous',
  };
  const nodes = Array.from({ length: 25 }, (_, index) => ({
    ref: `el_${index}`,
    role: 'button',
    name: `Save ${index}`,
    depth: 1,
    states: [],
    matched: index % 2 === 0,
  }));
  const result = {
    source: 'dom',
    format: 'tree',
    nodes,
    count: 25,
    scanned: 30,
    truncated: false,
    scope,
    completeness: { complete: true, reasons: [] },
    search: { query: 'Save', context: 1, matchCount: 13, returnedMatches: 13 },
  };
  const tree = summarizeBridgeResponse(ok(result), 'dom.get_accessibility_tree');
  assert.deepEqual(tree.evidenceMeta?.scope, scope);
  assert.equal(tree.evidenceMeta?.returnedCount, 20);
  assert.deepEqual(tree.evidenceMeta?.completeness, {
    complete: false,
    reasons: ['deliveryLimit'],
  });
  assert.deepEqual(tree.evidenceMeta?.search, {
    query: 'Save',
    context: 1,
    matchCount: 13,
    returnedMatches: 10,
  });
  assert.deepEqual((tree.evidence as Array<Record<string, unknown>>)[0], {
    ref: 'el_0',
    role: 'button',
    name: 'Save 0',
    depth: 1,
    matched: true,
  });
  const outline = summarizeBridgeResponse(
    ok({
      ...result,
      format: 'outline',
      nodes: undefined,
      count: 1,
      outline: '- button "Save" [el_1] [match]',
      completeness: { complete: false, reasons: ['scanLimit'] },
      truncated: true,
      search: { query: 'Save', context: 0, matchCount: 1, returnedMatches: 1 },
    }),
    'dom.get_accessibility_tree'
  );
  assert.equal(outline.evidence, '- button "Save" [el_1] [match]');
  assert.deepEqual(outline.evidenceMeta?.completeness, { complete: false, reasons: ['scanLimit'] });
  assert.equal(outline.evidenceMeta?.returnedCount, 1);
  const snapshot = summarizeBridgeResponse(
    ok({ ...result, snapshotId: 'ol_s', deltaUnavailable: 'scope_changed' }),
    'dom.get_accessibility_tree'
  );
  assert.equal(snapshot.evidenceMeta?.snapshotId, 'ol_s');
  assert.equal(snapshot.evidenceMeta?.deltaUnavailable, 'scope_changed');
});

test('DOM outline snapshots and deltas survive summaries', () => {
  const full = summarizeBridgeResponse(
    ok({
      source: 'dom',
      format: 'outline',
      outline: '- button "Save" [el_1]',
      count: 1,
      scanned: 3,
      truncated: false,
      snapshotId: 'ol_a',
    }),
    'dom.get_accessibility_tree'
  );
  assert.equal(full.evidence, '- button "Save" [el_1]');
  assert.deepEqual(full.evidenceMeta, { snapshotId: 'ol_a' });
  const delta = {
    added: ['- button "Add" [el_2]'],
    changed: [],
    removed: ['el_1'],
    removedFrames: [7],
  };
  const compared = summarizeBridgeResponse(
    ok({
      source: 'dom',
      format: 'outline',
      count: 4,
      scanned: 9,
      truncated: false,
      snapshotId: 'ol_b',
      delta,
    }),
    'dom.get_accessibility_tree'
  );
  assert.equal(
    compared.summary,
    'Accessibility outline delta: 1 added, 0 changed, 1 removed of 4 node(s). Drop earlier lines of 1 frame(s) in removedFrames.'
  );
  assert.deepEqual(compared.evidence, delta);
  assert.equal(compared.evidenceMeta?.snapshotId, 'ol_b');
  const unchanged = summarizeBridgeResponse(
    ok({
      source: 'dom',
      format: 'outline',
      count: 4,
      scanned: 0,
      truncated: false,
      snapshotId: 'ol_c',
      unchanged: true,
    }),
    'dom.get_accessibility_tree'
  );
  assert.equal(
    unchanged.summary,
    'Accessibility outline unchanged: 4 node(s); refs from the base still apply.'
  );
  assert.deepEqual(unchanged.evidence, { unchanged: true });
  assert.deepEqual(unchanged.evidenceMeta, {
    source: 'dom',
    format: 'outline',
    count: 4,
    scanned: 0,
    truncated: false,
    snapshotId: 'ol_c',
  });
});

// --- summarizeBridgeResponse: DOM query results ---

test('summarizes DOM query result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      nodes: [
        {
          elementRef: 'el_1',
          tag: 'div',
          attrs: { id: 'main', class: 'container big wide extra' },
          textExcerpt: 'content',
          children: [1, 2],
        },
        {
          elementRef: 'el_2',
          tag: 'button',
          attrs: {
            role: 'button',
            'aria-label': 'Click me',
            'data-testid': 'btn',
          },
          textExcerpt: '',
        },
      ],
    })
  );
  assert.match(summary.summary, /DOM query returned 2 element/);
});

test('summarizes DOM find_by_text result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      nodes: [{ elementRef: 'el_1', tag: 'span', attrs: {}, textExcerpt: 'found' }],
      count: 1,
      scanned: 8,
      truncated: true,
      truncationReason: 'maxResults',
    }),
    'dom.find_by_text'
  );
  assert.match(summary.summary, /Found 1 matching element/);
  assert.match(summary.summary, /additional matches/);
  assert.deepEqual(summary.evidence, {
    found: true,
    count: 1,
    scanned: 8,
    truncated: true,
    truncationReason: 'maxResults',
    nodes: [{ ref: 'el_1', tag: 'span', text: 'found' }],
  });
});

test('summarizes exhaustive empty DOM find results as no match', () => {
  const summary = summarizeBridgeResponse(
    ok({ nodes: [], count: 0, scanned: 12, truncated: false, truncationReason: null }),
    'dom.find_by_role'
  );
  assert.equal(summary.ok, true);
  assert.match(summary.summary, /No matching elements found/);
  assert.deepEqual(summary.evidence, {
    found: false,
    count: 0,
    scanned: 12,
    truncated: false,
    truncationReason: null,
    nodes: [],
  });
});

// --- summarizeBridgeResponse: patches ---

test('summarizes patch rollback result', () => {
  const summary = summarizeBridgeResponse(ok({ rolledBack: true }));
  assert.match(summary.summary, /Patch rolled back/);
});

test('summarizes patch applied result', () => {
  const summary = summarizeBridgeResponse(ok({ patchId: 'p_123' }));
  assert.match(summary.summary, /Patch p_123 applied/);
});

test('summarizes patch list as array response', () => {
  const resp = ok([{ patchId: 'p_1', kind: 'style' }]);
  const summary = summarizeBridgeResponse(resp);
  assert.match(summary.summary, /1 active patch/);
});

test('summarizes empty patch list array for patch.list method', () => {
  const resp = ok([]);
  const summary = summarizeBridgeResponse(resp, 'patch.list');
  assert.match(summary.summary, /0 active patch/);
});

test('patch list summaries disclose IDs omitted by the CLI preview', () => {
  const patches = Array.from({ length: 12 }, (_, index) => ({
    patchId: `patch_${index}`,
    kind: 'style',
    elementRef: `el_${index}`,
  }));
  for (const result of [patches, { patches }]) {
    const summary = summarizeBridgeResponse(ok(result), 'patch.list');
    assert.equal(summary.summary, '12 active patch(es); showing first 10.');
    assert.deepEqual(summary.evidence, patches.slice(0, 10));
  }
});

test('summarizes patches field in result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      patches: [{ patchId: 'p_1' }, { patchId: 'p_2' }],
    })
  );
  assert.match(summary.summary, /2 active patch/);
});

// --- summarizeBridgeResponse: wait_for result ---

test('summarizes successful wait_for result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      found: true,
      elementRef: 'el_1',
      duration: 250,
    })
  );
  assert.equal(summary.ok, true);
  assert.match(summary.summary, /Element found after 250ms/);
});

test('summarizes timed out wait_for result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      found: false,
      duration: 5000,
    })
  );
  assert.equal(summary.ok, false);
  assert.match(summary.summary, /Element not found/);
});

// --- summarizeBridgeResponse: evaluate result ---

test('summarizes evaluate result with string value', () => {
  const summary = summarizeBridgeResponse(
    ok({
      value: 'hello world',
      type: 'string',
    })
  );
  assert.match(summary.summary, /Evaluated to string: hello world/);
});

test('summarizes evaluate result with undefined type', () => {
  const summary = summarizeBridgeResponse(
    ok({
      value: null,
      type: 'undefined',
    })
  );
  assert.match(summary.summary, /Evaluated to undefined/);
});

test('summarizes evaluate result with null value', () => {
  const summary = summarizeBridgeResponse(
    ok({
      value: null,
      type: 'object',
    })
  );
  assert.match(summary.summary, /Evaluated to null/);
});

test('summarizes evaluate result with empty object', () => {
  const summary = summarizeBridgeResponse(
    ok({
      value: {},
      type: 'object',
    })
  );
  assert.match(summary.summary, /non-serializable/);
});

test('summarizes evaluate result with long string (truncates)', () => {
  const long = 'x'.repeat(300);
  const summary = summarizeBridgeResponse(
    ok({
      value: long,
      type: 'string',
    })
  );
  assert.ok(summary.summary.length < 300);
});

// --- summarizeBridgeResponse: log entries ---

test('summarizes log.tail entries', () => {
  const summary = summarizeBridgeResponse(
    ok({
      entries: [
        {
          at: '2024-01-01T00:00:00Z',
          method: 'dom.query',
          ok: true,
          source: 'mcp',
        },
        { at: '2024-01-01T00:00:01Z', method: 'page.evaluate', ok: false },
      ],
    })
  );
  assert.match(summary.summary, /Log: 2 entries/);
});

// --- summarizeBridgeResponse: network entries ---

test('summarizes network entries', () => {
  const summary = summarizeBridgeResponse(
    ok({
      entries: [
        {
          type: 'fetch',
          method: 'GET',
          url: 'https://example.com/api',
          status: 200,
          duration: 100,
        },
      ],
      count: 1,
      total: 5,
    })
  );
  assert.match(summary.summary, /Network: 1 request/);
});

test('summarizes empty network entries with method hint', () => {
  const summary = summarizeBridgeResponse(
    ok({
      entries: [],
      count: 0,
      total: 0,
    }),
    'page.get_network'
  );
  assert.match(summary.summary, /Network: 0 request/);
});

test('summarizes HAR exports with delivery and counts but without document evidence', () => {
  const har = {
    log: {
      version: '1.2',
      creator: { name: 'Browser Bridge', version: '1.9.0' },
      entries: [{ secret: 'must not enter summary evidence' }],
    },
  };
  const summary = summarizeBridgeResponse(
    ok({
      format: 'har',
      harVersion: '1.2',
      mimeType: 'application/json',
      byteLength: 100,
      entryCount: 1,
      totalEntries: 4,
      dropped: 1,
      abandoned: 1,
      inflight: 1,
      startedAt: 1,
      captureState: 'armed',
      truncated: true,
      truncation: {
        reason: 'limit',
        limit: 1,
        omitted: 3,
        omittedByLimit: 3,
        omittedBySize: 0,
      },
      delivery: 'inline',
      har,
    }),
    'network.export_har'
  );
  assert.match(summary.summary, /delivered inline: 1\/4 entries/);
  assert.deepEqual(summary.evidence, {
    delivery: 'inline',
    entryCount: 1,
    totalEntries: 4,
    dropped: 1,
    abandoned: 1,
    inflight: 1,
  });
  assert.doesNotMatch(JSON.stringify(summary), /must not enter summary evidence/);
});

// --- summarizeBridgeResponse: console entries ---

test('summarizes console entries', () => {
  const summary = summarizeBridgeResponse(
    ok({
      entries: [{ level: 'error', args: ['something broke'], ts: Date.now() - 30_000 }],
      count: 1,
      total: 10,
    })
  );
  assert.match(summary.summary, /Console: 1 entries/);
});

// --- summarizeBridgeResponse: HTML fragment ---

test('summarizes HTML fragment result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      html: '<div>hello</div>',
      truncated: false,
    })
  );
  assert.match(summary.summary, /HTML fragment: 16 chars/);
});

// --- summarizeBridgeResponse: action summaries ---

test('summarizes click action', () => {
  const summary = summarizeBridgeResponse(ok({ clicked: true, elementRef: 'el_1' }));
  assert.match(summary.summary, /Clicked el_1/);
});

test('summarizes input execution and resolution metadata', () => {
  const resolution = {
    strategy: 'selector-ranked',
    candidateCount: 2,
    evaluatedCount: 2,
    scrolled: true,
    hitTest: 'target',
    recovered: false,
  };
  const execution = {
    requestedMode: 'cdp',
    actualMode: 'cdp',
    fallbackReason: null,
    debuggerUsed: true,
    targetCoordinates: { x: 10, y: 20 },
  };
  const summary = summarizeBridgeResponse(
    ok({ clicked: true, elementRef: 'el_1', resolution, execution }),
    'input.click'
  );
  assert.equal(summary.summary, 'Clicked el_1 via cdp.');
  // Only notable metadata survives: ranking + scroll, and the CDP execution mode.
  assert.deepEqual(summary.evidence, {
    elementRef: 'el_1',
    resolution: { strategy: 'selector-ranked', scrolled: true, candidateCount: 2 },
    execution: { actualMode: 'cdp' },
  });
});

test('routine input successes drop metadata and digest observed effects', () => {
  const summary = summarizeBridgeResponse(
    ok({
      clicked: true,
      elementRef: 'el_ab12_3',
      resolution: {
        strategy: 'locator-first',
        candidateCount: 1,
        evaluatedCount: 1,
        scrolled: false,
        hitTest: 'target',
        recovered: false,
      },
      execution: { requestedMode: 'dom', actualMode: 'dom', fallbackReason: null },
      effects: {
        url: 'https://shop.test/checkout/done',
        messages: [{ role: 'alert', text: 'Order placed' }],
        dom: { added: 3, removed: 1 },
        changed: true,
        settledMs: 210,
      },
    }),
    'input.click'
  );
  assert.equal(
    summary.summary,
    'Clicked el_ab12_3 via dom. Effects: URL → https://shop.test/checkout/done; alert: "Order placed"; DOM +3/-1.'
  );
  assert.deepEqual(Object.keys(summary.evidence as object), ['elementRef', 'effects']);

  const idle = summarizeBridgeResponse(
    ok({ clicked: true, elementRef: 'el_ab12_4', effects: { changed: false, settledMs: 60 } }),
    'input.click'
  );
  assert.match(idle.summary, /No visible effect\.$/);
});

test('target-state evidence does not imply a successful input had no visible effect', () => {
  for (const target of [{ value: 'updated' }, { value: '' }, { checked: false }]) {
    const effects = { target, changed: false, settledMs: 60 };
    const result = { clicked: true, elementRef: 'el_1', effects };
    const summary = summarizeBridgeResponse(ok(result), 'input.click');
    assert.match(summary.summary, /No additional page effect\.$/);
    assert.deepEqual((summary.evidence as { effects: unknown }).effects, effects);
    const sequence = summarizeBridgeResponse(
      ok({
        performed: true,
        completed: 1,
        total: 1,
        elapsedMs: 60,
        lastResult: { result },
      }),
      'input.perform'
    );
    assert.match(sequence.summary, /No additional page effect\.$/);
  }
});

test('summarizes hover action', () => {
  const summary = summarizeBridgeResponse(ok({ hovered: true, elementRef: 'el_1' }));
  assert.match(summary.summary, /Hover active on el_1/);
});

test('summarizes drag action', () => {
  const summary = summarizeBridgeResponse(
    ok({ dragged: true, sourceRef: 'el_1', destinationRef: 'el_2' })
  );
  assert.match(summary.summary, /Drag completed: el_1 → el_2/);
});

test('summarizes key press action', () => {
  const summary = summarizeBridgeResponse(ok({ pressed: true, key: 'Enter' }));
  assert.match(summary.summary, /Key pressed.*Enter/);
});

test('summarizes scroll action', () => {
  const summary = summarizeBridgeResponse(ok({ scrolled: true, x: 0, y: 500 }));
  assert.match(summary.summary, /Scrolled to.*0.*500/);
});

test('summarizes resize action', () => {
  const summary = summarizeBridgeResponse(ok({ resized: true, width: 1280, height: 720 }));
  assert.match(summary.summary, /Viewport resized to 1280×720/);
});

test('summarizes tab closed action', () => {
  const summary = summarizeBridgeResponse(ok({ closed: true, tabId: 7 }));
  assert.match(summary.summary, /Tab 7 closed/);
});

test('summarizes typed action', () => {
  const summary = summarizeBridgeResponse(ok({ typed: true, elementRef: 'el_input' }));
  assert.match(summary.summary, /Typed into el_input/);
});

test('summarizes focused action', () => {
  const summary = summarizeBridgeResponse(ok({ focused: true, elementRef: 'el_input' }));
  assert.match(summary.summary, /Focused el_input/);
});

// --- summarizeBridgeResponse: tab creation ---

test('summarizes tab creation result', () => {
  const summary = summarizeBridgeResponse(ok({ tabId: 9, url: 'https://new.com' }));
  assert.match(summary.summary, /Tab 9 created.*new\.com/);
});

test('summarizes navigation.navigate result with tabId and url', () => {
  const summary = summarizeBridgeResponse(
    ok({
      tabId: 9,
      url: 'https://example.com',
      title: 'Example',
      status: 'complete',
    }),
    'navigation.navigate'
  );
  assert.match(summary.summary, /Navigated to https:\/\/example\.com/);
});

// --- summarizeBridgeResponse: raw CDP performance counters ---

test('summarizes raw CDP performance counters without dropping measurement semantics', () => {
  const result = {
    metrics: {
      LayoutDuration: 0.0125,
      TaskDuration: 0.01875,
      Nodes: 42,
      JSHeapUsedSize: 1_048_576,
    },
    measurement: {
      source: 'cdp.Performance.getMetrics',
      kind: 'raw_cdp_counters',
      sampledAt: '2026-07-23T12:00:00.000Z',
      timeDomain: 'timeTicks',
      observation: 'browser_maintained_point_sample',
      webVitals: 'not_measured',
    },
  } as const;
  const summary = summarizeBridgeResponse(ok(result), 'performance.get_metrics');
  assert.match(summary.summary, /Raw CDP performance counters: 4 collected/);
  assert.match(summary.summary, /point sample; Web Vitals not measured/);
  assert.deepEqual(summary.evidence, result);
});

// --- summarizeBridgeResponse: storage entries ---

test('summarizes storage entries', () => {
  const summary = summarizeBridgeResponse(
    ok({
      count: 3,
      total: 4,
      type: 'local',
      entries: [
        { key: 'key1', present: true },
        { key: 'key2', present: false },
        { key: 'key3', present: true },
      ],
      truncated: true,
    })
  );
  assert.match(summary.summary, /Storage.*local.*3 entries/);
  assert.deepEqual(summary.evidence, {
    entries: [
      { key: 'key1', present: true },
      { key: 'key2', present: false },
      { key: 'key3', present: true },
    ],
    total: 4,
    truncated: true,
  });
});

test('sensitive summaries never include exact values', () => {
  const summary = summarizeBridgeResponse(
    ok({ source: 'local_storage', value: 'exact-secret-value', exact: true })
  );
  assert.match(summary.summary, /Sensitive storage value read exactly/);
  assert.deepEqual(summary.evidence, { source: 'local_storage', exact: true });
  assert.doesNotMatch(JSON.stringify(summary), /exact-secret-value/);
});

// --- summarizeBridgeResponse: element describe result ---

test('summarizes element describe result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      tag: 'button',
      elementRef: 'el_1',
      id: 'submit-btn',
      bbox: { width: 100, height: 40 },
      text: { value: 'Submit' },
    })
  );
  assert.match(summary.summary, /Element button#submit-btn/);
  assert.match(summary.summary, /100×40/);
});

test('summarizes hit-test node text from textExcerpt', () => {
  const summary = summarizeBridgeResponse(
    ok({
      elementRef: 'el_3',
      tag: 'a',
      role: null,
      name: null,
      textExcerpt: 'Services',
      attrs: {},
      bbox: { x: 189, y: 0, width: 80, height: 50 },
    })
  );
  assert.equal(summary.summary, 'Element a, Services, 80×50.');
  assert.equal((summary.evidence as { text?: string }).text, 'Services');
});

// --- summarizeBridgeResponse: computed styles ---

test('summarizes computed styles with elementRef', () => {
  const summary = summarizeBridgeResponse(
    ok({
      properties: { color: 'red', fontSize: '14px' },
      elementRef: 'el_1',
    })
  );
  assert.match(summary.summary, /Computed 2 style.*el_1/);
});

test('summarizes computed styles without elementRef via method hint', () => {
  const summary = summarizeBridgeResponse(
    ok({
      color: 'red',
      fontSize: '14px',
    }),
    'styles.get_computed'
  );
  assert.match(summary.summary, /Computed 2 style/);
});

// --- summarizeBridgeResponse: box model ---

test('summarizes box model result', () => {
  const summary = summarizeBridgeResponse(
    ok({
      content: { x: 10, y: 20, width: 100, height: 50 },
      border: { x: 8, y: 18, width: 104, height: 54 },
    })
  );
  assert.match(summary.summary, /Box model: 100×50/);
});

test('summarizes bare bounding rect as box model', () => {
  const summary = summarizeBridgeResponse(ok({ x: 10, y: 20, width: 200, height: 100 }));
  assert.match(summary.summary, /Box model: 200×100/);
});

// --- summarizeBridgeResponse: fallback ---

test('summarizes unknown result with field count', () => {
  const summary = summarizeBridgeResponse(ok({ foo: 1, bar: 2 }));
  assert.match(summary.summary, /2 top-level fields/);
});

test('summarizes non-object result gracefully', () => {
  const summary = summarizeBridgeResponse(ok('just a string'));
  assert.match(summary.summary, /0 top-level fields/);
});

test('summarizeBridgeResponse falls back to generic shape for unknown methods', () => {
  const summary = summarizeBridgeResponse(
    ok({ foo: 1, bar: 2 }),
    'browser.unknown' as unknown as BridgeMethod
  );

  assertSummary(summary, {
    summary: 'Bridge method succeeded with 2 top-level fields.',
    evidence: ['foo', 'bar'],
  });
});

test('tab routing note is omitted when the caller chose the tab explicitly', () => {
  const response = (tabRouting?: 'active' | 'explicit' | 'working') =>
    ok(
      { clicked: true },
      {
        meta: makeMeta({
          tab_id: 5,
          active_tab_id: 7,
          ...(tabRouting ? { tab_routing: tabRouting } : {}),
        }),
      }
    ) as BridgeResponse;
  const note = "Ran in working tab 5; the user's active tab is 7";
  assert.match(summarizeBridgeResponse(response(), 'input.click').summary, new RegExp(note));
  assert.doesNotMatch(
    summarizeBridgeResponse(response('explicit'), 'input.click').summary,
    new RegExp(note)
  );
});

test('dom.query summary says when the selector matched more elements', () => {
  const summary = (result: Record<string, unknown>) =>
    summarizeBridgeResponse(ok(result) as BridgeResponse, 'dom.query').summary;
  assert.match(
    summary({ nodes: [{ tag: 'a' }], matchCount: 14 }),
    /The selector matched 14 elements; only the first match's subtree is shown/
  );
  assert.doesNotMatch(summary({ nodes: [{ tag: 'a' }] }), /matched/);
});
