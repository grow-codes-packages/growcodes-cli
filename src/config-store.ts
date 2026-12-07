/**
 * Non-secret CLI settings in `<configDir>/config.json` (mode 0600).
 * Secrets live in the token store, never here.
 */
import path from 'node:path';
import { readJsonObject, writeFileAtomic } from './fs-utils.js';
import type { PlatformCredentialKind } from './wire-types.js';

/** Non-secret metadata about the stored credential of one API origin. */
export interface CredentialMeta {
  kind: PlatformCredentialKind;
  backend: string;
  expiresAt: string | null;
  scopes: string[];
  savedAt: string;
}

/** Shape of config.json. */
export interface CliConfig {
  apiUrl?: string;
  mcpUrl?: string;
  defaultProjectId?: string;
  credentials?: Record<string, CredentialMeta>;
}

/** Reads and writes config.json. */
export class ConfigStore {
  readonly file: string;

  /**
   * @param configDir - CLI config directory.
   */
  constructor(configDir: string) {
    this.file = path.join(configDir, 'config.json');
  }

  /**
   * Loads the config (empty when missing).
   */
  async load(): Promise<CliConfig> {
    return ((await readJsonObject(this.file)) ?? {}) as CliConfig;
  }

  /**
   * Applies a change and saves.
   *
   * @param mutate - Mutator applied to a copy of the current config.
   */
  async update(mutate: (config: CliConfig) => void): Promise<CliConfig> {
    const config = await this.load();
    mutate(config);
    await writeFileAtomic(
      this.file,
      `${JSON.stringify(config, null, 2)}\n`,
      0o600,
    );
    return config;
  }
}
