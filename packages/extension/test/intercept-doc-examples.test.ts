import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileUrlPattern } from '../src/background-url-pattern.js';

// Intercept patterns match the whole request URL, so a documented example must
// match the request it is written for. Add the intended request here when a doc
// gains an example.
const DOCS = [
  '../../../docs/cli-guide.md',
  '../../../skills/browser-bridge/references/interaction.md',
];
const INTENDED: Record<string, string[]> = {
  '*/api/search*': [
    'http://localhost:5173/api/search',
    'https://app.example.test/api/search?q=flyers',
  ],
  '*/tracker.js*': [
    'https://cdn.example.test/js/tracker.js',
    'https://cdn.example.test/tracker.js?v=3',
  ],
  '*/api/users*': ['http://localhost:3000/api/users', 'https://app.example.test/api/users?page=2'],
  '*analytics*': [
    'https://analytics.example.test/collect',
    'https://app.example.test/js/analytics.js',
  ],
};

function documentedPatterns(): Array<{ doc: string; pattern: string }> {
  return DOCS.flatMap((doc) => {
    const text = readFileSync(new URL(doc, import.meta.url), 'utf8');
    return [...text.matchAll(/bbx intercept add '([^']*)'/g)].map((match) => ({
      doc,
      pattern: match[1],
    }));
  });
}

test('documented intercept patterns match the requests they are written for', () => {
  const examples = documentedPatterns();
  assert.ok(
    examples.length >= 4,
    'expected intercept examples in the CLI guide and interaction reference'
  );
  for (const { doc, pattern } of examples) {
    const urls = INTENDED[pattern];
    assert.ok(
      urls,
      `${doc}: add the intended request for intercept pattern ${pattern} to this test`
    );
    const matcher = compileUrlPattern(pattern);
    for (const url of urls)
      assert.equal(matcher.test(url), true, `${doc}: ${pattern} should match ${url}`);
  }
});

test('a bare path matches no request URL', () => {
  // The CLI guide once showed '/api/search'; it silently intercepted nothing.
  for (const path of ['/api/search', '/tracker.js']) {
    const matcher = compileUrlPattern(path);
    assert.equal(matcher.test(`http://localhost:5173${path}`), false);
    assert.equal(matcher.test(`https://app.example.test${path}?q=1`), false);
  }
});
