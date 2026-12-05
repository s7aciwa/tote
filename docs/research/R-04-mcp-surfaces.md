# Research R-04: Shopify Agent MCP Surfaces and UCP Specifications

Date of access: 2026-11-11
Author: researcher (team Tote)

## Question

Which Shopify agent surfaces exist today, what does each surface do, what are their transport shapes, endpoints, tools, parameters, required authentication tiers, rate limits, and release statuses (GA, beta, preview)? How does the Google consumer product named "Universal Cart" (rolled out in the U.S. on 2026-10-15) relate to protocol-level UCP surfaces and Shopify's Universal Checkout? Which surfaces are required for Tote MVP per section 4 of the project plan (internal, not published), and where are the Universal Commerce Protocol (UCP) specification version and changelog located?

## Short answer

1. **Six evaluated surfaces:**
   - **Global Catalog MCP:** Exists (GA). Hosted at `https://catalog.shopify.com/api/ucp/mcp` over JSON-RPC 2.0 (HTTP POST). Exposes `search_catalog`, `lookup_catalog`, and `get_product`. Rate limited to 5 requests per second per client across all three tools. Pagination hard-capped at 1,000 results with page size 1 to 50. Accessible at Anonymous (unreliable shared pool), Signed, and Token tiers. Required for Tote MVP.
   - **Cart MCP:** Exists (GA). Hosted at `https://{shop-domain}/api/ucp/mcp` over JSON-RPC 2.0 (HTTP POST). Implements capability `dev.ucp.shopping.cart` (version `2026-08-25`). Exposes `create_cart`, `get_cart`, `update_cart` (PUT semantics), and `cancel_cart` (requires idempotency key). Accessible unauthenticated (Anonymous), Signed, or Token. Throttled per merchant store with higher limits than Checkout MCP. Required for Tote MVP.
   - **Checkout MCP:** Exists (GA for creation/updates; gated private partner access for `complete_checkout`). Hosted at `https://{shop-domain}/api/ucp/mcp` over JSON-RPC 2.0 (HTTP POST). Implements capability `dev.ucp.shopping.checkout` (version `2026-08-25`). Exposes `create_checkout`, `get_checkout`, `update_checkout` (PUT semantics), `complete_checkout`, and `cancel_checkout`. Unavailable at Anonymous tier; Signed tier allows checkout session management up to `continue_url`; Token tier requires `Shopify-Buyer-IP`. Required in part for Tote MVP (Tote uses `create_checkout` and stops at `continue_url`; `complete_checkout` is out of scope).
   - **Order MCP:** Exists (GA). Hosted at `https://{shop-domain}/api/ucp/mcp` over JSON-RPC 2.0 (HTTP POST). Implements capability `dev.ucp.shopping.order` (version `2026-08-25`). Exposes `get_order`. Requires Token tier with `read_global_api_orders` OAuth scope and `Shopify-Buyer-IP` header. Restricted to orders placed through the calling agent. Out of scope for Tote MVP.
   - **Storefront Catalog MCP (Storefront MCP):** Exists (GA). Legacy Storefront MCP (`/api/mcp`) is deprecated and replaced by Storefront Catalog MCP at `https://{shop-domain}/api/ucp/mcp`. Exposes single-store variants of `search_catalog`, `lookup_catalog`, and `get_product`. Rate limited per store. Optional / secondary for Tote MVP.
   - **Universal Cart vs. Universal Checkout:**
     - **Google Universal Cart (Consumer Surface):** Exists as a proprietary Google consumer-facing product and interface rolled out in the U.S. across Google Search and the Gemini app on 2026-10-15. It allows retail shoppers to aggregate items across multiple stores and pay with Google Pay. It is powered by UCP under the hood, but it is a consumer application feature, not an open developer API.
     - **Protocol and Developer Layer:** There is no developer MCP server or UCP capability named "Universal Cart MCP" or `universal_cart`. Developers cannot query or bind to a Universal Cart API. Instead, UCP provides single-merchant Cart MCP (`dev.ucp.shopping.cart`), and Shopify exposes multi-merchant cart aggregation to developers via **Universal Checkout** (Early Access), which takes multiple merchant cart IDs into `create_checkout` on the global UCP endpoint.
     - Out of scope for Tote MVP (Tote MVP handles multi-store purchases via separate single-store checkouts).

