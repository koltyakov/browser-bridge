import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { test } from 'node:test';

test('release publishing requires only versioned assets and npm, not separate feed infrastructure', async () => {
  const workflow = await fs.readFile(
    new URL('../../../.github/workflows/release.yml', import.meta.url),
    'utf8'
  );
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /GITHUB_REF_TYPE.*!= "tag"/);
  assert.doesNotMatch(workflow, /update[-_]feed|initialize_feed|RELEASE_SIGNING|RELEASE_FEED/);
  const tests = workflow.indexOf('run: make test-js\n');
  const build = workflow.indexOf('run: make package-native-all\n');
  const sign = workflow.indexOf('run: make "$SIGN_TARGET"');
  const publish = workflow.indexOf('run: make publish-release\n');
  const pack = workflow.indexOf('run: make pack\n');
  assert(tests > 0 && tests < build && build < sign && sign < publish && publish < pack);
  assert.match(workflow, /run: make publish-npm/);
  assert.match(workflow, /id-token: write/);
  assert.doesNotMatch(workflow, /--clobber/);
});

test('manual signing rehearsals require a v tag and cannot publish GitHub or npm assets', async () => {
  const workflow = await fs.readFile(
    new URL('../../../.github/workflows/release.yml', import.meta.url),
    'utf8'
  );
  assert.match(workflow, /tags:\s+- 'v\*'\s+- '!v\*-rehearsal'/);
  assert.match(workflow, /notarize:[\s\S]*?type: boolean\s+default: false/);
  const jobs = workflow.split(/^  (?=\w+:$)/m).filter((job) => job.includes('runs-on:'));
  const signing = jobs.find((job) => job.startsWith('macos:'))!;
  const notary = jobs.find((job) => job.startsWith('notary:'))!;
  const tickets = jobs.find((job) => job.startsWith('tickets:'))!;
  assert.match(signing, /startsWith\(github.ref, 'refs\/tags\/v'\)/);
  for (const job of [signing, notary]) {
    assert.match(job, /name: macos-signing\s+deployment: false/);
    assert.match(job, /github.event_name == 'push' \|\| inputs.notarize/);
    assert.doesNotMatch(job, /contents: write|id-token: write|make publish/);
  }
  assert.match(signing, /'submit-macos' \|\| 'check-macos-signing'/);
  assert.match(notary, /runs-on: ubuntu-24.04/);
  assert.match(notary, /node scripts\/wait-notary.mjs/);
  assert.doesNotMatch(notary, /APPLE_CERTIFICATE|upload-artifact/);
  assert.match(tickets, /needs: \[macos, notary\]/);
  assert.match(tickets, /--check-notarization/);
  for (const step of signing
    .split(/^      - /m)
    .filter((s) => s.includes('actions/upload-artifact')))
    assert.match(step, /if: github.event_name == 'push'/);
  for (const job of jobs.filter((job) => job !== signing && job !== notary)) {
    assert.match(job, /^.+:\s+(?:needs: .+\s+)?if: github.event_name == 'push'/);
    assert.doesNotMatch(job, /secrets\.APPLE_/);
  }
  assert.match(workflow, /publish:\s+needs: \[package, macos, tickets\]/);
  assert.match(workflow, /npm:\s+needs: publish/);
});

test('normal build and Make targets do not configure a metadata feed or signing keys', async () => {
  const makefile = await fs.readFile(new URL('../../../Makefile', import.meta.url), 'utf8');
  const build = await fs.readFile(
    new URL('../../../scripts/build-native.mjs', import.meta.url),
    'utf8'
  );
  assert.doesNotMatch(makefile, /update-feed|UPDATE_FEED_ARGS/);
  assert.doesNotMatch(build, /nativeUpdate|RELEASE_SIGNING/);
  assert.match(makefile, /publish-release:[\s\S]*?publish-native\.mjs --include-extension/);
});

test('no workflow schedules or publishes a separate native metadata feed', async () => {
  const directory = new URL('../../../.github/workflows/', import.meta.url);
  const names = await fs.readdir(directory);
  for (const name of names.filter((entry) => /\.ya?ml$/.test(entry))) {
    const workflow = await fs.readFile(new URL(name, directory), 'utf8');
    assert.doesNotMatch(workflow, /renew-update-feed|publish-update-feed|initialize_feed/, name);
  }
});
