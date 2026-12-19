import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  generateInstallTargets,
  validateInstallTargets,
} from '../../../scripts/generate-install-targets.mjs';
import type { InstallTargets } from '../../../scripts/generate-install-targets.mjs';
import {
  nativePlatforms,
  nativeTargets,
  nativeMaxBytes,
  publishedExtensionIds,
} from '../../../packages/npm/src/install-targets.js';
import { postinstall } from '../../../packages/npm/bin/postinstall.js';
import {
  PUBLISHED_EXTENSION_ID,
  PUBLISHED_EXTENSION_IDS,
} from '../../../packages/extension/src/install-targets.js';

const execute = promisify(execFile);

async function source(): Promise<InstallTargets> {
  return JSON.parse(
    await fs.readFile(new URL('../../../protocol/install-targets.json', import.meta.url), 'utf8')
  ) as InstallTargets;
}

test('installation targets are shared by the builder, npm launcher and generated consumers', async () => {
  const input = await source();
  validateInstallTargets(input);
  assert.deepEqual(nativePlatforms, input.platforms);
  assert.deepEqual(
    nativeTargets,
    Object.fromEntries(input.platforms.map((entry) => [entry.key, entry.asset]))
  );
  assert.equal(nativeMaxBytes, input.maxBinaryBytes);
  assert.equal(PUBLISHED_EXTENSION_ID, 'jjjkmmcdkpcgamlopogicbnnhdgebhie');
  assert.deepEqual(publishedExtensionIds, [
    input.extensionId,
    ...Object.values(input.additionalStoreExtensionIds),
  ]);
  assert.deepEqual(PUBLISHED_EXTENSION_IDS, publishedExtensionIds);
});

test('installation target validation rejects collisions and unsafe generated identifiers', async () => {
  for (const mutate of [
    (input: InstallTargets) => {
      input.platforms.push(input.platforms[0]);
    },
    (input: InstallTargets) => {
      input.browsers.push(input.browsers[0]);
    },
    (input: InstallTargets) => {
      input.platforms[0].asset = '../escape';
    },
    (input: InstallTargets) => {
      input.extensionId = 'invalid';
    },
    (input: InstallTargets) => {
      input.additionalStoreExtensionIds = { edge: input.extensionId };
    },
    (input: InstallTargets) => {
      input.additionalStoreExtensionIds = { edge: 'a'.repeat(32), opera: 'a'.repeat(32) };
    },
    (input: InstallTargets) => {
      input.additionalStoreExtensionIds = { edge: 'q'.repeat(32) };
    },
    (input: InstallTargets) => {
      input.additionalStoreExtensionIds = { 'bad/store': 'a'.repeat(32) };
    },
    (input: InstallTargets) => {
      input.browsers[0].linuxDir = '../escape';
    },
    (input: InstallTargets) => {
      input.maxBinaryBytes = -1;
    },
    (input: InstallTargets) => {
      input.platforms[0].unixPatterns = [];
    },
    (input: InstallTargets) => {
      input.browsers[0].key = 'chrome--canary';
    },
    (input: InstallTargets) => {
      input.browsers[0].linuxSnapDir = '../escape';
    },
    (input: InstallTargets) => {
      input.browsers[0].windowsPackageFamily = 'TheBrowserCompany.*';
    },
  ]) {
    const input = await source();
    mutate(input);
    assert.throws(() => validateInstallTargets(input));
  }
});

test('alternate browser profiles are cataloged separately from native registration identities', async () => {
  const input = await source();
  const arc = input.browsers.find((entry) => entry.key === 'arc');
  assert.equal(arc?.windowsPackageFamily, 'TheBrowserCompany.Arc');
  assert.equal(arc?.registry, 'Chromium');
  assert.equal(arc?.windowsManifestDir, 'NativeMessagingHosts/arc');
  assert.equal(
    input.browsers.find((entry) => entry.key === 'chromium')?.linuxSnapDir,
    'snap/chromium/common/chromium'
  );
});

