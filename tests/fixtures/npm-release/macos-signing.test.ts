import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { execute } from '../../_helpers/execute.js';

// Only fixture data and simulated Apple tools. Never touch the developer's
// keychains, credentials, timestamp service, or notary service.
const tool = `#!/bin/bash
set -eu
case "$(basename "$0")" in
  uname) echo Darwin ;;
  lipo) case "$2" in *arm64) echo arm64 ;; *) echo x86_64 ;; esac ;;
  base64) cat ;;
  curl) exit 90 ;;
  security)
    case "$1" in
      list-keychains)
        if [[ $# == 3 ]]; then
          echo '    "/Users/test/Other Keychain.keychain-db"'
          echo '    "/Users/test/login.keychain-db"'
        else
          [[ "$4" == -s && "$5" == "/Users/test/Other Keychain.keychain-db" ]]
          [[ "$6" == "/Users/test/login.keychain-db" ]]
          if [[ $# == 7 ]]; then
            [[ -f "$7" ]]
            echo "$7" > "$RUNNER_TEMP/search"
          else
            [[ $# == 6 ]]
            rm "$RUNNER_TEMP/search"
            echo restored >> "$events"
          fi
        fi ;;
      create-keychain) touch "$4" ;;
      import) [[ "$*" == *"fixture-password"* && "$fault" != password ]] ;;
      find-identity)
        [[ "$(cat "$RUNNER_TEMP/search")" == "\${!#}" ]]
        if [[ "$fault" == missing-key || ( "$2" == -v && "$fault" == untrusted ) ]]; then
          echo '0 valid identities found'
        else
          echo "  1) ABCD \\"$APPLE_SIGNING_IDENTITY\\""
        fi ;;
      find-certificate) echo f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a ;;
      delete-keychain) echo cleanup >> "$events" ;;
    esac ;;
  codesign)
    file=\${!#}
    case "$1" in
      --force) [[ "$(cat "$RUNNER_TEMP/search")" == "$3" ]]; printf signed >> "$file" ;;
      -d)
        echo "Authority=$APPLE_SIGNING_IDENTITY"
        echo "TeamIdentifier=$APPLE_TEAM_ID"
        echo "CodeDirectory v=20500 flags=0x10000(runtime)"
        if [[ "$fault" != timestamp ]]; then echo Timestamp=now; fi
        if [[ "$fault" == submitted ]]; then
          if [[ "$file" == *arm64 ]]; then printf 'CDHash=%040d\\n' 1; else printf 'CDHash=%040d\\n' 2; fi
        else echo "CDHash=$(basename "$file")"; fi ;;
      --verify)
        if [[ "$*" == *--check-notarization* ]]; then
          echo "ticket $(basename "$file")" >> "$events"
        fi ;;
    esac ;;
  xcrun)
    [[ "$1" == notarytool ]]
    echo "$2" >> "$events"
    case "$2" in
      history) [[ "$fault" != auth ]] ;;
      submit)
        [[ -s "$3" ]]
        if [[ "$fault" == submitted ]]; then echo '{"id":"11111111-1111-1111-1111-111111111111"}'
        else echo '{"id":"submission"}'; fi ;;
      wait)
        if [[ "$fault" == timeout ]]; then exit 1; fi
        if [[ "$fault" == rejected ]]; then echo '{"id":"submission","status":"Invalid"}'
        else echo '{"id":"submission","status":"Accepted"}'; fi ;;
      log)
        if [[ "$fault" == partial ]]; then echo '{"ticketContents":[{"cdhash":"bbx-darwin-arm64"}]}'
        else echo '{"ticketContents":[{"cdhash":"bbx-darwin-arm64"},{"cdhash":"bbx-darwin-x64"}]}'; fi ;;
      *) exit 91 ;;
    esac ;;
  *) exit 92 ;;
esac
`;

