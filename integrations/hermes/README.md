# Hermes

Hermes copy of the Tote skill, and the `mcp_servers` block for `~/.hermes/config.yaml`. The instructions in `tote/SKILL.md` are the shared skill at `skills/tote/SKILL.md`. The only frontmatter added on this copy is `metadata.hermes`. `pnpm test:skills` fails when this body drifts from the shared skill.

Pages quoted below were fetched on 2026-11-20. Tote never pays and never handles card data. The names below are environment variable names. Put values in `~/.hermes/.env` or in the checkout `.env`, never in this file.

## Install the skill

https://hermes-agent.nousresearch.com/docs/user-guide/features/skills says "All skills live in `~/.hermes/skills/`". From the Tote checkout:

```sh
mkdir -p ~/.hermes/skills
cp -R integrations/hermes/tote ~/.hermes/skills/tote
```

The directory tree on that page nests each skill under a category (`mlops/axolotl/SKILL.md`). This copy is `tote/SKILL.md` directly under `~/.hermes/skills/`. The page does not say a category directory is required. Not verified: that Hermes indexes a skill with no category directory. The same folder also fits at `~/.hermes/skills/shopping/tote/`. `name` stays `tote`.

Project skills, same page. Launched inside a git checkout, Hermes looks in `<project-root>/.hermes/skills/` and `<project-root>/.agents/skills/`. "Hermes does not auto-load them from arbitrary cloned repos." The first run in a repo that has project skills prints a notice to run `hermes skills trust`. Revoke with `hermes skills untrust`. "Trusted roots are stored in `skills.trusted_project_dirs` in `~/.hermes/config.yaml`."

```sh
mkdir -p .hermes/skills
cp -R integrations/hermes/tote .hermes/skills/tote
hermes skills trust
```

Precedence on that page: `project → local (~/.hermes/skills/) → skills.create_dir → external_dirs`.

## Frontmatter

https://hermes-agent.nousresearch.com/docs/user-guide/features/skills shows this conditional-activation line:

```yaml
requires_toolsets: [terminal]
```

The comment on the page is "Show ONLY when these toolsets are available". The table on the same page says `requires_toolsets` means the skill "is hidden when the listed toolsets are unavailable. Shown when they're present."

This copy sets that list to `terminal` because the body tells the agent to run `node`. https://hermes-agent.nousresearch.com/docs/developer-guide/creating-skills puts the same key under `metadata.hermes`, next to `tags`, `related_skills`, `requires_tools`, `fallback_for_toolsets`, `fallback_for_tools`, `config`, and `blueprint`. This copy sets none of those other keys.

`required_environment_variables` is on that English creating-skills page. Each entry has `name` (required), and optional `prompt`, `help`, and `required_for`. The key sits beside `metadata`, not under `metadata.hermes`. This copy leaves it unset. The page says Hermes prompts for a missing value when the skill loads in the local CLI, and stores it for the skill. Tote reads `TOTE_AGENT_PROFILE_URL`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, and `TOTE_BUYER_IP` from the checkout `.env` (`packages/mcp/README.md`). The MCP block below is the `${VAR}` path for Hermes.

The creating-skills example also has top-level `version`, `author`, and `platforms`. This copy keeps the shared fields: `name`, `description`, `license`, `compatibility`, and `metadata` with `version` plus `hermes`. Not verified: whether Hermes reads `metadata.version`.

`agents/openai.yaml` is the Codex sidecar. It stays on `skills/tote/` and is not part of this copy.

## MCP server

https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp says "Hermes reads MCP config from `~/.hermes/config.yaml` under `mcp_servers`" and says to add a server to that file.

https://hermes-agent.nousresearch.com/docs/reference/mcp-config-reference shows the root shape as a stdio server (`command`, `args`, `env`) and, in a comment `# OR`, an HTTP server (`url`, `headers`). Use one `tote` entry, either the stdio block or the HTTP block.

Quotes from that reference:

| Field | Quote |
| --- | --- |
| `command` | "Executable to launch" (stdio) |
| `args` | "Arguments for the subprocess" (stdio) |
| `env` | "Environment passed to the subprocess" (stdio) |
| `url` | "Remote MCP endpoint" (HTTP) |
| `headers` | "Headers for remote server requests" (HTTP) |
| `trust` | "Trust tier: `full` (default) or `untrusted`." "On an `untrusted` server, every write-capable tool call (any tool without a `readOnlyHint: true` annotation) requires user approval through the standard approval surface before it runs." |
| `timeout` | "Tool call timeout in seconds (default: `300`)" |
| `connect_timeout` | "Initial connection timeout in seconds (default: `60`)" |
| `supports_parallel_tool_calls` | "Allow tools from this server to run concurrently" |
| `transport` | "Set to `sse` to use the SSE transport instead of Streamable HTTP" (HTTP) |

