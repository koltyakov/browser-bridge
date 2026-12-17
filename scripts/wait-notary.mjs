// @ts-check
// The Linux job can read an existing submission, never sign or resubmit software.
import { createPrivateKey, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

/** @param {string} name @returns {string} */
function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const key = createPrivateKey(Buffer.from(required('APPLE_API_KEY_P8_BASE64'), 'base64'));
delete process.env.APPLE_API_KEY_P8_BASE64;
const issuer = required('APPLE_API_ISSUER_ID');
const kid = required('APPLE_API_KEY_ID');
const id = required('SUBMISSION_ID');
if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) {
  throw new Error('Invalid Apple submission ID');
}
const endpoint = `https://appstoreconnect.apple.com/notary/v2/submissions/${id}`;
const deadline = Date.now() + 60 * 60_000;
const archive = required('SUBMISSION_SHA256');
const hashes = required('CODE_HASHES').split(',');
if (
  !/^[a-f0-9]{64}$/.test(archive) ||
  hashes.length !== 2 ||
  hashes[0] === hashes[1] ||
  !hashes.every((hash) => /^[a-f0-9]{40}$/.test(hash))
) {
  throw new Error('Missing or invalid archive or code hashes');
}

/** @param {Record<string, string | number>} fields @returns {string} */
function encode(fields) {
  return Buffer.from(JSON.stringify(fields)).toString('base64url');
}

/** Create a short-lived App Store Connect token for each read. @returns {string} */
function token() {
  const iat = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'ES256', kid, typ: 'JWT' });
  const claims = encode({ iss: issuer, iat, exp: iat + 300, aud: 'appstoreconnect-v1' });
  const payload = `${header}.${claims}`;
  const signature = sign('sha256', Buffer.from(payload), { key, dsaEncoding: 'ieee-p1363' });
  return `${payload}.${signature.toString('base64url')}`;
}

/** Check both tickets against the exact bytes submitted by the signing job. @returns {Promise<void>} */
async function verifyTickets() {
  const response = await fetch(`${endpoint}/logs`, {
    headers: { Authorization: `Bearer ${token()}` },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Apple log request failed: HTTP ${response.status}`);
  const { data } = await response.json();
  const url = data?.attributes?.developerLogUrl;
  if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error('No Apple log URL');
  // The signed URL is a separate credential. Never print it or forward the JWT.
  const log = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  if (log?.jobId !== id || log.status !== 'Accepted' || log.sha256 !== archive)
    throw new Error(`Apple log does not match accepted archive ${id}`);
  const tickets = new Set(log.ticketContents?.map((/** @type {{cdhash: string}} */ t) => t.cdhash));
  if (!hashes.every((hash) => tickets.has(hash))) throw new Error(`Missing Apple ticket for ${id}`);
  console.log(`Apple accepted ${id} and issued both tickets.`);
}

/** @returns {Promise<void>} */
async function waitForApple() {
  while (Date.now() < deadline) {
    const response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${token()}` },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (response?.ok) {
      const { data } = await response.json();
      if (data?.id !== id) throw new Error('Apple returned a different submission');
      const status = data.attributes?.status;
      if (status === 'Accepted') {
        return verifyTickets();
      }
      if (status !== 'In Progress') {
        throw new Error(
          `Submission ${id} was not accepted (${status}). Inspect its notarytool log.`
        );
      }
      console.log(`Apple is processing ${id}`);
    } else if (response && response.status !== 429 && response.status < 500) {
      throw new Error(`Apple status request failed: HTTP ${response.status} for ${id}`);
    } else {
      console.log(`Transient error reading ${id}. Retrying the status check only.`);
    }
    await delay(30_000);
  }
  throw new Error(`Timed out waiting for ${id}. Re-run failed jobs to resume this submission.`);
}

await waitForApple();