test('Chrome channels and Opera installation metadata reach both standalone installers', async () => {
  const input = await source();
  assert.equal(input.browsers.find((entry) => entry.key === 'opera')?.windowsRoaming, true);
  for (const file of ['scripts/install.sh', 'scripts/install.ps1']) {
    const installer = await fs.readFile(new URL(`../../../${file}`, import.meta.url), 'utf8');
    for (const key of [
      'chrome-beta',
      'chrome-dev',
      'chrome-canary',
      'chrome-for-testing',
      'vivaldi',
      'opera',
    ]) {
      assert(installer.includes(key), `${file} does not accept ${key}`);
    }
  }
});

test('Windows ARM64 is included in native, PowerShell and CI targets', async () => {
  assert.deepEqual(
    nativePlatforms.find((entry) => entry.key === 'win32-arm64'),
    {
      key: 'win32-arm64',
      goos: 'windows',
      goarch: 'arm64',
      asset: 'bbx-windows-arm64.exe',
      runner: 'windows-11-arm',
      windowsArch: 'ARM64',
    }
  );
  const installer = await fs.readFile(
    new URL('../../../scripts/install.ps1', import.meta.url),
    'utf8'
  );
  assert.match(installer, /'ARM64' \{ \$asset = 'bbx-windows-arm64\.exe'; break \}/u);
  const workflow = await fs.readFile(
    new URL('../../../.github/workflows/native.yml', import.meta.url),
    'utf8'
  );
  assert.match(workflow, /os: windows-11-arm\s+asset: bbx-windows-arm64\.exe/u);
});

test('Windows-style Git checkouts preserve LF generated installation files', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bbx-targets-checkout-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const files = [
    '.gitattributes',
    'protocol/install-targets.json',
    'packages/npm/src/install-targets.js',
    'packages/extension/src/install-targets.ts',
    'internal/bridge/install_targets.gen.go',
    'scripts/install.sh',
    'scripts/install.ps1',
    '.github/workflows/native.yml',
  ];
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(directory, file)), { recursive: true });
    await fs.copyFile(new URL(`../../../${file}`, import.meta.url), path.join(directory, file));
  }
  await execute('git', ['init', '--quiet', directory]);
  const git = (args: string[]) =>
    execute('git', ['-c', 'core.autocrlf=true', ...args], { cwd: directory });
  await git(['add', '--', ...files]);
  for (const file of files.filter((name) => name !== '.gitattributes'))
    await fs.rm(path.join(directory, file));
  await git(['checkout-index', '--all', '--force']);
  for (const file of files) {
    assert.doesNotMatch(await fs.readFile(path.join(directory, file), 'utf8'), /\r\n/u, file);
  }
  await generateInstallTargets(true, directory);
});

async function targetFixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bbx-targets-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const name of [
    'protocol',
    'packages/npm/src',
    'packages/extension/src',
    'internal/bridge',
    'scripts',
    '.github/workflows',
  ])
    await fs.mkdir(path.join(directory, name), { recursive: true });
  for (const name of ['scripts/install.sh', 'scripts/install.ps1', '.github/workflows/native.yml'])
    await fs.copyFile(new URL(`../../../${name}`, import.meta.url), path.join(directory, name));
  return directory;
}

test('one new platform generates every consumer and stale output fails check mode', async (t) => {
  const directory = await targetFixture(t);
  const input = await source();
  input.platforms.push({
    key: 'linux-riscv64',
    goos: 'linux',
    goarch: 'riscv64',
    asset: 'bbx-linux-riscv64',
    runner: 'ubuntu-24.04',
    unixPatterns: ['Linux:riscv64'],
  });
  await fs.writeFile(path.join(directory, 'protocol/install-targets.json'), JSON.stringify(input));
  await generateInstallTargets(false, directory);
  await generateInstallTargets(true, directory);
  for (const name of [
    'packages/npm/src/install-targets.js',
    'internal/bridge/install_targets.gen.go',
    'scripts/install.sh',
    '.github/workflows/native.yml',
  ])
    assert.match(await fs.readFile(path.join(directory, name), 'utf8'), /riscv64/u, name);
  const generated = path.join(directory, 'packages/npm/src/install-targets.js');
  await fs.appendFile(generated, '// drift\n');
  await assert.rejects(generateInstallTargets(true, directory), /stale/u);
  await generateInstallTargets(false, directory);
  await generateInstallTargets(true, directory);
});

