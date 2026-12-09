# Changelog

All notable changes to Tote are recorded in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The four
npm packages (`tote-agent`, `tote-mcp`, `tote-agent-core`, `tote-agent-loop`) share one
version number.

## [Unreleased]

### Added

- Top shops by matching offers. After the results, `tote ask` and `tote search` print the
  3 shops with the most matching offers: seller name, the seller's public domain (never a
  myshopify.com domain) and the counts. In `tote ask` an offer matches when no constraint
  check is UNMET, and a second count gives the offers that meet every constraint, with
  ships-to counted as met because the merchant confirms it at the cart. In `tote search`
  every offer counts. An offer the catalog marks unavailable never counts.
- The counts cover only the offers fetched in that run. Tote fetches no extra pages for
  them and keeps no tally after the run.
- `tote web` shows the same block as a strip on the Browse and Ask tabs, with each domain
  linked. The MCP `search` result carries it as `untrusted_data.top_shops`.

## [0.1.0] - 2026-12-05

First release on npm: `tote-agent` (the `tote` command), `tote-mcp`, `tote-agent-core`
and `tote-agent-loop`.

### Added

- `tote search`: Global Catalog search, one row per variant (title, price, shop,
  available). No model and no cart.
- `tote ask`: a request in plain words runs search, compare, cart and checkout handoff.
  Max price, size (EU, UK and US systems) and quantity are parsed from the buyer's words
  in code; the ships-to country comes from `--ships-to` or `TOTE_SHIPS_TO`. Each offer
  gets a verdict (`satisfies`, `satisfies_pending_shipping`,
  `incomplete`, `violates`) with one mark per constraint. `--json` output, exit codes 0
  to 3.
- Constraint gate: `build_cart` refuses an offer that does not meet every constraint. On a
  terminal the buyer can accept a gap with an explicit yes; everywhere else it is refused.
- Ships-to is deferred to the merchant's checkout, and a store's `address_undeliverable`
  answer makes it unmet.
- Requests for several items, one variant per product, one cart per shop.
- `tote web`: a local page on 127.0.0.1 behind a random token. Browse tab with product
  cards, add to cart and per-shop carts without a model; Ask tab with the same run as
  `tote ask`. "Go to cart" and "Go to checkout" open the merchant link in one click,
  without showing it on the page.
- `tote-mcp`: an MCP server over stdio or loopback HTTP with `start_request` and the five
  tools (`search`, `get_product`, `compare`, `build_cart`, `start_checkout`). The host
  model gets a one-time local handoff link, never the merchant link.
- A skill folder (`skills/tote/`) for Claude Code, Codex CLI and Gemini CLI.
- Model adapters for Anthropic, OpenAI, Google (paid tier only) and OpenRouter (zero data
  retention routing). A run refuses an adapter without a no-training option.
- UCP client: Anonymous and Token tiers, Global Catalog rate limits (5 requests per second
  per client id at the Token tier, 1 per second at the Anonymous tier), retries with
  jitter that honor `Retry-After`, an endpoint policy, refused redirects and DNS answers
  pinned after a public-address check.
- Store text is sanitized and kept in an untrusted envelope. Injection fixtures cover
  planted variant ids, other shops, override requests and hidden characters.

[Unreleased]: https://github.com/s7aciwa/tote/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/s7aciwa/tote/releases/tag/v0.1.0
