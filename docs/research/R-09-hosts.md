# Research R-09: How agent hosts load skills and MCP servers

Date of access: 2026-11-20
Author: scout (team Tote)

Input for T-07 (MCP server README), T-08 (`skills/tote`), T-11 (Hermes), and T-12 (OpenClaw). Official docs and repos only. Quotes are one sentence. Anything not read on this date is marked not verified. This note is not a legal review.

## Question

For Claude Code, OpenAI Codex CLI, Gemini CLI, Hermes, and OpenClaw: what file layout and frontmatter does a skill need, where does each host look, how do you add a stdio server and a local Streamable HTTP server without putting a secret in the config file, does the host ask before each MCP tool call, and do `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` change that? Do host terms limit a shopping tool that stops at a merchant `continue_url`?

## Short answer

All five products exist under the names on the task card. No rename was found on the pages read on 2026-11-20.

| Host | Exists | Skill root a dev should target | MCP config a dev should target | Asks before every MCP call by default? |
| --- | --- | --- | --- | --- |
| Claude Code | Yes | Project `.claude/skills/<name>/SKILL.md`. Personal `~/.claude/skills/`. | `claude mcp add`, project `.mcp.json`, or `~/.claude.json`. | No. On v2.1.283 or later, interactive terminal and VS Code sessions start in auto mode, which the docs describe as "Everything, with background safety checks." |
| Codex CLI | Yes | Current skills page: repo `.agents/skills/` and user `$HOME/.agents/skills`. | `~/.codex/config.toml`, or `.codex/config.toml` in a trusted project. | Not stated for an unset `default_tools_approval_mode`. Shell approval is a separate setting. |
| Gemini CLI | Yes | Workspace `.gemini/skills/` (folder must be trusted) or user `~/.gemini/skills/`. | `mcpServers` in `~/.gemini/settings.json` or `.gemini/settings.json`. | Yes in the default approval mode: "Prompt for approval on each tool call." `trust: true` on a server turns that off for that server. |
| Hermes Agent (Nous Research) | Yes | User `~/.hermes/skills/`. Project `<repo>/.hermes/skills/` or `<repo>/.agents/skills/` loads only after `hermes skills trust`. | `mcp_servers` in `~/.hermes/config.yaml`. | No. `trust` defaults to `full`. `untrusted` prompts for every tool that lacks `readOnlyHint: true`. |
| OpenClaw | Yes. Docs host used here is `docs.openclaw.ai`. | Highest file-backed tier: `<workspace>/skills`. | `mcp.servers` in OpenClaw config. CLI: `openclaw mcp add`. | The documented per-call MCP approval control is the Codex projection. The default full-permission posture does not prompt. No page read here says the embedded non-Codex agent prompts before each MCP call. |

Shared skill file: one `SKILL.md` that uses only the six Agent Skills fields (`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`). Host-only keys go in `metadata`, in a sidecar, or in a host-specific copy.

## Shared skill format

Source: https://agentskills.io/specification (fetched 2026-11-20).

A skill is a directory. `SKILL.md` is required. Optional conventions are `scripts/`, `references/`, and `assets/`. The spec says: "The `SKILL.md` file must contain YAML frontmatter followed by Markdown content."

| Field | Required | Constraint |
| --- | --- | --- |
| `name` | Yes | 1 to 64 characters. Lowercase letters, digits, hyphens. Must not start or end with a hyphen, must not contain `--`, and must match the parent directory name. |
| `description` | Yes | 1 to 1024 characters, non-empty. |
| `license` | No | License name or a bundled license file. |
| `compatibility` | No | Max 500 characters. |
| `metadata` | No | Map of string keys to string values. |
| `allowed-tools` | No | Space-separated tool list. Marked experimental. |

Progressive disclosure on the same page: metadata is about 100 tokens at startup, the body should stay under 5,000 tokens, and "Keep your main `SKILL.md` under 500 lines." A skill calls a CLI by telling the agent to run a file under `scripts/`. The spec does not define an MCP server declaration. `allowed-tools` is the experimental hook for pre-approved tools. The spec does not say hosts must honor it.

MCP tool annotations, separate from skills: https://modelcontextprotocol.io/specification/2025-11-25/schema (fetched 2026-11-20), type `ToolAnnotations`.

| Hint | Meaning on that page | Default |
| --- | --- | --- |
| `readOnlyHint` | If true, the tool does not modify its environment. | false |
| `destructiveHint` | If true, the tool may perform destructive updates. If false, updates are additive. Meaningful only when `readOnlyHint` is false. | true |
| `idempotentHint` | Same arguments again have no additional effect. Meaningful only when `readOnlyHint` is false. | false |
| `openWorldHint` | If true, the tool may interact with external entities (a web search is open; a memory tool is not). | true |