test(
  'global npm setup discovers a secondary store ID and registers both origins',
  {
    // A real Windows install would write to HKCU. Go fixture tests cover the registry.
    skip: process.platform === 'win32',
    timeout: 120_000,
  },
  async (t) => {
    const root = await targetFixture(t);
    const input = await source();
    const secondary = 'b'.repeat(32);
    input.additionalStoreExtensionIds = { 'test-store': secondary };
    await fs.writeFile(path.join(root, 'protocol/install-targets.json'), JSON.stringify(input));
    await generateInstallTargets(false, root);
    for (const file of [
      'packages/npm/src/install-targets.js',
      'packages/extension/src/install-targets.ts',
    ]) {
      const generated = await fs.readFile(path.join(root, file), 'utf8');
      assert(generated.includes(input.extensionId) && generated.includes(secondary), file);
    }

    // Build a fixture release without changing the checkout or trusting a test ID in production.
    const goTargets = 'internal/bridge/install_targets.gen.go';
    const overlay = path.join(root, 'overlay.json');
    const original = fileURLToPath(new URL(`../../../${goTargets}`, import.meta.url));
    await fs.writeFile(
      overlay,
      JSON.stringify({ Replace: { [original]: path.join(root, goTargets) } })
    );
    const binary = path.join(root, 'bbx');
    const platform = nativePlatforms.find(
      (entry) => entry.key === `${process.platform}-${process.arch}`
    );
    assert(platform);
    const target = `go-${platform.goos}-${platform.goarch}`;
    await execute(
      'go',
      [
        'build',
        '-overlay',
        overlay,
        '-trimpath',
        '-buildvcs=false',
        '-tags=nethttpomithttp2,purego',
        '-gcflags=all=-l',
        `-ldflags=-s -w -funcalign=8 -X github.com/koltyakov/browser-bridge/internal/bridge.buildTarget=${target}`,
        '-o',
        binary,
        './cmd/bbx',
      ],
      { env: { ...process.env, CGO_ENABLED: '0' } }
    );
    const body = await fs.readFile(binary);
    const digest = createHash('sha256').update(body).digest('hex');
    const { asset } = platform;
    const home = path.join(root, 'home');
    const env = {
      HOME: home,
      BROWSER_BRIDGE_HOME: path.join(home, 'runtime'),
      BBX_AUTO_UPDATE: 'off',
      npm_config_global: 'true',
    };
    const version = (await execute(binary, ['--version'], { env })).stdout.trim();
    const edge =
      process.platform === 'darwin'
        ? path.join(home, 'Library/Application Support/Microsoft Edge')
        : path.join(home, '.config/microsoft-edge');
    const profile = path.join(edge, 'Default/Extensions', secondary, '1.0.0_0');
    await fs.mkdir(profile, { recursive: true });
    await fs.writeFile(path.join(profile, 'manifest.json'), '{}');
    await postinstall({
      root,
      env,
      fetchFn: async (url) => {
        if (String(url).startsWith('https://api.github.com/'))
          return Response.json({
            tag_name: `v${version}`,
            draft: false,
            prerelease: false,
            assets: [{ name: asset, size: body.length }],
          });
        if (String(url).endsWith('/checksums.txt')) return new Response(`${digest}  ${asset}\n`);
        return new Response(body);
      },
    });
    const manifest = path.join(edge, 'NativeMessagingHosts', `${input.hostName}.json`);
    const host = JSON.parse(await fs.readFile(manifest, 'utf8')) as { allowed_origins: string[] };
    assert.deepEqual(
      host.allowed_origins,
      [input.extensionId, secondary].map((id) => `chrome-extension://${id}/`)
    );
  }
);
