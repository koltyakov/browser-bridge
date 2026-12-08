import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { object } from '../_helpers/chromePipe.ts';
import { repoRoot } from '../_helpers/runCli.ts';
import { ChaosHarness } from '../live/chaos-harness.ts';
import { percentile } from './comparative-benchmark/metrics.ts';
import { pairedOrder } from './comparative-benchmark/runner.ts';

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '25' },
    loops: { type: 'string', default: '100' },
    chrome: { type: 'string', default: process.env.BBX_BENCH_CHROME },
  },
});
const chrome = values.chrome ?? '';
assert(path.isAbsolute(chrome), 'Set BBX_BENCH_CHROME to an absolute Chrome executable');
const runs = Number(values.runs),
  loops = Number(values.loops);
for (const n of [runs, loops]) assert(Number.isInteger(n) && n > 0 && n <= 1000);
const directory = path.join(repoRoot, 'dist', 'snapshot-benchmark');
await mkdir(directory, { recursive: true });
const output = await mkdtemp(path.join(directory, 'run-'));
const harness = new ChaosHarness({ portable: true, headless: true, outputDirectory: output });
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  // Only bounded numeric fixture parameters are inserted into HTML.
  const id = Number(url.searchParams.get('id'));
  const lag = Number(url.searchParams.get('lag'));
  res.setHeader('Cache-Control', 'no-store');
  if (!Number.isSafeInteger(id) || ![0, 60, 240].includes(lag))
    return void res.writeHead(400).end();
  if (url.pathname === '/data') {
    setTimeout(() => res.end(`Result ${id}`), lag);
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(
    `<h1>Shell ${id}</h1>` +
      (lag === 0
        ? `<h2 id="ready">Result ${id}</h2>`
        : `<script>addEventListener('load', async () => {
      const text = await (await fetch('/data?id=${id}&lag=${lag}')).text();
      const heading = document.createElement('h2'); heading.id='ready'; heading.textContent=text;
      document.body.append(heading);
    });</script>`)
  );
});
const firstSamples: Array<{
  run: number;
  lag: number;
  policy: string;
  shellOnly: boolean;
  waitMs: number;
  totalMs: number;
}> = [];
const scaleSamples: Array<{
  agents: number;
  agent: number;
  loop: number;
  ms: number;
  error?: string;
}> = [];
const scale = [];
const snapshot = { source: 'dom', format: 'tree', maxNodes: 10 };
const spread = (samples: number[]) => ({
  p50: percentile(samples, 0.5),
  p95: percentile(samples, 0.95),
  p99: percentile(samples, 0.99),
});
const policies = ['immediate', 'grace120', 'waitForResult'] as const;
const lags = [0, 60, 240];
try {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  await harness.start(chrome);
  const client = harness.control;
  assert(client);
  let id = 0;
  // Each arm gets a new document; the fixture delay is paired and order
  // shuffled. The first outline is the only read scored for completeness.
  for (let run = 0; run < runs; run++) {
    for (const lag of pairedOrder(lags, run)) {
      for (const policy of pairedOrder(policies, run + lag)) {
        const url = `${origin}/?id=${++id}&lag=${lag}`;
        const start = performance.now();
        await harness.call(client, 'navigation.navigate', { url, waitForLoad: true });
        const navEnd = performance.now();
        const waitForResult = async () => {
          const read = await harness.call(client, 'dom.wait_for', {
            selector: '#ready',
            text: `Result ${id}`,
            state: 'visible',
            timeoutMs: 2000,
          });
          assert.equal(read.found, true, 'Fixture result never appeared');
        };
        if (policy === 'grace120') await delay(120);
        if (policy === 'waitForResult') await waitForResult();
        const snapshotStart = performance.now();
        const result = await harness.call(client, 'dom.get_accessibility_tree', snapshot);
        const end = performance.now();
        assert(Array.isArray(result.nodes));
        const names = result.nodes.map((node) => object(node).name);
        assert(names.includes(`Shell ${id}`), 'Wrong document');
        const shellOnly = !names.includes(`Result ${id}`);
        firstSamples.push({
          run,
          lag,
          policy,
          shellOnly,
          waitMs: snapshotStart - navEnd,
          totalMs: end - start,
        });
        if (shellOnly) await waitForResult(); // outside timed interval: prove a late result existed
      }
    }
  }
  const first = lags.flatMap((lag) =>
    policies.map((policy) => {
      const rows = firstSamples.filter((s) => s.lag === lag && s.policy === policy);
      return {
        lag,
        policy,
        samples: rows.length,
        emptyShells: rows.filter((s) => s.shellOnly).length,
        waitMs: spread(rows.map((s) => s.waitMs)),
        navigationThroughSnapshotMs: spread(rows.map((s) => s.totalMs)),
      };
    })
  );
  for (const agents of [1, 4, 16, 32]) {
    const workers = [];
    for (let agent = 0; agent < agents; agent++) {
      const connection = await harness.connect();
      const url = `${origin}/?id=${++id}`;
      const name = `Result ${id}`;
      const session = `bench-${agents}-${agent}`;
      const created = await connection.request({
        method: 'tabs.create',
        params: { url, active: false },
        meta: { agent_session: session },
      });
      assert(created.ok, JSON.stringify(created.error));
      const tab = Number(object(created.result).tabId);
      assert(Number.isSafeInteger(tab) && tab > 0);
      const call = async (
        method: 'page.get_state' | 'dom.get_accessibility_tree' | 'dom.wait_for',
        params: Record<string, unknown> = {}
      ) => {
        const result = await connection.request(
          { method, params, tab_id: tab, meta: { agent_session: session } },
          10000
        );
        assert(result.ok, JSON.stringify(result.error));
        return object(result.result);
      };
      const read = async () => {
        assert.equal((await call('page.get_state')).url, url);
        const { nodes } = await call('dom.get_accessibility_tree', snapshot);
        assert(
          Array.isArray(nodes) && nodes.some((node) => object(node).name === name),
          'Wrong snapshot'
        );
      };
      assert.equal(
        (await call('dom.wait_for', { selector: '#ready', text: name, timeoutMs: 2000 })).found,
        true
      );
      await read();
      workers.push({ read, tab, connection });
    }
    const started = performance.now();
    await Promise.all(
      workers.map(async ({ read }, agent) => {
        for (let loop = 0; loop < loops; loop++) {
          const at = performance.now();
          let error: string | undefined;
          try {
            await read();
          } catch (err) {
            error = String(err);
          }
          scaleSamples.push({
            agents,
            agent,
            loop,
            ms: performance.now() - at,
            ...(error ? { error } : {}),
          });
        }
      })
    );
    const elapsedMs = performance.now() - started;
    const rows = scaleSamples.filter((row) => row.agents === agents);
    const successes = rows.filter((row) => !row.error);
    scale.push({
      agents,
      attempts: rows.length,
      errors: rows.length - successes.length,
      elapsedMs,
      successfulLoopsPerSecond: (successes.length * 1000) / elapsedMs,
      loopMs: spread(rows.map((row) => row.ms)),
    });
    for (const { tab, connection } of workers) {
      await harness.uiEvaluate(`chrome.tabs.remove(${tab})`);
      await connection.close();
      harness.clients.delete(connection);
    }
  }
  const report = {
    environment: harness.measurements.find((entry) => entry.kind === 'environment'),
    runs,
    loops,
    first,
    scale,
  };
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ output, ...report }, null, 2));
  assert(
    scale.every((row) => row.errors === 0),
    'Scale loop errors; see samples.json'
  );
} finally {
  try {
    await writeFile(
      path.join(output, 'samples.json'),
      JSON.stringify({ firstSamples, scaleSamples }) + '\n'
    );
  } finally {
    try {
      await harness.close();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}