The same page says: "Clients should never make tool use decisions based on ToolAnnotations received from untrusted servers."

## Claude Code

Docs: https://code.claude.com/docs/en/skills and https://code.claude.com/docs/en/mcp (both fetched 2026-11-20). Permission modes: https://code.claude.com/docs/en/permission-modes (fetched 2026-11-20).

Current name: Claude Code. No newer name on these pages.

### Skill format

Claude Code follows Agent Skills and adds its own frontmatter. The skills page says: "All fields are optional. Only `description` is recommended so Claude knows when to use the skill." If the opening `---` is not line 1, the whole file is treated as content. If the YAML does not parse, the skill still loads with no fields set. `name` defaults to the directory name. Boolean fields accept `yes`, `no`, `on`, `off`, `1`, `0`, plus `true` and `false`, any case. Unrecognized fields are ignored.

Claude Code-only keys include `allowed-tools`, `disallowed-tools`, `when_to_use`, `argument-hint`, `arguments`, `disable-model-invocation`, `user-invocable`, `model`, `effort`, `context`, `agent`, `background`, `hooks`, `paths`, and `shell`, plus the spec fields. The same page limits claude.ai uploads, the Skills API, and `package_skill.py` from `anthropics/skills` to `name`, `description`, `license`, `compatibility`, `metadata`, and `allowed-tools`. Other keys fail with: "Unexpected key(s) in SKILL.md frontmatter: argument-hint. Allowed properties are: allowed-tools, compatibility, description, license, metadata, name."

| Scope | Path |
| --- | --- |
| Enterprise | `.claude/skills/<name>/SKILL.md` in the managed settings directory |
| Personal | `~/.claude/skills/<name>/SKILL.md` (not Cowork or cloud sessions) |
| Project | `.claude/skills/<name>/SKILL.md` |
| Nested | `<subdir>/.claude/skills/<name>/SKILL.md` |
| Plugin | `<plugin>/skills/<name>/SKILL.md`, invoked as `/plugin-name:skill-name` |

Older `.claude/commands/*.md` still works, with the same frontmatter except `name` and `paths`. A skill folder can also be a plugin if it contains `.claude-plugin/plugin.json`, and that plugin can ship MCP servers. In a project's `.claude/skills/`, that requires the workspace trust dialog.

Calling a CLI: dynamic context injection runs a shell command before Claude sees the body (`!`command``). `${CLAUDE_SKILL_DIR}` is the directory that contains `SKILL.md`. The skills page says Claude Code substitutes `${CLAUDE_SKILL_DIR}` and `${CLAUDE_PROJECT_DIR}` in the markdown and in Bash rules in `allowed-tools`, "so the script runs without prompting" when the rule matches. A skill does not declare an MCP server in frontmatter. MCP tools are named `mcp__<server>__<tool>`.

Size: the skills page repeats "Keep `SKILL.md` under 500 lines." Invoked skill content stays in the conversation. After compaction, Claude Code re-attaches the first 5,000 tokens of each skill, with a combined budget of 25,000 tokens. No hard byte cap was found on the pages read. Listing-budget settings exist (`skillListingBudgetFraction`); the numeric default was not copied here.

### MCP config

HTTP, including a local Streamable HTTP server: `claude mcp add --transport http <name> <url>`. In JSON, `type` accepts `streamable-http` as an alias for `http`. An entry with `url` and no `type` is an error: Claude Code reads a missing `type` as stdio and skips the server.

Stdio: `claude mcp add --transport stdio <name> -- <command> [args...]`. Everything after `--` is the server command. `--env KEY=value` writes the value into the saved config. That is not the no-secret path.

Scopes: local (default) in `~/.claude.json` under the project; project `.mcp.json` (needs workspace trust; a clone cannot approve its own servers); user `~/.claude.json`. A project server stays at "Pending approval" until the user runs `claude` and trusts the folder.

Secrets: `${VAR}` expands in `command`, `args`, `env`, `url`, and `headers`. A missing variable with no `:-default` warns and leaves the text unexpanded. Some credential variables in a remote `url` or `headers` read as empty. `headersHelper` generates headers at connect time so the secret is not stored. `--header "Authorization: Bearer ..."` puts the token in the command and the saved config. Claude Code sets `CLAUDE_PROJECT_DIR` in the spawned stdio server's environment.

Example shape for a local HTTP server, secret not stored (placeholder names only):

```json
{
  "mcpServers": {
    "tote": {
      "type": "http",
      "url": "http://127.0.0.1:PORT/mcp",
      "headersHelper": "print-tote-headers"
    }
  }
}
```