2. **UCP Specification Version and Changelog:**
   - Active major specification version: **`2026-08-25`** (released August 25, 2026). Prior releases: `2026-04-08` and `2026-01-23`.
   - Protocol repository: https://github.com/Universal-Commerce-Protocol/ucp
   - Releases and tag history: https://github.com/Universal-Commerce-Protocol/ucp/releases
   - Official announcements and changelog: https://ucp.dev/announcements and https://shopify.dev/docs/agents/get-started/migration

---

## Evidence (direct links, access date: 2026-11-11)

### 1. Matrix of Shopify Agent Surfaces

| Surface Name | Exists? | Official Link | Transport & Endpoint | Primary Tools | Auth Tier Required | Rate Limits | Release Status | Tote MVP Role |
|---|---|---|---|---|---|---|---|---|
| **Global Catalog MCP** | Yes | https://shopify.dev/docs/agents/catalog/global-catalog | JSON-RPC 2.0 over HTTP POST: `https://catalog.shopify.com/api/ucp/mcp` | `search_catalog`, `lookup_catalog`, `get_product` | Anonymous (shared pool), Signed, Token | 5 req/s per API client; max depth 1,000 results; max 50 items/page | GA (core tools); `catalog.sources` is Beta; Promoted Placements is Preview | **Required in MVP** |
| **Cart MCP** | Yes | https://shopify.dev/docs/agents/carts-and-checkout/cart-mcp | JSON-RPC 2.0 over HTTP POST: `https://{shop-domain}/api/ucp/mcp` | `create_cart`, `get_cart`, `update_cart`, `cancel_cart` | Anonymous, Signed, Token (Token requires `Shopify-Buyer-IP`) | Dynamic per merchant store; higher allowance than Checkout MCP | GA | **Required in MVP** |
| **Checkout MCP** | Yes | https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp | JSON-RPC 2.0 over HTTP POST: `https://{shop-domain}/api/ucp/mcp` (or browser Checkout WebMCP) | `create_checkout`, `get_checkout`, `update_checkout`, `complete_checkout`, `cancel_checkout` | Signed or Token (Token requires `Shopify-Buyer-IP`; Anonymous disallowed) | Dynamic per merchant store; more restrictive than Cart MCP | GA (creation/updates); Private Partner Gated (`complete_checkout`) | **Required in MVP** (`create_checkout` to `continue_url`; `complete_checkout` excluded) |
| **Order MCP** | Yes | https://shopify.dev/docs/agents/orders/order-mcp | JSON-RPC 2.0 over HTTP POST: `https://{shop-domain}/api/ucp/mcp` | `get_order` | Token tier only (requires `read_global_api_orders` and `Shopify-Buyer-IP`) | On-demand reads only; pushes require webhooks | GA (restricted scope) | **Out of scope for MVP** |
| **Storefront Catalog MCP** | Yes | https://shopify.dev/docs/agents/catalog/storefront-catalog | JSON-RPC 2.0 over HTTP POST: `https://{shop-domain}/api/ucp/mcp` | `search_catalog`, `lookup_catalog`, `get_product` (single store) | Anonymous, Signed, Token | Rate limited separately per store | GA (Legacy Storefront MCP on `/api/mcp` is deprecated) | **Optional / Secondary in MVP** |
| **Google Universal Cart (Consumer)** | Yes (Consumer app) | https://blog.google/products-and-platforms/products/shopping/universal-cart-launch/ | Embedded in Google Search and Gemini app UI | Proprietary consumer interface | Google Account / Google Pay | Google consumer limits | GA in U.S. (2026-10-15); Canada (2026-11-04) | **External consumer benchmark** |
| **Universal Checkout (Developer API)** | Yes (Developer API) | https://shopify.dev/docs/agents/carts-and-checkout/universal-checkout | JSON-RPC 2.0 over HTTP POST on global UCP endpoint | `create_checkout` (with multiple cart IDs) | Token tier with approved client profile | Subject to global checkout throttles | Early Access (by request form) | **Out of scope for MVP** |

---

### 2. Surface 1: Global Catalog MCP

Primary source: https://shopify.dev/docs/agents/catalog/global-catalog (accessed 2026-11-11).
Auth and rate limits: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#global-catalog-rate-limits (accessed 2026-11-11).

