# Research R-03: Shopify Developer Terms and Publishing Test Results

Date of access: 2026-11-11
Author: researcher (team Tote)

Notice: This research document provides factual technical and legal contract analysis of public terms and policies. It does not constitute formal legal advice. Legal decisions belong to the maintainer.

## Question

Do the Shopify API License and Terms of Use, the Shopify Partner Program Agreement, the Shopify Acceptable Use Policy, and the Universal Commerce Protocol (UCP) license allow the Agent Shopping Index as planned (specifically: automated runs against real stores, creating carts and checkouts at Signed tier without a buyer present, publishing benchmark results, and naming individual stores)? What are the explicit rate or volume restrictions, attribution and trademark rules for using "Shopify" in our name or copy, and how is UCP licensed?

## Short answer

1. **Automated benchmarking against real stores:**
   - **Prohibited by terms.** While R-02 confirmed that Signed tier requests do not require the `Shopify-Buyer-IP` header and succeed at the protocol layer without returning HTTP 422, Shopify's API Terms explicitly prohibit using the API "for any similar benchmarking purposes" and prohibit conducting automated activities "to build any commerce or product index". Creating checkouts on live merchant stores without intent to buy also risks violating the explicit prohibition against "interference with any Service feature used in connection with Shopify Checkout".

2. **Publishing aggregate results:**
   - **Restricted for API performance; permitted for model reasoning evaluations.** Shopify's API Terms contain a standard benchmarking restriction ("Don't monitor the API for benchmarking purposes") and designate the Shopify API and API Credentials as Shopify Confidential Information (Section 12). Publishing benchmarks that evaluate or compare Shopify API performance, uptime, latency, or platform infrastructure without written authorization is prohibited. However, publishing academic-style evaluations of third-party AI model reasoning (measuring how models adhere to shopping constraints on synthetic tasks, similar to the Visa benchmark and ShoppingBench) is permissible if executed against authorized development stores or local mock environments rather than as a report card on Shopify's live API.

3. **Naming individual stores:**
   - **Prohibited without explicit merchant consent.** Section 1 defines all store, product, and business information as "Merchant Data". Section 2 strictly forbids disclosing Merchant Data to third parties or using it for competitive benchmarking or purposes outside providing services to that specific merchant. Furthermore, merchant names and logos are proprietary trademarks; publishing store-level scores or failure rates exposes the project to commercial disparagement, trademark infringement, and immediate API account termination under Section 13.

4. **Rate and volume restrictions:**
   - **Global Catalog (`https://catalog.shopify.com/api/ucp/mcp`):** 5 requests per second per authenticated API client (shared across `search_catalog`, `get_product`, and `lookup_catalog`). Pagination ceiling is hard-capped at 1,000 results with a maximum page size of 50. Filter limit is 1,000 shop IDs per request.
   - **Merchant Storefront endpoints (`https://{shop-domain}/api/ucp/mcp`):** Throttled dynamically per shop, tier, and tool. Checkout MCP is throttled more strictly than Cart MCP. Throttling triggers HTTP 429 with `Retry-After`. Section 2 contractually obligates developers to stay within limits and not circumvent them.

5. **Attribution and trademark rules for "Shopify":**
   - **Strict brand-led naming required.** Under Section 5 of the API Terms and App Store Requirement 4.1.2, your unique brand name must come first: `Tote for Shopify` or `Tote - Shopping Agent for Shopify`. Leading with Shopify (for example, `Shopify Shopping Agent`, `Shopify Tote`, or `Shopify UCP Agent`) is strictly prohibited. Domains cannot contain the word "Shopify" (for example, `shopifytote.com` is prohibited; `tote.dev/shopify` is permitted). All web mentions of Shopify must hyperlink directly to `https://www.shopify.com`. No claims of partnership, sponsorship, or endorsement may be made without written authorization.

