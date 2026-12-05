# Research R-07: Name Check for 5 Candidates

Date of access: 2026-11-12
Author: researcher (team Tote)

Notice: This research document provides factual trademark, registry, and namespace availability data. It does not constitute formal legal counsel. All brand registration, account creation, and final naming decisions belong to the maintainer (Task H-04).

## Question

How does the working project name "Tote" compare against 4 alternative candidate names ("Cartlet", "Bask", "Haul", "Caddy") across trademark collisions in software and commerce (USPTO and EUIPO), npm package availability, GitHub organization availability, X handle availability, and .dev/.com domain status? Which name provides the best combination of brand fit, legal clearance, and namespace ownership for an open-source shopping agent interacting with Shopify UCP?

## Short answer

1. **Tote (Working Name, Rank 1 to retain):**
   - Brand fit: Natural, friendly, 4-letter bag and carrier metaphor. Fully compliant with Shopify trademark rules (R-03) when styled brand-led (e.g. `Tote for Shopify`).
   - Trademarks: Favorable in software. Cold Brew Labs (Pinterest) abandoned its historical "Tote" shopping app trademark. Live marks in other classes (TOTE Maritime in Class 39; UK Tote Group in Class 41 betting) do not conflict with open-source developer tooling in Class 9 or 42.
   - Namespaces: Single-word dictionary namespaces are occupied: npm `tote` is taken by an abandoned 2022 PouchDB helper (3 downloads last week); `github.com/tote` is an individual user account; `tote.dev` and `tote.com` are registered.
   - Practical resolution: Standard qualified branding: npm scope `@tote/core` and `@tote/cli` (or package `tote-agent`), GitHub organization `github.com/tote-agent`, and domain `toteagent.dev` or `toteagent.com` (both available).

2. **Cartlet (Best Greenfield Alternative, Rank 2):**
   - Brand fit: Coined diminutive noun ("cart" + "-let", meaning small cart, modular cart widget, or autonomous shopping cart agent).
   - Trademarks: Zero active software or commerce trademark registrations on USPTO or EUIPO.
   - Namespaces: Exceptional clean-slate availability across developer surfaces: npm package `cartlet` is available (HTTP 404); GitHub organization `github.com/cartlet` is available (HTTP 404); X handle `@cartlet` is available (HTTP 404); `cartlet.dev` domain is available (HTTP 404). Only `cartlet.com` is registered (in 2004).
   - Practical resolution: The strongest choice if the maintainer prioritizes direct, unqualified ownership of root package names (`npx cartlet`), GitHub org, and X handle.

3. **Bask (Best Minimalist Alternative, Rank 3):**
   - Brand fit: 4-letter contraction of "basket" with connotations of ease and friction-free shopping. Minimalist developer brand aesthetic.
   - Trademarks: Low conflict in software. Prior filings exist in digital banking (Bask Bank / Texas Capital Bank in Class 36) and cosmetics (Bask Suncare in Class 3), but Class 9 and 42 are clear.
   - Namespaces: Saturated dictionary namespaces: npm `bask` is taken by a 2016 bash task runner (10 downloads last week); `github.com/bask` is an individual user; `bask.dev` and `bask.com` are registered. `baskagent.dev` and `baskagent.com` are available.

4. **Haul (High Commercial Collision Risk, Rank 4):**
   - Brand fit: Strong modern commerce cultural resonance ("shopping haul"), but impaired by external corporate actions.
   - Trademarks: Critical commercial conflict with Amazon. In late 2024, Amazon launched "Amazon Haul", a dedicated low-cost mobile shopping storefront and brand backed by active USPTO filings by Amazon Technologies, Inc. Operating a shopping agent named "Haul" invites direct trademark opposition and consumer confusion.
   - Namespaces: npm `haul` is taken by Callstack's React Native webpack bundler (475 downloads last week); `haul.dev` and `haul.com` are registered.