test(
  'CI submits once without waiting, while local signing requires acceptance and both tickets',
  {
    skip: process.platform === 'win32',
    concurrency: true,
  },
  async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bbx-signing-test-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const bin = path.join(root, 'bin');
    await fs.mkdir(bin);
    await fs.writeFile(path.join(bin, 'tool'), tool, { mode: 0o755 });
    for (const command of ['uname', 'lipo', 'base64', 'curl', 'security', 'codesign', 'xcrun'])
      await fs.symlink('tool', path.join(bin, command));
    const script = fileURLToPath(new URL('../../../scripts/sign-macos.sh', import.meta.url));
    const run = async (fault: string) => {
      const cwd = path.join(root, fault);
      const temp = path.join(cwd, 'temp');
      const events = path.join(cwd, 'events');
      const output = path.join(cwd, 'output');
      for (const dir of [temp, path.join(cwd, 'dist/cli'), path.join(cwd, 'protocol')])
        await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(cwd, 'protocol/install-targets.json'), '{"maxBinaryBytes":100}');
      const rehearsal = ['check', 'auth'].includes(fault);
      const accepted = fault === 'accepted';
      const handoff = accepted || fault === 'submitted';
      await fs.writeFile(events, '');
      await fs.writeFile(output, '');
      for (const arch of ['x64', 'arm64'])
        await fs.writeFile(path.join(cwd, `dist/cli/bbx-darwin-${arch}`), arch);
      const mode = rehearsal ? 'check' : fault === 'submitted' ? 'submit' : 'notarize';
      const result = await execute('/bin/bash', [script, mode], {
        cwd,
        env: {
          PATH: `${bin}:${path.dirname(process.execPath)}:${process.env.PATH}`,
          RUNNER_TEMP: temp,
          GITHUB_OUTPUT: output,
          APPLE_CERTIFICATE_P12_BASE64: 'fake-cert',
          APPLE_CERTIFICATE_PASSWORD: 'fixture-password',
          APPLE_API_KEY_P8_BASE64: 'fake-key',
          APPLE_API_KEY_ID: 'A123456789',
          APPLE_API_ISSUER_ID: 'fixture-issuer',
          APPLE_SIGNING_IDENTITY: 'Developer ID Application: Fixture (T123456789)',
          APPLE_TEAM_ID: 'T123456789',
          fault,
          events,
        },
      });
      assert.equal(result.status === 0, handoff || fault === 'check', `${fault}: ${result.stderr}`);
      assert.doesNotMatch(result.stdout + result.stderr, /fixture-password|fake-key|fake-cert/);
      const calls = await fs.readFile(events, 'utf8');
      assert.match(calls, /restored\ncleanup\n$/);
      assert.deepEqual(await fs.readdir(temp), []);
      if (rehearsal) assert.equal(calls, 'history\nrestored\ncleanup\n');
      if (fault === 'password') assert.match(result.stderr, /P12 import failed/);
      if (fault === 'missing-key') assert.match(result.stderr, /with its private key/);
      if (fault === 'untrusted')
        assert.match(result.stderr, /certificate validity and trust chain/);
      if (accepted)
        assert.match(calls, /submit\nwait\nlog\nticket bbx-darwin-arm64\nticket bbx-darwin-x64/);
      const outputs = await fs.readFile(output, 'utf8');
      if (!handoff) assert.equal(outputs, '');
      if (fault === 'submitted') {
        assert.equal(calls, 'submit\nrestored\ncleanup\n');
        assert.match(outputs, /^submission_id=11111111-1111-1111-1111-111111111111$/m);
        assert.match(outputs, /^archive_sha256=[a-f0-9]{64}$/m);
        assert.match(outputs, /^code_hashes=[a-f0-9]{40},[a-f0-9]{40}$/m);
      }
      for (const arch of ['x64', 'arm64']) {
        const bytes = await fs.readFile(path.join(cwd, `dist/cli/bbx-darwin-${arch}`), 'utf8');
        assert.equal(bytes, handoff ? `${arch}signed` : arch);
        if (handoff)
          assert.ok(
            outputs.includes(`${arch}=${createHash('sha256').update(bytes).digest('hex')}\n`)
          );
      }
    };
    // Every run has its own directory, so they need not wait for each other.
    const faults = [
      'check',
      'password',
      'missing-key',
      'untrusted',
      'auth',
      'timestamp',
      'timeout',
      'rejected',
      'partial',
      'accepted',
      'submitted',
    ];
    await Promise.all(faults.map((fault) => t.test(fault, () => run(fault))));
  }
);