#### Capabilities and Scope
Global Catalog MCP enables cross-merchant discovery across millions of Shopify merchants through a centralized discovery endpoint.

#### Transport and Endpoint Shape
- Transport protocol: Model Context Protocol (MCP) using JSON-RPC 2.0.
- Wire transport: HTTP POST with `Content-Type: application/json`. Also available as stdio via `@shopify/ucp-cli` (`ucp --mcp`).
- Production endpoint: `https://catalog.shopify.com/api/ucp/mcp`
- Headers:
  - `Authorization: Bearer {token}` (for Token tier).
  - RFC 9421 headers: `Signature`, `Signature-Input`, `Content-Digest`, `UCP-Agent` (for Signed tier).
  - `Shopify-Buyer-IP`: NOT required on Global Catalog requests.

#### Tools and Parameters
1. `search_catalog`:
   - Enclosing parameter object: `catalog`
   - `catalog.query` (string, required): Search query keywords or natural language phrase (e.g. "running shoes size 44").
   - `catalog.catalog_id` (string, optional): Specific catalog configuration ID saved in Dev Dashboard.
   - `catalog.filters` (object, optional):
     - `catalog.filters.shops` (array of strings, max 1,000 items): List of shop GIDs to constrain results.
     - `catalog.filters.price` (object, optional): Price filter with `min`, `max`, and `currency`.
     - `catalog.filters.media` (array of strings, optional): e.g. `["image", "video", "model_3d"]`.
   - `catalog.pagination` (object, optional):
     - `limit` (integer, min 1, default 10, max 50): Number of results per page.
     - `cursor` (string, optional): Opaque cursor from preceding response.
   - `catalog.context` (object, optional): Buyer context flags including `address_country`, `currency`, `language`, and `intent`.
   - `catalog.sources` (array of strings, optional, Beta): Source filter (`["shopify"]`, `["shopify", "external"]`).
2. `lookup_catalog`:
   - `catalog.identifiers` (array of strings, required): List of product or variant GIDs (up to 10 items) or deep links to batch-resolve current pricing and availability.
   - `catalog.context` (object, optional): Localization hints (`address_country`, `currency`).
3. `get_product`:
   - `catalog.id` (string, required): Shopify Product GID (e.g. `gid://shopify/Product/123456789`).
   - `catalog.selections` (array of objects, optional): Selected variant options for resolution (e.g. `[{"name": "Size", "label": "44"}]`).
   - `catalog.context` (object, optional): Regional delivery context.

#### Rate Limits and Constraints
- Default limit: Exactly 5 requests per second per authenticated API client.
- Quota sharing: `search_catalog`, `get_product`, and `lookup_catalog` share the 5 req/s pool.
- Pagination ceiling: 1,000 results maximum depth. Beyond 1,000 items, `has_next_page` returns false.
- Filter ceiling: 1,000 shop IDs maximum per `catalog.filters.shops`.
- Status code on limit breach: HTTP 429 with `Retry-After` header.

#### Status
- Core tools: General Availability (GA).
- Source expansion (`catalog.sources`): Beta.
- Promoted Placements: Developer Preview (waitlist access).

---

### 3. Surface 2: Cart MCP

Primary source: https://shopify.dev/docs/agents/carts-and-checkout/cart-mcp (accessed 2026-11-11).
Auth and rate limits: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#traffic-tiers (accessed 2026-11-11).

#### Capabilities and Scope
Implements the UCP cart capability (`dev.ucp.shopping.cart`, version `2026-08-25`). Serves as a pre-checkout container holding line items, quantities, buyer delivery context, and estimated totals before committing to a purchase.

#### Transport and Endpoint Shape
- Transport protocol: Model Context Protocol (MCP) using JSON-RPC 2.0.
- Wire transport: HTTP POST with `Content-Type: application/json`.
- Endpoint: `https://{shop-domain}/api/ucp/mcp` (merchant-hosted UCP endpoint).
- Endpoint discovery: `GET https://{shop-domain}/.well-known/ucp`.

