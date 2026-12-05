# Research R-02: Auth Tiers, Buyer IP, and Checkout Permissions

Date of access: 2026-11-11
Author: researcher (team Tote)

## Question

What does each Universal Commerce Protocol (UCP) authentication tier (Anonymous, Signed, Token) allow and throttle on Shopify's MCP endpoints, which calls strictly require the `Shopify-Buyer-IP` header, what does an HTTP 422 failure look like, can an agent in the Signed tier create carts and checkouts without a buyer present (resolving the open question in section 6 of the project plan, internal and not published, for Agent Shopping Index), what is the JWT token lifetime and refresh cycle, how does a developer obtain permission to call `complete_checkout`, and what are the pagination and update semantics?

## Short answer

1. **Three auth tiers on Shopify UCP MCP:**
   - **Anonymous:** Unauthenticated. Grants access to Catalog tools (`search_catalog`, `get_product`, `lookup_catalog`) and Cart tools (`create_cart`, `get_cart`, `update_cart`, `cancel_cart`). No access to Checkout tools or Order tools. Rate limits are the lowest and shared across all unauthenticated traffic.
   - **Signed:** Cryptographically signed HTTP requests per RFC 9421 using ECDSA P-256 (`ES256`) verified against keys published in the agent profile (`/.well-known/ucp`). Grants access to Catalog, Cart, and Checkout tools (`create_checkout`, `get_checkout`, `update_checkout`, `cancel_checkout`). No access to `complete_checkout` or Order tools.
   - **Token:** Bearer JWT issued via OAuth client credentials grant (`https://api.shopify.com/auth/access_token`) using credentials from Shopify Dev Dashboard. Grants access to Catalog, Cart, Checkout, and Order tools (with `read_global_api_orders`). Grants `complete_checkout` only when granted permission by Shopify and enabled on the merchant shop.

2. **Buyer IP requirement (`Shopify-Buyer-IP`):**
   - Strictly mandatory on **every** Token-tier `tools/call` to a merchant's UCP endpoint (`https://{shop-domain}/api/ucp/mcp`), including read-only calls like `get_cart` and `get_checkout`.
   - Not required on Global Catalog (`https://catalog.shopify.com/api/ucp/mcp`), discovery requests (`initialize`, `tools/list`), or on **any** Signed or Anonymous requests.
   - If omitted or invalid on a Token-tier merchant call, Shopify rejects the request with HTTP 422: `{"jsonrpc": "2.0", "id": 1, "error": {"code": -32000, "message": "AuthenticationFailed", "data": "Missing required buyer IP header."}}`.

3. **Signed tier allows cart and checkout creation without a buyer present:**
   - **Yes.** Because the `Shopify-Buyer-IP` header is required only for Token-tier requests and explicitly waived for Signed requests, an autonomous runner (such as Agent Shopping Index) can create carts, inspect carts, convert carts to checkouts, and update checkouts using Signed requests without a buyer present. It stops before `complete_checkout`, which is not available at the Signed tier anyway.

4. **JWT lifetime and refresh:**
   - Token-tier JWT bearer tokens expire in 60 minutes (3,600 seconds). The token is minted via `POST https://api.shopify.com/auth/access_token` with `grant_type: client_credentials`. Decoded payloads contain `scopes`, `exp`, and `limits`. Clients must cache the token and refresh prior to expiration.

5. **`complete_checkout` permission:**
   - There is no self-service toggle or public application portal in Dev Dashboard. The OAuth scope `dev.ucp.shopping.checkout:manage` returns `error=access_denied` for self-serve clients.
   - Direct API completion requires two gates evaluated together: (1) client token permission explicitly granted by Shopify via partner onboarding, and (2) the merchant having the agent channel enabled on their shop.
   - Without both gates, Shopify returns error `checkout_completion_ineligible` with status `requires_escalation`.
   - General-access integrations must hand off via `continue_url` to Shopify's native checkout UI.

6. **Pagination and update semantics:**
   - Global Catalog search supports cursor pagination with page size between 1 and 50 (default 10) and a maximum pagination depth of 1,000 results.
   - `update_checkout` enforces strict HTTP PUT semantics: the entire checkout payload is replaced; partial updates are not merged.

## Evidence (direct links, access date: 2026-11-11)

### 1. Auth Tiers and Capabilities Matrix

Primary source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#traffic-tiers (accessed 2026-11-11).

