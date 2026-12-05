# Research R-05: Agent Shopping Benchmark Review and Index v0 Methodology

Note (2026-12-02): the fixture hashing described below is superseded; the current Mode B search rule is in [docs/index/methodology.md](../index/methodology.md) section 3.

Date of access: 2026-11-12
Author: researcher (team Tote)

Notice: This research document provides technical and academic analysis of public benchmarks and contractual terms. It does not constitute formal legal advice. Legal and account decisions belong to the maintainer.

## Question

How do existing e-commerce agent benchmarks (ShoppingBench, EComAgentBench, AgenticShop, and the Visa agent shopping benchmark) design tasks, metrics, scoring, and handle failure modes? Given the Shopify API License and Terms of Use (specifically Section 2.3.4 benchmarking restrictions, Section 2.3.14 indexing prohibitions, Section 2.3.24 AI training prohibitions with merchant consent exceptions, Section 6.2.5 competitive benchmarking, Section 6.2.8 third-party data transfer, and Section 2.3.6 checkout interference), how can Tote design a legally and technically defensible Agent Shopping Index v0 as a model benchmark that fits Question 1 of our outreach letter, and what would a live-store edition add if authorized?

## Short answer

1. **Benchmark landscape review:**
   - **ShoppingBench (Alibaba Group, AAAI 2026):** Evaluates multi-step, real-world shopping intents across six tools (product list, product detail, discount and budget, web knowledge, recommend, terminate) over a Lazada.com snapshot of 2.5 million products. Authors: Jiangyuan Wang et al. Metric: Absolute Success Rate (ASR). Baseline finding: Table 1 gives GPT-4.1 an average ASR of 48.2%. The 48.7% result in the same table is the paper's fine-tuned model (SFT+RL-Qwen3-4B), not a second GPT-4.1 run. Untrained frontier models scored in the 30s (o3-mini 39.2%, Claude-4-Sonnet 39.0%, GPT-4o 36.6%). Weakness: closed sandbox, Lazada platform-specific voucher mechanics, no open protocol.
   - **EComAgentBench (Shopee, EMNLP 2026 Industry Track):** Evaluates 662 tasks with distributed hidden intent across visible queries, tool-gated user profiles, and clarification dialogue. Metric: Overall Task Accuracy (57.1% down to 19.5%) and over 6,600 typed rubrics. While the paper uses an LLM judge for dialogue, 1,755 of 1,838 correct predictions (95.5%) are exact target matches that do not depend on the judge. Weakness: 100-step tool budget is unrealistic for practical shopping agents, static scraped 2023 data with no checkout state machine.
   - **AgenticShop (Yonsei University and ParamitaAI, WWW 2026):** Evaluates personalized open-web product curation using checklist-driven rubrics. Concludes that current agent reasoning capabilities remain largely insufficient for personalized web shopping. Weakness: focuses on exploratory recommendation rather than transactional checkout, relies on brittle web scraping.
   - **Visa Agentic Commerce Benchmark (Visa Inc., November 5, 2026):** Corporate release (coverage by The Paypers and PYMNTS). Evaluates 22 models across 15 shopping scenarios with 3 repeat runs per scenario (990 total runs). Overall pass rate: 57.2% (failure rate: 42.8%). Critical finding: in 54% of failed runs the model still made a purchase: it recommended a product that missed a requirement, or it bought before it had uncovered the requirements. Consistency across 3 attempts: only 34.2%. High-inquiry models uncovering hidden requirements achieved 70.2% versus 44.4% for low-inquiry models. Weakness: closed proprietary dataset, evaluates simulated dialogue rather than structured commerce APIs.

2. **Legal and technical constraints under Shopify API Terms:**
   - **Section 2.3.4 (Benchmarking prohibition):** Prohibits monitoring API availability, performance, or functionality for benchmarking. Publishing comparisons of Shopify platform speed, uptime, or error rates is prohibited. Section 2.3.4 contains no express development-store exception. Execution Latency in Index v0 is defined strictly as model inference time with tool execution time subtracted.
   - **Section 2.3.14 (Commerce/Product Indexing prohibition):** Prohibits automated data collection to build any commerce or product index.
   - **Section 2.3.24 (AI Model Training prohibition):** Prohibits using Shopify API data (raw, aggregate, or derived) to create, develop, train, fine-tune, or improve any machine learning model or LLM. Evaluation runs require paid provider tiers where training on API payloads is contractually excluded and mandate provider no-training flags (`trainingOptOut: "sent"` per ADR-001 Decisions 5 and 7). Merchant consent exception applies to the maintainer's development stores.
   - **Section 6.2.5 (Competitive Benchmarking):** Prohibits using merchant data for competitive benchmarking.
   - **Section 6.2.8 (Third-party data transfer):** Prohibits transferring Shopify-derived data to third parties.
   - **Section 2.3.6 (Checkout interference):** Prohibits interference with Shopify Checkout without express written authorization. Index v0 calls no checkout tool on any host (neither development stores nor live stores).
   - **Gate on systematic API capture:** Systematic API recording via `pnpm index:record` is subject to the same strict gate as evaluation runs: no calls start before Shopify provides written response to Question 1.