#### Tools and Parameters
1. `create_cart`:
   - `meta` (object, required): Request metadata containing `meta["ucp-agent"].profile` pointing to agent's hosted profile.
   - `cart` (object, required):
     - `cart.line_items` (array of objects, required): Items to stage in cart. Each element contains:
       - `item.id` (string, required): Shopify Product Variant GID (e.g. `gid://shopify/ProductVariant/987654321`).
       - `quantity` (integer, required): Item quantity.
     - `cart.context` (object, optional): Buyer localization hints:
       - `address_country` (string, e.g. "US", "PL")
       - `address_region` (string)
       - `postal_code` (string)
2. `get_cart`:
   - `id` (string, required, top-level in arguments): Cart GID (e.g. `gid://shopify/Cart/abc123`).
   - `meta` (object, required): `meta["ucp-agent"].profile`.
3. `update_cart`:
   - `id` (string, required, top-level in arguments): Cart GID.
   - Payload fields matching the cart object.
   - Semantics: Strict PUT semantics. Replaces the cart's full contents. Omitted items are deleted.
   - `meta` (object, required): `meta["ucp-agent"].profile`.
4. `cancel_cart`:
   - `id` (string, required, top-level in arguments): Cart GID.
   - `meta` (object, required): Must contain both `meta["ucp-agent"].profile` and `meta["idempotency-key"]` (UUID).

#### Auth Tiers and Buyer IP Rules
- Anonymous: Supported. Unauthenticated calls can create, read, and update carts at lowest shared limits.
- Signed: Supported. RFC 9421 signature. Does not require buyer IP.
- Token: Supported. Every `tools/call` to `https://{shop-domain}/api/ucp/mcp` strictly requires the `Shopify-Buyer-IP` header. Omission returns HTTP 422 `Missing required buyer IP header`.

#### Rate Limits
- Rate limited dynamically per store and per tier.
- Throttled less strictly than Checkout MCP at every tier.

#### Status
- General Availability (GA).

---

### 4. Surface 3: Checkout MCP

Primary source: https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp (accessed 2026-11-11).
Developer discussions: https://community.shopify.dev/t/how-can-a-token-tier-ucp-client-obtain-permission-to-call-complete-checkout/36590 (accessed 2026-11-11).

#### Capabilities and Scope
Implements the UCP checkout capability (`dev.ucp.shopping.checkout`, version `2026-08-25`). Converts carts into formal checkout sessions, calculates taxes and shipping options, enforces order policies, and generates the `continue_url` handoff.

#### Transport and Endpoint Shape
- Transport protocol: Model Context Protocol (MCP) using JSON-RPC 2.0.
- Wire transport: HTTP POST with `Content-Type: application/json`.
- Alternative in-browser transport: Checkout WebMCP using browser Web Bot Auth (WBA) and Ed25519 signatures.
- Endpoint: `https://{shop-domain}/api/ucp/mcp`.

#### Tools and Parameters
1. `create_checkout`:
   - `meta` (object, required): `meta["ucp-agent"].profile`.
   - `checkout` (object, required):
     - `checkout.cart_id` (string, optional): Cart GID to convert into checkout.
     - Alternatively, direct `line_items` array (each with `item.id`, `quantity`) and optional `buyer` object.
2. `get_checkout`:
   - `id` (string, required, top-level in arguments): Checkout session ID.
   - `meta` (object, required): `meta["ucp-agent"].profile`.
3. `update_checkout`:
   - `id` (string, required, top-level in arguments): Checkout session ID.
   - `checkout` (object, required): Full replacement state (strict PUT semantics).
   - Response-only field exclusion rule: Fields such as `checkout.buyer.country_code` and `checkout.payment.instruments[].display` must be removed before sending, or Shopify rejects the update.
   - `meta` (object, required): `meta["ucp-agent"].profile`.
4. `complete_checkout`:
   - `id` (string, required, top-level in arguments): Checkout session ID.
   - `meta` (object, required): Must contain `meta["ucp-agent"].profile` and `meta["idempotency-key"]` (UUID).
   - Direct purchase completion requires private partner approval (`dev.ucp.shopping.checkout:manage`) and active merchant channel enablement. Without both, returns error `checkout_completion_ineligible` and requires handoff to `continue_url`.
5. `cancel_checkout`:
   - `id` (string, required, top-level in arguments): Checkout session ID.
   - `meta` (object, required): `meta["ucp-agent"].profile` and `meta["idempotency-key"]` (UUID).

