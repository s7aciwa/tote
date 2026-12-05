# Tote agent profile

`tote-agent.json` is the UCP agent profile Tote sends as `meta["ucp-agent"].profile` on every Catalog, Cart and Checkout call (ADR-001 decision 3). Merchants fetch this URL to check which capabilities Tote supports.

- Shape follows the hosted example https://shopify.dev/ucp/agent-profiles/examples/2026-08-25/cart-and-checkout.json (UCP version 2026-08-25), not the shorter inline copy on https://shopify.dev/docs/agents/get-started/profile. Shopify rejects a profile without `services` (live answer 2026-11-20: `profile_malformed`, "Missing services"). Catalog capabilities are added per the Global Catalog page (see ADR-001 decision 3).
- No signing keys: Tote uses the Token tier for interactive use. Keys are added only if the Index uses the Signed tier.
- Content-Type must be `application/json`. A GitHub gist raw URL serves `text/plain` and Shopify rejects it (`profile_malformed`, "Invalid content type"). A gist works through gist.githack.com, or use GitHub Pages or your own domain.
- Hosting: any public HTTPS URL that serves this file (the page names a static host such as GitHub raw, or your own domain). the maintainer publishes it; agents never do.
- After publishing, set `TOTE_AGENT_PROFILE_URL` in `.env` to that URL.