6. **Creating carts and checkouts at Signed tier without a buyer present:**
   - **Protocol allows it, terms forbid it on live stores.** Signed tier bypasses the HTTP 422 buyer IP check. However, running batch jobs that create real checkouts on live, non-consenting merchant stores creates abandoned checkout records (`/admin/checkouts`), pollutes store conversion analytics, can trigger automated merchant abandoned-cart email sequences, and can hold inventory. This violates Section 2 (API Restrictions, Checkout interference, and indexing prohibitions) and gives Shopify grounds for immediate termination under Section 13.
   - **Solution for Tote:** Keep Tote's consumer shopping tool focused on legitimate buyer-present transactions. For the Agent Shopping Index, run benchmark suites against a dedicated fleet of Shopify Partner Development Stores owned and controlled by the maintainer, or restrict live store automated tests to read-only Global Catalog queries.

7. **UCP license:**
   - The Universal Commerce Protocol specification at `ucp.dev` is open source, licensed under the **Apache License, Version 2.0** (Apache-2.0), copyright held by the UCP Authors. The developer CLI (`@shopify/ucp-cli`) and the Shopify AI Toolkit are licensed under the **MIT License**.

## Evidence (direct links, access date: 2026-11-11)

### 1. Automated Benchmarking and Indexing Restrictions

Primary source: Shopify API License and Terms of Use, https://www.shopify.com/legal/api-terms (accessed 2026-11-11).

#### Section 2: Using the Shopify API (API Restrictions)
Under Section 2 and the introductory developer values ("Play by the rules"), Shopify imposes four explicit prohibitions relevant to the Agent Shopping Index:

