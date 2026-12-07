/**
 * `growcodes update`: compares this version with the latest npm release.
 */
import { DEFAULT_NPM_REGISTRY, ENV, NPM_PACKAGE_NAME } from '../constants.js';
import { CliError, EXIT_CODES } from '../errors.js';
import { VERSION } from '../version.js';
import type { CommandDef } from './types.js';

/**
 * Compares two semver strings (prerelease sorts before release).
 *
 * @param a - Version.
 * @param b - Version.
 * @returns Negative when a < b, 0 when equal, positive when a > b.
 */
export function compareVersions(a: string, b: string): number {
  /** Splits a version into numbers and prerelease. */
  const parse = (v: string): { nums: number[]; pre: string | null } => {
    const [main, pre] = v.replace(/^v/, '').split('-', 2);
    return {
      nums: main.split('.').map((n) => Number.parseInt(n, 10) || 0),
      pre: pre ?? null,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (pa.pre === pb.pre) return 0;
  if (pa.pre === null) return 1;
  if (pb.pre === null) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

/** Update command. */
export const updateCommands: CommandDef[] = [
  {
    path: ['update'],
    summary: 'Check whether a newer growcodes is available',
    usage: 'update',
    async run(ctx) {
      const registry = (
        ctx.rt.env[ENV.npmRegistry] || DEFAULT_NPM_REGISTRY
      ).replace(/\/+$/, '');
      const url = `${registry}/${NPM_PACKAGE_NAME.replace('/', '%2f')}`;
      let latest: string | undefined;
      try {
        const response = await ctx.rt.fetch(url, {
          headers: { accept: 'application/vnd.npm.install-v1+json' },
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const doc = (await response.json()) as {
          'dist-tags'?: { latest?: string };
        };
        latest = doc['dist-tags']?.latest;
      } catch (error) {
        throw new CliError(
          `Cannot check for updates: ${(error as Error).message}`,
          'update_check_failed',
          EXIT_CODES.remote,
        );
      }
      if (!latest)
        throw new CliError(
          'The registry did not return a latest version',
          'update_check_failed',
          EXIT_CODES.remote,
        );
      const updateAvailable = compareVersions(latest, VERSION) > 0;
      const result = {
        current: VERSION,
        latest,
        updateAvailable,
        commands: {
          npm: `npm install -g ${NPM_PACKAGE_NAME}@latest`,
          homebrew: 'brew upgrade growcodes',
          scoop: 'scoop update growcodes',
          winget: 'winget upgrade GrowCodes.growcodes',
        },
      };
      ctx.out.result(result, () =>
        updateAvailable
          ? `growcodes ${latest} is available (you have ${VERSION}).\nUpgrade: ${result.commands.npm}\n(or brew upgrade growcodes / scoop update growcodes / winget upgrade GrowCodes.growcodes)`
          : `growcodes ${VERSION} is up to date.`,
      );
    },
  },
];
