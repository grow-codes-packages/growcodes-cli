import { describe, expect, it } from 'vitest';
import {
  appConfigRoot,
  claudeDesktopConfigPath,
  cliConfigDir,
  harnessPaths,
} from '../src/paths.js';

describe('cli config dir', () => {
  it('uses XDG_CONFIG_HOME or ~/.config on Linux', () => {
    expect(
      cliConfigDir({ platform: 'linux', env: {}, homedir: '/home/u' }),
    ).toBe('/home/u/.config/growcodes');
    expect(
      cliConfigDir({
        platform: 'linux',
        env: { XDG_CONFIG_HOME: '/x' },
        homedir: '/home/u',
      }),
    ).toBe('/x/growcodes');
  });

  it('uses Application Support on macOS', () => {
    expect(
      cliConfigDir({ platform: 'darwin', env: {}, homedir: '/Users/u' }),
    ).toBe('/Users/u/Library/Application Support/growcodes');
  });

  it('uses %APPDATA% on Windows with backslashes', () => {
    expect(
      cliConfigDir({
        platform: 'win32',
        env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
        homedir: 'C:\\Users\\u',
      }),
    ).toBe('C:\\Users\\u\\AppData\\Roaming\\growcodes');
    expect(
      appConfigRoot({ platform: 'win32', env: {}, homedir: 'C:\\Users\\u' }),
    ).toBe('C:\\Users\\u\\AppData\\Roaming');
  });

  it('honours GROWCODES_CONFIG_DIR', () => {
    expect(
      cliConfigDir({
        platform: 'win32',
        env: { GROWCODES_CONFIG_DIR: 'D:\\cfg' },
        homedir: 'C:\\Users\\u',
      }),
    ).toBe('D:\\cfg');
  });
});

describe('harness paths', () => {
  it('macOS', () => {
    const p = harnessPaths({
      platform: 'darwin',
      env: {},
      homedir: '/Users/u',
    });
    expect(p.claudeDesktopConfig).toBe(
      '/Users/u/Library/Application Support/Claude/claude_desktop_config.json',
    );
    expect(p.claudeSkillsDir).toBe('/Users/u/.claude/skills');
    expect(p.codexConfig).toBe('/Users/u/.codex/config.toml');
    expect(p.antigravityMcpConfig).toBe(
      '/Users/u/.gemini/config/mcp_config.json',
    );
    expect(p.antigravitySkillsDir).toBe('/Users/u/.gemini/config/skills');
    expect(p.antigravityRulesDir).toBe('/Users/u/.gemini/config/rules');
    expect(p.antigravityLegacyMcpConfig).toBe(
      '/Users/u/.gemini/antigravity/mcp_config.json',
    );
    expect(p.antigravityLegacyWorkflowsDir).toBe(
      '/Users/u/.gemini/antigravity/global_workflows',
    );
    expect(p.antigravityLegacyRulesFile).toBe('/Users/u/.gemini/GEMINI.md');
  });

  it('Linux honours XDG, CODEX_HOME and CLAUDE_CONFIG_DIR', () => {
    const p = harnessPaths({
      platform: 'linux',
      env: {
        XDG_CONFIG_HOME: '/xdg',
        CODEX_HOME: '/codex',
        CLAUDE_CONFIG_DIR: '/cl',
      },
      homedir: '/home/u',
    });
    expect(p.claudeDesktopConfig).toBe(
      '/xdg/Claude/claude_desktop_config.json',
    );
    expect(p.codexConfig).toBe('/codex/config.toml');
    expect(p.codexAgentsFile).toBe('/codex/AGENTS.md');
    expect(p.claudeSkillsDir).toBe('/cl/skills');
  });

  it('Windows uses %APPDATA% and %USERPROFILE% style paths', () => {
    const p = harnessPaths({
      platform: 'win32',
      env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
      homedir: 'C:\\Users\\u',
    });
    expect(p.claudeDesktopConfig).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\Claude\\claude_desktop_config.json',
    );
    expect(p.codexConfig).toBe('C:\\Users\\u\\.codex\\config.toml');
    expect(p.codexSkillsDir).toBe('C:\\Users\\u\\.codex\\skills');
    expect(p.antigravityMcpConfig).toBe(
      'C:\\Users\\u\\.gemini\\config\\mcp_config.json',
    );
    expect(p.antigravitySkillsDir).toBe(
      'C:\\Users\\u\\.gemini\\config\\skills',
    );
  });

  it('Windows Store Claude Desktop uses the MSIX roaming folder', () => {
    const roaming =
      'C:\\Users\\u\\AppData\\Local\\Packages\\Claude_abc\\LocalCache\\Roaming';
    expect(
      claudeDesktopConfigPath(
        { platform: 'win32', env: {}, homedir: 'C:\\Users\\u' },
        roaming,
      ),
    ).toBe(`${roaming}\\Claude\\claude_desktop_config.json`);
    expect(
      claudeDesktopConfigPath(
        { platform: 'darwin', env: {}, homedir: '/Users/u' },
        roaming,
      ),
    ).toBe(
      '/Users/u/Library/Application Support/Claude/claude_desktop_config.json',
    );
  });
});
