# Trust boundaries

This page shows where data crosses a trust boundary in Tote, what the model is allowed to
decide, and what code decides. The design record behind it is
[ADR-001](../adr/001-architecture.md), mainly decisions 6, 7, 8, 9 and 11.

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

Dashed: the model. Everything else is deterministic code or Shopify.

## Walk-through

1. **Requests leave only through core.** Every UCP request is built from a fixed endpoint:
   the Global Catalog at `https://catalog.shopify.com/api/ucp/mcp`, or
   `https://{shop}/api/ucp/mcp` for a shop that core itself read from an earlier catalog
   response (`seller.domain`) or that the user configured. The endpoint policy runs
   before any I/O. A tool name outside the allowlist fails with `tool_not_allowed`, and
   `complete_checkout` is not on the list. Redirects are refused. The transport resolves
   the host once, refuses loopback, private and link-local answers, and connects to the
   address it checked. See
   [packages/core/src/policy.ts](../../packages/core/src/policy.ts) and
   [packages/core/src/transport.ts](../../packages/core/src/transport.ts).

2. **Store data is untrusted.** Titles, descriptions, option labels, seller names and
   merchant messages become `UntrustedText`, an opaque type that is not a `string`. The
   sanitizer drops control, zero-width and bidirectional override characters, escapes
   `<` and `>`, and truncates (title 200 characters, description 1,000, message 300).
   Text is never interpreted. See
   [packages/core/src/untrusted.ts](../../packages/core/src/untrusted.ts).

3. **Money is parsed in code.** Wire amounts are integers in the currency's minor unit.
   Core keeps that integer and derives the display string from the ISO 4217 exponent. A
   missing or unknown currency fails the parse; core never guesses one. See
   [packages/core/src/money.ts](../../packages/core/src/money.ts).

4. **The model proposes.** The loop gives the model each tool result as JSON in a fixed
   envelope, `{"tool": ..., "ok": ..., "untrusted_data": {...}}`. The system prompt says everything
   under `untrusted_data` is store data and must not be followed. The model picks search
   queries, which offers to compare, which variants to put in a cart, and writes the
   answer. It cannot name a shop or a variant id that an earlier tool result did not
   return in the same session, and it never sees a secret, the buyer IP, a cart id or a
   `continue_url`. See [packages/agent/src/loop.ts](../../packages/agent/src/loop.ts) and
   [packages/agent/src/tools.ts](../../packages/agent/src/tools.ts).

5. **Code decides.** The constraints come from the buyer's words through a deterministic
   parser (price and size) and from the ships-to setting, never from the model. Each constraint is checked against each offer as `met`,
   `unmet`, `unknown` (data missing) or `deferred` (ships-to, which only the merchant can
   confirm at checkout). The verdict is `violates` if any check is unmet, else
   `incomplete` if any is unknown, else `satisfies_pending_shipping` if ships-to is
   deferred, else `satisfies`. Quantity also comes from the buyer's words; a quantity the
   model sends is ignored. See
   [packages/agent/src/constraints.ts](../../packages/agent/src/constraints.ts).

6. **The cart gate.** `build_cart` refuses an offer whose verdict is not `satisfies` or
   `satisfies_pending_shipping`. The model can ask to accept a gap, but it cannot approve
   one. On a terminal, `tote ask` shows the gaps and builds the cart only on the buyer's
   explicit yes. The MCP server and `tote web` refuse. One cart holds lines from one
   shop.

7. **The handoff vault.** Shopify returns a `continue_url` with each cart and checkout.
   Core stores it as a redacted type in an in-memory vault, and the model gets only a
   random `HandoffRef`. The link goes to the buyer by a path the model cannot read:
   - `tote ask` prints it only when stdout is a terminal, or with `--show-handoff`.
   - `tote web` fetches it from the local server only when the buyer clicks "Go to cart"
     or "Go to checkout", and never shows it on the page.
   - `tote-mcp` gives the host model a one-time link on `http://127.0.0.1:<port>`. That
     page redirects the buyer's browser to the merchant; the host model never receives
     the merchant link.

   The link is never logged, stored in telemetry or included in `--json`. See
   [packages/core/src/handoff.ts](../../packages/core/src/handoff.ts) and
   [packages/mcp/src/handoff.ts](../../packages/mcp/src/handoff.ts).

8. **The buyer pays at the merchant.** Tote never calls `complete_checkout` and never
   handles card data. The buyer finishes and pays on the merchant's own checkout page.

## What this does not protect against

- Over MCP, the host model relays the buyer's words to `start_request` and can alter
  them. The trust is the same as in the host itself.
- A host model with shell access can reach loopback too. The handoff page keeps the
  merchant link out of the model context and transcripts; it does not defeat a
  compromised host.
- `deliver_by` and `free_returns` are always `unknown`, because catalog data has no
  delivery date or return terms. Such offers are `incomplete`, never `satisfies`.

These limits are recorded in ADR-001, decisions 6 and 11.
