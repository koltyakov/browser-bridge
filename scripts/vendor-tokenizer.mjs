// @ts-check
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

// Source and SHA-256 from openai/tiktoken, tiktoken_ext/openai_public.py.
// Only explicit regeneration needs the network. Normal builds use the checked-in file.
const response = await fetch(
  'https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken'
);
assert.ok(response.ok, response.statusText);
const source = Buffer.from(await response.arrayBuffer());
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  '446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d'
);

// Rank is implicit in the order. Store each token as one length byte and its raw bytes.
const tokens = source.toString('ascii').trimEnd().split('\n');
assert.equal(tokens.length, 199998);
const packed = tokens.map((line, index) => {
  const [encoded, rank] = line.split(' ');
  assert.equal(Number(rank), index);
  const token = Buffer.from(encoded, 'base64');
  assert.ok(token.length > 0 && token.length <= 128);
  return Buffer.concat([Buffer.from([token.length]), token]);
});
await writeFile(
  new URL('../internal/tokenizer/o200k_base.gz', import.meta.url),
  gzipSync(Buffer.concat(packed), { level: 9 })
);
