import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { object } from '../_helpers/chromePipe.ts';
import { isolatedBridgeEnv, nativeExecutable } from '../_helpers/runCli.ts';
import { ChaosHarness } from './chaos-harness.ts';

// Installed into the private fixture document before each measured task.
// All three quotes share one output: reading the last page cannot recover them.
function resetFixture(seed: number, status: string) {
  document.body.innerHTML = `<select id="region"><option>-</option><option>East</option><option>West</option><option>North</option></select>
    <section id="summary"><p id="quote"></p><p id="status" style="text-transform:uppercase"></p></section><button id="submit">Submit</button>
    <button id="revise">Revise</button><p id="receipt"></p>`;
  const region = document.querySelector<HTMLSelectElement>('#region')!;
  document.body.dataset.writes = '';
  region.onchange = () => {
    const { selectedIndex, value } = region;
    const quote = document.querySelector<HTMLElement>('#quote')!;
    const badge = document.querySelector('#status')!;
    badge.textContent = 'Loading…';
    setTimeout(() => {
      quote.textContent = `${seed * 10 + selectedIndex} USD`;
      quote.dataset.region = value;
      badge.textContent = '';
      if (selectedIndex === 3) badge.append(status, document.createElement('br'), '   review');
    }, 180);
  };
  for (const button of document.querySelectorAll('button')) {
    button.onclick = () => {
      document.body.dataset.writes += `${button.id};`;
      document.querySelector('#receipt')!.textContent = 'Recorded';
    };
  }
}

const regions = ['East', 'West', 'North'];
const select = (region: string) => ({ method: 'select', selector: '#region', labels: [region] });
const text = (selector: string) => ({ method: 'dom.get_text', selector });
const cases = {
  'Draft review': { method: 'click', selector: '#submit' },
  'Returned review': { method: 'click', selector: '#revise' },
};
const outcomes = [{ kind: 'dom', selector: '#receipt', text: 'Recorded' }];
const plan = {
  steps: [
    ...regions.flatMap((region) => [
      select(region),
      { method: 'capture', as: region, selector: '#quote', until: 'changed' },
    ]),
    {
      method: 'capture',
      as: 'status',
      selector: '#status',
      match: 'caseInsensitive',
      until: 'expected',
      timeoutMs: 1000,
    },
    { method: 'choose', from: 'status', cases },
  ],
  outcomes,
};