Stdio shape, value taken from the environment:

```json
{
  "mcpServers": {
    "tote": {
      "type": "stdio",
      "command": "tote",
      "args": ["mcp"],
      "env": { "TOTE_KEY": "${TOTE_KEY}" }
    }
  }
}
```

`type: "ws"` is WebSocket, not Streamable HTTP.

### Tool approval

Manual mode's config value is `default`. Without a prompt it allows "Reads only." The permission-modes page says Manual mode "stops and asks you before most actions that edit files, run shell commands, or reach the network." MCP tools are not named in the "Reads only" cell. Whether `readOnlyHint` alone skips that Manual prompt was not stated.

On Claude Code v2.1.283 or later, auto mode is the built-in starting mode for interactive terminal and VS Code sessions. The mode table describes auto as "Everything, with background safety checks." A classifier reviews actions instead of the user. The page fetched here does not list MCP tools in the classifier's review set. Not verified: whether a normal MCP call prompts the user in auto mode.

A server can force a person to approve one tool every time by setting `_meta["anthropic/requiresUserInteraction"]` to JSON boolean `true` on that tool's `tools/list` entry (documented on the MCP page). The prompt still appears in `acceptEdits`, `auto`, and `bypassPermissions`, has no "don't ask again," and allow rules do not skip it. `dontAsk` denies the call.

Annotation honor, from the MCP page:

| Hint | What Claude Code documents |
| --- | --- |
| `readOnlyHint: true` | The tool changes nothing. Calls run in parallel with other read-only calls. Claude Code may repeat a call that was pending when an HTTP connection closed. |
| `idempotentHint: true` | The tool can change something, and calling it again with the same arguments is safe. Used for that one retry. |
| `destructiveHint` | Not described as an approval switch on the MCP or permissions pages read. |
| `openWorldHint` | Not described as an approval switch on those pages. |

Allow rules use `mcp__<server>__<tool>` or `mcp__<server>__*`. Settings files skip `mcp__` rules that contain parentheses.

## OpenAI Codex CLI

Pages requested: https://developers.openai.com/codex/skills, https://developers.openai.com/codex/mcp, and https://developers.openai.com/codex/agent-approvals-security. On 2026-11-20 those URLs returned the current text under `learn.chatgpt.com` (`/docs/build-skills`, `/docs/extend/mcp`, `/docs/agent-approvals-security`). Cite the `developers.openai.com` URLs. The CLI and the IDE extension share `config.toml`.

Current name: Codex CLI. No newer name on these pages.

### Skill format

The skills page says: "A skill is a directory with a `SKILL.md` file plus optional scripts and references. The `SKILL.md` file must include `name` and `description`." Optional `agents/openai.yaml` sets UI metadata, `policy.allow_implicit_invocation` (default true), and MCP tool dependencies.

| Scope | Path on the page fetched 2026-11-20 |
| --- | --- |
| Repo | `.agents/skills` in every directory from the working directory up to the repository root |
| User | `$HOME/.agents/skills` |
| Admin | `/etc/codex/skills` |
| System | Bundled with Codex (`skill-creator`, `skill-installer`). No directory path is published. |

The same page says Codex supports symlinked skill folders. Enable or disable with `[[skills.config]]` in `~/.codex/config.toml` (`path` or `name`, plus `enabled`). Restart after editing that file. A trusted project's `.codex/config.toml` can set `[skills.bundled] enabled = false`.

A search index of https://developers.openai.com/codex/skills/create-skill still shows `~/.codex/skills/`, `.codex/skills/`, `name` at most 100 characters, and `description` at most 500 characters. Opening that URL on 2026-11-20 landed on the skills page above, which does not state those paths or those caps. Treat `~/.codex/skills` and the 100/500 caps as not confirmed on the current page.

Listing budget: "at most 2% of the model's context window, or 8,000 characters when the context window is unknown." `skills.max_context_tokens` can raise that up to 10,000 tokens. Codex shortens descriptions first. The full `SKILL.md` loads only when the skill is selected.

Calling a CLI: put the program under `scripts/` and tell Codex to run it. Skill-script approval is its own granular approval category. Calling MCP: declare it in `agents/openai.yaml`, not in `SKILL.md`:

```yaml
dependencies:
  tools:
    - type: "mcp"
      value: "tote"
      description: "Tote shopping tools"
      transport: "streamable_http"
      url: "http://127.0.0.1:PORT/mcp"
```

The published example uses `https://developers.openai.com/mcp`. The fields are `type`, `value`, `description`, `transport`, and `url`.

### MCP config