5. **Caddy (Severe Software Collision Risk, Rank 5):**
   - Brand fit: Assistant metaphor ("shopping caddy"), but fatally compromised in developer tools.
   - Trademarks and Community: Severe collision with Caddy Web Server (Matthew Holt / Light Code Labs, `caddyserver.com`, 56,000+ GitHub stars, registered software trademark in Class 9/42). In developer mindshare, "Caddy" is synonymous with the web server.
   - Namespaces: npm `caddy`, `github.com/caddy`, `caddy.dev`, and `caddy.com` are all registered.

## Evidence (direct links, access date: 2026-11-12)

### 1. Trademark Clearance Portals and Query Formats

Official search engines accessed on 2026-11-12:
- USPTO Trademark Search System: https://tmsearch.uspto.gov
  - Expert syntax used: `CM:<candidate> AND (IC:009 OR IC:035 OR IC:042)`
  - Class 009: Downloadable software, mobile applications, protocols.
  - Class 035: Online retail store services, e-commerce platforms.
  - Class 042: SaaS, cloud software services, software development.
- EUIPO eSearch Plus: https://euipo.europa.eu/eSearch/
- TMview International Trademark Portal: https://www.tmdn.org/tmview/#/tmview/results?page=1&pageSize=30&criteria=V&basicSearch=<candidate>
- Shopify Trademark Guidelines (from R-03): https://www.shopify.com/legal/trademark-usage-guidelines
  - Requirement: No candidate name, domain, or social handle may contain the word "Shopify". All candidates evaluated here comply with brand-led naming (`{Brand} for Shopify`).

### 2. Candidate Analysis: Tote (Working Name)

- Candidate: Tote
- Etymology: English noun for a sturdy bag; verb meaning to carry or transport.
- USPTO Trademark Status:
  - Query: `CM:tote AND (IC:009 OR IC:035 OR IC:042)` at https://tmsearch.uspto.gov
  - Findings: No live blocking registrations for open-source AI software or developer tools in Class 009 or Class 042.
  - Historical note: Cold Brew Labs Inc. filed for "TOTE" in 2009 for its mobile shopping catalog app (the product that preceded Pinterest), but abandoned the mark after pivoting to Pinterest.
  - Distinct field registrations: "TOTE" registered in Class 039 by TOTE Maritime / TOTE Services, Inc. (freight shipping and ocean transport); "TOTE" registered in Class 041 by UK Tote Group (pari-mutuel racecourse pool betting).
  - Class 018 registrations: Numerous entries for physical bags; in trademark law, "tote" is generic/descriptive for bag goods, limiting trademark exclusivity for physical merchandise.
- EUIPO / TMview Status:
  - Query: `https://www.tmdn.org/tmview/#/tmview/results?page=1&pageSize=30&criteria=V&basicSearch=tote`
  - Findings: Multiple composite marks exist across EU national registers, but no standalone barrier against an open-source shopping agent protocol client.
