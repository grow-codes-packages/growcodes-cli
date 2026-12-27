/**
 * Real processes: stopping an agent must also end the programs it started
 * (on Windows an npm shim runs under cmd.exe, which does not pass a kill on).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { nodeAgentSpawner } from '../src/listen/agents.js';

/**
 * Polls until `probe` is true.
 *
 * @param probe - Condition.
 */
async function until(probe: () => boolean): Promise<boolean> {
  for (let i = 0; i < 150; i += 1) {
    if (probe()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/**
 * Whether a process exists.
 *
 * @param pid - Process id.
 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('nodeAgentSpawner', () => {
  it('ends the agent and the programs it started', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growcodes-spawner-'));
    const script = path.join(dir, 'agent.cjs');
    const pidFile = path.join(dir, 'pid');
    fs.writeFileSync(
      script,
      `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setInterval(() => {}, 1000);`,
    );
    const proc = nodeAgentSpawner(process.platform, () => null).spawn(
      {
        command: `"${process.execPath}" "${script}"`,
        args: [],
        shell: true,
        cwd: dir,
        env: process.env,
        stdin: '',
      } as never,
      path.join(dir, 'agent.log'),
    );
    const readPid = (): number =>
      fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
    expect(await until(() => readPid() > 0)).toBe(true);
    const grandchild = readPid();
    expect(alive(grandchild)).toBe(true);
    proc.kill(1_000);
    await proc.exited;
    expect(await until(() => !alive(grandchild))).toBe(true);
  });
});
