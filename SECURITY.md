# Security policy

## Reporting a vulnerability

Please report security problems **privately**, either with GitHub's
[private vulnerability reporting](https://github.com/grow-codes-packages/growcodes-cli/security/advisories/new)
or by email to [security@grow.codes](mailto:security@grow.codes). Do not open a public issue, pull
request or discussion for a suspected vulnerability.

Include as much of the following as you can:

- the affected version (`growcodes --version`) and how you installed it (installer, npm),
- your operating system and Node.js version,
- a description of the problem and its impact,
- steps to reproduce or a proof of concept,
- whether the problem is already public.

Never send real tokens (`grow_hat_…`, `grow_hrt_…`, `grow_hpt_…`, `grow_upk_…`), passwords or
customer data. Revoke any token that may have leaked in User Panel → Account → Connected AI.

## What to expect

| Step                                               | Target                                       |
| -------------------------------------------------- | -------------------------------------------- |
| Acknowledgement of your report                     | 3 working days                               |
| First assessment (accepted / declined, severity)   | 10 working days                              |
| Fix released for critical and high severity issues | as fast as possible, normally within 30 days |

We will keep you informed, agree a disclosure date with you, and credit you in the release notes and
the GitHub security advisory unless you prefer to stay anonymous.

## Supported versions

Only the latest minor release receives security fixes. Upgrade with `growcodes update`, the
installer or `npm install -g @grow-codes/cli@latest`.

## Scope

In scope: the code in this repository: the `growcodes` CLI, its installers (`install/`), the
skills pack (`skills/`) and the release workflows.

The Grow Codes service itself (`grow.codes`, `api.grow.codes`, `mcp.grow.codes`) is reported the
same way, to [security@grow.codes](mailto:security@grow.codes).

## How the CLI protects credentials

- Tokens are stored in the OS keychain, or in a `0600` file when no keychain is available.
- Tokens are never printed, written to logs or passed as command-line arguments to other
  programs; error output is redacted.
- The API URL must be `https` (plain `http` only for `localhost`).
- `growcodes connect` installs only skills pack files whose SHA-256 matches the pack manifest.
- The installers verify the release tarball against `SHA256SUMS` and install with
  `--ignore-scripts`.

If you find a way around any of these, that is a vulnerability. Please report it.