#### Auth Tiers and Buyer IP Rules
- Anonymous: NOT available.
- Signed: Available for `create_checkout`, `get_checkout`, `update_checkout`, `cancel_checkout`. Does not require buyer IP. `complete_checkout` is disallowed.
- Token: Available for all checkout tools. Requires `Shopify-Buyer-IP` header on every call.

#### Rate Limits
- Rate limited dynamically per store and per tier.
- Throttled more strictly than Cart MCP at every tier.

#### Status
- Session creation and updates: General Availability (GA).
- Direct API completion (`complete_checkout`): Gated private partner access (no self-serve portal).

---

### 5. Surface 4: Order MCP

Primary source: https://shopify.dev/docs/agents/orders/order-mcp (accessed 2026-11-11).
Auth and rate limits: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#token (accessed 2026-11-11).

#### Capabilities and Scope
Implements the UCP order capability (`dev.ucp.shopping.order`, version `2026-08-25`). Fetches order state on demand for purchases completed through the calling agent.

#### Transport and Endpoint Shape
- Transport protocol: Model Context Protocol (MCP) using JSON-RPC 2.0.
- Wire transport: HTTP POST with `Content-Type: application/json`.
- Endpoint: `https://{shop-domain}/api/ucp/mcp`.

#### Tools and Parameters
1. `get_order`:
   - `id` (string, required, top-level in arguments): Shopify Order GID (e.g. `gid://shopify/Order/123456789`).
   - Constraint: Restricted strictly to orders originated and completed through the calling agent client.
   - Returned data: Line items, presentment currency, money totals, fulfillment events, returns, refunds, exchanges, and order edits.

#### Auth Tiers and Headers
- Anonymous: Disallowed.
- Signed: Disallowed.
- Token: Strictly required. Client token must include OAuth scope `read_global_api_orders`. Must send `Shopify-Buyer-IP` header on each call. Agent profile must declare `dev.ucp.shopping.order`.

#### Rate Limits
- Reserved strictly for on-demand reads (buyer-initiated views or reconciling missed webhooks).
- Proactive updates must use Order webhooks.

#### Status
- General Availability (GA), restricted to Token tier.

---

### 6. Surface 5: Storefront Catalog MCP (vs Legacy Storefront MCP)

Primary source: https://shopify.dev/docs/agents/catalog/storefront-catalog (accessed 2026-11-11).
Migration guide: https://shopify.dev/docs/agents/get-started/migration (accessed 2026-11-11).

#### Relationship Between Surfaces
- Legacy Storefront MCP: Previously served at `https://{shop-domain}/api/mcp`. Deprecated and removed in favor of UCP endpoints.
- Current Storefront Catalog MCP: Hosted at `https://{shop-domain}/api/ucp/mcp`. Implements UCP Catalog (`dev.ucp.shopping.catalog`, version `2026-08-25`) and Location (`dev.ucp.shopping.location`) capabilities scoped to a single merchant.

#### Transport and Endpoint Shape
- Transport: JSON-RPC 2.0 over HTTP POST.
- Endpoint: `https://{shop-domain}/api/ucp/mcp`.

#### Tools and Parameters
- `search_catalog`: Scoped to single merchant store collections, tags, and product types.
- `lookup_catalog`: Resolves product and variant GIDs for that specific store.
- `get_product`: Fetches full product details and evaluates variant options for that store.

#### Auth Tiers and Rate Limits
- Accessible at Anonymous, Signed, and Token tiers.
- Rate limits: Enforced separately per individual store (rather than shared across an API client as on Global Catalog).

#### Status
- General Availability (GA).

---

### 7. Surface 6: Google Universal Cart vs. Universal Checkout

Primary sources:
- Google I/O Announcement (2026-05-19): https://blog.google/products-and-platforms/products/shopping/google-shopping-cart/ (accessed 2026-11-11).
- Google Marketing Live Follow-up (2026-05-20): https://blog.google/products-and-platforms/products/shopping/shopping-updates-google-marketing-live/ (accessed 2026-11-11).
- Google Universal Cart U.S. Rollout Post by Suresh Ganapathy (2026-10-15): https://blog.google/products-and-platforms/products/shopping/universal-cart-launch/ (accessed 2026-11-11).
- Google Canada UCP Checkout Post by Sabrina Geremia (2026-11-04): https://blog.google/intl/en-ca/products/explore-get-answers/a-new-way-to-shop-introducing-a-more-intuitive-agentic-shopping-experience-for-consumers-and-retailers-in-canada/ (accessed 2026-11-11).
- Shopify Universal Checkout Documentation: https://shopify.dev/docs/agents/carts-and-checkout/universal-checkout (accessed 2026-11-11).
- Universal Commerce Protocol Specification: https://ucp.dev (accessed 2026-11-11).