test(
  'compare three transient quotes and submit once according to the displayed state',
  { timeout: 240000 },
  async (t) => {
    const chrome = process.env.BBX_BENCH_CHROME;
    assert(
      chrome && path.isAbsolute(chrome),
      'Set BBX_BENCH_CHROME to an absolute Chrome for Testing executable.'
    );
    const harness = new ChaosHarness({ portable: true });
    const client = new Client({ name: 'perform-decisions', version: '1.0.0' });
    t.after(async () => {
      try {
        await client.close();
      } finally {
        await harness.close();
      }
    });
    await harness.start(chrome);
    const env = Object.fromEntries(
      Object.entries({
        ...isolatedBridgeEnv(process.env),
        HOME: harness.root,
        CFFIXED_USER_HOME: harness.root,
        BROWSER_BRIDGE_HOME: harness.home,
      }).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    );
    await client.connect(
      new StdioClientTransport({ command: nativeExecutable, args: ['mcp', 'serve'], env })
    );
    const health = await harness.call(harness.control!, 'health.ping');
    assert(Array.isArray(health.connectedExtensions) && health.connectedExtensions.length === 1);
    const extensionId = String(object(health.connectedExtensions[0]).extensionId);
    const target = { tabId: harness.tabId };
    async function setup(seed: number, status: string) {
      await harness.uiEvaluate(
        `chrome.scripting.executeScript({target:${JSON.stringify(target)},func:${resetFixture.toString()},args:${JSON.stringify([seed, status])}})`
      );
    }
    async function writes() {
      return harness.uiEvaluate(
        `(await chrome.scripting.executeScript({target:${JSON.stringify(target)},func:()=>document.body.dataset.writes}))[0].result`
      );
    }
    const samples: Record<
      string,
      { calls: number; requestBytes: number; responseBytes: number; ms: number }[]
    > = { split: [], sequence: [] };
    for (let seed = 0; seed < 32; seed++) {
      const status = seed % 2 === 0 ? 'Draft' : 'Returned';
      for (const mode of seed % 2 === 0 ? ['split', 'sequence'] : ['sequence', 'split']) {
        await setup(seed, status);
        let calls = 0,
          requestBytes = 0,
          responseBytes = 0;
        async function call(method: string, params: Record<string, unknown>) {
          const request = {
            name: 'browser_call',
            arguments: { method, params, extensionId, ...target },
          };
          calls++;
          requestBytes += Buffer.byteLength(JSON.stringify(request));
          const reply = await client.callTool(request);
          responseBytes += Buffer.byteLength(JSON.stringify(reply));
          if (process.env.BBX_BENCH_TRANSCRIPT === '1' && seed > 0) {
            t.diagnostic(JSON.stringify({ seed, mode, request, reply }));
          }
          assert(!reply.isError, JSON.stringify(reply));
          return object(object(reply.structuredContent).evidence);
        }
        const start = performance.now();
        let observations: Record<string, unknown> = {};
        if (mode === 'sequence') {
          const result = await call('input.perform', plan);
          assert.equal(result.verified, true);
          observations = object(result.captures);
        } else {
          // Use the existing one-call select + read path, rather than a separate
          // tool call for every click, read, or outcome.
          for (const region of regions) {
            // Wait for the rendered region marker rather than guessing a delay or
            // using the fixture's secret quote value. One read gets quote and status.
            const result = await call('input.perform', {
              steps: [
                select(region),
                { method: 'dom.wait_for', selector: `#quote[data-region="${region}"]` },
                text('#summary'),
              ],
              returnLastResult: true,
            });
            const summary = object(object(result.lastResult).result);
            assert.equal(summary.truncated, false);
            const match = /^(\d+ USD)(?: (.+))?$/u.exec(
              String(summary.text).replace(/\s+/gu, ' ').trim()
            );
            assert(match, JSON.stringify(summary));
            observations[region] = match[1];
            if (match[2]) observations.status = match[2];
          }
          const state = observations.status;
          const branch = Object.entries(cases).find(([key]) => key.toUpperCase() === state);
          assert(branch, String(state));
          const result = await call('input.perform', { steps: [branch[1]], outcomes });
          assert.equal(result.verified, true);
        }
        const ms = performance.now() - start;
        assert.deepEqual(observations, {
          East: `${seed * 10 + 1} USD`,
          West: `${seed * 10 + 2} USD`,
          North: `${seed * 10 + 3} USD`,
          status: `${status.toUpperCase()} REVIEW`,
        });
        assert.equal(await writes(), status === 'Draft' ? 'submit;' : 'revise;');
        assert.equal(calls, mode === 'split' ? 4 : 1);
        if (seed > 0) samples[mode].push({ calls, requestBytes, responseBytes, ms });
      }
    }
    for (const [mode, rows] of Object.entries(samples)) {
      const median = (key: keyof (typeof rows)[number]) =>
        rows.map((row) => row[key]).sort((a, b) => a - b)[Math.floor(rows.length / 2)];
      t.diagnostic(
        `${mode}: ${rows.length} measured tasks; median ${median('calls')} calls, ${median('requestBytes')} request bytes, ${median('responseBytes')} response bytes, ${median('ms').toFixed(1)} ms`
      );
    }
    await setup(17, 'Unrecognized');
    const stopped = await client.callTool({
      name: 'browser_call',
      arguments: { method: 'input.perform', params: plan, extensionId, ...target },
    });
    assert(stopped.isError);
    const error = object(object(stopped.structuredContent).error);
    assert.equal(error.code, 'TIMEOUT');
    const progress = object(error.details);
    assert.equal(object(progress.captures).status, undefined);
    assert.equal(object(object(progress.failedStep).details).observed, 'UNRECOGNIZED REVIEW');
    assert.equal(await writes(), '');
  }
);
