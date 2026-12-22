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
    expect(p.opencodeConfigDir).toBe('/Users/u/.config/opencode');
    expect(p.opencodeConfig).toBe('/Users/u/.config/opencode/opencode.json');
    expect(p.opencodeSkillsDir).toBe('/Users/u/.config/opencode/skills');
    expect(p.copilotHome).toBe('/Users/u/.copilot');
    expect(p.copilotMcpConfig).toBe('/Users/u/.copilot/mcp-config.json');
    expect(p.copilotSkillsDir).toBe('/Users/u/.copilot/skills');
    expect(p.vscodeUserDir).toBe(
      '/Users/u/Library/Application Support/Code/User',
    );
    expect(p.vscodeMcpConfig).toBe(
      '/Users/u/Library/Application Support/Code/User/mcp.json',
    );
    expect(p.windsurfConfigDir).toBe('/Users/u/.codeium/windsurf');
    expect(p.windsurfMcpConfig).toBe(
      '/Users/u/.codeium/windsurf/mcp_config.json',
    );
    expect(p.windsurfSkillsDir).toBe('/Users/u/.codeium/windsurf/skills');
    expect(p.piHome).toBe('/Users/u/.pi/agent');
    expect(p.piMcpConfig).toBe('/Users/u/.pi/agent/mcp.json');
    expect(p.piSkillsDir).toBe('/Users/u/.pi/agent/skills');
    expect(p.kiloConfigDir).toBe('/Users/u/.config/kilo');
    expect(p.kiloConfig).toBe('/Users/u/.config/kilo/kilo.json');
    expect(p.kiloSkillsDir).toBe('/Users/u/.config/kilo/skills');
    expect(p.clineStorageDir).toBe(
      '/Users/u/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings',
    );
    expect(p.clineMcpConfig).toBe(
      '/Users/u/Library/Application Support/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
    );
    expect(p.clineSkillsDir).toBe('/Users/u/.cline/skills');
    expect(p.rooStorageDir).toBe(
      '/Users/u/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings',
    );
    expect(p.rooMcpConfig).toBe(
      '/Users/u/Library/Application Support/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json',
    );
    expect(p.rooSkillsDir).toBe('/Users/u/.roo/skills');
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
    expect(p.opencodeConfigDir).toBe('/xdg/opencode');
    expect(p.opencodeConfig).toBe('/xdg/opencode/opencode.json');
    expect(p.opencodeSkillsDir).toBe('/xdg/opencode/skills');
    expect(p.kiloConfigDir).toBe('/xdg/kilo');
    expect(p.kiloConfig).toBe('/xdg/kilo/kilo.json');
    expect(p.kiloSkillsDir).toBe('/xdg/kilo/skills');
    expect(p.vscodeUserDir).toBe('/xdg/Code/User');
    expect(p.vscodeMcpConfig).toBe('/xdg/Code/User/mcp.json');
    expect(p.clineMcpConfig).toBe(
      '/xdg/Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json',
    );
    expect(p.rooMcpConfig).toBe(
      '/xdg/Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json',
    );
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
    expect(p.opencodeConfigDir).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\opencode',
    );
    expect(p.opencodeConfig).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\opencode\\opencode.json',
    );
    expect(p.opencodeSkillsDir).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\opencode\\skills',
    );
    expect(p.copilotHome).toBe('C:\\Users\\u\\.copilot');
    expect(p.copilotMcpConfig).toBe('C:\\Users\\u\\.copilot\\mcp-config.json');
    expect(p.copilotSkillsDir).toBe('C:\\Users\\u\\.copilot\\skills');
    expect(p.vscodeUserDir).toBe('C:\\Users\\u\\AppData\\Roaming\\Code\\User');
    expect(p.vscodeMcpConfig).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\Code\\User\\mcp.json',
    );
    expect(p.windsurfConfigDir).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\codeium\\windsurf',
    );
    expect(p.windsurfMcpConfig).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\codeium\\windsurf\\mcp_config.json',
    );
    expect(p.windsurfSkillsDir).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\codeium\\windsurf\\skills',
    );
    expect(p.piHome).toBe('C:\\Users\\u\\.pi\\agent');
    expect(p.piMcpConfig).toBe('C:\\Users\\u\\.pi\\agent\\mcp.json');
    expect(p.piSkillsDir).toBe('C:\\Users\\u\\.pi\\agent\\skills');
    expect(p.kiloConfigDir).toBe('C:\\Users\\u\\AppData\\Roaming\\kilo');
    expect(p.kiloConfig).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\kilo\\kilo.json',
    );
    expect(p.kiloSkillsDir).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\kilo\\skills',
    );
    expect(p.clineMcpConfig).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\Code\\User\\globalStorage\\saoudrizwan.claude-dev\\settings\\cline_mcp_settings.json',
    );
    expect(p.clineSkillsDir).toBe('C:\\Users\\u\\.cline\\skills');
    expect(p.rooMcpConfig).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\Code\\User\\globalStorage\\rooveterinaryinc.roo-cline\\settings\\mcp_settings.json',
    );
    expect(p.rooSkillsDir).toBe('C:\\Users\\u\\.roo\\skills');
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
