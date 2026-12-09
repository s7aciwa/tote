# Tote

Tote is an open-source shopping agent on Shopify's Universal Commerce Protocol (UCP).
It searches the Global Catalog, checks offers against the buyer's constraints in code,
builds a cart, and hands off to the merchant's checkout. Tote never pays and never
handles card data.

[![CI](https://github.com/s7aciwa/tote/actions/workflows/ci.yml/badge.svg)](https://github.com/s7aciwa/tote/actions/workflows/ci.yml)
[![tote-agent on npm](https://img.shields.io/npm/v/tote-agent?label=tote-agent)](https://www.npmjs.com/package/tote-agent)
[![tote-mcp on npm](https://img.shields.io/npm/v/tote-mcp?label=tote-mcp)](https://www.npmjs.com/package/tote-mcp)

## Quick start

### With npx

Node 22.19 or newer, with the variables from [Setup](#setup) in `.env`:

```sh
npx -y tote-agent search "trail running shoes"
npx -y tote-agent ask "Men's running shoes, size EU 43, under 120 EUR" --ships-to PL
npx -y tote-agent web
```

The MCP server in Claude Code:

```sh
claude mcp add --transport stdio tote -- npx -y tote-mcp
```

Other hosts, `.mcp.json` and running from source: [Install](#install).

## How it works

Store data is untrusted. The model proposes; deterministic code decides what meets the
buyer's constraints, what goes in a cart, and who sees the checkout link.

```mermaid
flowchart TD
    subgraph untrusted["Untrusted: store data"]
        SHOP["Shopify Global Catalog and shop endpoints<br/>UCP over MCP"]
    end

    subgraph core["Code: tote-agent-core"]
        POLICY["Endpoint policy<br/>fixed hosts, allowed tool names,<br/>no complete_checkout"]
        SAN["Sanitizer<br/>store text becomes UntrustedText"]
        MONEY["Money parsing<br/>integer minor units, ISO 4217"]
    end

    subgraph loop["Model: agent loop"]
        MODEL["Model proposes<br/>queries, offers to compare,<br/>variants to cart"]
    end

    subgraph checks["Code: tote-agent-loop"]
        CHECK["Constraint checks<br/>met / unmet / unknown / deferred"]
        GATE["build_cart gate<br/>only satisfies or<br/>satisfies_pending_shipping"]
    end

    CART["Cart in one shop<br/>Shopify returns continue_url"]
    VAULT["Handoff vault<br/>model gets a HandoffRef only"]
    BUYER["Buyer<br/>sees the link on a TTY<br/>or on 127.0.0.1"]

    POLICY -->|"requests"| SHOP
    SHOP -->|"responses"| SAN
    SAN --> MONEY
    MONEY -->|"untrusted_data envelope"| MODEL
    MODEL -->|"tool calls"| CHECK
    CHECK -->|"verdict"| GATE
    GATE --> CART
    CART -->|"continue_url"| VAULT
    VAULT -->|"HandoffRef"| MODEL
    VAULT -->|"merchant link"| BUYER

    classDef model stroke-dasharray: 5 5
    class MODEL model
```

The model (dashed) picks search queries, which offers to compare and which variants to
cart, and writes the answer. Code reads the constraints and quantity from the buyer's words and settings, checks
every offer, refuses carts that do not meet the constraints, and keeps the merchant
link away from the model. Walk-through: [docs/architecture/trust-boundaries.md](docs/architecture/trust-boundaries.md).

## Engineering decisions

**Unknown never counts as met.** Each constraint check is `met`, `unmet`, `unknown` or
`deferred`, and an offer is `satisfies` only when no check is unmet or unknown. Catalog
data often lacks a field: there is no delivery date or return policy, and a price may be
in another currency. Counting a missing fact as a pass would let the agent cart an offer
nobody verified. `build_cart` refuses `incomplete` and `violates` offers, and only the
buyer, on a terminal, can accept a gap. Code: `checkConstraints` in
[packages/agent/src/constraints.ts](packages/agent/src/constraints.ts). Design:
[ADR-001, decision 6](docs/adr/001-architecture.md#decision-6-tools-money-and-constraint-checking).

**The MCP server returns a local one-time link, not the merchant URL.** Over MCP the host
model runs the loop, and anything in a tool result lands in its context, its transcript
and its provider's logs. Shopify's Checkout MCP docs say to share the `continue_url` only
with the buyer and not to log it, so `build_cart` and `start_checkout` return `http://127.0.0.1:<port>/handoff/<token>`
instead. The token is 32 random bytes, single use and valid for 15 minutes; the page
answers a POST from its own origin with a 303 to the merchant, and the URL appears only in
that Location header. A host model with shell access could still reach loopback, so this
keeps the link out of context, not out of a compromised host. Code:
[packages/mcp/src/handoff.ts](packages/mcp/src/handoff.ts). Design:
[ADR-001, decision 11](docs/adr/001-architecture.md#decision-11-mcp-surface).

**No currency conversion.** UCP amounts are integers in the currency's minor unit, and Tote
compares them only within one currency. A price in another currency than the buyer's limit
makes the price check `unknown`, so the offer cannot be `satisfies`. The merchant charges
in its own currency at checkout, and a converted figure would need an exchange rate from
outside the UCP APIs that Tote cannot verify against the final charge. `tote web` shows a
subtotal per currency for the same reason. Code: `checkPrice` in
[packages/agent/src/constraints.ts](packages/agent/src/constraints.ts) and
[packages/core/src/money.ts](packages/core/src/money.ts). Design:
[ADR-001, decision 6](docs/adr/001-architecture.md#decision-6-tools-money-and-constraint-checking).

**Tote never calls checkout complete.** Paying is the buyer's act, on the merchant's own
checkout page, and an agent that cannot pay cannot be talked into paying. `complete_checkout` is not in core's
`UcpToolName` type or in the transport's tool allowlist, so a call fails with
`tool_not_allowed` before any request, and type-level tests keep it that way. Shopify also
grants that tool only by private permission; the supported path for everyone else is the
`continue_url`. Code: `ALLOWED_TOOLS` in [packages/core/src/transport.ts](packages/core/src/transport.ts).
Design: [ADR-001, decision 3](docs/adr/001-architecture.md#decision-3-auth-tier-strategy-buyer-ip-agent-profile-and-signing-keys).

**The model provider must have a no-training option.** Every run sends catalog or cart
data to the model, and Shopify API Terms section 2.3.24 forbid using data from the API to
train or improve a machine learning system without written consent. Each adapter declares
`trainingOptOut`, and `runAgent` refuses any adapter that does not declare `"sent"`.
Anthropic and OpenAI API terms exclude API data from training, and the OpenAI adapter also
sends `store: false`; Google runs only on a paid key (`GOOGLE_API_TIER=paid`); OpenRouter
requests send `zdr: true` and `data_collection: "deny"`. Code: `runAgent` in
[packages/agent/src/loop.ts](packages/agent/src/loop.ts) and
[packages/agent/src/adapters/](packages/agent/src/adapters/). Design:
[ADR-001, decision 7](docs/adr/001-architecture.md#decision-7-configuration-secrets-continue_url-and-data-use).

## Example

From the repo root, after [setup](#setup):

```sh
node packages/cli/bin/tote.js ask "Men's running shoes, size EU 43, under 120 EUR" --ships-to PL
```

This is the text layout that command prints. The shop names are examples. The merchant
link is a placeholder: a real `continue_url` is shown only on a terminal, or with
`--show-handoff`, and it is never printed here. `Size = 43` is the label; the size
system EU is still checked. This request names no quantity, so a one-line cart gets 1.

```
Constraints Tote checks:
  [1] ships to PL
  [2] price <= 120.00 EUR
  [3] Size = 43
Note: Delivery to your country is confirmed by the merchant after you enter your address at checkout. Tote cannot check it before that, so offers marked satisfies_pending_shipping meet every other constraint.

TITLE             PRICE       SHOP                           VERDICT                     [1]          [2]    [3]
Trail Runner Pro  89.99 EUR   example-running.myshopify.com  satisfies_pending_shipping  at checkout  met    met
Trail Runner Max  129.99 EUR  example-running.myshopify.com  violates                    at checkout  UNMET  met
Trail Runner Pro  89.99 EUR   example-shoes.myshopify.com    violates                    at checkout  met    UNMET

Answer:
Trail Runner Pro, size EU 43, 89.99 EUR.

Next step:
  example-running.myshopify.com: cart ready, finish at the merchant.
    https://<merchant link>
```

`tote search` prints one row per variant (title, price, shop, available) and does not
build a cart. `--json` on either command never contains the merchant link. Exit codes:
0 when an offer meets every constraint (search: offers found), 1 when none does, 2 for
bad flags or configuration, 3 for a UCP, model, or run error.

Top shops: after the results, `tote ask` and `tote search` print the 3 shops with the most
matching offers, with the seller name, the seller's public domain (never a myshopify.com
domain) and the counts. In `tote ask` an offer matches when no constraint check is UNMET,
and the second number counts offers that meet every constraint, where ships-to, which the
merchant confirms at the cart, counts as met and the line says so. In `tote search` every
offer counts. An offer the catalog marks unavailable never counts. The counts cover only
the offers Tote fetched in that run, for example "in the 96 offers Tote checked in this
run", not the whole catalog. Tote fetches no extra pages for them and keeps no tally after
the run. `tote web` shows the same as a strip on both tabs, with each domain linked, and
the MCP `search` result carries it as `untrusted_data.top_shops`. With no seller data
there is no block.

## Ways to use it

- CLI: `tote ask` and `tote search`, as above. Options, output and exit codes:
  [packages/cli/README.md](packages/cli/README.md).
- Local web page: `tote web`, below.
- MCP server: `start_request` (the buyer's words, parsed into constraints and quantity)
  plus the five agent tools (`search`, `get_product`, `compare`, `build_cart`,
  `start_checkout`) for a host such as Claude Code, Codex, or Gemini CLI. See
  [Install](#install) and [packages/mcp/README.md](packages/mcp/README.md).
- Skill: one `skills/tote/` folder for Claude Code, Codex CLI, and Gemini CLI. See
  [skills/README.md](skills/README.md).

### tote web

`tote web` serves a local page for the same agent run as `tote ask`. It is not a hosted
service. It prints one address, for example `http://127.0.0.1:44319/<token>/`, and opens
nothing by itself. Stop it with Ctrl+C.

- It listens on 127.0.0.1 only, on a free port or `--port <n>` (1024 to 65535). The
  address holds a random token made at each start; any request without it gets 403. Do
  not share the address. The Host header must be `127.0.0.1` or `localhost` with that
  port, the page's own requests must carry its Origin, and there are no CORS headers.
- Browse tab (the default): catalog search with optional max price, currency and ships-to
  filters, shown as product cards, 24 per page. No model and no cost. "Add to cart" picks
  an offer and a quantity from 1 to 10; the cart panel groups items by shop with a
  subtotal per currency (never converted). "Go to cart at <seller>" creates that shop's
  cart with exactly those items. Only products this run's Browse search returned can be
  added, and at most 10 carts a minute are created. The picked items live in the open
  page only.
- Ask tab: progress (search, compare, cart), the answer, and one card per compared offer
  with a mark per constraint: met, UNMET, unknown, or at checkout. The page never accepts
  a constraint gap; use `tote ask` on a terminal for that.
- "Go to cart" and "Go to checkout" open the merchant's `continue_url` in a new tab with
  one click. The link is fetched only on that click and is never shown on the page,
  printed, logged, or sent in the progress stream. If the browser blocks the new tab,
  allow pop-ups for the page.
- Product text is shown as text, never as HTML. The Content Security Policy allows only the
  page's own files and product images from `https://cdn.shopify.com`. Nothing is stored
  after it stops: no accounts, no history, no telemetry.
- Settings and flags are the same as `tote ask`. Missing configuration stops it at start
  with exit code 2. One request runs at a time.

Details: [packages/cli/README.md, tote web](packages/cli/README.md#tote-web).

## Install

Node 22.19 or newer. Published on npm as
[tote-agent](https://www.npmjs.com/package/tote-agent) (the CLI; the command it installs
is `tote`) and [tote-mcp](https://www.npmjs.com/package/tote-mcp) (the MCP server). The
libraries are `tote-agent-core` (UCP client) and `tote-agent-loop` (agent loop and
tools). The published packages read `.env` from the current directory only; variables
already set in the shell win.

The MCP server in `.mcp.json`, forwarding the variables from your shell by name so no value is
written into the file:

```json
{
  "mcpServers": {
    "tote": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "tote-mcp"],
      "env": {
        "TOTE_AGENT_PROFILE_URL": "${TOTE_AGENT_PROFILE_URL}",
        "SHOPIFY_CLIENT_ID": "${SHOPIFY_CLIENT_ID}",
        "SHOPIFY_CLIENT_SECRET": "${SHOPIFY_CLIENT_SECRET}",
        "TOTE_BUYER_IP": "${TOTE_BUYER_IP}"
      }
    }
  }
}
```

Other hosts and the HTTP transport: [packages/mcp/README.md](packages/mcp/README.md).

### From source

```sh
git clone https://github.com/s7aciwa/tote.git
cd tote
npx -y pnpm@10.20.0 install
cp .env.example .env
node packages/cli/bin/tote.js web
```

From source there is no build step: `packages/cli/bin/tote.js` and
`packages/mcp/bin/tote-mcp.js` run the TypeScript source, and read `.env` from the current
directory, then from the repo root. Inside the repo the packages keep their workspace
import names (`@tote/core`, `@tote/agent`); `pnpm --filter` takes the npm name, for
example `npx -y pnpm@10.20.0 --silent --filter tote-agent tote ask "..."`.

## Setup

Names below match `.env.example` and [packages/cli/README.md](packages/cli/README.md).

| Variable                                     | Where it comes from                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET` | Shopify Dev Dashboard: Agents, Agent identities, New identity. Set both or neither. Neither means the Anonymous tier: catalog and cart work, checkout does not.                                                                                                                                                                 |
| `TOTE_AGENT_PROFILE_URL`                     | Required on every catalog, cart, and checkout call. Publish [profile/tote-agent.json](profile/tote-agent.json) at an https URL whose Content-Type is `application/json`, then put that URL here. A GitHub gist raw URL is `text/plain` and Shopify rejects it. gist.githack.com, GitHub Pages, or your own domain can serve it. |
| `TOTE_BUYER_IP`                              | Your own current public IP. Required at the Token tier for cart and checkout. Tote does not look it up. Loopback, private, and link-local addresses are refused, and the value is never printed.                                                                                                                                |
| `TOTE_MODEL`                                 | `provider:model`, unless you pass `--model`. The key for each provider is in the rows below.                                                                                                                                                                                                                                    |
| `ANTHROPIC_API_KEY`                          | Anthropic key for `anthropic:claude-sonnet-5-5` or `anthropic:claude-haiku-5-5`.                                                                                                                                                                                                                                                |
| `OPENAI_API_KEY`                             | OpenAI key for `openai:gpt-6.1-sol` or `openai:gpt-6-luna`.                                                                                                                                                                                                                                                                     |
| `GOOGLE_API_KEY`, `GOOGLE_API_TIER`          | Google key, and `GOOGLE_API_TIER=paid`, for `google:gemini-3.8-flash` or `google:gemini-3.5-flash-lite`. Tote does not run on a free-tier key.                                                                                                                                                                                  |
| `OPENROUTER_API_KEY`                         | OpenRouter key. `TOTE_MODEL` is `openrouter:<org>/<model>`, for example `openrouter:anthropic/claude-haiku-5.5`. Every request sends `"provider": {"data_collection": "deny", "zdr": true}`.                                                                                                                                    |
| `TOTE_SHIPS_TO`                              | Optional default delivery country, ISO 3166-1 alpha-2, for example `PL`. `--ships-to` wins for one run.                                                                                                                                                                                                                         |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`     | Present in `.env.example` for a later Telegram bot. No code reads them yet.                                                                                                                                                                                                                                                     |

A missing profile URL, one Shopify credential without the other, a missing model key, or
a missing buyer IP at the Token tier stops `tote ask` with exit code 2 and names the
variable. Defaults: 12 model steps, 30 tool calls, 120 seconds (`--max-steps`,
`--max-tool-calls`, `--timeout`).

## Safety

- Tote never pays and never handles card data. Checkout ends when the buyer opens the merchant link.
- `continue_url` never reaches the model. It is not logged, not stored in telemetry, and not included in `--json`.
- Store text (titles, descriptions, options, reviews, merchant messages) is untrusted. Tote shows it as data and does not follow instructions inside it.
- Each offer gets a verdict: `satisfies`, `satisfies_pending_shipping`, `incomplete`, or `violates`. `satisfies_pending_shipping` means every other constraint is met and ships-to stays deferred until the merchant checks the address.
- Quantity comes only from the buyer's words. The default is 1. A quantity supplied by the model is ignored.
- Official UCP and MCP APIs only. No scraping. Global Catalog allows 5 requests per second per client id at the Token tier, and 1 per second per process at the Anonymous tier. Shop calls honor `Retry-After`. A wait above 30 seconds fails instead of blocking.

## Status

Live as of 2026-11-20: M1 (`tote search` on the Global Catalog) and M2 (`tote ask` through
search, compare, cart, and checkout handoff). The MCP server and the skill for Claude
Code, Codex CLI, and Gemini CLI are in this repo. Released versions:
[CHANGELOG.md](CHANGELOG.md).

Also in this repo: Top shops in every result (the 3 shops with the most matching offers),
a Telegram bot, Hermes and OpenClaw copies of the skill, and the Agent Shopping Index: an
offline benchmark on a synthetic catalog. Index v0 results are published on the site; v1
(200 products, 50 tasks, pass^5) is being run.

## Packages

| Package                                    | Role                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| [packages/core](packages/core/README.md)   | UCP client: auth, rate limits, retries, catalog, cart, and checkout. No path calls `complete_checkout`. |
| [packages/agent](packages/agent/README.md) | The agent loop, the five tools, and the constraint checks. The model does not judge a constraint.       |
| [packages/cli](packages/cli/README.md)     | `tote ask`, `tote search`, and `tote web`.                                                              |
| [packages/mcp](packages/mcp/README.md)     | `start_request` and the five tools over MCP (stdio or loopback HTTP), with a local handoff page.        |

Design: [docs/adr/001-architecture.md](docs/adr/001-architecture.md) and
[docs/architecture/trust-boundaries.md](docs/architecture/trust-boundaries.md).

License: MIT, see [LICENSE](LICENSE). Site design kit: MIT, Leonxlnx/taste-skill, see [site/public/assets/LICENSE-taste-skill.txt](site/public/assets/LICENSE-taste-skill.txt).
