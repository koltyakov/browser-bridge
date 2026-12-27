import test from 'node:test';
import assert from 'node:assert/strict';

import { createRequest } from '../../../protocol/src/index.js';
import { mergePageText } from '../src/background-frame-text.js';
import { handleTabBoundRequest } from '../src/background-tab-bound.js';

type Page = { value: string; nextOffset?: number; truncated: boolean; incompleteFrames?: number[] };

/** One read as the content script answers it: a cut spends its last character
 * on an ellipsis. */
function readWindow(text: string, offset: number, budget: number): Record<string, unknown> {
  const rest = text.slice(offset);
  const truncated = rest.length > budget;
  return {
    value: truncated ? `${rest.slice(0, budget - 1)}…` : rest,
    length: text.length,
    truncated,
  };
}

/** Follow nextOffset to the end, like an agent reading a whole page. */
async function readAll(
  top: string,
  frames: Record<number, string>,
  budget: number,
  { childBudget = 100_000, failing = [] as number[] } = {}
): Promise<{ text: string; pages: Page[] }> {
  const pages: Page[] = [];
  let text = '';
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    assert.ok(pages.length < 2_000, 'paging never finished');
    const page = (await mergePageText({
      top: readWindow(top, offset, budget),
      children: Object.entries(frames).map(([frameId, value]) => ({
        frameId: Number(frameId),
        result: readWindow(value, 0, childBudget),
      })),
      offset,
      budget,
      incompleteFrames: [],
      readFrame: async (frameId, from, length) =>
        failing.includes(frameId) ? null : readWindow(frames[frameId], from, length + 1),
    })) as Page;
    pages.push(page);
    assert.ok(page.value.length <= budget, 'a page exceeded its budget');
    assert.equal(page.truncated, page.nextOffset !== undefined || Boolean(page.incompleteFrames));
    text += page.nextOffset !== undefined ? page.value.replace(/…$/u, '') : page.value;
    assert.ok(page.nextOffset === undefined || page.nextOffset > offset, 'paging did not advance');
    offset = page.nextOffset;
  }
  return { text, pages };
}

test('following nextOffset returns the top document and every frame exactly once', async () => {
  const top = 'Top document text. '.repeat(20).trim();
  const frames = { 7: 'Payment frame. '.repeat(30).trim(), 9: 'x', 12: '', 15: 'Tail frame.' };
  const full = `${top}\n[frame 7]\n${frames[7]}\n[frame 9]\nx\n[frame 15]\n${frames[15]}`;
  for (const budget of [2, 7, 50, 100, 400, 5_000]) {
    const { text, pages } = await readAll(top, frames, budget);
    assert.equal(text, full, `budget ${budget}`);
    assert.equal('nextOffset' in pages.at(-1)!, false);
  }
});

test('frame text past the first read is requested from the frame', async () => {
  const frames = { 7: Array.from({ length: 400 }, (_, index) => `word${index}`).join(' ') };
  const { text, pages } = await readAll('Shell', frames, 300, { childBudget: 100 });
  assert.equal(text, `Shell\n[frame 7]\n${frames[7]}`);
  assert.ok(pages.every((page) => !page.incompleteFrames));
});

test('a frame that stops answering is reported and does not trap the reader', async () => {
  const frames = { 7: 'a'.repeat(500), 9: 'Reachable frame' };
  const { text, pages } = await readAll('Shell', frames, 200, { childBudget: 50, failing: [7] });
  assert.ok(pages.some((page) => page.incompleteFrames?.includes(7)));
  assert.match(text, /\[frame 9\]\nReachable frame$/u);
});

test('a page whose text exists only in a frame starts with that frame', async () => {
  const { text } = await readAll('', { 3: 'Only here' }, 100);
  assert.equal(text, '[frame 3]\nOnly here');
});

/** Read a page whose frames Chrome may list in a different order each time. */
function readPageText(texts: Record<number, string>, order: number[], offset: number) {
  const read = (frameId: number, message: Record<string, unknown>) => {
    const params = message.params as { offset?: number; textBudget: number };
    return readWindow(texts[frameId], params.offset ?? 0, params.textBudget);
  };
  return handleTabBoundRequest(
    createRequest({ id: 'text', method: 'page.get_text', params: { textBudget: 100, offset } }),
    {
      contentScriptTimeoutMs: 1000,
      resolveRequestTarget: async () => ({ tabId: 5, windowId: 1, title: '', url: '' }),
      sendTabMessage: async (_tabId: number, message: Record<string, unknown>) => read(0, message),
      frames: {
        listFrames: async () => order.map((frameId) => ({ frameId, tag: 'x' })),
        getFrameForRef: async () => 0,
        sendFrameMessage: async (
          _tabId: number,
          frameId: number,
          message: Record<string, unknown>
        ) => read(frameId, message),
      },
    } as never
  );
}

test('pages keep joining when Chrome lists the frames in another order', async () => {
  const texts = { 0: 'Top. '.repeat(10), 2: 'Second. '.repeat(12), 5: 'Fifth. '.repeat(12) };
  let text = '';
  let offset: number | undefined = 0;
  const orders = [
    [0, 2, 5],
    [0, 5, 2],
  ];
  for (let page = 0; offset !== undefined; page += 1) {
    assert.ok(page < 20, 'paging never finished');
    const response = await readPageText(texts, orders[page % 2], offset);
    const result = response.result as Page;
    text += result.nextOffset === undefined ? result.value : result.value.replace(/…$/u, '');
    offset = result.nextOffset;
  }
  assert.equal(text, `${texts[0]}\n[frame 2]\n${texts[2]}\n[frame 5]\n${texts[5]}`);
});

test('an offset beyond ten million characters is read as given', async () => {
  const texts = { 0: 'a'.repeat(6_000_000), 2: 'b'.repeat(6_000_000) };
  const response = await readPageText(texts, [0, 2], 11_000_000);
  const result = response.result as Page & { offset: number };
  assert.equal(result.offset, 11_000_000);
  assert.ok(result.nextOffset! > 11_000_000);
});