File: `~/.codex/config.toml`. Project `.codex/config.toml` loads only when the project is trusted. CLI: `codex mcp add <name> -- <command>` and `codex mcp add <name> --url <url>`.

Stdio keys: `command`, `args`, `env` (inline values, so a secret here is in the file), `env_vars` (names to forward, not the values), `cwd`. The page shows `env_vars = ["LOCAL_TOKEN"]` and an object form `{ name = "REMOTE_TOKEN", source = "remote" }`. `source = "remote"` reads the remote executor and needs a remote MCP stdio setup. For a local server, a plain name reads Codex's local environment. That is the no-secret path.

Streamable HTTP: `url` is required. The page includes `url = "http://localhost:3000/mcp"`. `bearer_token_env_var` is an environment variable name whose value is sent as `Authorization` bearer. `env_http_headers` maps header names to environment variable names. `http_headers` stores static values in the file. `http_headers_helper` is a local command that prints JSON headers.

```toml
[mcp_servers.tote]
url = "http://127.0.0.1:PORT/mcp"
bearer_token_env_var = "TOTE_KEY"

[mcp_servers.tote_stdio]
command = "tote"
args = ["mcp"]
env_vars = ["TOTE_KEY"]
```

Do not put a token in `env` or `http_headers`.

### Tool approval

Per server, `default_tools_approval_mode` accepts `auto`, `prompt`, `writes`, and `approve`. The page says the `writes` mode "prompts for tools that aren't marked read-only." `tools.<tool>.approval_mode` overrides one tool. The unset default for `default_tools_approval_mode` is not stated on the page read. Not verified: whether Codex prompts before every MCP call when that key is absent.

Shell `approval_policy` is separate (`on-request`, `never`, granular, and a retired `untrusted` value that can stop the client from starting).

The approvals page fetched 2026-11-20 says: "Destructive app/MCP tool calls always require approval when the tool advertises a destructive annotation (unless the tool advertises a read annotation, which takes priority)." An older search-index copy of the same URL says the opposite (a destructive annotation wins even if a read-only hint is also set). Use the sentence fetched on this date.

