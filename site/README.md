# site

Static Astro website for Tote and the Agent Shopping Index.

## Pages

- `/` (`src/pages/index.astro`): landing page. The hero shows the tote web page as live HTML with example offers; the verdicts section shows the `tote ask` output from `README.md`; the Index section reads the committed model aggregates through the leaderboard loader; the install section renders the commands extracted at build time from `README.md`, `packages/mcp/README.md`, and `skills/README.md`.
- `/docs/` and `/docs/[...slug]/`: documentation pages generated directly at build time from `README.md`, `packages/*/README.md`, `skills/README.md`, and `integrations/*/README.md`.
- `/methodology/`: rendered directly at build time from `docs/index/methodology.md`.
- `/leaderboard/`: reads committed aggregate JSON files from `index/results/aggregates/` and falls back to `src/data/sample-aggregates.json` (clearly marked "Sample data, not results") until aggregates are committed.
- `/traces/` and `/traces/[...slug]/`: static trace viewer reading published runs from `index/results/traces/` (`TraceIndexSchema` and `TraceFileSchema` from `@tote/index`), showing each run step by step (prompt, collapsible JSON tool arguments and results, Tote's constraint checks with `met`/`unmet`/`unknown`/`deferred` badges, final pre-cancel cart, cost, tokens, and inference time).
- `/404.html` (`src/pages/404.astro`): the not-found page, with `noindex` and no canonical URL.

## Commands

Run from the repository root with pnpm:

```sh
npx -y pnpm@10.20.0 --filter site build
npx -y pnpm@10.20.0 --filter site typecheck
npx -y pnpm@10.20.0 --filter site lint
npx -y pnpm@10.20.0 --filter site test
```

For local preview (bound to `127.0.0.1`):

```sh
npx -y pnpm@10.20.0 --filter site preview
```

To build under a sub-path (as GitHub Pages project sites do):

```sh
SITE_URL=https://<owner>.github.io SITE_BASE=/tote/ npx -y pnpm@10.20.0 --filter site build
```

## Production: toteagent.com on Cloudflare Pages

The production site is https://toteagent.com, served by Cloudflare Pages from the repository's `public` branch. Connecting the repository and the domain is done by the maintainer in the Cloudflare dashboard (**Workers & Pages > Create > Pages > Connect to Git**). The project settings:

| Setting                             | Value                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| Production branch                   | `public`                                                                                   |
| Framework preset                    | None                                                                                       |
| Build command                       | `npx -y pnpm@10.20.0 install --frozen-lockfile && npx -y pnpm@10.20.0 --filter site build` |
| Build output directory              | `site/dist`                                                                                |
| Root directory                      | (empty: the repository root)                                                               |
| Environment variable `SITE_URL`     | `https://toteagent.com`                                                                    |
| Environment variable `SITE_BASE`    | `/`                                                                                        |
| Environment variable `NODE_VERSION` | `22.19`                                                                                    |

Then add `toteagent.com` under **Custom domains** of the Pages project. The domain's DNS is already on Cloudflare, so Pages creates the record.

What the build ships for Cloudflare:

- `public/_headers`: Content-Security-Policy (`default-src 'self'`, no other host), `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security`, a one-year cache for `/_astro/*` and `/assets/fonts/*`, and revalidation for HTML pages. If a page starts to load a new kind of resource, update the policy there; `test/production.test.ts` fails until it matches the built pages.
- `404.html` from `src/pages/404.astro`: Cloudflare Pages serves it for any path that does not exist.
- `sitemap.xml` and `robots.txt`, written after the build by the `tote-seo-files` hook in `astro.config.mjs` (`src/lib/seo.ts`) from the pages Astro built, on `SITE_URL` and `SITE_BASE`.
- Every page except the 404 page has `<link rel="canonical">` and `og:url` on `SITE_URL`; `og:image` is `public/og.png` (1200 x 630), also absolute.

`SITE_URL` defaults to `https://toteagent.com` when it is not set (`src/config/site.ts`), so a plain local build already produces the production URLs.

To check the production build locally:

```sh
SITE_URL=https://toteagent.com SITE_BASE=/ npx -y pnpm@10.20.0 --filter site build
```

After the first deploy, `curl -sI https://toteagent.com/` shows whether the headers from `_headers` are served.

## GitHub Pages (manual, optional)

`.github/workflows/pages.yml` can still publish a copy under `https://<owner>.github.io/<repo>/`. It runs only on `workflow_dispatch` (no push trigger): open **Settings > Pages**, set **Source** to **GitHub Actions**, then **Actions > pages > Run workflow**. That build sets `SITE_URL=https://<owner>.github.io` and `SITE_BASE=/<repo>/`, so canonical links point at the GitHub Pages copy; `_headers` has no effect there.

## Configuration and constraints

- `src/config/site.ts` holds the product name (`PRODUCT_NAME`), the site origin (`SITE_URL`, from the environment), the repository (`REPO_URL`) and the npm package names (`NPM_CLI`, `NPM_MCP`). Pages read them from there.
- The install commands on the landing page come from `README.md` (Install: With npx, From source), `packages/mcp/README.md` and `skills/README.md`. While `README.md` says the npm packages are not published yet, the install section says so too.
- Static output only (`output: "static"`). No external fonts, analytics, or third-party trackers.
- One light theme. The theme toggle of the first version was removed with the redesign (T-20).

## Design system

- The layout, type scale, buttons, nav, footer and motion come from the design-taste-frontend skill kit, copied unchanged into `public/assets/`. The kit is MIT licensed, Copyright (c) 2026 Leonxlnx, from https://github.com/Leonxlnx/taste-skill (commit 952435f); the licence text is `public/assets/LICENSE-taste-skill.txt`. Files used: `system.css`, `system.js`, `ui/cards.css`, `ui/ui.js` (imported by `layout/layout.js`), `motion/`, `layout/`, `icons/icon.css`, and on the landing page `moments/` with `word-highlight`. The kit's backgrounds files are not shipped: no page uses a `.bg-*` ground. Do not edit those files: the skill's gate compares them with its own copies. Page CSS lives in `src/styles/global.css`.
- Fonts are self-hosted in `public/assets/fonts/`: Urbanist (variable, latin) and DM Mono 400 and 500 (latin), both under the SIL Open Font License 1.1. The licence texts sit beside the files (`OFL-Urbanist.txt`, `OFL-DM-Mono.txt`). Source: the Fontsource npm packages `@fontsource-variable/urbanist` 5.3.0 and `@fontsource/dm-mono` 5.3.0.
- `public/og.png` (the share image): the tote web window with three offer cards on the sand ground, drawn as an SVG with the site's colours and rendered to PNG with sharp. It has no text, so no font is embedded.
- Host icons in `public/assets/icons/` (Claude Code, OpenAI, Gemini) are from gilbarbara/logos (CC0 drawings); `icons-credits.json` records each source. The marks remain trademarks of their owners, which the footer says.
- No page loads anything from another host. `test/site-policy.test.ts` checks `src/` and `public/` for that. Inline scripts are not used: `public/assets/site/` holds the three small scripts the layout loads (`enter.js`, `moments-early.js`, `copy.js`), so the CSP needs no `'unsafe-inline'` for scripts.
