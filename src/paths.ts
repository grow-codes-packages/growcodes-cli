/**
 * Per-OS locations of the CLI's own files and of each harness's config.
 * Every function takes the platform, environment and home directory as input
 * so Windows and macOS paths are unit-testable on any host.
 */
import path from 'node:path';
import { ENV } from './constants.js';

/** Inputs that decide where files live. */
export interface PathEnv {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  homedir: string;
}

/** Locations used by `growcodes connect <harness>`. */
export interface HarnessPaths {
  claudeDesktopConfig: string;
  claudeHome: string;
  /** Claude Code user config (`~/.claude.json`, or inside CLAUDE_CONFIG_DIR). */
  claudeCodeConfig: string;
  claudeSkillsDir: string;
  codexHome: string;
  codexConfig: string;
  codexSkillsDir: string;
  codexAgentsFile: string;
  /** Antigravity personal customizations: `~/.gemini/config`. */
  antigravityConfigDir: string;
  antigravityMcpConfig: string;
  antigravitySkillsDir: string;
  antigravityRulesDir: string;
  /** `~/.gemini/GEMINI.md`: held the always-on rules up to growcodes 0.4.2. */
  antigravityLegacyRulesFile: string;
  /** Pre-2.0 Antigravity locations, no longer read by the Antigravity App. */
  antigravityLegacyMcpConfig: string;
  antigravityLegacyWorkflowsDir: string;
  /** OpenCode config dir (`$XDG_CONFIG_HOME/opencode` or `~/.config/opencode` on POSIX; `%APPDATA%\opencode` on Windows). */
  opencodeConfigDir: string;
  opencodeConfig: string;
  opencodeSkillsDir: string;
  /** GitHub Copilot CLI home (`~/.copilot`). */
  copilotHome: string;
  copilotMcpConfig: string;
  copilotSkillsDir: string;
  /** VS Code user settings directory (`Code/User` under the OS app config root). */
  vscodeUserDir: string;
  vscodeMcpConfig: string;
  /** Windsurf config dir (`~/.codeium/windsurf` on POSIX; `%APPDATA%\codeium\windsurf` on Windows). */
  windsurfConfigDir: string;
  windsurfMcpConfig: string;
  windsurfSkillsDir: string;
  /** Pi agent home (`~/.pi/agent`). */
  piHome: string;
  piMcpConfig: string;
  piSkillsDir: string;
  /** Kilo config dir (`$XDG_CONFIG_HOME/kilo` or `~/.config/kilo` on POSIX; `%APPDATA%\kilo` on Windows). */
  kiloConfigDir: string;
  kiloConfig: string;
  kiloSkillsDir: string;
  /** Cline VS Code extension settings dir and global skills dir. */
  clineStorageDir: string;
  clineMcpConfig: string;
  clineSkillsDir: string;
  /** Roo Code VS Code extension settings dir and global skills dir. */
  rooStorageDir: string;
  rooMcpConfig: string;
  rooSkillsDir: string;
}

/**
 * Path helpers matching the target OS (backslashes on Windows).
 *
 * @param platform - Target platform.
 */
export function pathFor(platform: NodeJS.Platform): typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix;
}

/**
 * Windows roaming application data directory.
 *
 * @param p - Path inputs.
 */
function windowsAppData(p: PathEnv): string {
  return p.env.APPDATA || path.win32.join(p.homedir, 'AppData', 'Roaming');
}

/**
 * Per-user application config root (`%APPDATA%`, `~/Library/Application
 * Support`, `$XDG_CONFIG_HOME` or `~/.config`).
 *
 * @param p - Path inputs.
 */
export function appConfigRoot(p: PathEnv): string {
  const join = pathFor(p.platform).join;
  if (p.platform === 'win32') return windowsAppData(p);
  if (p.platform === 'darwin') {
    return join(p.homedir, 'Library', 'Application Support');
  }
  return p.env.XDG_CONFIG_HOME || join(p.homedir, '.config');
}

/**
 * XDG-style config root used by cross-platform CLI harnesses (OpenCode, Kilo):
 * `%APPDATA%` on Windows, `$XDG_CONFIG_HOME` or `~/.config` on Linux and macOS.
 *
 * @param p - Path inputs.
 */
function xdgConfigRoot(p: PathEnv): string {
  if (p.platform === 'win32') return appConfigRoot(p);
  const join = pathFor(p.platform).join;
  return p.env.XDG_CONFIG_HOME || join(p.homedir, '.config');
}

/**
 * Directory holding the CLI's config.json and the fallback token file.
 *
 * @param p - Path inputs.
 */
export function cliConfigDir(p: PathEnv): string {
  const override = p.env[ENV.configDir];
  if (override) return override;
  return pathFor(p.platform).join(appConfigRoot(p), 'growcodes');
}