#### Reconciling Google Universal Cart and Protocol Surfaces
A discrepancy exists between consumer marketing nomenclature and technical protocol schemas:
1. **Google Universal Cart is a consumer application feature, not a protocol surface:**
   - On 2026-10-15, Google announced the U.S. consumer rollout of **Universal Cart** in Google Search and the Gemini app.
   - It allows retail shoppers to add products from multiple participating merchants (e.g. Nike, Target, Sephora, Walmart, and Shopify merchants such as Fenty and Steve Madden) into a unified shopping cart within Google's consumer UI.
   - Shoppers can purchase items using Google Pay or transfer items to the merchant site. Retailers remain the merchant of record.
   - This capability is an end-user consumer feature built into Google's proprietary frontends. It is **not** an open developer API or MCP server that third-party developers can query or integrate into external agents.
2. **Protocol and Developer Layer Reality:**
   - In the Universal Commerce Protocol specification at `ucp.dev`, there is **no** capability named `dev.ucp.shopping.universal_cart` and no MCP tool named `universal_cart`.
   - The UCP cart specification (`dev.ucp.shopping.cart`, version `2026-08-25`) defines only per-merchant carts (`create_cart`, `get_cart`, `update_cart`, `cancel_cart`).
   - On Shopify's platform, the developer capability to combine multi-store carts is called **Universal Checkout** (`https://shopify.dev/docs/agents/carts-and-checkout/universal-checkout`).
   - How Universal Checkout works for developers:
     1. The agent creates independent carts for each merchant store using Cart MCP (`create_cart` on each `https://{shop-domain}/api/ucp/mcp`).
     2. The agent submits the collection of resulting cart IDs (`cart_id_1`, `cart_id_2`) to the `create_checkout` tool on the global UCP endpoint (`https://catalog.shopify.com/api/ucp/mcp`).
     3. The service generates a unified `continue_url` representing the combined multi-merchant checkout session, alongside individual store fallback URLs.
     4. The combined checkout is rendered via Shopify Checkout Kit for Web.
3. **Release Status:**
   - Google Universal Cart: General Availability for U.S. consumer users on Google Search and Gemini (launched 2026-10-15); rolling out to Canada (2026-11-04).
   - Shopify Universal Checkout (Developer API): **Early Access** (requires submitting an early access request form via Dev Dashboard; schemas and tool inputs are subject to change).

---

### 8. Universal Commerce Protocol (UCP) Specification Version and Changelog

Primary sources:
- Official specification: https://ucp.dev (accessed 2026-11-11).
- Specification versioning guide: https://ucp.dev/versioning (accessed 2026-11-11).
- GitHub repository: https://github.com/Universal-Commerce-Protocol/ucp (accessed 2026-11-11).
- Releases page: https://github.com/Universal-Commerce-Protocol/ucp/releases (accessed 2026-11-11).
- Announcements: https://ucp.dev/announcements (accessed 2026-11-11).

#### Versioning System
- Date-based versioning scheme (`YYYY-MM-DD`).
- Active major specification release: **`2026-08-25`** (released August 25, 2026).
- Prior release history:
  - `2026-08-25`: Reorganized specifications into Shopping, Payment, and Common sections; introduced vendor-neutral 3D Secure 2, split payments, installments, and transitioned agent profile public keys from `signing_keys` to standard JWK `keys` array.
  - `2026-04-08`: Formalized Cart MCP capability (`dev.ucp.shopping.cart`), RFC 9421 message signatures, identity linking, and structured error envelopes.
  - `2026-01-23` and `2026-01-11`: Initial protocol launch by Google and Shopify defining `/.well-known/ucp` profile discovery and JSON-RPC over MCP transport.
