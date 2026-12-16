import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectBrowserName,
  getBrowserDisplayName,
  getBrowserName,
} from '../src/background-browser.js';

const userAgent = 'Mozilla/5.0 Chrome/157.0.0.0 Safari/537.36';

function hints(...names: string[]) {
  return { brands: names.map((brand) => ({ brand })) };
}

async function assertIdentity(
  signals: Parameters<typeof getBrowserName>[0],
  native: string,
  display: string | null
): Promise<void> {
  assert.equal(await getBrowserName(signals), native);
  assert.equal(await getBrowserDisplayName(signals), display);
}

test('native identity and UI both recognize explicit brands on a Chrome-shaped UA', async () => {
  for (const [brand, native, display] of [
    ['Microsoft Edge', 'edge', 'Edge'],
    ['Brave', 'brave', 'Brave'],
    ['Opera', 'opera', 'Opera'],
    ['Arc', 'arc', 'Arc'],
    ['Vivaldi', 'vivaldi', 'Vivaldi'],
    ['Google Chrome', 'chrome', 'Chrome'],
  ]) {
    await assertIdentity(
      { userAgent, userAgentData: hints('Chromium', 'Not A;Brand', brand) },
      native,
      display
    );
  }
});

test('masked Arc or Vivaldi cannot be distinguished from Chrome with identical signals', async () => {
  await assertIdentity({ userAgent }, 'unknown', null);
  await assertIdentity(
    { userAgent, userAgentData: hints('Chromium', 'Not A;Brand') },
    'unknown',
    null
  );
  const chrome = { userAgent, userAgentData: hints('Chromium', 'Google Chrome') };
  await assertIdentity(chrome, 'chrome', 'Chrome');
  await assertIdentity({ ...chrome, userAgent: `${userAgent} Arc/1.0` }, 'arc', 'Arc');
  await assertIdentity({ ...chrome, userAgent: `${userAgent} Vivaldi/7.0` }, 'vivaldi', 'Vivaldi');
  await assertIdentity({ ...chrome, brave: { isBrave: async () => true } }, 'brave', 'Brave');
});

test('specific products outrank Chrome, but competing product signals stay unknown', async () => {
  await assertIdentity(
    { userAgent, userAgentData: hints('Google Chrome', 'Microsoft Edge') },
    'edge',
    'Edge'
  );
  await assertIdentity(
    { userAgent: `${userAgent} Edg/157.0`, userAgentData: hints('Opera') },
    'unknown',
    null
  );
  await assertIdentity(
    { userAgent, userAgentData: hints('Brave', 'Microsoft Edge') },
    'unknown',
    null
  );
});

test('a Chrome compatibility token alone is ambiguous, unlike Edge or Brave tokens', () => {
  assert.equal(
    detectBrowserName(
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36'
    ),
    'unknown'
  );
  assert.equal(
    detectBrowserName(
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Edg/135.0.0.0'
    ),
    'edge'
  );
  assert.equal(
    detectBrowserName(
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36 Brave/135.0.0.0'
    ),
    'brave'
  );
  assert.equal(
    detectBrowserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15'),
    'unknown'
  );
});

test('detectBrowserName returns other Chromium-family browser names from UA strings', () => {
  assert.equal(detectBrowserName('Mozilla/5.0 Chrome/135.0.0.0 OPR/120.0.0.0'), 'opera');
  assert.equal(detectBrowserName('Mozilla/5.0 Chrome/135.0.0.0 Opera'), 'opera');
  assert.equal(detectBrowserName('Mozilla/5.0 Chrome/135.0.0.0 Arc/1.0.0'), 'arc');
  assert.equal(detectBrowserName('Mozilla/5.0 Chrome/135.0.0.0 Vivaldi/7.0'), 'vivaldi');
  assert.equal(detectBrowserName('Mozilla/5.0 Chromium/135.0.0.0'), 'unknown');
});

test('detectBrowserName falls back to global navigator userAgent when omitted', () => {
  const priorNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { userAgent: 'Mozilla/5.0 Chrome/135.0.0.0 Arc/1.0.0' },
  });

  try {
    assert.equal(detectBrowserName(), 'arc');
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: priorNavigator,
    });
  }
});

test('unavailable optional APIs leave other evidence usable without implying Chrome', async () => {
  const brave = {
    async isBrave(): Promise<boolean> {
      throw new Error('unavailable');
    },
  };
  await assertIdentity({}, 'unknown', null);
  await assertIdentity({ userAgent, brave: {} }, 'unknown', null);
  await assertIdentity({ userAgent, brave: { isBrave: async () => false } }, 'unknown', null);
  await assertIdentity({ userAgent, brave }, 'unknown', null);
  await assertIdentity({ userAgent, brave, userAgentData: hints('Brave') }, 'brave', 'Brave');
  await assertIdentity(
    {
      userAgent: `${userAgent} Edg/157.0`,
      get userAgentData(): never {
        throw new Error('unavailable');
      },
    },
    'edge',
    'Edge'
  );
});
