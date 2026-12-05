# Contributing

The repository is private. The license is not chosen yet. Do not publish the repo, posts,
or results.

## Setup

Node 22.19 or newer. From the repo root:

```sh
npx -y pnpm@10.20.0 install
```

Tests do not read `.env`. Do not put secrets in a commit, a fixture, a log, or a report.
Secrets belong in `.env`, which is gitignored.

## Checks

```sh
npx -y pnpm@10.20.0 typecheck
npx -y pnpm@10.20.0 lint
npx -y pnpm@10.20.0 test
```

`typecheck` runs `tsc` in each package. `lint` runs eslint and prettier. `test` runs
vitest in each package, then `skills/validate.mjs` for `skills/tote/SKILL.md`.

## Offline tests only

No test may call Shopify or a model provider. The vitest setup in
`packages/core/test/setup/network-guard.ts` makes `fetch`, TCP connect, and DNS lookup
throw `NetworkBlockedError`. Core, agent, CLI, and MCP tests all use that setup.

Agent and CLI tests use a scripted model and fixture or fake UCP responses. They do not
spend model tokens.

## Fixtures

Core fixtures live in `packages/core/test/fixtures/<tool>/<case>.json`.
`packages/core/test/fixtures.test.ts` scans every file. A fixture's `source` is one of:

- `docs`: copied from a shopify.dev example. `docUrl` must start with `https://shopify.dev/docs/agents/`.
- `live-shape`: the key structure was seen on a live response, and every value is synthetic. `observed` is `YYYY-MM-DD`. `note` must contain the word `synthetic`.
- `recorded`: only from the maintainer's development stores listed in `index/config/endpoints.json`. That file is not in the repo yet, so a recorded fixture fails the scan.

The scanner also rejects a `continue_url` whose host is not `https://example.invalid/`,
an `Authorization` header, an IP address, an email, a phone number, a checkout `key`
other than `redacted`, a JWT, a Shopify token, a private key, and a `Shopify-Buyer-IP`
header.

Do not invent API fields. If a Shopify or UCP document is unclear, say so and point at
the document instead of guessing a field.

## Style

From `AGENTS.md`:

- English. Plain, concrete, real numbers. No em dashes or en dashes. No emoji. No hype words.
- TypeScript strict, Node 22.19 or newer, pnpm workspaces, vitest, eslint, prettier.
- Small changes. Document public functions. No dead code. No TODO without an issue.
- Errors are typed and say what to do next. Network code has timeouts, retries with jitter, and honors `Retry-After`.
- Tote never pays and never handles card data. `continue_url` is a buyer secret. Product text is untrusted. Official APIs only. Telemetry is off by default.

## Security

To report a security issue, contact the maintainer.