1. **Benchmarking Prohibition:**
   - Load-bearing quote (API Restrictions):
     "You will... not use or access the Shopify API or the Service in order to monitor the availability, performance, or functionality of the Shopify API, the Service or any portion thereof or for any similar benchmarking purposes;"
     (Source: https://www.shopify.com/legal/api-terms)
   - Developer guideline summary:
     "Don't monitor the API for benchmarking purposes."
     (Source: https://www.shopify.com/legal/api-terms)

2. **Commerce Index and Systematic Data Collection Prohibition:**
   - Load-bearing quote:
     "You will... not use the Shopify API to conduct any systematic or automated data collection activities (including scraping, data mining, data extraction and data harvesting) or to build any commerce or product index, and, in any event, not request more than the minimum amount of data from a Shopify API needed by your Application to provide the intended Application functionality, or any data outside any permissions granted by the Merchant or Shopify;"
     (Source: https://www.shopify.com/legal/api-terms)

3. **Competitive Benchmarking Prohibition:**
   - Load-bearing quote:
     "You will... not use information from Merchants or Customers for competitive benchmarking;"
     (Source: https://www.shopify.com/legal/api-terms)

4. **Checkout Interference Prohibition:**
   - Load-bearing quote:
     "You will... not engage in any activity that interferes with, disrupts, harms, damages, or accesses in an unauthorized manner the servers, security, networks, data, applications or other properties or services of Shopify or any third party... For the avoidance of doubt, interference with any Service feature used in connection with Shopify Checkout without Shopify's express written authorization is prohibited;"
     (Source: https://www.shopify.com/legal/api-terms)

### 2. Definition of the Shopify API

Primary source: Shopify API License and Terms of Use, Section 1 (Definitions), https://www.shopify.com/legal/api-terms (accessed 2026-11-11).

- Load-bearing quote:
  ""Shopify API(s)" means all software, including routines, data structures, object classes, protocols, programs, templates, libraries and interfaces, application programming interfaces (APIs), software development kits (SDKs), developer tools, Model Context Protocol (MCP) servers, technical documentation, Updates and other related materials, whether tangible or intangible, in whatever form or medium that are made available by Shopify at https://developers.shopify.com or as otherwise provided to you;"
- Legal scope: Because Model Context Protocol (MCP) servers, developer tools, and protocols are explicitly enumerated in the contractual definition of "Shopify API(s)", all UCP MCP endpoints (`https://catalog.shopify.com/api/ucp/mcp` and `https://{shop-domain}/api/ucp/mcp`) fall directly under the governance of the Shopify API License and Terms of Use.

### 3. Creating Carts and Checkouts Without a Buyer Present

Primary sources:
- Shopify API License and Terms of Use, https://www.shopify.com/legal/api-terms (accessed 2026-11-11).
- Shopify Agent Auth and Rate Limiting, https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#buyer-ip-header (accessed 2026-11-11).
- Shopify Partner Program Agreement, https://www.shopify.com/legal/partners (accessed 2026-11-11).
- Shopify Help Center: Testing checkouts on live stores, https://help.shopify.com/en/manual/checkout-settings/test-orders (accessed 2026-11-11).

#### Contractual vs Protocol Legality
- **Protocol level (from R-02):** The `Shopify-Buyer-IP` header is enforced exclusively on Token-tier requests to merchant endpoints. Signed requests do not require this header:
  "Discovery requests such as initialize and tools/list don't need it, and neither do Signed or Anonymous requests."
  (Source: https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting#buyer-ip-header)
- **Contractual terms level (R-03):** While a Signed request technically executes without an HTTP 422 error, creating checkouts on live merchant stores in an automated, non-buyer context violates multiple contractual provisions:
  1. It breaches the express prohibition against using the API "for any similar benchmarking purposes".
  2. It breaches the express prohibition against using the API "to build any commerce or product index".
  3. It risks violating the checkout protection clause ("interference with any Service feature used in connection with Shopify Checkout without Shopify's express written authorization is prohibited").
  4. Operational store impact: When `create_checkout` is invoked, Shopify creates an active checkout session. If the runner supplies dummy or synthetic shipping/buyer data, the checkout appears as an "Abandoned checkout" in the merchant's admin portal (`/admin/checkouts`).
  5. Negative merchant externalities:
     - Distorts store conversion rates and funnel reporting.
     - Triggers automated third-party abandoned checkout emails or SMS messages (such as flows in Klaviyo, Mailchimp, or Shopify Flow) to synthetic addresses.
     - Holds inventory on stores configured with temporary inventory reservation during checkout.
  6. Termination exposure: Section 13 grants Shopify the right to suspend or terminate API credentials immediately at its sole discretion for any breach of terms or merchant disruption:
     "Access to the Shopify API may be terminated or suspended by Shopify at any time and at Shopify's sole discretion."
     (Source: https://www.shopify.com/legal/api-terms, Section 13)

### 4. Publishing Aggregate Benchmark Results

Primary sources:
- Shopify API License and Terms of Use, Section 12 (Confidentiality), https://www.shopify.com/legal/api-terms (accessed 2026-11-11).
- Visa Benchmark Study, https://thepaypers.com/payments/news/visa-benchmark-tests-how-well-ai-agents-handle-shopping-tasks (accessed 2026-11-11).
- ShoppingBench, AAAI 2026, https://ojs.aaai.org/index.php/AAAI/article/view/40640/44601 (accessed 2026-11-11).

#### Section 12: Confidentiality
- Load-bearing quotes:
  "For the avoidance of doubt, the Shopify API and API Credentials are deemed to be Shopify's Confidential Information."
  "The Receiving Party must use Confidential Information solely as necessary to perform its obligations under the Terms and in accordance with any other obligations outlined in the Terms... take all reasonable steps... to prevent the duplication, disclosure, or use of any such Confidential Information..."
  (Source: https://www.shopify.com/legal/api-terms, Section 12)

#### DeWitt Clause Analysis
- Standard DeWitt clauses in cloud and database contracts prohibit publishing comparative performance or latency benchmarks of a platform's infrastructure without the vendor's prior consent.
- Shopify's combination of Section 2 ("not use or access the Shopify API... to monitor the availability, performance, or functionality... or for any similar benchmarking purposes") and Section 12 (treating the API as Confidential Information) functions as an enforceable restriction against publishing platform-level API performance evaluations.
- **Precedent from Visa Benchmark and Academic Benchmarks:**
  - Visa tested 22 AI models across 15 shopping scenarios and reported that models passed 57.2% of tasks, while failing in 42.8% of cases. In 54% of failed runs the model still made a purchase: it recommended a product that missed a requirement, or it bought before it had uncovered the requirements.
  - Visa's methodology evaluated *foundation model reasoning capabilities* across standardized shopping scenarios, rather than auditing or disparaging the underlying payment or platform API infrastructure.
  - To remain compliant, Tote's publications must frame findings strictly as an evaluation of *LLM reasoning models* (e.g. Claude 3.7 vs GPT-4.5 vs Gemini 2.0 on complex constraint fulfillment) rather than a benchmark of Shopify's platform reliability or merchant compliance.

### 5. Naming Individual Stores in Benchmark Reports

Primary source: Shopify API License and Terms of Use, Section 1 (Definitions) and Section 2 (API Restrictions), https://www.shopify.com/legal/api-terms (accessed 2026-11-11).

#### Merchant Data Definition and Restrictions
- Section 1 definition:
  ""Merchant Data" means information (including Personal Information) relating to a Merchant or Merchant Store, including business, financial and product information and any Customer Data."
  (Source: https://www.shopify.com/legal/api-terms, Section 1)
- Section 2 data disclosure prohibition:
  "You will... not use, access, store, or make copies of Merchant Data or Customer data received via the API except as strictly necessary to provide the application's services to the specific merchant, as described in the developer's privacy policy and permitted by the merchant; share, sell, disclose, or otherwise provide merchant or customer information to any third party, except as explicitly provided for in the terms;"
  (Source: https://www.shopify.com/legal/api-terms, Section 2)

#### Legal Risks of Naming Stores
1. **Contractual Breach:** Disclosing store-specific technical evaluations or API readiness metrics derived from API interactions breaches Section 2's prohibition on disclosing Merchant Data without merchant permission.
2. **Trademark Infringement and Dilution:** Merchant store names and logos are protected commercial trademarks. Using merchant marks in a public comparative index without a license or fair use defense creates trademark liability.
3. **Commercial Disparagement and Tortious Interference:** Publishing negative ratings, "failed" test badges, or ranking merchants by low agent-readiness scores exposes the publisher to commercial disparagement and tortious interference claims from merchants whose conversion rates or reputation may be impacted.
4. **Partner Policy Alignment:** The project plan (section 6, internal, not published) proposed: "Ranking pozytywny (najlepsze sklepy i agregaty), bez wytykania małych sprzedawców z nazwy." Even a positive-only ranking requires merchant opt-in or formal consent to avoid Section 2 disclosure violations.

### 6. Rate and Volume Restrictions

Primary sources:
- Shopify Agent Auth and Rate Limiting, https://shopify.dev/docs/agents/profiles/auth-and-rate-limiting (accessed 2026-11-11).
- Shopify Global Catalog Documentation, https://shopify.dev/docs/agents/catalog/global-catalog#search_catalog (accessed 2026-11-11).
- Shopify API License and Terms of Use, Section 2, https://www.shopify.com/legal/api-terms (accessed 2026-11-11).

#### Numerical Limits
1. **Global Catalog Endpoint (`https://catalog.shopify.com/api/ucp/mcp`):**
   - Rate limit: Exactly 5 requests per second per API client for authenticated requests.
   - Shared quota: The 5 req/s limit is pooled across `search_catalog`, `get_product`, and `lookup_catalog`.
   - Pagination page size: Minimum 1, default 10, maximum 50 results per request (`catalog.pagination.limit`).
   - Maximum result depth: Hard ceiling of 1,000 results per query. Beyond 1,000 results, `has_next_page` is set to false.
   - Shop filtering: Maximum 1,000 shop IDs per request (`catalog.filters.shops`).
   - Unauthenticated requests: Shared pool across all unauthenticated internet traffic with no SLA or throughput guarantee; prohibited for production use.
2. **Merchant Storefront Endpoints (`https://{shop-domain}/api/ucp/mcp`):**
   - Separate quotas per store, per tier, and per tool.
   - Checkout MCP is rate limited more strictly than Cart MCP at every tier.
   - Order MCP is throttled for on-demand reads only.
   - Response format on limit breach: HTTP 429 with `Retry-After` header specifying wait time in seconds.
3. **Contractual Rate Limit Covenant:**
   - Section 2 states that developers must "stay within the limits we set for API calls and not attempt to circumvent such limitations".
   - Exceeding limits requires prior express written consent from Shopify.

### 7. Trademark and Attribution Guidelines for "Shopify"

Primary sources:
- Shopify API License and Terms of Use, Section 5 (Shopify Trademarks), https://www.shopify.com/legal/api-terms (accessed 2026-11-11).
- Shopify Trademark Usage Guidelines, https://www.shopify.com/legal/trademark-usage-guidelines (accessed 2026-11-11).
- Shopify App Store Requirements (Requirement 4.1.2: App Listing and Marketing), https://shopify.dev/docs/apps/store/requirements#4-app-listing-and-marketing (accessed 2026-11-11).

#### Section 5: Trademark License Grant
- Load-bearing quote:
  "5. Shopify Trademarks. Shopify hereby grants to Developer a limited, revocable, non-exclusive, non-sublicensable and non-transferable license during the term to display the Shopify Trademarks for the sole purpose of notifying Merchants that the Application is compatible with the Service."
  (Source: https://www.shopify.com/legal/api-terms, Section 5)

#### Brand and Naming Rules
1. **Brand-Led Naming Convention:**
   - All application, tool, and package names must lead with a distinctive developer brand name.
   - Permitted: `{Brand} for Shopify`, `{Brand} Integration with Shopify`, `{Brand} Shopping Agent for Shopify`.
     - Examples for Tote: `Tote for Shopify`, `Tote - Shopping Agent for Shopify`.
   - Strictly Prohibited: Leading with Shopify or creating compound names.
     - Prohibited examples: `Shopify Tote`, `Shopify Shopping Agent`, `Shopify Agent`, `Shopify UCP Agent`.
2. **Character Ceiling:**
   - App listing titles on the Shopify App Store are restricted to 30 characters or fewer.
3. **Domain Name and Handle Restrictions:**
   - Developers are prohibited from registering or using domain names, company names, or social media handles containing the word "Shopify" or any confusingly similar variant.
   - Prohibited: `shopifytote.com`, `toteshopify.com`, `shopifyindex.org`.
   - Permitted: `tote.dev/shopify` or `shopify.tote.dev`.
4. **Hyperlink Obligation:**
   - Any public website or marketing page displaying the Shopify wordmark or logo must include a direct embedded hyperlink to `https://www.shopify.com`.
5. **No Implied Endorsement or Partnership:**
   - Copy cannot state or imply that Tote is endorsed, sponsored, certified, or officially partnered with Shopify without explicit written agreement.
6. **Asset Integrity:**
   - The Shopify logo and "S" shopping bag icon cannot be modified, rotated, cropped, or recolored.

### 8. Universal Commerce Protocol (UCP) License

Primary sources:
- Universal Commerce Protocol Specification, https://ucp.dev (accessed 2026-11-11).
- UCP GitHub Repository, https://github.com/Universal-Commerce-Protocol/ucp (accessed 2026-11-11).
- Shopify UCP CLI Repository, https://github.com/Shopify/ucp-cli (accessed 2026-11-11).
- Shopify AI Toolkit Repository, https://github.com/Shopify/shopify-ai-toolkit (accessed 2026-11-11).

#### Licensing Structure
1. **Protocol Specifications and Schemas:**
   - Governed by the **Apache License, Version 2.0** (Apache-2.0).
   - Copyright notice: "Copyright UCP Authors".
   - Grants broad permissions for commercial and non-commercial implementation, modification, and distribution, with standard patent grant clauses and trademark preservation.
2. **Reference Implementations and Tooling:**
   - `@shopify/ucp-cli`: Licensed under the **MIT License** (Copyright Shopify Inc.).
   - `shopify-ai-toolkit`: Licensed under the **MIT License** (Copyright Shopify Inc.).
3. **Implication:** Tote is legally free under open-source software licenses to implement, package, distribute, and modify client code interacting with UCP without paying royalties or requiring specialized patent licenses.

## Unverified

The following specific aspects could not be verified from public legal terms and require verification by the maintainer:
1. Whether Shopify has established an internal, unadvertised policy or white-hat research protocol that allows academic or security researchers to run automated diagnostic audits against production stores.
2. The exact legal interpretation under Canadian law (Ontario jurisdiction governs Shopify API Terms under Section 14) regarding whether an automated `create_cart` call (which creates a transient session without an abandoned checkout record) constitutes "systematic data collection" or "benchmarking".
3. Whether Shopify plans to introduce a formal certification or directory badge for external agentic commerce applications in late 2026 or 2027.

## Implications for Tote

1. **Architecture Separation: Product vs. Benchmark:**
   - **Tote Core Product (`packages/core`, `packages/cli`, bot, skills):** Fully compliant. In real consumer use, human buyers initiate requests, provide their constraints, and approve carts. Token-tier or Signed-tier requests operate with legitimate buyer intent, terminating safely at `continue_url`.
   - **Agent Shopping Index (`index/`):** Must NOT run unattended checkout creation scripts against 100 to 1,000 live production stores. Doing so violates Section 2 (benchmarking, index building, and checkout interference prohibitions), generates unwanted abandoned checkouts for merchants, and risks immediate revocation of Dev Dashboard API credentials.

2. **Compliant Implementation Plan for Agent Shopping Index:**
   - **Strategy A (Controlled Partner Stores):** Create a dedicated fleet of 10 to 20 Shopify Partner Development Stores owned by the maintainer. Populate them with diverse test catalogs (varying variants, inventory levels, shipping rules). Run automated benchmark tasks against these controlled stores. This allows complete end-to-end cart and checkout validation without merchant disruption or terms violations.
   - **Strategy B (Merchant Opt-In):** Introduce a "Claim Your Store / Benchmark Your Store" opt-in mechanism on the Tote website. Merchants explicitly grant permission for Tote to evaluate their UCP readiness, eliminating Section 2 Merchant Data disclosure restrictions.
   - **Strategy C (Two-Tier Index Metrics):**
     - *Public Tier (Read-Only):* Evaluate store discoverability and data quality using Global Catalog search and product detail retrieval within the 5 req/s rate limit.
     - *Model Tier:* Benchmark LLM reasoning accuracy (Claude vs GPT vs Gemini) against standard synthetic catalog tasks in local sandboxes or development stores, following the methodology of the Visa benchmark and ShoppingBench.

3. **Publication Rules for Index Reports:**
   - Focus reports on **AI model reasoning capability and protocol compliance**, not on criticizing Shopify API infrastructure or shaming specific merchants.
   - Do not publish a ranking naming individual third-party stores that "failed" without their written permission.
   - Publish aggregate statistics (for example, "Across 30 constraint scenarios, Model X successfully satisfied size and budget constraints in 82% of runs").

4. **Branding and Project Naming Guidelines:**
   - The project name "Tote" is compliant.
   - Marketing copy and documentation must strictly use:
     - `Tote - Open-Source Shopping Agent for Shopify UCP`
     - `Tote: Compatible with Shopify`
   - Never use `Shopify Tote`, `Shopify Shopping Agent`, or register domains containing `shopify`.
   - Every public web page mentioning Shopify must hyperlink to `https://www.shopify.com`.

5. **Rate Limiter and Cache Rules for `packages/core`:**
   - Enforce an internal rate limiter for Global Catalog requests at 5 requests per second.
   - Implement exponential backoff and honor `Retry-After` on all HTTP 429 responses.
   - Enforce cursor pagination limits capped at 1,000 results with page sizes between 10 and 50.