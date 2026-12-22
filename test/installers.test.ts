import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  INSTALLER_COMMANDS,
  usesInstallerNode,
} from '../src/commands/update.js';
import { main } from '../src/main.js';
import { json, makeRuntime, route } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string): string =>
  fs.readFileSync(path.join(root, 'install', file), 'utf8');

describe('installers', () => {
  it('install.sh is valid sh', () => {
    const r = spawnSync('sh', ['-n', path.join(root, 'install', 'install.sh')]);
    expect(r.status).toBe(0);
  });

  it.each(['install.sh', 'install.ps1'])(
    '%s documents the one-line setup and the private Node.js',
    (file) => {
      const text = read(file);
      for (const name of [
        'GROWCODES_SETUP',
        'GROWCODES_API_URL',
        'GROWCODES_MCP_URL',
        'GROWCODES_NODE_DIST',
        'GROWCODES_PREFIX',
        'SHASUMS256.txt',
        'latest-v22.x',
      ])
        expect(text).toContain(name);
      expect(text).toContain('https://mcp.grc1.dev/mcp');
      expect(text).toMatch(/claude.*codex.*antigravity.*auto/);
      for (const client of [
        'opencode',
        'copilot',
        'windsurf',
        'pi',
        'kilo',
        'cline',
        'roo',
      ])
        expect(text).toContain(client);
    },
  );
});

describe('usesInstallerNode', () => {
  it('detects the private Node.js of install.sh', () => {
    expect(
      usesInstallerNode(
        '/home/a/.growcodes/node/bin/node',
        '/home/a/.growcodes/lib/node_modules/@grow-codes/cli/bin/growcodes.js',
        'linux',
      ),
    ).toBe(true);
    expect(
      usesInstallerNode(
        '/usr/bin/node',
        '/home/a/.growcodes/lib/node_modules/@grow-codes/cli/bin/growcodes.js',
        'linux',
      ),
    ).toBe(false);
    expect(
      usesInstallerNode(
        '/home/a/.nvm/versions/node/v22.1.0/bin/node',
        '/home/a/.nvm/versions/node/v22.1.0/lib/node_modules/@grow-codes/cli/bin/growcodes.js',
        'darwin',
      ),
    ).toBe(false);
  });

  it('detects the private Node.js of install.ps1', () => {
    expect(
      usesInstallerNode(
        'C:\\Users\\A\\AppData\\Local\\growcodes\\node\\node.exe',
        'C:\\Users\\A\\AppData\\Local\\growcodes\\node_modules\\@grow-codes\\cli\\bin\\growcodes.js',
        'win32',
      ),
    ).toBe(true);
    expect(
      usesInstallerNode(
        'C:\\Program Files\\nodejs\\node.exe',
        'C:\\Users\\A\\AppData\\Local\\growcodes\\node_modules\\@grow-codes\\cli\\bin\\growcodes.js',
        'win32',
      ),
    ).toBe(false);
    expect(
      usesInstallerNode(
        'D:\\tools\\node\\node.exe',
        'C:\\Users\\A\\AppData\\Local\\growcodes\\node_modules\\@grow-codes\\cli\\bin\\growcodes.js',
        'win32',
      ),
    ).toBe(false);
  });

  it('update tells installer users to run the installer again', async () => {
    const f = makeRuntime({
      env: { GROWCODES_NPM_REGISTRY: 'https://registry.test' },
      routes: [
        route('GET', '/@grow-codes%2fcli', () =>
          json({ 'dist-tags': { latest: '99.0.0' } }),
        ),
      ],
    });
    f.rt.execPath = '/home/a/.growcodes/node/bin/node';
    f.rt.scriptPath =
      '/home/a/.growcodes/lib/node_modules/@grow-codes/cli/bin/growcodes.js';
    expect(await main(['update'], f.rt)).toBe(0);
    expect(f.stdout()).toContain(
      `Upgrade: run the installer again: ${INSTALLER_COMMANDS.unix}`,
    );
    expect(f.stdout()).not.toContain('npm install -g');
  });
});