| Auth Tier | Credential / Mechanism | Catalog Tools | Cart Tools | Checkout Tools | `complete_checkout` | Order Tools | Rate Limits |
|---|---|---|---|---|---|---|---|
| **Anonymous** | None (no headers) | Yes | Yes | No | No | No | Lowest; shared across all unauthenticated IP traffic |
| **Signed** | RFC 9421 HTTP Message Signatures (ECDSA P-256) | Yes | Yes | Yes | No | No | Moderate; separate Cart and Checkout quotas |
| **Token** | Bearer JWT (OAuth client credentials from Dev Dashboard) | Yes (personalized with buyer-linked token) | Yes | Yes (discounts with buyer-linked token) | Only when granted permission by Shopify | Yes (with `read_global_api_orders`) | Highest; separate Cart and Checkout quotas |

Load-bearing quotes on tier capabilities:
- **Anonymous:** "Access catalog and cart tools at the lowest rate limits. Checkout tools, including complete_checkout, and order tools aren't available at this tier. To use Checkout MCP, authenticate with a token or sign your requests (Signed)." (Source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#anonymous)
- **Signed:** "Access cart and checkout tools at lower rate limits than the Token tier. complete_checkout and order tools aren't available at this tier." (Source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#signed)
- **Token:** "Access cart, checkout, and order tools at the highest rate limits. Call complete_checkout when your token has been granted the required permission to complete purchases on the shop's behalf. Call get_order when your token includes the read_global_api_orders scope. Order access is restricted to orders placed through your agent." (Source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#token)

### 2. Rate Limits across Endpoints

Primary source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#global-catalog-rate-limits (accessed 2026-11-11).

#### Global Catalog Rate Limits
- Endpoint: `https://catalog.shopify.com/api/ucp/mcp`
- Default authenticated allowance: 5 requests per second per API client.
- Shared quota tools: `search_catalog`, `get_product`, and `lookup_catalog` share the 5 requests/second limit.
- Load-bearing quote: "Authenticated requests to the Global Catalog endpoint, https://catalog.shopify.com/api/ucp/mcp, are rate limited for each API client. The default limit is 5 requests each second for each API client. The following Catalog tools share the same quota: search_catalog, get_product, lookup_catalog. These limits apply only to the Global Catalog. Storefront Catalog requests to a store's /api/ucp/mcp endpoint use the same tool names, but they're rate limited separately for each store."
- Unauthenticated requests: "Unauthenticated requests are rate limited for each IP address and also share a single limit with all other unauthenticated traffic, so their throughput isn't guaranteed. Don't use unauthenticated requests for production traffic."
- Limit increases: Requested via Shopify representative, partner contact, or Shopify Help Center with client ID, projected volume, and business justification.

#### Merchant Storefront Endpoint Rate Limits
- Endpoint: `https://{shop-domain}/api/ucp/mcp`
- Tools served: Storefront Catalog, Cart MCP, Checkout MCP, and Order MCP.
- Rate-limit hierarchy: Token tier receives highest limits, Signed tier receives lower limits, Anonymous receives lowest limits.
- Surface throttling: "Checkout MCP is rate-limited more strictly than Cart MCP at every tier. Use Cart MCP to iterate on line items, refine context, and estimate totals, and reserve Checkout MCP for buyers who are ready to purchase." (Source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#traffic-tiers)
- Order MCP guidance: "Order MCP is for on-demand reads. Reserve get_order for buyer-initiated views and reconciling missed webhooks. For proactive lifecycle updates, subscribe to Order webhooks." (Source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#traffic-tiers)
- Rate limit response: HTTP 429 with `Retry-After` header.
  ```json
  {
    "jsonrpc": "2.0",
    "id": 1,
    "error": {
      "code": -32000,
      "message": "Rate limit exceeded",
      "data": "Too many requests, please retry after 30 seconds"
    }
  }
  ```
- Load-bearing quote: "Wait the number of seconds in Retry-After, then retry with exponential backoff and jitter. When you retry a call that takes meta[\"idempotency-key\"], such as complete_checkout, reuse the key from the original request so the retry doesn't repeat the action. On merchant UCP MCP endpoints, allowances differ by tier and by tool and can change, so read Retry-After from each 429 response instead of hard-coding a request budget." (Source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#rate-limit-responses)

### 3. Buyer IP Header (`Shopify-Buyer-IP`)

Primary source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#buyer-ip-header (accessed 2026-11-11).

- **Purpose and requirement:**
  "A Token-tier request acts for a specific buyer, so Shopify needs that buyer's IP address. Send it in the Shopify-Buyer-IP header on every tools/call request to a merchant's UCP MCP endpoint, https://{shop-domain}/api/ucp/mcp. That endpoint serves Storefront Catalog, Cart MCP, Checkout MCP, and Order MCP. Global Catalog requests don't need the header."
- **Scope of calls requiring buyer IP:**
  "On every Token-tier tools/call, including read-only calls such as get_cart and get_order. Discovery requests such as initialize and tools/list don't need it, and neither do Signed or Anonymous requests."
- **Absence of buyer presence:**
  "There's no placeholder value, and Shopify doesn't fall back to the address your agent connects from. If your agent makes a Token-tier tools/call when no buyer is present, such as from a scheduled job, then the call fails."
- **HTTP 422 failure response:**
  "If the header is missing or isn't a valid IP address, then Shopify rejects the request with HTTP 422:
  ```json
  {
    "jsonrpc": "2.0",
    "id": 1,
    "error": {
      "code": -32000,
      "message": "AuthenticationFailed",
      "data": "Missing required buyer IP header."
    }
  }
  ```"

### 4. Resolution of Project Plan Section 6: Signed Tier for Autonomous Testing

Primary source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#buyer-ip-header and https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#signed (accessed 2026-11-11).

Section 6 of the project plan (internal, not published) posed the open question:
"Poziom Token wymaga IP kupujacego, wiec Index w tle nie wywola checkoutu na tym poziomie. Czy poziom Signed pozwala utworzyc checkout bez obecnosci kupujacego?"

**Answer: Yes.**
Official documentation establishes two facts:
1. `Shopify-Buyer-IP` is required exclusively for Token-tier requests: "Discovery requests such as initialize and tools/list don't need it, and neither do Signed or Anonymous requests."
2. The Signed tier explicitly permits access to checkout tools: "What you can do: Access cart and checkout tools at lower rate limits than the Token tier. complete_checkout and order tools aren't available at this tier."

Therefore, an unattended runner (such as Agent Shopping Index) can invoke `create_cart`, `get_cart`, `update_cart`, `create_checkout`, `get_checkout`, and `update_checkout` against merchant endpoints without a human buyer present, provided the agent signs requests with RFC 9421 HTTP Message Signatures. The runner does not trigger the HTTP 422 buyer IP rejection. Testing naturally stops prior to payment, as `complete_checkout` is disabled at the Signed tier.

### 5. Implementation of Signed Requests (RFC 9421)

Primary sources:
- UCP Signatures Specification: https://ucp.dev/2026-08-25/specification/signatures/ (accessed 2026-11-11).
- Shopify Agent Profile Guide: https://shopify.dev/docs/agents/get-started/profile (accessed 2026-11-11).

Key technical specifications for Signed tier:
- Standard: RFC 9421 (HTTP Message Signatures) and RFC 9530 (Content-Digest).
- Cryptographic baseline algorithm: ECDSA P-256 with SHA-256 (`ES256`).
- Key publication format: JSON Web Key (JWK) per RFC 7517 in the agent's hosted profile (`/.well-known/ucp`), inside the `keys[]` array.
- Wire headers required on signed requests:
  - `Content-Digest`: SHA-256 digest of request body (`sha-256=:<base64>:`).
  - `Signature-Input`: Signature metadata defining covered components (`@method`, `@authority`, `@path`, `ucp-agent`, `idempotency-key`, `content-digest`, `content-type`), `keyid`, and parameters.
  - `Signature`: Base64 signature bytes.
  - `UCP-Agent`: Agent profile URL (`profile="https://..."`).
- Shopify verifies the signature by fetching the agent's public key from the profile declared in `meta["ucp-agent"].profile`.

### 6. JWT Token Lifetime, Minting, and Refresh

Primary sources:
- Shopify Authentication Guide: https://shopify.dev/docs/agents/get-started/authentication#step-3-set-up-authentication (accessed 2026-11-11).
- Checkout MCP Guide: https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp#authenticate (accessed 2026-11-11).

Key parameters:
- **Lifetime:** Exactly 60 minutes (3,600 seconds).
- **Load-bearing quote:** "JWT tokens created from Dev Dashboard credentials have a 60-minute TTL." (Source: https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp#authenticate). "The token expires after 60 minutes, so fetching it at runtime on each run ensures requests never fail due to an expired token." (Source: https://shopify.dev/docs/agents/get-started/authentication#step-3-set-up-authentication).
- **Token endpoint:** `POST https://api.shopify.com/auth/access_token`
- **Request payload:**
  ```json
  {
    "client_id": "{your_client_id}",
    "client_secret": "{your_client_secret}",
    "grant_type": "client_credentials"
  }
  ```
- **Response payload:**
  ```json
  {
    "access_token": "{bearer_token}",
    "token_type": "Bearer"
  }
  ```
- **Payload inspection:** Decoded token body (base64url payload) contains `scopes`, `exp` (UNIX epoch expiration timestamp in seconds), and `limits`.
- **Refresh strategy for Tote:** Maintain an in-memory cached bearer token with proactive renewal 5 to 10 minutes prior to expiration (at minute 50 to 55), or fetch on agent process start.

### 7. How `complete_checkout` Permission Is Obtained

Primary sources:
- Shopify Developer Community thread 36590 ("How can a Token-tier UCP client obtain permission to call complete_checkout?"): https://community.shopify.dev/t/how-can-a-token-tier-ucp-client-obtain-permission-to-call-complete-checkout/36590 (accessed 2026-11-11).
- Shopify Developer Community thread 34484 ("Seeking guidance on complete_checkout for agentic commerce platform"): https://community.shopify.dev/t/seeking-guidance-on-complete-checkout-for-agentic-commerce-platform/34484 (accessed 2026-11-11).
- Shopify Checkout MCP Documentation: https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp#complete_checkout (accessed 2026-11-11).

Key facts established by Shopify staff (Alan_G, post date 2026-09-02, verified 2026-11-11):
- **No self-service availability:** Standard credentials minted from Dev Dashboard do not contain permission to call `complete_checkout`. The permission cannot be requested via any self-service picker or UI.
- **Hidden OAuth scope:** The scope `dev.ucp.shopping.checkout:manage` is advertised in Shop OAuth metadata (`accounts.shop.app/oauth/authorize`), but requesting it produces `error=access_denied` for external self-serve client IDs.
- **Two gates evaluated concurrently:**
  1. Client entitlement: The client ID must be onboarded and permissioned by Shopify.
  2. Merchant channel: The merchant store must have that specific agent channel enabled.
- **Error when permission is absent:**
  If either gate fails, Shopify returns:
  ```json
  {
    "type": "error",
    "code": "checkout_completion_ineligible",
    "content": "This checkout is ineligible for completion via API. Use the continue_url to complete checkout on the merchant's storefront.",
    "severity": "requires_buyer_review"
  }
  ```
  with checkout status `requires_escalation`.
- **Status distinction:**
  `ready_for_complete` indicates that the data payload (shipping, lines, taxes) is valid. It does not indicate that the API client has permission to complete the purchase.
- **Supported path for general access:**
  Shopify states that `continue_url` is the documented, supported integration path for general-access developers. For an embedded browser UI, Shopify recommends Checkout Kit.
- **Payment handler constraints:**
  `dev.shopify.card` accepts only Shopify-issued card tokens; external network tokenized credentials (DPAN + cryptogram) are rejected. Shop Pay (`dev.shopify.shop_pay`) is the documented delegated payment handler.

### 8. Pagination Limits

Primary source: https://shopify.dev/docs/agents/catalog/global-catalog#search_catalog (accessed 2026-11-11).

- **Cursor pagination controls (`catalog.pagination`):**
  - Parameter `limit`: Integer, minimum 1, default 10, maximum 50.
  - Parameter `cursor`: Opaque string from prior response.
  - Maximum result depth: 1,000 results.
  - Load-bearing quote: "Cursor-based pagination controls. Accepts cursor (string, opaque cursor from a previous response) and limit (integer, min 1, default 10, max 50). Pass the returned pagination.cursor as catalog.pagination.cursor to request the next page. The cursor carries only the next result offset, so the request's limit controls page size. You can paginate up to 1,000 results. Beyond that depth, has_next_page is false regardless of how many results match. The total_count field in the response is an estimate of how many results match the query, not an exact count. Don't rely on it for precise totals or to calculate an exact number of pages."
- **Shop ID filter limits (`catalog.filters.shops`):**
  - Accepts an array of shop GIDs.
  - Maximum: 1,000 shop IDs per request ("You can pass up to 1000 shop IDs per request.").

### 9. Checkout Semantics and Escalation Flow

Primary source: https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp (accessed 2026-11-11).

#### PUT Semantics on `update_checkout`
- Load-bearing quote: "update_checkout uses PUT semantics. Each request replaces the full checkout state with the payload you send. Omit a field (for example line_items or buyer) and it is removed from the checkout. There is no server-side merge of partial updates. Before sending an update, remove response-only fields from the payload. checkout.buyer.country_code isn't accepted as input. checkout.payment.instruments[].display is response-only. For fulfillment updates, checkout.fulfillment.methods[].id is optional, but line_item_ids is required." (Source: https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp#update_checkout)

#### Idempotency Keys
- Mandatory on mutating finalization and cancellation operations:
  - `complete_checkout`
  - `cancel_checkout`
  - `cancel_cart`
- Format: Unique UUID passed in `meta["idempotency-key"]`.
- Retry rule: When retrying an HTTP 429 response, client must reuse the original idempotency key to prevent double actions.

#### Escalation Handling
- Status values: `requires_escalation`, `requires_buyer_review`, `redirect_to_checkout_required`.
- Escalation target: `continue_url` in the checkout response.
- Flow: When a merchant requires customer interaction (such as 3DS challenge, custom checkout extensions, login, or when API completion is ineligible), the agent delivers `continue_url` to the buyer.

## Unverified

The following specific aspects could not be verified from public documentation and require caution:
- Whether Shopify plans to open a formal partner intake or waitlist for self-serve `complete_checkout` applications during 2027.
- The numerical rate limits (exact requests per minute or burst limits) enforced on merchant endpoints (`https://{shop-domain}/api/ucp/mcp`) for Cart MCP and Checkout MCP across different shop plans (Shopify Basic vs Shopify Plus), as Shopify documents only that allowances differ dynamically by tier and tool and instructs clients to follow the `Retry-After` header.
- Whether any live merchants currently allow third-party delegated payment handlers other than Google Pay (`com.google.pay`) and Shop Pay (`dev.shopify.shop_pay`).

## Implications for Tote

1. **Dual-Tier Architecture for `packages/core`:**
   - **Interactive User Agent (CLI, Bot, MCP server):**
     Authenticate via **Token tier** for Global Catalog search to utilize the dedicated 5 req/s API client allowance. When interacting with merchant store Cart and Checkout tools on behalf of an active buyer, extract the user's real remote IP and pass it in `Shopify-Buyer-IP`.
   - **Autonomous Batch Runner (`index/` for Agent Shopping Index):**
     Authenticate via **Signed tier** (RFC 9421 HTTP Message Signatures using an ECDSA P-256 key published at Tote's `/.well-known/ucp` agent profile). Because Signed requests do not require `Shopify-Buyer-IP`, the Index runner can systematically execute cart creation, cart inspection, checkout creation, and checkout updates across 100 to 1,000 stores without buyer presence and without encountering HTTP 422 errors.

2. **Validation of Tote Safety Architecture:**
   - Tote never requests, handles, or stores credit card numbers.
   - Stopping at `continue_url` is not an MVP deficiency; it is Shopify's documented, officially supported path for general-access AI agents. This validates Tote's product positioning: "Zero payments handled, safe buyer handoff via continue_url."

3. **`update_checkout` State Management:**
   - Because `update_checkout` replaces the complete checkout object rather than performing partial merges, `packages/core` must maintain full client-side state.
   - Before submitting updates, `packages/core` must automatically strip response-only fields (such as `checkout.buyer.country_code` and `checkout.payment.instruments[].display`) to prevent 400 validation rejections.
   - Recommendation: Keep iterative adjustments on Cart MCP (which allows partial additions and modifications) and create the checkout object only when the buyer is ready to transact.

4. **Token Lifecycle Management in `packages/core`:**
   - Implement an in-memory token cache storing `access_token` and `exp`.
   - Schedule proactive token refreshing at 50 minutes (well before the 60-minute TTL expiration) to avoid mid-session authorization failures.

5. **Rate Limiting, Retries, and Idempotency:**
   - Enforce client-side rate limiting on Global Catalog queries at 5 requests per second.
   - For merchant UCP MCP endpoints, parse the `Retry-After` header on HTTP 429 responses, apply exponential backoff with jitter, and preserve `meta["idempotency-key"]` across retry attempts.

6. **Catalog Pagination Engine:**
   - Implement a standard pagination helper in `packages/core` for `search_catalog` that accepts a `limit` between 1 and 50 (defaulting to 10 or 50 depending on query breadth), loops using opaque cursors, and caps at the hard platform ceiling of 1,000 results.
   - Treat `total_count` as an approximate estimate rather than a strict item count.