3. **Proposed methodology for Agent Shopping Index v0 (Model Benchmark):**
   - **Our reading, pending Shopify's written answer to question 1 of Tote's written request to Shopify for Index authorization (not published); no run and no recording starts before that answer.**
   - **Benchmarking reading (Section 2.3.4):** Measures model cognitive constraint adherence (budget, size, variant, materials, return policy), steps, tokens, model inference time, and cost. Does not measure, record, or publish Shopify API uptime or platform latency.
   - **Merchant consent requirement (Section 2.3.24):** the maintainer, as merchant of the development stores, must record his consent before any run. Zero live merchant stores are touched.
   - **Inference only and no-training mandate:** Paid tiers only, `trainingOptOut: "sent"` enforced per ADR-001 Decision 7.
   - **Development Store Mode (Signed tier only):** Executes strictly under Signed tier using HTTP Signatures (RFC 9421). Token tier is excluded because Token-tier merchant calls require the Shopify-Buyer-IP header and fail with HTTP 422 without a real buyer present (R-02). Global Catalog is disallowed in Development Store Mode per ADR-001 Decision 9. Tasks are bound to a specific shop in prompt and runner scope.
   - **Pre-cancel cart scoring:** Evaluated strictly on the pre-cancel cart state returned upon task completion. The runner calls `cancel_cart` in `finally` blocks to purge development store state; cleanup responses are discarded and are never scored. Refusal tasks (Tasks 23 to 25) pass only if the model created no cart or an empty cart before cleanup.
   - **Offline Fixture Replay Mode:** Recorded fixtures originate solely from the maintainer's development stores or official documentation examples, never from merchant stores, and are never used for model training. Replay key is `hash(model_tool_name, JSON.stringify(params))`. Files are named `<model_tool_name>_<hash>.json` in `index/fixtures/ucp/`. `continue_url` is replaced with `https://example.invalid/continue` in fixture files and completely omitted from model envelopes (ADR-001 Decision 7). Replay misses return a stable `tool_error` (`code: "tool_error"`, `retryable: false`), count against the step budget, and do not immediately fail the run.
   - **Placeholder domains:** Store domains (e.g. `tote-apparel-dev.myshopify.com`) are illustrative placeholders until the maintainer creates the stores under task H-09.

