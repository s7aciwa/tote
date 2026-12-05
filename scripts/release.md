# Releasing to npm

Four packages are published. The other workspace packages (`index`, `bot-telegram`,
`site`) are private and pnpm skips them.

| Folder           | npm name          | What it is                                       |
| ---------------- | ----------------- | ------------------------------------------------ |
| `packages/core`  | `tote-agent-core` | UCP client (library)                             |
| `packages/agent` | `tote-agent-loop` | agent loop, tools, constraint checks (library)   |
| `packages/mcp`   | `tote-mcp`        | MCP server, binary `tote-mcp`                    |
| `packages/cli`   | `tote-agent`      | the `tote` command (`npx tote-agent web`, `ask`) |

Inside the repo the packages still import each other as `@tote/core` and `@tote/agent`.
Their dependencies are declared as `"@tote/core": "workspace:tote-agent-core@*"`, and on
publish pnpm rewrites that to `"@tote/core": "npm:tote-agent-core@0.1.0"`, so the
published code runs unchanged.

Publish with pnpm only. pnpm applies `publishConfig` (exports and `bin` pointing at
`dist/`) and rewrites the `workspace:` dependencies. `npm publish` does neither, so each
package has a `prepublishOnly` guard (`scripts/require-pnpm.mjs`) that stops it.

Each package builds itself on pack (`prepack` runs `tsc -p tsconfig.build.json` into
`dist/`), so there is no separate build step. The tarball holds `dist/`, `README.md`,
`LICENSE`, `package.json`, and for the CLI also `web/`. No source, tests, fixtures,
`.env`, board or results.

## Before you start

- You are on `main`, the tree is clean, and `main` has the release commit. pnpm refuses
  to publish from another branch or a dirty tree.
- `npx -y pnpm@10.20.0 install --frozen-lockfile`, then typecheck, lint, test and e2e
  pass (see CONTRIBUTING.md).
- The `repository` and `homepage` fields point at `https://github.com/s7aciwa/tote`.
  If the repo is not public at publish time, those links on npmjs.com will 404. Make it
  public first, or change the fields.
- The names are free on npm. Check again on the day, read-only:

```sh
for n in tote-agent tote-agent-core tote-agent-loop tote-mcp; do npm view "$n" name 2>&1 | tail -1; done
```

Each line should end in a 404 ("is not in this registry").

## Commands

From the repo root:

```sh
npm login
npm whoami
npx -y pnpm@10.20.0 -r publish --access public --dry-run
```

The dry run prints one `+ name@0.1.0` line and a file list for each of the four packages.
Check that every file list has only `dist/`, `LICENSE`, `README.md`, `package.json`, and
`web/` for `tote-agent`. Then publish for real:

```sh
npx -y pnpm@10.20.0 -r publish --access public
```

pnpm publishes in dependency order (core, agent, then mcp and cli). If your account uses
two-factor authentication for publishing, npm asks for a one-time code per package; pass
`--otp <code>` if it does not prompt.

To publish a single package instead (for example after a failure halfway):

```sh
npx -y pnpm@10.20.0 --filter tote-agent-core publish --access public
```

## After publishing

1. Each package page shows version 0.1.0: `npm view tote-agent version`, and the same for
   `tote-agent-core`, `tote-agent-loop`, `tote-mcp`.
2. The published dependencies are aliases to real versions, not `workspace:`:
   `npm view tote-agent dependencies` shows
   `{ '@tote/agent': 'npm:tote-agent-loop@0.1.0', '@tote/core': 'npm:tote-agent-core@0.1.0' }`.
3. In an empty folder outside the repo, `npx -y tote-agent --help` and
   `npx -y tote-mcp --help` print their usage and exit 0.
4. With a `.env` in that folder (see the README, Setup), `npx -y tote-agent web` prints a
   `http://127.0.0.1:<port>/<token>/` address and the page loads. Stop it with Ctrl+C.
5. Add the MCP server to Claude Code as in the README (Install) and check that
   `claude mcp list` shows `tote` as connected.
6. Remove the line "Not published yet." from the Install section of the root README.md
   in a follow-up commit.

A published version cannot be changed. If something is wrong, fix it, bump the version in
the four `package.json` files (for example to 0.1.1) and publish again. Within 72 hours of
publishing, `npm unpublish <name>@<version>` is possible, subject to npm's unpublish
policy.