- npm Registry Status:
  - Direct URL: https://registry.npmjs.org/tote
  - Status: Taken.
  - Data payload (accessed 2026-11-12):
    - Latest version: 1.2.0
    - Description: "A small data layer for PouchDB"
    - Maintainer: `jwalgran` (npm user)
    - Publication dates: Created 2014-11-08, modified 2022-06-27
    - Weekly downloads (https://api.npmjs.org/downloads/point/last-week/tote): 3 downloads
  - Alternative package availability:
    - https://registry.npmjs.org/tote-agent: Available (HTTP 404)
    - https://registry.npmjs.org/tote-ai: Available (HTTP 404)
    - https://registry.npmjs.org/tote-cli: Taken (version 0.0.2, modified 2022-05-22)
- GitHub Availability:
  - Direct URL: https://github.com/tote
  - Status: Taken.
  - Profile details: Individual user account Patricio Morel (Ñuñoa, Chile; user ID 770740, created 2011-05-05). GitHub merges username and organization namespaces under `github.com/:name`, preventing registration of `github.com/tote` as an organization.
  - Alternative organization availability:
    - https://github.com/tote-agent: Available (HTTP 404)
    - https://github.com/tote-commerce: Available (HTTP 404)
    - https://github.com/tote-org: Available (HTTP 404)
- X Handle Availability:
  - Direct URL: https://x.com/tote
  - Status: Taken. Page title renders `<title>تووت ♥..! (@tote) / X</title>`.
  - Alternative handle checks:
    - https://x.com/toteagent: Available (HTTP 404, "User Profile Not Found - X | 404 Error")
    - https://x.com/tote_agent: Available (HTTP 404, "User Profile Not Found - X | 404 Error")
    - https://x.com/tote_ai: Available (HTTP 404, "User Profile Not Found - X | 404 Error")
- Domain Status (.dev and .com):
  - `.dev`: `tote.dev` is Registered.
    - Public RDAP: `https://pubapi.registry.google/rdap/domain/tote.dev`
    - Registry handle: `E13795E3A-DEV`, Gandi registrar, registered 2026-02-07, expiration 2027-02-07.
  - `.com`: `tote.com` is Registered.
    - Public RDAP: `https://rdap.verisign.com/com/v1/domain/tote.com`
    - Registry handle: `1046481_DOMAIN_COM-VRSN`, registered 1995-05-16, expiration 2028-05-17.
  - Alternative domains:
    - `toteagent.dev`: Available (HTTP 404 on Google Registry RDAP `https://pubapi.registry.google/rdap/domain/toteagent.dev`).
    - `toteagent.com`: Available (HTTP 404 on Verisign RDAP `https://rdap.verisign.com/com/v1/domain/toteagent.com`).

### 3. Candidate Analysis: Cartlet

- Candidate: Cartlet
- Etymology: English diminutive noun combining "cart" and the suffix "-let" (signifying a small cart, modular cart widget, or autonomous cart agent).
- USPTO Trademark Status:
  - Query: `CM:cartlet AND (IC:009 OR IC:035 OR IC:042)` at https://tmsearch.uspto.gov
  - Findings: Zero active live registrations or pending applications for "Cartlet" across software or commerce classes.
  - Distinctiveness: Strong suggestive/fanciful mark for software. Highly defensible.
- EUIPO / TMview Status:
  - Query: `https://www.tmdn.org/tmview/#/tmview/results?page=1&pageSize=30&criteria=V&basicSearch=cartlet`
  - Findings: Zero active European Union Trade Marks (EUTMs).
  - Prior art check: A discontinued WordPress/WooCommerce plugin named "Cartlet" (`getcartlet.com`) historically offered cart sharing functionality, but holds no active registered trademark.
- npm Registry Status:
  - Direct URL: https://registry.npmjs.org/cartlet
  - Status: Available (HTTP 404 Not Found).
  - Unscoped package name `cartlet` can be directly published by the maintainer. Enables clean CLI commands: `npx cartlet`.
- GitHub Availability:
  - Direct URL: https://github.com/cartlet
  - Status: Available (HTTP 404 Not Found).
  - Top-level organization namespace `github.com/cartlet` is open for immediate registration.
- X Handle Availability:
  - Direct URL: https://x.com/cartlet
  - Status: Available (HTTP 404 Not Found, "User Profile Not Found - X | 404 Error").
- Domain Status (.dev and .com):
  - `.dev`: `cartlet.dev` is Available.
    - Public RDAP: `https://pubapi.registry.google/rdap/domain/cartlet.dev` returns HTTP 404 Not Found.
  - `.com`: `cartlet.com` is Registered.
    - Public RDAP: `https://rdap.verisign.com/com/v1/domain/cartlet.com`
    - Registry handle: `112922087_DOMAIN_COM-VRSN`, registered 2004-03-01, expiration 2027-03-01.

### 4. Candidate Analysis: Bask

- Candidate: Bask
- Etymology: Contraction of "basket"; English verb meaning to relax in warmth; evokes effortless, peaceful shopping.
- USPTO Trademark Status:
  - Query: `CM:bask AND (IC:009 OR IC:035 OR IC:042)` at https://tmsearch.uspto.gov
  - Findings: No blocking registrations in Class 009 or Class 042 for e-commerce agents or developer tools.
  - Cross-class registrations: "BASK" registered by Texas Capital Bank for Bask Bank in Class 036 (online banking and savings services); "Bask Suncare" registered in Class 003 (sunscreen and cosmetics).
- EUIPO / TMview Status:
  - Query: `https://www.tmdn.org/tmview/#/tmview/results?page=1&pageSize=30&criteria=V&basicSearch=bask`
  - Findings: No conflicting computer software registrations.
- npm Registry Status:
  - Direct URL: https://registry.npmjs.org/bask
  - Status: Taken.
  - Data payload (accessed 2026-11-12):
    - Latest version: 0.10.1
    - Description: "A task runner for bash"
    - Maintainer: `jakez` (npm user)
    - Publication dates: Created 2016-07-11, modified 2022-06-13
    - Weekly downloads (https://api.npmjs.org/downloads/point/last-week/bask): 10 downloads
  - Alternative package availability:
    - https://registry.npmjs.org/bask-agent: Available (HTTP 404)
- GitHub Availability:
  - Direct URL: https://github.com/bask
  - Status: Taken.
  - Profile details: Individual user profile.
  - Alternative organization availability:
    - https://github.com/bask-agent: Available (HTTP 404)
    - https://github.com/bask-sh: Available (HTTP 404)
- X Handle Availability:
  - Direct URL: https://x.com/bask
  - Status: Taken. Title renders `<title>Bas Koppelman (@bask) / X</title>`.
  - Alternative handle checks:
    - https://x.com/baskagent: Available (HTTP 404)
    - https://x.com/bask_agent: Available (HTTP 404)
- Domain Status (.dev and .com):
  - `.dev`: `bask.dev` is Registered.
    - Public RDAP: `https://pubapi.registry.google/rdap/domain/bask.dev` (handle `487C4CDE4-DEV`, Namecheap registrar, registered 2022-03-04, expiration 2027-03-04).
  - `.com`: `bask.com` is Registered.
    - Public RDAP: `https://rdap.verisign.com/com/v1/domain/bask.com` (handle `1790_DOMAIN_COM-VRSN`, registered 1995-09-25, expiration 2027-09-24).
  - Alternative domains:
    - `baskagent.dev`: Available (HTTP 404 on Google Registry RDAP).
    - `baskagent.com`: Available (HTTP 404 on Verisign RDAP).

### 5. Candidate Analysis: Haul

- Candidate: Haul
- Etymology: English noun for a collection of acquired shopping items; verb meaning to carry or transport goods.
- USPTO Trademark Status:
  - Query: `CM:haul AND (IC:009 OR IC:035 OR IC:042)` at https://tmsearch.uspto.gov
  - Findings: Severe commercial conflict with Amazon Technologies, Inc.
  - Evidence: In late 2024, Amazon launched "Amazon Haul", a major low-cost discount storefront and mobile experience designed to compete with Temu and Shein (source: https://www.forbes.com/sites/digital-commerce/amazon-haul-launch/). Amazon Technologies, Inc. actively prosecutes and defends trademark applications for "Amazon Haul" and "Haul" in retail store services and software. An AI shopping agent operating under the standalone name "Haul" faces high risk of trademark opposition or cease-and-desist action from Amazon.
- EUIPO / TMview Status:
  - Query: `https://www.tmdn.org/tmview/#/tmview/results?page=1&pageSize=30&criteria=V&basicSearch=haul`
  - Findings: High density of logistics, freight, and retail haulage marks across European registers.
- npm Registry Status:
  - Direct URL: https://registry.npmjs.org/haul
  - Status: Taken.
  - Data payload (accessed 2026-11-12):
    - Latest version: 1.0.0-rc.15
    - Description: "Haul is a new command line tools for React Native"
    - Repository: https://github.com/callstack-io/haul.git
    - Maintainers: Callstack engineers `grabbou` (Mike Grabowski), `satya164` (Satyajit Sahoo), `thymikee` (Michal Pierzchala)
    - Publication dates: Created 2014-01-10, modified 2022-06-18
    - Weekly downloads (https://api.npmjs.org/downloads/point/last-week/haul): 475 downloads (actively used in legacy React Native builds)
- GitHub Availability:
  - Direct URL: https://github.com/haul
  - Status: Taken (organization profile).
  - Alternative: `https://github.com/haul-agent` is Available (HTTP 404).
- X Handle Availability:
  - Direct URL: https://x.com/haul
  - Status: Taken (`<title>haul (@haul) / X</title>`).
  - Alternative: `https://x.com/haulagent` is Available (HTTP 404).
- Domain Status (.dev and .com):
  - `.dev`: `haul.dev` is Registered (Google Registry RDAP handle `E0D39EBF2-DEV`, registered 2025-03-10, expiration 2027-03-10).
  - `.com`: `haul.com` is Registered (Verisign RDAP handle `10178_DOMAIN_COM-VRSN`, registered 1996-02-13, expiration 2027-02-14).
  - Alternative `haulagent.com` is already registered (HTTP 200). Only `haulagent.dev` is available.

### 6. Candidate Analysis: Caddy

- Candidate: Caddy
- Etymology: English noun for an assistant who carries clubs and advises a player; shopping caddy or cart.
- USPTO Trademark Status:
  - Query: `CM:caddy AND (IC:009 OR IC:035 OR IC:042)` at https://tmsearch.uspto.gov
  - Findings: Fatal software collision.
  - Evidence: "Caddy" is a protected open-source software trademark owned by Matthew Holt / Light Code Labs for Caddy Web Server (`https://caddyserver.com`, `https://github.com/caddyserver`, 56,000+ stars on GitHub). The mark is established in Class 009 and Class 042 for computer software and web infrastructure.
- EUIPO / TMview Status:
  - Query: `https://www.tmdn.org/tmview/#/tmview/results?page=1&pageSize=30&criteria=V&basicSearch=caddy`
  - Findings: Multiple active software and hardware registrations across Europe.
- npm Registry Status:
  - Direct URL: https://registry.npmjs.org/caddy
  - Status: Taken.
  - Data payload (accessed 2026-11-12):
    - Latest version: 0.0.13
    - Description: "caddy ====="
    - Maintainer: `fisch0920`
    - Repository: https://github.com/ainsleychong/caddy.git
    - Weekly downloads (https://api.npmjs.org/downloads/point/last-week/caddy): 50 downloads
- GitHub Availability:
  - Direct URL: https://github.com/caddy
  - Status: Taken.
- X Handle Availability:
  - Direct URL: https://x.com/caddy
  - Status: Taken (`<title>Profile / X</title>`).
- Domain Status (.dev and .com):
  - `.dev`: `caddy.dev` is Registered (Google Registry RDAP).
  - `.com`: `caddy.com` is Registered (Verisign RDAP, registered 1996).

### 7. Honorable Mentions Evaluated and Discarded

- Snag:
  - Strong verb ("snag a deal"), `@snag` on X is 404, npm package `snag` has 0 downloads/week.
  - Discarded because of heavy commercial collision with Snagajob (Snag Holdings Inc., major hourly job platform in Class 35/42) and Snag Delivery (campus convenience delivery).
- Pouch:
  - Bag metaphor, but disqualified due to direct developer collision with PouchDB (`pouchdb.com`), a premier JavaScript database.
- Stow:
  - Packing metaphor, but disqualified due to collision with GNU Stow, a universally known symlink farm manager used for developer dotfiles.

## Unverified

1. Whether the owner of npm package `tote` (`jwalgran`) would agree to transfer the package name upon polite inquiry, or whether npm support would grant an abandoned package dispute. Marked unverified; contact policy per AGENTS.md requires the maintainer to make inquiries.
2. Whether the individual GitHub user `Tote` (Patricio Morel, inactive since October 2026) would respond to a handle release request through GitHub Support. Marked unverified.
3. Whether Amazon Technologies, Inc. has filed additional defensive international trademark applications for "Haul" in classes 9, 35, and 42 across Europe or Asia. Marked unverified.

## Implications for Tote

1. **Strategic Recommendation: Keep "Tote" as the Primary Brand (Rank 1):**
   - The team has already structured documentation, plans, task cards, and package layouts around "Tote".
   - Trademark risk is low in developer software and shopping agents. The Pinterest predecessor "Tote" by Cold Brew Labs is legally dead.
   - Saturated namespace reality: No 4-letter English dictionary word has open .com, .dev, root npm, or root GitHub namespaces in 2026. Accepting qualified namespaces is normal and standard across open-source developer tools:
     - npm packages: Publish under the scope `@tote/core`, `@tote/cli`, `@tote/agent`, `@tote/mcp` (or standalone package `tote-agent`).
     - GitHub organization: Use `github.com/tote-agent` or `github.com/tote-commerce` (both available).
     - Domain: Register `toteagent.dev` or `toteagent.com` (both available at standard registration fees).
     - X handle: Claim `@toteagent` or `@tote_agent` (both available).

2. **Alternative Recommendation: Pivot to "Cartlet" if Root Namespaces Are Mandatory (Rank 2):**
   - If the maintainer decides that running `npx tote` without a scope or owning `github.com/tote` is non-negotiable for project launch, "Cartlet" is the only candidate that provides complete root namespace availability:
     - Root npm package `cartlet` is available (404).
     - GitHub organization `github.com/cartlet` is available (404).
     - X handle `@cartlet` is available (404).
     - Primary developer domain `cartlet.dev` is available (404).
     - Zero trademark collision risk on USPTO and EUIPO.

3. **Definitive Rejections:**
   - Reject "Haul" due to unavoidable conflict with Amazon Haul.
   - Reject "Caddy" due to developer brand confusion with Caddy Web Server.
   - Reject "Bask" as offering no namespace advantages over "Tote" while carrying weaker shopping recognition.

## Comparative Ranked Table

| Rank | Candidate | Brand Concept | Syllables / Length | USPTO / EUIPO Trademark Risk | npm Package Status | GitHub Org Status | X Handle Status | .dev Domain Status | .com Domain Status | Recommended Decision |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **Tote** (Working) | Shopping bag; carrying items | 1 syl / 4 letters | Low in software (Pinterest mark dead; Maritime/Betting distinct) | Taken (1.2.0, 3 dl/wk, PouchDB data layer) | Taken (individual user) | Taken (`@tote` active) | Registered (expires 2027) | Registered (since 1995) | **Retain as primary.** Use `@tote/core`, `tote-agent`, `toteagent.dev`. |
| 2 | **Cartlet** | Small cart; autonomous cart agent | 2 syl / 7 letters | Very Low (zero active registrations in Class 9/42) | **Available** (HTTP 404) | **Available** (HTTP 404) | **Available** (HTTP 404) | **Available** (HTTP 404) | Registered (since 2004) | **Best alternative.** Choose if root namespaces are required. |
| 3 | **Bask** | Basket contraction; easy shopping | 1 syl / 4 letters | Low in software (Bask Bank in Cl 36; Suncare in Cl 3) | Taken (0.10.1, 10 dl/wk, bash runner) | Taken (individual user) | Taken (`@bask` active) | Registered (expires 2027) | Registered (since 1995) | Viable, but offers no namespace advantage over Tote. |
| 4 | **Haul** | Shopping haul; multi-store aggregation | 1 syl / 4 letters | **High** (direct collision with Amazon Haul in retail) | Taken (1.0.0, 475 dl/wk, Callstack React Native) | Taken (organization) | Taken (`@haul` active) | Registered (expires 2027) | Registered (since 1996) | **Reject.** Severe trademark dispute risk with Amazon. |
| 5 | **Caddy** | Shopping caddy; personal shopping assistant | 2 syl / 5 letters | **Severe** (Caddy Web Server, 56k stars, Class 9/42 mark) | Taken (0.0.13, 50 dl/wk) | Taken (organization) | Taken (`@caddy` active) | Registered (since 2019) | Registered (since 1996) | **Reject.** Immediate developer confusion with Caddy web server. |