The OpenAI API reference (https://developers.openai.com/api/reference/resources/beta/, fetched via search 2026-11-20) says an MCP tool annotated with `readOnlyHint` matches a `read_only` approval filter. `idempotentHint` and `openWorldHint` were not found as Codex approval drivers on the pages read.

## Gemini CLI

Docs host: https://geminicli.com. Skills: https://geminicli.com/docs/cli/skills/ and https://geminicli.com/docs/cli/tutorials/skills-getting-started/. MCP: https://geminicli.com/docs/tools/mcp-server. Settings: https://geminicli.com/docs/cli/settings/ and https://geminicli.com/docs/reference/configuration. Policy: https://geminicli.com/docs/reference/policy-engine. All fetched 2026-11-20. The GitHub tree `google-gemini/gemini-cli` was not reconciled against these pages.

Current name: Gemini CLI. No newer name on these pages.

### Skill format

`SKILL.md` is the only required file. Recommended extras: `scripts/`, `references/`, `assets/`. The getting-started page says a file is silently skipped if `name` or `description` is missing, if the `---` delimiters are absent, or if any text, including a blank line, precedes the opening `---`. The filename must be exactly `SKILL.md`. `name` should match the directory. The skill's displayed name comes from `name`, not from the directory. Characters `: \ / < > * ? " |` in `name` are replaced with `-`. Discovery of a hand-written tree is one directory deep (`<skills>/<name>/SKILL.md`). Files nested deeper than that are not discovered.

| Tier (low to high) | Path |
| --- | --- |
| Built-in | Shipped with Gemini CLI |
| Extensions | Skills bundled in installed extensions |
| User | `~/.gemini/skills/` or `~/.agents/skills/` |
| Workspace | `.gemini/skills/` or `.agents/skills/` |

Within the user tier and within the workspace tier, `.agents/skills/` wins over `.gemini/skills/`. Workspace skills load only when the folder is trusted (`/trust`, then restart). User skills are not trust-gated. Activation calls `activate_skill` and shows a confirmation that names the skill and the directory it will be allowed to read. The body can tell the model to run `scripts/`. No published byte or token cap was found. Best practice on https://geminicli.com/docs/cli/skills-best-practices/ is metadata about 100 words, body under 5,000 words.

### MCP config

`mcpServers` in `settings.json`. User file: `~/.gemini/settings.json`. Workspace file: `.gemini/settings.json`.

Stdio uses `command`, `args`, `env`, `cwd`. Env values expand `$VAR_NAME` or `${VAR_NAME}` (and `%VAR_NAME%` on Windows). The tutorial example is `"API_KEY": "$MY_API_TOKEN"` and `"GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_PERSONAL_ACCESS_TOKEN}"`. The file holds the reference, not the secret.

Streamable HTTP uses `httpUrl` (the page's example shape is an HTTP URL). SSE uses `url`. `headers` is a static map, so a bearer token there is in the file. `timeout` defaults to 600,000 ms. `trust` defaults to false. The MCP page says: "When true, bypasses all tool call confirmations for this server." Leave `trust` false for Tote. Precedence when `command`, `url`, and `httpUrl` are all set was not re-read. Set only one.

```json
{
  "mcpServers": {
    "tote": {
      "httpUrl": "http://127.0.0.1:PORT/mcp",
      "headers": { "Authorization": "Bearer ${TOTE_KEY}" },
      "trust": false
    }
  }
}
```

Header expansion uses the same `$VAR` / `${VAR}` forms in the `env` section of that page. Whether `headers` expands variables the same way as `env` was not a separate sentence on the extract read. If a header must not risk a literal, pass the secret through a stdio server's `env` reference instead. Not verified: header-value expansion.

### Tool approval

https://geminicli.com/docs/reference/configuration states `--approval-mode default` means "Prompt for approval on each tool call." `auto_edit` auto-approves edit tools only. `yolo` approves all. `general.defaultApprovalMode` defaults to `"default"`.

The policy engine (https://geminicli.com/docs/reference/policy-engine) decides `allow`, `deny`, or `ask_user`. A rule can match `toolAnnotations`. The only example on that page is `toolAnnotations = { readOnlyHint = true }`. `destructiveHint`, `idempotentHint`, and `openWorldHint` were not shown as match keys. Not verified: that Gemini honors those three.

## Hermes Agent

Docs: https://hermes-agent.nousresearch.com/docs/ (index fetched 2026-11-20). The product is "Hermes Agent" by Nous Research. No newer name on that page. Repo linked from the docs: https://github.com/NousResearch/hermes-agent (not cloned, not installed).

### Skill format

Skills follow agentskills.io. The docs index says they are portable. User skills live in `~/.hermes/skills/`. A fresh install copies bundled skills there. `hermes skills install` copies a skill into that tree.

Project scope, from https://hermes-agent.nousresearch.com/llms-full.txt (fetched 2026-11-20): when launched inside a git checkout, Hermes looks in `<project-root>/.hermes/skills/` and `<project-root>/.agents/skills/`. It does not load them until `hermes skills trust` (revoke with `hermes skills untrust`). Trusted roots are `skills.trusted_project_dirs` in `~/.hermes/config.yaml`. Precedence on that page: `project`, then local `~/.hermes/skills/`, then `skills.create_dir`, then `external_dirs`.

Creating a skill: https://hermes-agent.nousresearch.com/docs/developer-guide/creating-skills (fetched 2026-11-20). The example frontmatter has `name`, `description`, `version`, `author`, `license`, `platforms`, and `metadata.hermes` (`tags`, `requires_toolsets`, `requires_tools`, and related keys). The page shows `name` and `description`. It does not say a missing `name` fails the load. Not verified: hard failure when `name` or `description` is absent. A character cap for `description` was not on the pages read. The `/learn` 60-character house style from an earlier pass was not re-opened. Do not treat 60 as a host limit.

Layout in the working-with-skills guide: `SKILL.md`, `references/`, `templates/`, `scripts/`. Calling a CLI: the body tells the agent to run a command, or the skill sets `metadata.hermes.requires_toolsets: [terminal]`. Shell snippets of the form `` !`command` `` exist and are off by default, because they run on the host without approval. `required_environment_variables` is documented on the Chinese skills page; the English creating-skills extract read here did not repeat that key. Not verified on the English page.

No field was found that makes a skill register an MCP server. The skill text can name tools from a server already in `config.yaml`.

### MCP config

https://hermes-agent.nousresearch.com/docs/reference/mcp-config-reference (fetched 2026-11-20). File: `~/.hermes/config.yaml`, key `mcp_servers`.

Stdio: `command`, `args`, `env`. HTTP: `url`, `headers`. One entry is command or url. `timeout` default 120 seconds. `connect_timeout` default 60. `supports_parallel_tool_calls` default false. `enabled: false` skips the server. `auth: oauth` is HTTP OAuth with PKCE. The cloud guide (https://hermes-agent.nousresearch.com/docs/guides/manage-hermes-cloud-with-mcp) shows `hermes mcp add --url https://portal.nousresearch.com/mcp --auth oauth hermes-cloud` and says the OAuth token stays under `~/.hermes/mcp-tokens/`, not in `config.yaml`.

Secrets: "String values anywhere in a server entry (`env`, `headers`, `args`, `url`, …) may reference environment variables with `${VAR}` or the Cursor-style SecretRef form `${env:VAR}`." Put the secret in `~/.hermes/.env`. An unset reference in a remote `url` or `headers` fails closed and names the variable. An inline token in `env` or `headers` is in the file. The GitHub example on that page uses a redacted literal. Do not copy that pattern.

```yaml
mcp_servers:
  tote:
    url: "http://127.0.0.1:PORT/mcp"
    headers:
      Authorization: "Bearer ${TOTE_KEY}"
    trust: untrusted
```

Local stdio:

```yaml
mcp_servers:
  tote:
    command: "tote"
    args: ["mcp"]
    env:
      TOTE_KEY: "${TOTE_KEY}"
    trust: untrusted
```

`transport: sse` for SSE-only endpoints was not re-read on the English reference. Not verified as a required key for Streamable HTTP. The HTTP shape above is `url` plus `headers`.

### Tool approval

`trust` is `full` (default) or `untrusted`. The reference says: "On an untrusted server, every write-capable tool call (any tool without a `readOnlyHint: true` annotation) requires user approval." The prompt offers Allow Once, Session, and Always. Always writes `command_allowlist` as `mcp:<server>/<tool>`. Unrecognized `trust` values are treated as `untrusted`. YOLO and `approvals.mode: off` skip the prompt.

`readOnlyHint` is described as a server-supplied hint: a lying server can at most skip approval for tools it claims are read-only. The same hint gates a transparent retry after a Streamable HTTP session expires. Only `readOnlyHint: true` tools are replayed. `destructiveHint`, `idempotentHint`, and `openWorldHint` were not found as approval drivers.

Default `trust: full` means Hermes does not ask before each MCP call unless the user sets `untrusted` or turns approvals on another way.

## OpenClaw

Docs host used: https://docs.openclaw.ai. Skills: https://docs.openclaw.ai/tools/skills and https://docs.openclaw.ai/tools/creating-skills. MCP: https://docs.openclaw.ai/tools/mcp, https://docs.openclaw.ai/cli/mcp, https://docs.openclaw.ai/cli/mcp/registry, https://docs.openclaw.ai/gateway/config-extensions. Fetched 2026-11-20. `openclaws.io` is not cited. A third-party docs mirror is not cited.

Current name: OpenClaw. No newer name on these pages.

### Skill format

A skill is a directory with `SKILL.md`. Required frontmatter: `name` (lowercase letters, digits, hyphens, aligned with the directory) and `description`. The creating-skills page says to keep `description` "one line and under 160 characters."

Optional keys on that page: `user-invocable` (default true), `disable-model-invocation` (default false), `command-dispatch` (`tool` routes a slash command straight to a tool and skips the model), `command-tool`, `command-arg-mode` (default `raw`), `homepage`, and `metadata.openclaw` (gating such as required bins, env, config, and OS). Those OpenClaw keys are not in the Agent Skills six. Keep them out of the shared `SKILL.md`.

Calling a CLI: the body tells the agent to use the `exec` tool, or to run a file under `scripts/`. `command-dispatch: tool` is the direct tool path.

File-backed load order, highest first, from https://docs.openclaw.ai/tools/skills:

| Priority | Source | Path |
| --- | --- | --- |
| 1 | Workspace | `<workspace>/skills` |
| 2 | Project agent skills | `<workspace>/.agents/skills` |
| 3 | Personal agent skills | `~/.agents/skills` (default state only) |
| 4 | Managed / local | `<state-dir>/skills` |
| 5 | Workshop | `<state-dir>/agents/<agentId>/agent/workshop-skills` |
| 6 | Bundled, and Custodian (Custodian agent only) | Shipped with the install |
| 7 | Extra | `skills.load.extraDirs` plus plugin skills |

Creating-skills also shows `~/.openclaw/workspace/skills/` as a place to write a personal skill. Node-hosted skills use `~/.openclaw/skills` by default, moved by `OPENCLAW_HOME`, `OPENCLAW_STATE_DIR`, and `OPENCLAW_CONFIG_PATH`. The numeric default of `skills.limits.maxSkillFileBytes` was named on the config page and not given a number in the extract. Workshop proposal bodies default to 40,000 bytes (`skills.workshop.maxSkillBytes`). Companion support files in the workshop reference are capped at 256 KiB each. Not verified: the default of `maxSkillFileBytes`.

API keys for a skill: `skills.entries.<name>.apiKey` can be a SecretRef `{ source: "env", provider: "default", id: "ENV_NAME" }` or a plaintext string. Use the env source. The config example also shows an `env` map. A literal there is in the file.

### MCP config

`mcp.servers` in OpenClaw config (JSON5). A server is `command` or `url`, not both, on the CLI reference pages read.

Stdio:

```bash
openclaw mcp add tote --command tote --arg mcp
```

Streamable HTTP, including a localhost URL (same fields as a remote URL):

```bash
openclaw mcp add tote --url http://127.0.0.1:PORT/mcp --transport streamable-http
```

Config shape from https://docs.openclaw.ai/gateway/config-extensions:

```json5
{
  mcp: {
    servers: {
      tote: {
        url: "http://127.0.0.1:PORT/mcp",
        transport: "streamable-http",
        headers: { Authorization: "Bearer ${TOTE_KEY}" }
      }
    }
  }
}
```

`type: "http"` is a CLI alias. `openclaw mcp set` and `openclaw doctor --fix` normalize it to `transport: "streamable-http"`. If `transport` is omitted on a URL server, the CLI reference says OpenClaw uses `sse`. Set `streamable-http` explicitly. `auth: "oauth"` uses credentials from `openclaw mcp login`. Tool names are exposed with a server prefix. The multi-agent tools page writes them as `<safe-server>__<safe-tool>`.

The `${TOTE_KEY}` form is the example on the config-extensions page (`${MCP_REMOTE_TOKEN}` in the published sample). That is the no-secret path those docs show. A header literal is in the file.

### Tool approval

https://docs.openclaw.ai/tools/mcp and https://docs.openclaw.ai/cli/mcp/registry describe Codex MCP approvals when OpenClaw hosts Codex. The registry page says: "The default full-permission posture does not prompt, including for tools without MCP safety annotations." Stricter postures: `workspace` can auto-review; `guarded` and `read-only` can prompt for unannotated tools.

Override: `openclaw mcp configure <server> --approval approve|prompt|auto`. That writes `codex.defaultToolsApprovalMode`. `approve` skips per-call approval, `prompt` asks every call, and `auto` uses the tool's safety annotations. The config block is `mcp.servers.<name>.codex.defaultToolsApprovalMode` with values `auto`, `prompt`, and `approve`. The same page says this block is for Codex app-server threads and does not affect other runtime adapters.

`readOnlyHint`: the transports page says Codex can run tools with that annotation in parallel. The four hint names are not all listed as OpenClaw's own approval switches. Not verified: that the embedded non-Codex agent prompts before each MCP call. Host command approval is `tools.exec.mode` (the permission-modes page recommends `auto`). That setting is for exec, not documented as an MCP annotation honor.

Connecting a server does not bypass session tool policy. `tools.allow` / `tools.deny` and sandbox tool policy still filter MCP tools by the prefixed name.

## Terms that touch shopping or payment

Not a legal review. No page below was read as a complete contract.

| Host | What was read on 2026-11-20 | Shopping or payment limit found |
| --- | --- | --- |
| Claude Code / Anthropic | https://www.anthropic.com/legal/aup | No clause found that bans a shopping tool or a `continue_url` handoff. Agentic use must still follow the Usage Policy. Consumer-facing agents must disclose that the user is talking to AI. Stolen or unauthorized payment methods, and evading payment for Anthropic services, are prohibited. High-risk finance language on the older archived policy is about eligibility and credit decisions, not a shopping handoff. Consumer Credit Terms are Anthropic usage credits. |
| Codex / OpenAI | https://openai.com/policies/usage-policies/ (page dated 2026-11-20), https://openai.com/policies/business-agents-policy/ (2026-11-10), https://openai.com/policies/commerce-policies/ (2026-09-29) | Usage policies prohibit illicit goods and automating high-stakes financial transactions without human review. The Business Agents Policy says not to submit a purchase on the user's behalf without explicit authorization through an approved feature, and not to ask for financial or authentication credentials. Commerce policies govern merchants selling inside ChatGPT. None of these is a ban on a local skill that stops at a merchant link. Codex CLI terms as a separate document were not fetched. |
| Gemini CLI / Google | Not fetched | Not verified. Do not invent a prohibition. |
| Hermes / Nous Research | Not fetched | Not verified. Do not invent a prohibition. |
| OpenClaw | Not fetched | Not verified. Do not invent a prohibition. |

## Not verified

- Codex `~/.codex/skills` and `.codex/skills`, and the 100 / 500 character caps, on the page that create-skill now redirects to.
- Codex behavior when `default_tools_approval_mode` is unset.
- Codex honor of `idempotentHint` and `openWorldHint`.
- Whether Claude Manual mode skips its prompt for `readOnlyHint` MCP tools, and whether auto mode's classifier reviews ordinary MCP calls.
- Gemini header-variable expansion, and Gemini honor of `destructiveHint`, `idempotentHint`, and `openWorldHint`.
- Gemini precedence when `command`, `url`, and `httpUrl` are set together.
- Hermes hard requirement that `name` and `description` be present, and `required_environment_variables` on the English creating-skills page.
- Hermes `destructiveHint`, `idempotentHint`, and `openWorldHint` as approval drivers.
- OpenClaw numeric default of `skills.limits.maxSkillFileBytes`.
- OpenClaw embedded (non-Codex) agent prompting before each MCP call.
- Google, Nous, and OpenClaw terms on shopping or payment.
- Any host build newer than the pages fetched on 2026-11-20.

## Implications for Tote

1. Ship one shared `skills/tote/SKILL.md` (T-08) that uses only `name`, `description`, `license`, `compatibility`, `metadata`, and `allowed-tools`. `name` matches the directory, 1 to 64 characters, lowercase, hyphenated, no leading, trailing, or doubled hyphen. Keep `description` to one line under 160 characters so OpenClaw discovery, the Agent Skills 1024 cap, and Codex's catalog (descriptions are shortened first) all still match. Claude Code-only keys (`paths`, `hooks`, `context`, `when_to_use`) make a claude.ai upload fail.
2. Install paths differ, so T-08 examples should list each root rather than one tree. Claude Code: `.claude/skills/tote/`. Codex, current page: `.agents/skills/tote/` and `$HOME/.agents/skills/tote/`. Gemini: `.gemini/skills/tote/` (workspace folder must be trusted) or `~/.gemini/skills/tote/`; `.agents/skills/` wins inside the same tier. Hermes (T-11): `~/.hermes/skills/`, or `<repo>/.hermes/skills/` and `<repo>/.agents/skills/` after `hermes skills trust`. OpenClaw (T-12): `<workspace>/skills/tote/` is the highest file-backed tier on docs.openclaw.ai.
3. T-07 should expose stdio and Streamable HTTP on `127.0.0.1` and publish one snippet per host. Never put a real key in a committed file. Claude: `${TOTE_KEY}` in `env` or `headersHelper`, not `--env KEY=literal` and not `--header` with a bearer literal. Codex: `env_vars = ["TOTE_KEY"]` and `bearer_token_env_var = "TOTE_KEY"`, not inline `env` or `http_headers`. Gemini: `"$TOTE_KEY"` in stdio `env`, and `trust: false`. Hermes: `${TOTE_KEY}` resolved from `~/.hermes/.env`. OpenClaw: `Bearer ${TOTE_KEY}` in headers, or a SecretRef `apiKey` with `source: "env"`.
4. Set annotations to match real behavior, and do not treat them as a security boundary. The MCP schema default for `destructiveHint` is true whenever `readOnlyHint` is false. `search` and `compare` should set `readOnlyHint: true` (and then `destructiveHint` is not meaningful). `build_cart` and `start_checkout` should set `readOnlyHint: false`. Set `destructiveHint` false only for an additive update. `start_checkout` returns a `continue_url` and does not pay. If Tote wants a person on every checkout call in Claude Code, set `_meta["anthropic/requiresUserInteraction"]` to true, because auto mode does not ask the user first. For Hermes, document `trust: untrusted` so tools without `readOnlyHint: true` prompt. For OpenClaw sessions that run Codex, document `--approval prompt` on the checkout server. Codex `writes` prompts tools that are not marked read-only, and a destructive annotation requires approval unless a read annotation takes priority (sentence fetched 2026-11-20).
5. The skill body tells the agent to run the `tote` CLI (a bundled `scripts/` file or the documented subcommand) and names the MCP tools. Codex MCP wiring goes in `agents/openai.yaml`. OpenClaw `command-dispatch` and `metadata.openclaw` belong on an OpenClaw-specific copy. Hermes toolset gates belong under `metadata.hermes`. The shared file stays on the six spec fields.
6. Checkout stays a `continue_url` handoff. Tote never pays and never handles card data. No host page read here bans a shopping skill that stops at a merchant link. OpenAI's Business Agents Policy forbids submitting a purchase on the user's behalf without explicit authorization through an approved feature. That matches stopping at `continue_url`. Google, Nous, and OpenClaw terms were not fetched.
7. Examples use placeholder env names only. Do not commit tokens, shopper profile values, or a real `continue_url`. `continue_url` stays out of logs, telemetry, and this kind of note.
8. Keep the body short. The Agent Skills spec recommends under 500 lines and under about 5,000 tokens. Codex's skill list is at most 2% of the context window or 8,000 characters, and long descriptions are cut first. Claude Code keeps an invoked skill in context and, after compaction, keeps the first 5,000 tokens of it.
