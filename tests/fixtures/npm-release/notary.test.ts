import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import timers from 'node:timers/promises';

test('Linux notary job only reads the submitted ID and requires both tickets for the exact archive', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = '11111111-1111-1111-1111-111111111111';
  const endpoint = `https://appstoreconnect.apple.com/notary/v2/submissions/${id}`;
  const url = 'https://fixture.invalid/notary-log';
  const hashes = ['1'.repeat(40), '2'.repeat(40)];
  const sha256 = 'a'.repeat(64);
  const original = process.env;
  process.env = {
    ...original,
    APPLE_API_ISSUER_ID: 'issuer',
    APPLE_API_KEY_ID: 'kid',
    SUBMISSION_ID: id,
    SUBMISSION_SHA256: sha256,
    CODE_HASHES: hashes.join(','),
  };
  t.mock.method(timers, 'setTimeout', async () => {});
  syncBuiltinESMExports();
  t.after(() => {
    process.env = original;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  let scenario = '';
  let reads = 0;
  const headers: string[] = [];
  t.mock.method(globalThis, 'fetch', async (target: string, options: RequestInit) => {
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.redirect, 'error');
    const auth = new Headers(options.headers).get('authorization');
    if (target === url) {
      assert.equal(auth, null);
      const tickets = scenario === 'partial' ? hashes.slice(0, 1) : hashes;
      return Response.json({
        jobId: id,
        status: 'Accepted',
        sha256: scenario === 'changed' ? 'b'.repeat(64) : sha256,
        ticketContents: tickets.map((cdhash) => ({ cdhash })),
      });
    }
    headers.push(auth ?? '');
    if (target === `${endpoint}/logs`)
      return Response.json({ data: { id, attributes: { developerLogUrl: url } } });
    assert.equal(target, endpoint);
    if (scenario === 'auth') return new Response(null, { status: 401 });
    if (++reads === 1) return new Response(null, { status: 503 });
    const status = reads === 2 ? 'In Progress' : scenario === 'invalid' ? 'Invalid' : 'Accepted';
    return Response.json({
      data: { id: scenario === 'other' ? 'other' : id, attributes: { status } },
    });
  });
  const script = new URL('../../../scripts/wait-notary.mjs', import.meta.url);
  for (const [name, failure] of Object.entries({
    auth: /HTTP 401/,
    invalid: /not accepted/,
    other: /different submission/,
    changed: /does not match/,
    partial: /Missing Apple ticket/,
    success: null,
  })) {
    scenario = name;
    reads = 0;
    process.env.APPLE_API_KEY_P8_BASE64 = Buffer.from(
      privateKey.export({ type: 'pkcs8', format: 'pem' })
    ).toString('base64');
    const run = import(`${script.href}?case=${name}`);
    if (failure) await assert.rejects(run, failure);
    else await run;
  }
  assert.equal(reads, 3);
  assert.ok(headers.length > 0);
  for (const header of headers) {
    assert.match(header, /^Bearer /);
    const [head, claims, signature] = header.slice(7).split('.');
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), {
      alg: 'ES256',
      kid: 'kid',
      typ: 'JWT',
    });
    const payload = JSON.parse(Buffer.from(claims, 'base64url').toString());
    assert.equal(payload.iss, 'issuer');
    assert.equal(payload.aud, 'appstoreconnect-v1');
    assert.equal(payload.exp - payload.iat, 300);
    assert.ok(
      verify(
        'sha256',
        Buffer.from(`${head}.${claims}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url')
      )
    );
  }
});