The same `trust` cell says the prompt offers Allow Once, Session, and Always. Always is "written to `command_allowlist` as `mcp:<server>/<tool>`". "Unrecognized values are treated as `untrusted` (fail-closed)". "YOLO and `approvals.mode: off` skip this prompt" (`/yolo` for that chat, `--yolo` for that process, `approvals.mode: off` for that profile). `readOnlyHint` is described as "a server-supplied hint".

The root example on that page sets `timeout: 120` and `supports_parallel_tool_calls: false`. The `timeout` table cell says the default is `300`. The `supports_parallel_tool_calls` cell states no default. These snippets leave both unset. Which value a running Hermes applies is not verified.

`cwd` is quoted from the features page above, where the common-keys table calls it "Working directory for the stdio server process." It is not in the reference table.

Secrets, same reference: "String values anywhere in a server entry (`env`, `headers`, `args`, `url`, …) may reference environment variables with `${VAR}` or the Cursor-style SecretRef form `${env:VAR}`." "put the secret in `~/.hermes/.env`." A stdio `env` value that is only one reference to an unset variable is omitted, and the child does not receive the placeholder text. In a remote `url` or `headers`, an unset reference fails closed. The status line is `MCP server 'name': ${VAR} in url/headers is not set in this profile's .env or secret source`.

`packages/mcp/README.md`: `start_request`, `search`, `get_product`, and `compare` are `readOnlyHint: true`. `build_cart` and `start_checkout` are `readOnlyHint: false`. `trust: untrusted` is what makes Hermes ask before those two. `tote-mcp` reads `.env` from the current directory, then from the repo root. A variable already set in the process environment wins over that file.

Stdio. `/path/to/tote` is the checkout path. `node` is Node.js 22.19 or later.

```yaml
mcp_servers:
  tote:
    command: "node"
    args: ["/path/to/tote/packages/mcp/bin/tote-mcp.js"]
    cwd: "/path/to/tote"
    env:
      TOTE_AGENT_PROFILE_URL: "${TOTE_AGENT_PROFILE_URL}"
      SHOPIFY_CLIENT_ID: "${SHOPIFY_CLIENT_ID}"
      SHOPIFY_CLIENT_SECRET: "${SHOPIFY_CLIENT_SECRET}"
      TOTE_BUYER_IP: "${TOTE_BUYER_IP}"
    trust: untrusted
```

With `cwd` set to the checkout, `tote-mcp` reads that directory's `.env`. The `env` map is the `${VAR}` form from the reference, for a name that must be forwarded from `~/.hermes/.env`. An unset name on that map is dropped, so the checkout `.env` still applies for that name.

Loopback HTTP. Start the server yourself:

```sh
node /path/to/tote/packages/mcp/bin/tote-mcp.js --http --port 8765
```

`packages/mcp/README.md` documents the URL `http://127.0.0.1:8765/mcp`. `--host` accepts only `127.0.0.1` and `::1`.

```yaml
mcp_servers:
  tote:
    url: "http://127.0.0.1:8765/mcp"
    trust: untrusted
```

Start that process from the checkout so it reads the checkout `.env`. `transport` is left unset. The reference says to set `transport: sse` when the endpoint is SSE instead of Streamable HTTP. Tote's HTTP server is Streamable HTTP, and this entry has no `headers`. The reference `${VAR}` form is how a header would be filled. Tote's loopback server does not read an `Authorization` header.

`trust: full` is the default, and with that default Hermes does not ask before each MCP call. YOLO and `approvals.mode: off` skip the prompt that `untrusted` would show.

## Not verified

- `destructiveHint`, `idempotentHint`, and `openWorldHint` as approval drivers. The trust text names `readOnlyHint`.
- The default of `supports_parallel_tool_calls`. The table states none. The root example sets `false`.
- Whether the timeout that applies is the table default `300` or the root example's `120`.
- Whether `~/.hermes/skills/tote/` is indexed with no category directory.
- Whether Hermes reads `metadata.version`.
- Whether one entry that sets both `command` and `url` is rejected. The root shape presents the two shapes as alternatives.
- Nous Research terms on shopping or payment. This note does not invent a prohibition.
