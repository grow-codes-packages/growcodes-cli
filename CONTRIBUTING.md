# Contributing

Thank you for helping to improve the Grow Codes CLI and skills pack. By taking part you agree to
follow our [Code of Conduct](CODE_OF_CONDUCT.md). Security problems are reported privately, see
[SECURITY.md](SECURITY.md).

## Layout

| Path                            | What                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/`, `bin/`                  | the CLI (TypeScript, compiled to `dist/` with `tsc`)                                     |
| `test/`                         | vitest unit tests; `test/helpers.ts` has the fake runtime (fetch, keychain, subprocess)  |
| `skills/`                       | the skills pack: sources in `skills/src/`, generator in `skills/scripts/`, tests, output |
| `contract/harness.ts`           | vendored snapshot of the Platform harness contract (types, error codes, MCP tool names)  |
| `contract/platform-routes.json` | every Platform API route the CLI calls                                                   |
| `install/`                      | `install.sh` (Linux, macOS) and `install.ps1` (Windows)                                  |
| `scripts/`                      | smoke test, checksums, skills verification, OpenAPI contract check, packaging templates  |
| `packaging/`                    | Homebrew and Scoop templates (rendered into each release, not published yet)             |

The CLI has two runtime dependencies (`@modelcontextprotocol/sdk`, `zod`). Keep it that way unless
there is a strong reason; the skills pack has none.

## Checks

Run everything CI runs before you push:

```sh
npm ci
npm run check && npm run lint && npm test
npm run skills:check && npm run skills:test
npm run build && npm run smoke
npm run contract:openapi     # needs the network
```

CI runs these on Linux (x64 and arm64), macOS (Apple silicon and Intel) and Windows with Node.js 22
and 24, then installs the packed tarball through `install.sh` / `install.ps1` (and checks that a
tampered tarball is refused).

## The Platform contract

The CLI and the skills only use the public Grow Codes Platform API and MCP server. Two checks keep
them in line with the Platform:

1. **Harness contract snapshot.** `contract/harness.ts` is a copy of the Platform's harness
   contract. `test/contract.test.ts` fails when `src/wire-types.ts` differs from it, and
   `skills/test/pack.test.mjs` fails when `skills/src/tools.json` differs from its
   `HARNESS_MCP_TOOL_NAMES` or a skill uses a tool or error code that is not in it. When the
   Platform changes the contract, update the snapshot in the same pull request as the code that
   adapts to it.
2. **Routes vs. OpenAPI.** Every Platform API call the tests make must match a route in
   `contract/platform-routes.json` (checked after each test file by `test/setup-routes.ts`).
   `scripts/check-openapi.mjs` (CI job `contract`, weekly too) checks those routes against the
   published OpenAPI document. If the document cannot be fetched, the job warns and passes; a route
   that is missing from the document fails it.

## Skills pack

Edit `skills/src/` only, then `npm run skills:build` and commit the generated `claude/`, `codex/`,
`antigravity/`, `.claude-plugin/` and `manifest.json`. `skills/VERSION` (and `schemaVersion` in
`skills/src/tools.json`) is the version of the MCP tool schemas the skills are written for; bump it
when a tool is added, renamed or changes meaning. See [skills/README.md](skills/README.md).

## Pull requests

- Use a [Conventional Commits](https://www.conventionalcommits.org/) title (`feat: …`, `fix: …`,
  `docs: …`, `deps: …`, `ci: …`); pull requests are squash-merged.
- Add or update tests for every change in behaviour.
- Update `README.md` and `CHANGELOG.md` (section `Unreleased`) for user-visible changes.
- Never put tokens, passwords, customer data, internal hostnames or IP addresses in code, tests,
  fixtures or logs. Tests use made-up values such as `grow_hpt_test`.

## Releases

Releases are cut from `main` by a maintainer:

1. Open a pull request that sets `version` in `package.json` (and `package-lock.json`, with
   `npm version --no-git-tag-version X.Y.Z`) and moves the `Unreleased` notes in `CHANGELOG.md`
   under the new version. Merge it.
2. Tag the merge commit and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The `release` workflow checks that the tag equals the package version, runs the tests, packs the
   tarball and writes `SHA256SUMS`, then:
   - publishes `@grow-codes/cli` to npm with provenance: as a trusted publisher when the variable
     `NPM_TRUSTED_PUBLISHING` is `true`, else with the organization secret `NPM_TOKEN` (npm stops
     accepting it on 2027-02-28); skipped with a warning when neither is available,
   - creates the GitHub release `vX.Y.Z` with the tarball, `SHA256SUMS`, `latest.txt`, both
     installers and the Homebrew/Scoop manifests,
   - uploads `cli/X.Y.Z/…`, then `cli/install.sh`, `cli/install.ps1` and `cli/latest.txt` to
     `https://downloads.grow.codes` (repository secrets `GROWCODES_DOWNLOADS_R2_ACCESS_KEY_ID` and
     `GROWCODES_DOWNLOADS_R2_SECRET_ACCESS_KEY`, variable `GROWCODES_DOWNLOADS_R2_ACCOUNT_ID`;
     skipped with a warning when they are missing) and reads the files back through the public
     host.

A tag-driven release (rather than release-please) keeps the single package and its installers in
one reviewed version bump; the version on npm, GitHub and `downloads.grow.codes` is always the
tagged commit.