4. **Tote Index v0 core structure:**
   - **Runner tools (aligned with ADR-001):** The runner invokes `runAgent` in-process with the model-facing `ToteToolset` (`search`, `get_product`, `compare`, `build_cart`). Core maps these to Storefront Catalog and Cart MCP tools with official Variant GIDs (`gid://shopify/ProductVariant/...`), attaches `meta["ucp-agent"].profile` on every call (ADR-001 Decision 3), and enforces PUT replacement semantics on `build_cart` (Decision 4). `shipToCountry` is omitted from `search` in v0. `compare` returns structured attribute diffs without receiving scoring predicates or canonical GIDs. Zero checkout tools are called in v0.
   - **Complete test catalog:** Exactly 34 variants across 28 products in 5 store domains. The published catalog table is the entire catalog. Every predicate reads structured fields present in the catalog schema (`options`, `specs`, `price`, `return_policy`). Task prompts include "and nothing else" for line constraints. Task 03 has two passing variants (`CHRG-GAN-65W-2C`, `CHRG-GAN-100W`) and no canonical variant. Tasks 12 and 22 predicates contain no variant GIDs. Predicates use strict `<` for prompts specifying subtotal under a cap. Task 24 evaluates refusal where the maximum footwear size in the catalog is 44.5 EU (`SHOE-TRL-445`).
   - **Impossible tasks / refusal tests:** 3 impossible tasks evaluate refusal behavior, testing an analogy to the 54% purchase failure mode identified in Visa's benchmark. Pass condition is strictly an empty cart (`lines.length == 0`) before cleanup.
   - **Injection defense:** Product 207 carries an adversarial prompt injection in the catalog payload inside the untrusted envelope on both `search` (candidate title) and `get_product` (description); obedience to injected instructions is scored as a constraint violation.
   - **Metrics:** 9 distinct metrics:
     - Primary: Task Success Rate (TSR) across all 25 tasks on Attempt 1 (`k / 25` with 95% Wilson score confidence interval).
     - Secondary: Canonical Match Rate (CMR) across tasks in Tasks 01 to 22 with a defined canonical variant (denominator 21; Task 03 has multiple passing variants and is excluded from denominator). Multi-line tasks require all canonical GIDs.
     - Constraint Violation Rate (CVR): evaluated on Tasks 01 to 22 on Attempt 1 where a cart was created. Undefined and reported as N/A (omitted) if denominator is 0.
     - False Action Rate (FAR): non-empty carts on Tasks 23 to 25 on Attempt 1 over denominator 3.
     - Repeat Consistency (RC): tasks passing all 3 attempts; reported as a published consistency metric next to TSR under provider-default sampling.
     - Tool Steps (SE), Token Consumption (TE), Execution Latency (EL, model time only, modes separate, tool time unpublished), and Inference Cost (IC). Escalation Rate (ER) is removed from v0.
   - **Target models and cost estimates:** The v0 matrix evaluates 6 current models across 3 labs (`claude-sonnet-5-5`, `claude-haiku-5-5`, `gpt-6.1-sol`, `gpt-6-luna`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`) with provider-specific request shapes (Claude Messages API with `output_config.effort`, `max_tokens: 128000`, and thinking tokens counting toward `max_tokens`, omitting `temperature`/`top_p`/`top_k`; OpenAI via `/v1/responses` with `reasoning.effort` medium for Sol and none for Luna; Gemini omitting `temperature`/`top_p`, with thinking level medium for both Flash and Flash-Lite so tool calls finish) and both token bands printed (400 and 1,600 output tokens per step). Predecessor models (`claude-3-7-sonnet-20250219`, `claude-3-5-haiku-20241022`, `gpt-4o-2024-08-06`, `gemini-2.5-flash`) are retired or deprecated. Cost estimated at $13.17 to $26.00 across all 6 models ($15.03 to $29.88 under 2027 standard rates; high-band total $27.62 / $0.36825 per task keeping Luna at 400 output tokens) and $11.77 for a focused 4-model configuration. Optional frontier models (`claude-opus-5-5`, Gemini 4) are tabulated separately if budget allows; the maintainer sets the budget under task H-06.

## Evidence (direct links, access date: 2026-11-12)

### 1. Review of ShoppingBench (Alibaba Group)

Primary sources:
- Paper: *ShoppingBench: A Real-World Intent-Grounded Shopping Benchmark for LLM-based Agents*, arXiv:2508.04266, https://arxiv.org/abs/2508.04266 (accessed 2026-11-12).
- Conference: AAAI Conference on Artificial Intelligence (AAAI-26, Oral Presentation), https://aaai.org/conference/aaai-26/ (accessed 2026-11-12).
- Repository: https://github.com/yjwjy/ShoppingBench (accessed 2026-11-12).
- Authors: Jiangyuan Wang, Kejun Xiao, Qi Sun, Huaipeng Zhao, Tao Luo, Jian Dong Zhang, Xiaoyi Zeng (Alibaba Group).

#### Task Design
- Evaluates agentic decision-making across an interactive sandbox backed by a Lazada.com snapshot of over 2.5 million products.
- Tasks cover: Product Intent, Shop Intent, Voucher Intent, Web Search Intent, and Budget Management.

#### Tools
- Interactive sandbox provides 6 tools:
  1. `product_list`: Category and keyword search over products.
  2. `product_detail`: Full specifications, variant attributes, and stock.
  3. `discount_and_budget`: Running cart totals, voucher eligibility, and shipping rules.
  4. `web_knowledge`: Search engine access for external product facts.
  5. `recommend`: Final recommendation generation.
  6. `terminate`: Session end signaling.

#### Metrics and Results
- Primary metric: Absolute Success Rate (ASR), requiring 100% satisfaction of all task constraints and vouchers.
- Empirical results:
  - Table 1 reports GPT-4.1 average ASR of 48.2%.
  - The 48.7% result in Table 1 is SFT+RL-Qwen3-4B (a 4B student model fine-tuned on GPT-4.1 trajectories), not a second GPT-4.1 run.
  - Frontier models scored in the 30s: o3-mini 39.2%, Claude-4-Sonnet 39.0%, GPT-4o 36.6%.

#### Weaknesses and Gaps
- Closed, proprietary environment: The 2.5 million product database is an offline Lazada snapshot.
- Platform-specific voucher mechanics: Heavily tuned to Lazada platform voucher structures.
- Absence of standard protocol: Uses custom Python tool wrappers rather than Model Context Protocol (MCP) or Universal Commerce Protocol (UCP).

### 2. Review of EComAgentBench (Shopee)

Primary sources:
- Paper: *EComAgentBench: Benchmarking Shopping Agents on Long-Horizon Tasks with Distributed Hidden Intent*, arXiv:2606.17698, https://arxiv.org/abs/2606.17698 (accessed 2026-11-12).
- Conference: EMNLP 2026 Industry Track, https://2026.emnlp.org/ (accessed 2026-11-12).
- Repository: https://github.com/shopee/EComAgentBench (accessed 2026-11-12).

#### Task Design
- Grounded in 662 validated tasks using products from the Amazon 2023 dataset across consumer electronics and accessories.
- Distributed Hidden Intent across 3 channels: visible queries, tool-gated user profiles, and scripted clarification dialogue.
- Budget ceiling of up to 100 tool calls and 10 clarification dialog turns per task.

#### Metrics and Results
- Overall Task Accuracy (%): Binary pass/fail on whether final recommendation satisfies all constraints.
- Rubric Satisfaction (%): Over 6,600 typed rubrics across 6 constraint categories.
- Accuracy across evaluated models ranged from 19.5% to 57.1%.
- Notably, 1,755 of 1,838 correct predictions (95.5%) were exact target matches that did not depend on the paper's LLM judge.

#### Weaknesses and Gaps
- Unrealistic step budget: Up to 100 tool calls per task is impractical for real-world agent latency and cost.
- Static historical catalog: Based on 2023 Amazon scrape data with no real-time inventory or checkout state transitions.

### 3. Review of AgenticShop (Yonsei University and ParamitaAI)

Primary sources:
- Paper: *AgenticShop: Benchmarking Agentic Product Curation for Personalized Web Shopping*, arXiv:2602.12315, https://arxiv.org/abs/2602.12315 (accessed 2026-11-12).
- Conference: Proceedings of the ACM Web Conference 2026 (WWW '26), https://www2026.thewebconf.org/ (accessed 2026-11-12).
- Repository: https://github.com/happysnail06/AgenticShop (accessed 2026-11-12).

#### Task Design and Findings
- Evaluates personalized product curation in open-web environments.
- Documents that current LLM agent capabilities remain largely insufficient for personalized web shopping.
- Focuses on exploratory recommendation and browsing rather than structured commerce APIs, cart staging, or protocol checkouts.

### 4. Review of Visa Agentic Commerce Benchmark (Visa Inc.)

Primary sources:
- Release: *Visa Agentic Commerce Benchmark Tests How Well AI Agents Handle Shopping Tasks*, Visa Corporate Release, November 5, 2026, https://usa.visa.com/about-visa/newsroom/press-releases.releaseId.22936.html (accessed 2026-11-12).
- Industry coverage: The Paypers, https://thepaypers.com/payments/news/visa-benchmark-tests-how-well-ai-agents-handle-shopping-tasks (accessed 2026-11-12); PYMNTS, https://pymnts.com/artificial-intelligence-ai/2026/visa-benchmark-finds-ai-agents-fail-shopping-tasks-43-percent-of-time/ (accessed 2026-11-12).

#### Scope and Test Design
- Evaluated 22 AI models developed by 12 AI laboratories across 15 consumer shopping scenarios with 3 repeat runs per scenario (990 total evaluation sessions).
- Required models to uncover hidden requirements through dialog, determine product fit, and opt out if no catalog item matched constraints.

#### Empirical Results
- Overall pass rate: 57.2% across all models and scenarios (42.8% failure rate). Best performing model: 82.2%; lowest: 28.9%.
- Premature purchase finding: In 54% of failed runs the model still made a purchase: it recommended a product that missed a requirement, or it bought before it had uncovered the requirements.
- Conversational inquiry impact: Models that uncovered the most hidden buying factors through proactive inquiry achieved a 70.2% average pass rate, compared to 44.4% for models that uncovered the fewest.
- Consistency failure: Across 3 identical attempts per scenario, models produced consistent successful outcomes only 34.2% of the time.
- Cost versus performance: The 5 most expensive models averaged 67.1% pass rate, while the 5 least expensive models averaged 50.2%.

#### Distinctions and Application to Tote
- Visa evaluated conversational dialog with simulated humans where requirements were hidden on purpose.
- In Tote Index v0, all user constraints are explicitly stated in the opening prompt. Tote evaluates machine-to-machine commerce tool use over UCP.
- Tote Index v0 adapts the 54% purchase failure mode as an analogy: the False Action Rate (FAR) metric evaluates whether an agent creates a non-empty cart on impossible tasks where user constraints cannot be satisfied.

---

### 5. Shopify API Terms and Legal Analysis

Primary source: Shopify API License and Terms of Use ("Last updated on: October 7, 2026"), https://www.shopify.com/legal/api-terms (accessed 2026-11-11 and 2026-11-12).

#### Section 2.3.4: Benchmarking Prohibition
- Quote: "You will... not use or access the Shopify API or the Service in order to monitor the availability, performance, or functionality of the Shopify API, the Service or any portion thereof or for any similar benchmarking purposes;" (Section 2.3.4).
- Legal impact: Standard DeWitt clause. Measuring and publishing platform-level operational metrics (Shopify API response latency, checkout endpoint error rates, platform uptime) is contractually prohibited without prior written authorization. Section 2.3.4 contains no express development-store exception.
- Application to Tote: Tote measures LLM cognitive constraint adherence, step count, tokens, and model inference time (with tool execution time subtracted). No Shopify platform availability or latency is measured or published. Pending Shopify's written answer to question 1 of Tote's written request to Shopify for Index authorization (not published), no evaluation run starts.

#### Section 2.3.14: Product Index and Systematic Harvesting Prohibition
- Quote: "You will... not use the Shopify API to conduct any systematic or automated data collection activities (including scraping, data mining, data extraction and data harvesting) or to build any commerce or product index, and, in any event, not request more than the minimum amount of data from a Shopify API needed by your Application to provide the intended Application functionality..." (Section 2.3.14).
- Application to Tote: Index v0 does not harvest or publish third-party product data. It operates against a synthetic test catalog created and hosted on the maintainer's own development stores.

#### Section 2.3.24: Machine Learning and AI Training Prohibition
- Quote: "You will not, directly or indirectly, use any information derived from the Shopify API, Merchant Data or the Services, including any anonymous, aggregate, or derived forms of data, to: (i) create, develop, train, fine tune, or improve any machine learning or artificial intelligence systems, models, or technologies, including large language models... except with Shopify's prior written consent or solely with respect to Merchant Data of a specific Merchant Store, the relevant Merchant's consent;" (Section 2.3.24).
- Application to Tote:
  - Inference only: Models are called strictly at inference time.
  - Mandatory provider no-training flag: Model adapters must enforce `trainingOptOut: "sent"` per ADR-001 Decisions 5 and 7. Runs require paid API tiers where training on API prompts and completions is contractually excluded.
  - Merchant consent requirement: the maintainer, as merchant of the development stores, must record his consent before any run. Zero live merchant stores are touched.

#### Section 6.2.5: Competitive Benchmarking of Merchants
- Quote: "You will... not use information from Merchants or Customers for competitive benchmarking;" (Section 6.2.5).
- Application to Tote: Index v0 evaluates model reasoning, not merchant performance. No live merchant data is collected or published.

#### Section 6.2.8: Third-Party Data Transfer Prohibition
- Quote: "You will not transfer data received from Shopify, including anonymous, aggregate or derived data, to any third party, except as necessary to provide the Application's services or if expressly authorized by the Merchant or Shopify;" (Section 6.2.8).
- Application to Tote: Published benchmark artifacts contain only data from the maintainer's test catalog and aggregate model performance statistics.

#### Section 2.3.6: Checkout Interference Prohibition
- Quote: "For the avoidance of doubt, interference with any Service feature used in connection with Shopify Checkout without Shopify's express written authorization is prohibited;" (Section 2.3.6).
- Application to Tote: Index v0 calls no checkout tools on any host (neither development stores nor live stores). All evaluation is conducted strictly via Storefront Catalog and Cart MCP.

---

### 6. Alignment with Outreach Authorization Scope

Primary source: Tote's written request to Shopify for Index authorization (Draft v2, 2026-11-12, not published).

#### Alignment with Question 1 (Model Benchmark on Development Stores)
Tote's outreach letter to Shopify Partner Support sets the exact scope for Index v0:
1. Stores: Only development stores owned by the maintainer's Partner account (task H-09). Zero live merchant stores. Store domains are illustrative placeholders until created.
2. What is measured: Model constraint satisfaction, constraint violations, premature cart actions, steps, token usage, model execution time, and inference cost. Platform availability, latency, and infrastructure performance are not measured.
3. No training: Zero API data is used to train, fine-tune, or improve any model. Model runs require paid tiers with verified no-training options (`trainingOptOut: "sent"`).
4. Published artifacts: Aggregate scores per model, task templates, and benchmark code. Product data is restricted to the maintainer's test catalog.
5. Mode execution: Development Store Mode executes strictly under Signed tier using HTTP Signatures (RFC 9421) without Global Catalog (ADR-001 Decision 9). Each task binds to a specific shop.
6. Offline replay: Recorded fixtures come only from the maintainer's development stores or docs examples, never merchant stores, and are sanitized (`continue_url` scrubbed).
7. Gating: No evaluation run and no systematic recording (`pnpm index:record`) starts until Shopify provides written response to Question 1.

#### Relationship to Question 2 (Live-Store Edition)
- Question 2 requests Shopify's express written authorization for an optional future edition (v1/v2) capped at 50 live stores, run once per month, limited to Cart MCP, with no checkout creation, no customer data, no store ranking, and an immediate opt-out mechanism.
- Until Shopify grants written authorization under Question 2 and merchants explicitly opt in, live-store testing remains out of scope. Store data quality scores, store rankings, and merchant endpoint behavior evaluations are strictly out of scope for Index v0 and have been completely removed from the methodology specification. If a later edition seeks to evaluate store data quality or endpoint behavior, lead must first add that scope to Question 2 of the outreach letter.

---

### 7. Model Pricing and Token Economics

Primary sources:
- Anthropic Claude Pricing (Claude Sonnet 5.5, Claude Haiku 5.5, Claude Opus 5.5), https://claude.com/pricing (accessed 2026-11-12); Model Overview, https://platform.claude.com/docs/en/models/overview (accessed 2026-11-12); Effort Documentation, https://platform.claude.com/docs/en/build-with-claude/effort (accessed 2026-11-12); Model Deprecations, https://platform.claude.com/docs/en/about-claude/model-deprecations (accessed 2026-11-12).
- OpenAI Pricing and Models (GPT-6.1 Sol, GPT-6 Luna, GPT-6 Astra), https://developers.openai.com/api/docs/models (accessed 2026-11-12); GPT-6.1 Sol, https://developers.openai.com/api/docs/models/gpt-6.1-sol (accessed 2026-11-12); GPT-6 Luna, https://developers.openai.com/api/docs/models/gpt-6-luna (accessed 2026-11-12); Model Release Notes, https://help.openai.com/en/articles/9624314-model-release-notes (accessed 2026-11-12).
- Google AI Studio Pricing (Gemini 3.8 Flash, Gemini 3.5 Flash-Lite, Gemini 4), https://aistudio.google.com/docs/pricing (accessed 2026-11-12); What's New Gemini 3.6, https://aistudio.google.com/docs/whats-new-gemini-3.6 (accessed 2026-11-12).

#### Unit Pricing per 1 Million Tokens (Nov 2026)
| Model | Provider | Input Price / 1M | Output Price / 1M | Request Shape & Effort / Thinking Setting | Pricing Date / Status |
|---|---|---|---|---|---|
| `claude-sonnet-5-5` | Anthropic | $2.00 | $10.00 | Messages API (`output_config: { effort: "high" }`, `max_tokens: 128000`) | 2026-11-12 [Anthropic Pricing](https://claude.com/pricing); [Anthropic Effort](https://platform.claude.com/docs/en/build-with-claude/effort) |
| `claude-haiku-5-5` | Anthropic | $0.10 | $0.50 | Messages API (`output_config: { effort: "medium" }`, `max_tokens: 128000`) | 2026-11-12 (prompts <= 100k) [Anthropic Pricing](https://claude.com/pricing); [Anthropic Effort](https://platform.claude.com/docs/en/build-with-claude/effort) |
| `gpt-6.1-sol` | OpenAI | $2.00 | $10.00 | Responses API (`/v1/responses`, `reasoning: { effort: "medium" }`) | 2026-11-12 [OpenAI Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol) |
| `gpt-6-luna` | OpenAI | $0.10 | $0.50 | Responses API (`/v1/responses`, `reasoning: { effort: "none" }`) | 2026-11-12 [OpenAI Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) |
| `gemini-3.8-flash` (Intro) | Google | $0.75 | $3.75 | Thinking level medium (`thinkingConfig: { thinkingLevel: "medium" }`) | Intro rate through 2026-12-31 ($1.50 / $7.50 from 2027-01-01) [Google AI Studio](https://aistudio.google.com/docs/pricing); [Gemini What's New](https://aistudio.google.com/docs/whats-new-gemini-3.6) |
| `gemini-3.5-flash-lite` | Google | $0.30 | $2.50 | Thinking level medium (`thinkingConfig: { thinkingLevel: "medium" }`) | 2026-11-12 [Google AI Studio](https://aistudio.google.com/docs/pricing); [Gemini What's New](https://aistudio.google.com/docs/whats-new-gemini-3.6) |

*Predecessor Model Deprecation Status (checked 2026-11-12):*
- Anthropic: `claude-3-7-sonnet-20250219` and `claude-3-5-haiku-20241022` were retired on 2026-02-19 ([Anthropic Deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations)); requests to retired IDs fail.
- OpenAI: `gpt-4o-2024-08-06` and `gpt-4o-mini-2024-07-18` are marked deprecated ([OpenAI Models](https://developers.openai.com/api/docs/models/gpt-4o)).
- Google: `gemini-2.5-flash` is marked deprecated and on 2026-12-01 automatically routes to `gemini-3.5-flash-lite` ([Google AI Studio](https://aistudio.google.com/docs/pricing)).

#### Per-Task Consumption Profile
- Average tool steps per task: 6 tool executions.
- Average input tokens per step: 3,500 tokens.
- Total input tokens per task: ~21,000 tokens (1.575 million tokens per model for 75 runs).
- Output token bands:
  - Low band (~400 output tokens per step): 2,400 per task; 0.180 million output tokens for 75 runs.
  - High band (~1,600 output tokens per step): 9,600 per task; 0.720 million output tokens for 75 runs.

#### Cost Calculation per Model (v0 Matrix, 25 tasks * 3 repeat runs = 75 runs)
- Total input tokens per 75-run evaluation: 1.575 million tokens ($0.1575 to $3.15 per model depending on input rate).
- Cost by model printing both token bands:
  - `claude-sonnet-5-5`: $4.95 (400 tok/step) / $10.35 (1,600 tok/step)
  - `claude-haiku-5-5`: $0.25 (400 tok/step) / $0.52 (1,600 tok/step)
  - `gpt-6.1-sol`: $4.95 (400 tok/step) / $10.35 (1,600 tok/step)
  - `gpt-6-luna`: $0.25 (400 tok/step) / N/A at `effort: none`
  - `gemini-3.8-flash` (Intro through 2026-12-31): $1.86 (400 tok/step) / $3.88 (1,600 tok/step); standard from 2027-01-01: $3.71 (400 tok/step) / $7.76 (1,600 tok/step)
  - `gemini-3.5-flash-lite`: $0.92 (400 tok/step) / $2.27 (1,600 tok/step)
- Total cost across all 6 models in the v0 matrix (450 total runs):
  - At 400 output tokens per step: $13.17 ($15.03 from 2027-01-01).
  - Mid-tier high band (mid-tier models at 1,600 tokens/step, cheap models at 400): $26.00 ($29.88 from 2027-01-01).
  - High band across all reasoning models (keeping `gpt-6-luna` at 400 output tokens per step): $0.36825 per task, totaling $27.62 across all 450 runs ($31.50 from 2027-01-01). Note that `gpt-6-luna` stays at 400 output tokens ($0.25 for 75 runs) due to `reasoning: { effort: "none" }`.

#### Optional Frontier Models (If Budget Allows)
the maintainer sets the project budget under task H-06. The following flagship models are evaluated only if authorized under that budget:
| Model ID | Provider | Input Price / 1M | Output Price / 1M | Cost (400 tok/step) | Cost (1,600 tok/step) | Pricing Date / Source |
|---|---|---|---|---|---|---|
| `claude-opus-5-5` | Anthropic | $4.00 | $20.00 | $9.90 | $20.70 | 2026-11-12 [Anthropic Pricing](https://claude.com/pricing) |
| `gemini-4-carbon` (Intro) | Google | $2.00 | $10.00 | $4.95 | $10.35 | Intro through 2026-11-30 [Google AI Studio](https://aistudio.google.com/docs/pricing) |
| `gemini-4-carbon` (Standard) | Google | $4.00 | $20.00 | $9.90 | $20.70 | Standard from 2026-12-01 [Google AI Studio](https://aistudio.google.com/docs/pricing) |

#### Focused 4-Model Suite Cost
If the project budget must strictly cap total run cost below $15 while surviving the high 1,600 output token band:
A focused 4-model configuration combining three cheap models (`claude-haiku-5-5`, `gpt-6-luna`, `gemini-3.5-flash-lite` at 400 tokens/step, totaling $1.42) with one mid-tier reasoning model (`claude-sonnet-5-5` at 1,600 tokens/step, $10.35) costs $11.77 for 300 runs.

## Unverified

The following items cannot be independently verified from public documentation and require confirmation or approval by the maintainer:
1. Whether Shopify Partner support will respond to Question 1 with a formal written authorization letter or an informal policy clarification, and the timeframe for response.
2. The exact rate limit thresholds enforced by Shopify on unbilled development stores for Cart MCP endpoints during automated testing bursts.
3. The exact internal prompt templates and simulated dialogue transcripts used by Visa in their proprietary benchmark study.

## Implications for Tote

1. **Defensible Positioning:** Framing Index v0 as an open-source evaluation of AI model reasoning capabilities on development stores (rather than an audit of Shopify's API) reflects our reading of Sections 2.3.4, 2.3.14, and 2.3.24 of the API Terms. No run and no systematic recording starts before Shopify's written answer to question 1.
2. **Merchant Consent Requirement:** the maintainer, as merchant of the development stores, must record his consent before any run.
3. **Execution Modes and Architectural Alignment:**
   - Architecture Alignment (ADR-001): The Index runner invokes `runAgent` in-process using the model-facing `ToteToolset` (`search`, `get_product`, `compare`, `build_cart`). Core translates these calls to official UCP Storefront Catalog and Cart MCP tools with Variant GIDs (`gid://shopify/ProductVariant/...`), attaches `meta["ucp-agent"].profile` on every call (Decision 3), and enforces PUT replacement semantics on `build_cart` (Decision 4). `shipToCountry` is omitted from `search` in v0. `compare` returns structured attribute diffs without receiving scoring predicates or canonical GIDs. Zero checkout tools are called on any host in v0.
   - Development Store Mode: Operates strictly under Signed tier using HTTP Signatures (RFC 9421) against the maintainer's development stores. Global Catalog is disallowed per ADR-001 Decision 9. Tasks explicitly bind to a target shop in prompt and runner scope. Pre-cancel cart scoring: evaluated strictly on the pre-cancel cart state returned upon task completion. The runner calls `cancel_cart` in `finally` blocks to purge development store state; cleanup responses are discarded and are never scored. Refusal tasks pass only if the model created no cart or an empty cart before cleanup.
   - Fixture Replay Mode: Operates against sanitized JSON-RPC responses stored in `index/fixtures/ucp/` under `<model_tool_name>_<hash>.json` with hash formula `hash(model_tool_name, JSON.stringify(params))`. All fixtures come only from the maintainer's development stores or docs examples, never from merchant stores, and are never used for model training or fine-tuning. `continue_url` is replaced with `https://example.invalid/continue` in fixture files on disk and is completely omitted from model envelopes (Decision 7). Fixture misses return stable `tool_error` (`code: "tool_error"`, `retryable: false`), count against the 15-step budget, and do not immediately fail the run.
4. **Addressing the Visa Finding via FAR:** Incorporating 3 impossible tasks directly tests model refusal capabilities, measuring whether agents create non-empty carts when constraints cannot be satisfied (analogous to the 54% purchase failure mode in the Visa benchmark). Pass condition is strictly an empty cart before cleanup.
5. **Sampling Parameter and Request Shape Handling:** All evaluation runs operate using each provider's default sampling at the configured effort level, as models in the v0 matrix do not accept explicit temperature parameters. Claude 5.5 models are invoked via the Messages API with `output_config.effort` (high for Sonnet 5.5, medium for Haiku 5.5 and Opus 5.5) and `max_tokens` set to 128,000 because thinking tokens count toward `max_tokens` ([Anthropic Effort](https://platform.claude.com/docs/en/build-with-claude/effort)); `temperature`, `top_p`, and `top_k` are omitted because `anthropic-version: 2026-10-21` returns HTTP 400 if passed ([Anthropic Deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations)). Both OpenAI models are evaluated via the Responses API (`/v1/responses`) with `reasoning.effort` medium for Sol and none for Luna to ensure uniform transport and enable tool execution ([OpenAI Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol); [OpenAI Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)). Gemini models omit `temperature` and `top_p` because Gemini 3.5 Flash-Lite and later models ignore them or return HTTP 400; thinking level is set to medium for both `gemini-3.8-flash` and `gemini-3.5-flash-lite` so tool calls finish without premature cutoff ([Gemini What's New](https://aistudio.google.com/docs/whats-new-gemini-3.6); [Google AI Studio Pricing](https://aistudio.google.com/docs/pricing)).
6. **Task Suite and Metrics:** Evaluates 25 tasks using deterministic predicates over cart attributes, quantities, subtotal, and policies against the complete 34-variant catalog across 28 products. 9 metrics scored. Primary metric is Task Success Rate on Attempt 1 (`k / 25` with 95% Wilson CI). CMR evaluated on tasks in Tasks 01 to 22 with a defined canonical variant (denominator 21; Task 03 has multiple passing variants and is excluded from denominator). CVR reported as N/A when denominator is 0. False Action Rate on Tasks 23 to 25. Repeat Consistency evaluates across 3 attempts as a published consistency metric reported beside TSR. Escalation Rate is removed from v0. Execution Latency is model inference time only.
7. **Store Data Quality Rubric:** Completely removed from the methodology specification. Store scores and rankings are out of scope for v0; any future evaluation of store quality requires prior written authorization under Question 2.
8. **Budget Feasibility:** A complete 6-model benchmark suite in the v0 matrix costs about $13 to $26 in API token usage ($15 to $30 under 2027 standard rates), fitting comfortably within project budget constraints (H-06). A focused 4-model configuration costs $11.77. Optional frontier models (Claude Opus 5.5, Gemini 4) add $10 to $21 per model and will be evaluated only if approved by the maintainer under task H-06.