- Changelog locations:
  - Primary code and schema changes: https://github.com/Universal-Commerce-Protocol/ucp/releases and release branches (`release/2026-08-25`).
  - Public announcements: https://ucp.dev/announcements.
  - Shopify-specific agent changes: https://shopify.dev/docs/agents/get-started/migration.

---

### 9. Mapping to Tote MVP Scope (Project Plan Section 4)

| Surface | In Tote MVP? | Architectural Justification |
|---|---|---|
| **Global Catalog MCP** | **YES** | Primary product search engine. Essential for finding items across merchants satisfying buyer constraints (size, price, delivery). |
| **Cart MCP** | **YES** | Creates and updates buyer carts on merchant stores (`create_cart`, `get_cart`, `update_cart`). Allows iterative adjustments before checkout. |
| **Checkout MCP** | **YES (Partial)** | Calls `create_checkout` to convert cart into checkout session and retrieve `continue_url`. Excludes `complete_checkout` (Tote never touches card data or completes purchases via API). |
| **Order MCP** | **NO** | Out of scope for MVP. Tote buyers complete transactions directly on merchant checkout pages via `continue_url`. Tote does not obtain agent-completed order IDs from `complete_checkout`. |
| **Storefront Catalog MCP** | **OPTIONAL** | Secondary in MVP. Global Catalog handles cross-merchant search. Storefront Catalog is reserved for single-store direct queries. |
| **Universal Cart / Universal Checkout** | **NO** | Out of scope for MVP. Universal Checkout requires Early Access approval. Tote MVP handles multi-store purchases via separate carts and distinct `continue_url` links per store. |

---

## Unverified

The following specific points could not be verified from public documentation:
1. Exact criteria or timeline for Shopify Universal Checkout transitioning from Early Access to General Availability.
2. The specific numeric rate limit thresholds (requests per minute and burst capacity) enforced on merchant Storefront Catalog MCP endpoints across Shopify store tiers (Basic vs Shopify Plus). Documentation states only that limits vary by plan and instructs clients to follow `Retry-After`.
3. Whether Shopify plans to introduce a public self-service application form for the `read_global_api_orders` OAuth scope for third-party developer apps outside private partner reviews.

---

## Implications for Tote

1. **Target APIs for ADR-001 (`packages/core`):**
   - Implement client support for exactly three primary UCP surfaces in MVP:
     1. `Global Catalog MCP` (`https://catalog.shopify.com/api/ucp/mcp`)
     2. `Cart MCP` (`https://{shop-domain}/api/ucp/mcp`)
     3. `Checkout MCP` (`https://{shop-domain}/api/ucp/mcp`)
   - Omit `Order MCP` and `Universal Checkout` from `packages/core` MVP scope.

2. **Google Universal Cart vs. Tote Positioning:**
   - Google Universal Cart validates consumer demand for cross-merchant shopping with retailer-of-record handoff.
   - Google Universal Cart is a closed consumer product inside Google Search and Gemini. Tote fills the gap for an open-source, local, developer-controlled agent installable across Claude Code, Gemini CLI, Hermes, OpenClaw, and Telegram.

3. **JSON-RPC Transport and Profile Metadata Handling:**
   - Every tool call across Cart MCP and Checkout MCP requires a top-level `meta` object with `meta["ucp-agent"].profile` declared.
   - Resource operations on existing carts and checkouts (`get_cart`, `update_cart`, `cancel_cart`, `get_checkout`, `update_checkout`, `cancel_checkout`) require resource IDs passed as top-level `id` arguments in JSON-RPC parameters rather than nested in payload objects.
   - `cancel_cart` and `cancel_checkout` require `meta["idempotency-key"]`.

4. **Multi-Store Strategy in MVP:**
   - Because Universal Checkout is in Early Access and requires special API key enrollment, Tote's multi-store feature (project plan, Scenario 3) must generate independent carts and checkouts for each merchant store.
   - Tote will present the buyer with a clean summary list of items and independent `continue_url` links per store.

5. **PUT Semantics and Payload Stripping:**
   - Both `update_cart` and `update_checkout` enforce full PUT replacement semantics.
   - `packages/core` must maintain local state and strip response-only fields (e.g. `buyer.country_code`, `instruments[].display`) prior to sending update payloads.

6. **Specification Compliance:**
   - Base all protocol data models, JSON schemas, and profile declarations in Tote on UCP specification version **`2026-08-25`**.