/**
 * Claude Desktop config location for this OS. The Microsoft Store build keeps
 * its files under a virtualised `LocalCache` folder; pass it as
 * `msixRoamingDir` when it exists.
 *
 * @param p - Path inputs.
 * @param msixRoamingDir - Optional `...\LocalCache\Roaming` directory of the MSIX package.
 */
export function claudeDesktopConfigPath(
  p: PathEnv,
  msixRoamingDir?: string | null,
): string {
  const join = pathFor(p.platform).join;
  if (p.platform === 'win32' && msixRoamingDir) {
    return join(msixRoamingDir, 'Claude', 'claude_desktop_config.json');
  }
  return join(appConfigRoot(p), 'Claude', 'claude_desktop_config.json');
}

/**
 * All harness locations for this OS.
 *
 * @param p - Path inputs.
 * @param msixRoamingDir - Claude Desktop MSIX roaming dir on Windows, if any.
 */
export function harnessPaths(
  p: PathEnv,
  msixRoamingDir?: string | null,
): HarnessPaths {
  const join = pathFor(p.platform).join;
  const claudeHome = p.env.CLAUDE_CONFIG_DIR || join(p.homedir, '.claude');
  const codexHome = p.env.CODEX_HOME || join(p.homedir, '.codex');
  const gemini = join(p.homedir, '.gemini');
  const antigravityConfig = join(gemini, 'config');
  const antigravityLegacy = join(gemini, 'antigravity');
  const opencodeConfigDir = join(xdgConfigRoot(p), 'opencode');
  const copilotHome = join(p.homedir, '.copilot');
  const vscodeUserDir = join(appConfigRoot(p), 'Code', 'User');
  const windsurfConfigDir =
    p.platform === 'win32'
      ? join(appConfigRoot(p), 'codeium', 'windsurf')
      : join(p.homedir, '.codeium', 'windsurf');
  const piHome = join(p.homedir, '.pi', 'agent');
  const kiloConfigDir = join(xdgConfigRoot(p), 'kilo');
  const clineStorageDir = join(
    vscodeUserDir,
    'globalStorage',
    'saoudrizwan.claude-dev',
    'settings',
  );
  const rooStorageDir = join(
    vscodeUserDir,
    'globalStorage',
    'rooveterinaryinc.roo-cline',
    'settings',
  );
  return {
    claudeDesktopConfig: claudeDesktopConfigPath(p, msixRoamingDir),
    claudeHome,
    claudeCodeConfig: join(
      p.env.CLAUDE_CONFIG_DIR || p.homedir,
      '.claude.json',
    ),
    claudeSkillsDir: join(claudeHome, 'skills'),
    codexHome,
    codexConfig: join(codexHome, 'config.toml'),
    codexSkillsDir: join(codexHome, 'skills'),
    codexAgentsFile: join(codexHome, 'AGENTS.md'),
    antigravityConfigDir: antigravityConfig,
    antigravityMcpConfig: join(antigravityConfig, 'mcp_config.json'),
    antigravitySkillsDir: join(antigravityConfig, 'skills'),
    antigravityRulesDir: join(antigravityConfig, 'rules'),
    antigravityLegacyRulesFile: join(gemini, 'GEMINI.md'),
    antigravityLegacyMcpConfig: join(antigravityLegacy, 'mcp_config.json'),
    antigravityLegacyWorkflowsDir: join(antigravityLegacy, 'global_workflows'),
    opencodeConfigDir,
    opencodeConfig: join(opencodeConfigDir, 'opencode.json'),
    opencodeSkillsDir: join(opencodeConfigDir, 'skills'),
    copilotHome,
    copilotMcpConfig: join(copilotHome, 'mcp-config.json'),
    copilotSkillsDir: join(copilotHome, 'skills'),
    vscodeUserDir,
    vscodeMcpConfig: join(vscodeUserDir, 'mcp.json'),
    windsurfConfigDir,
    windsurfMcpConfig: join(windsurfConfigDir, 'mcp_config.json'),
    windsurfSkillsDir: join(windsurfConfigDir, 'skills'),
    piHome,
    piMcpConfig: join(piHome, 'mcp.json'),
    piSkillsDir: join(piHome, 'skills'),
    kiloConfigDir,
    kiloConfig: join(kiloConfigDir, 'kilo.json'),
    kiloSkillsDir: join(kiloConfigDir, 'skills'),
    clineStorageDir,
    clineMcpConfig: join(clineStorageDir, 'cline_mcp_settings.json'),
    clineSkillsDir: join(p.homedir, '.cline', 'skills'),
    rooStorageDir,
    rooMcpConfig: join(rooStorageDir, 'mcp_settings.json'),
    rooSkillsDir: join(p.homedir, '.roo', 'skills'),
  };
}
