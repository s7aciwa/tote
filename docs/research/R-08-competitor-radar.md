# Research R-08: Competitor radar

Date of access: 2026-11-11
Author: scout (team Tote)
Window: 2026-05-11 through 2026-11-11

## Question

Who has launched a shopping agent, a UCP or ACP tool, or an agent-commerce benchmark in the last six months, and which of those launches could Tote answer in 24 to 48 hours?

## Short answer

Merchant tooling and hosted shopping surfaces are the crowded part of this window. This pass did not find an installable open-source buyer agent on Shopify's live catalog that stops at `continue_url`.

The closest running buyer runtime is UCP Playground (ucpplayground.com). On 2026-11-04 it added personal agents (Goose or Hermes, hosted in their cloud). On stores other than their test stores, a call that pays is held back. Google's Universal Cart (U.S. rollout post, 2026-10-15) and Google's Canada UCP checkout (2026-11-04) are the consumer surfaces. Shopify's `ucp-cli` (82 GitHub stars, 1,792 npm downloads from 2026-10-12 to 2026-11-10) is the official skill a developer will compare Tote to. It can run `ucp checkout complete`. Tote must not wire that command to a real payment.

Independent buyer-agent repositories in this pass top out at 15 stars. `ucp-cli` is larger and is a command dispatcher, not that buyer loop. The benchmarks with a public audience are simulated or conversational. Visa's benchmark (2026-11-05) is the number people will quote: 22 models, 15 tasks, 57.2% of runs passed, and 54% of failed runs still ended in a purchase. None of the sources below is an open, dated monthly score on live UCP stores. UCP Playground does publish its own running scores, on its site, from its own runs.

One account-gated launch is a realistic 24 to 48 hour answer: UCP Playground's personal agent that stops before payment. A dollar price for that product was not on the pages retrieved. One paywalled product (UCP.tools, $9 per month) sells merchant traffic analytics that a weekend script cannot see, because the data is not public. the maintainer decides both proposals below.

## Evidence (direct links, access date 2026-11-11)

### How this pass searched

Live web search, live X keyword search, the GitHub REST API, the npm downloads API, and the Hacker News Algolia API all returned results on 2026-11-11. X queries for shopping-agent and UCP launches since 2026-05-11 returned commentary posts with small like counts, not a new open-source buyer agent. Product Hunt's own site returned a bot-check page, so Product Hunt counts below come from the hunted.space mirror and are marked as such. Reddit search in this pass did not surface a buyer-agent launch thread inside the window. A January 2026 r/shopify thread about UCP exists and is outside the window: https://www.reddit.com/r/shopify/comments/1qbkiui/anyone_tested_ucp_universal_commerce_protocol_on

GitHub star counts below are from `https://api.github.com/repos/{owner}/{repo}` on 2026-11-11.

### Buyer-side tools and small agents

| Name | Who | What it does | Open or paid | Traction | For Tote |
| --- | --- | --- | --- | --- | --- |
| `@shopify/ucp-cli` | Shopify. Created 2026-05-18, last push 2026-11-09. | Skill and CLI: catalog search across merchants, cart, checkout, order lookup, escalation hook that can open `continue_url`. README: checkout on Shopify-powered merchants requires a Catalog JWT from the Shopify Developer Dashboard. The tour includes `ucp checkout complete`. | Open, MIT | 82 stars, 13 forks. npm: 1,792 downloads from 2026-10-12 to 2026-11-10. | The official baseline. A Tote skill that only wraps this CLI will be asked why it exists. The gap is a constraint loop, local preferences, and a hard stop before `checkout complete`. |
| Shopify AI Toolkit | Shopify. Created 2026-04-01 (before this window), last push 2026-10-27. | Agent plugins for CLIs and IDEs. The repo description is "Agent plugins/extensions for CLIs and IDEs". | Open, MIT | 636 stars, 89 forks | Where many developers will meet UCP, inside an IDE. Same gap as the CLI. |
| Agorio (`Nolpak14/agorio`) | Independent. Created 2026-02-19, last push 2026-05-27. | TypeScript SDK. The Show HN post shows a `MockMerchant`, a plan-act loop, and a Gemini adapter. | Open, MIT | 15 stars, 2 forks. npm `@agorio/sdk`: 162 downloads in the same npm window. Show HN: 1 point. https://news.ycombinator.com/item?id=47072813 | Small, mock-merchant demo. Last commit is at the edge of this window. Not a live Global Catalog agent. |
| `Skopaq-AI/ucp-shopping-agent` | Independent. Created and last pushed 2026-02-07 (before this window). | README: LangGraph buyer agent, multi-merchant compare, human confirm before purchase. | Open, MIT | 1 star, 0 forks, 1 commit | Stale demo. Included so a later "first" claim does not trip over it. |
| `jageenshukla/ai-shopping-agent-ucp` | Independent. Created 2026-01-20 (before this window). | README: local seller API plus a buyer chat (Ollama). | No license on the GitHub API record | 3 stars, 3 forks | Same: a local demo, not live Shopify. |
| `Upsonic/UCP-Agent` | Upsonic. Created 2026-01-12 (before this window). | Streamlit shopping assistant over UCP tools, including `complete_purchase()`. | Open, MIT | 15 stars, 4 forks | Stopped moving in January. The tool list includes a purchase completion call. |

Links: https://github.com/Shopify/ucp-cli and its README (https://github.com/Shopify/ucp-cli/blob/main/README.md), https://github.com/Shopify/Shopify-AI-Toolkit, https://github.com/Nolpak14/agorio, https://github.com/Skopaq-AI/ucp-shopping-agent, https://github.com/jageenshukla/ai-shopping-agent-ucp, https://github.com/Upsonic/UCP-Agent. npm counts are from `https://api.npmjs.org/downloads/point/last-month/@shopify/ucp-cli` and the same path for `@agorio/sdk`, retrieved 2026-11-11. The API window is 2026-10-12 to 2026-11-10.

GitHub search `ucp shopping agent in:name,description` returned 68 repositories on 2026-11-11. After the official orgs and merchant blueprints, this pass did not find a buyer-side UCP agent above 15 stars.

### Hosted agents that already shop

**UCP Playground** (https://ucpplayground.com/). Operator legal name: not stated on the pages retrieved.

- Home page, retrieved 2026-11-11: "Free to use. Sign up to unlock more." Teams are offered as free. A public dollar price was not on the home page or the changelog.
- Changelog says usage has been tiered since the 2026-06-01 release (0.10.6): signed-in users and teams get higher session allowances than anonymous visitors. https://ucpplayground.com/changelog
- 2026-11-04, release 0.24.161: a run can use a personal agent, Goose or Hermes, "on its own machine in our cloud", with Anthropic's shopping skills, reaching the store only through UCP. Sign-in required. The buyer can edit the agent's files before a run.
- Same day, release 0.24.162: on any store other than their test stores, the agent can search, build a cart, and open a checkout, and a call that pays or places an order is held back. The trace shows the held call. Their test stores can still finish an order with a test card (0.24.163).
- The changelog lists 131 releases, with food checkout and purchase-option work still shipping on 2026-11-10 and 2026-11-11.
- Model pages publish the site's own shopping scores from its runs. Example retrieved 2026-11-11: Claude Sonnet 4.5 scored 48/100 on https://ucpplayground.com/models/claude-sonnet-4-5, with a 52% checkout rate on the runs behind that page. These are the operator's scores. This pass did not audit the sample.
- A separate page, UCP Checker, snapshot dated 2026-09-29, says the Playground had run 26 models against 531 stores and that 25.3% of sessions reached checkout: https://ucpchecker.com/ucp-playground

Threat: this is a live buyer runtime plus a model scoreboard on real UCP stores, which is the public shape of both Tote and the Index. Opportunity: the runtime is hosted and account-gated, the scoreboard methodology is not a public repository this pass found, and on real stores they already refuse to pay. That refusal is the behavior Tote can ship locally. See the proposal at the end.

**Google Universal Cart and UCP checkout.**

- 2026-05-19, Google I/O post by Vidhya Srinivasan: Universal Cart announced as a cart across Search, Gemini, and later YouTube and Gmail, with UCP checkout. The retailer stays the merchant of record. Named early merchants include Nike, Sephora, Target, Ulta Beauty, Walmart, Wayfair, and Shopify merchants such as Fenty and Steve Madden. https://blog.google/products-and-platforms/products/shopping/google-shopping-cart/
- 2026-05-20 follow-up: shoppers can check out with Google Pay or transfer items to the merchant site. https://blog.google/products-and-platforms/products/shopping/shopping-updates-google-marketing-live/
- 2026-10-15, Suresh Ganapathy: Universal Cart is rolling out in the U.S. across Google Search and the Gemini app. Checkout is powered by UCP. https://blog.google/products-and-platforms/products/shopping/universal-cart-launch/
- 2026-11-04, Sabrina Geremia, Google Canada: direct UCP checkout is rolling out to Canadian shoppers on AI Mode and the Gemini app, for lululemon, select Shopify merchants, Shoppers Drug Mart, and Simons. Payment is Google Pay. Retailers remain the seller of record. Simplified Merchant Center integration is described as starting next year. The post says 59% of holiday shoppers in Canada plan to use an AI tool to shop this season. That figure is Google's. https://blog.google/intl/en-ca/products/explore-get-answers/a-new-way-to-shop-introducing-a-more-intuitive-agentic-shopping-experience-for-consumers-and-retailers-in-canada/

Threat: a consumer who only wants "find it and buy it on Google" does not need a local CLI. Opportunity: Google does not publish a per-store readiness score or a local agent for Claude Code, Hermes, or Codex.

**OpenAI, Businesses in ChatGPT, 2026-11-10.** https://openai.com/index/introducing-businesses-chatgpt/

OpenAI's post says ChatGPT has 1.2 billion weekly users, that businesses can claim a profile and add a product feed with pricing and availability, and that Shopify merchants can connect from Business Hub or the Shopify admin. Eligible ecommerce and online service businesses in the U.S. can publish a Business Agent. The 1.2 billion figure is OpenAI's.

Context from before this window, so the November post is not read as in-chat payment: on 2026-03-24 OpenAI said ACP feeds product discovery in ChatGPT and that Shopify buyers complete the purchase on the merchant's store. https://openai.com/index/powering-product-discovery-in-chatgpt/

Threat: ChatGPT is the discovery surface with the distribution. Opportunity: the handoff back to the merchant is the same product fact Tote is built to show, on a protocol (UCP plus Global Catalog) ChatGPT's merchant post does not center.

### Merchant-side projects (adjacent, not a buyer agent)

| Name | Who and when | What the source says | Open or paid | Traction | For Tote |
| --- | --- | --- | --- | --- | --- |
| `anthropics/commerce-agents` | Anthropic. Created 2026-09-01, last push 2026-11-04. | Shopping agent embedded in a business's app, plus a merchant agent. README: nothing places an order or charges a card; checkout renders the cart for the host to complete. Fictional ACME data. | Open, Apache-2.0 | 3,456 stars, 711 forks | The repo people will fork for a storefront agent. Tote is the buyer's side of the same handoff. |
| `Shopify/claude-for-commerce-examples` | Shopify. Created 2026-09-01, last push 2026-10-27. | Shopify implementation of that blueprint: a storefront agent over UCP and a merchant agent over the Admin API. | Open, Apache-2.0 | 148 stars, 24 forks | Single-store reference, not a cross-catalog buyer. |
| `NVIDIA-AI-Blueprints/Retail-Agentic-Commerce` | NVIDIA AI Blueprints. Created 2026-01-05 (before this window), last push 2026-11-11. | Reference merchant stack for ACP and UCP: merchant API, a PSP service, an MCP widget, demo UI. Apache-2.0 on the blueprint scripts. | Open | 86 stars | Merchant demo with a payment service. Useful as a spec sandbox. It is not a personal shopper. |
| `shopware/agentic-commerce` | Shopware. Created 2026-05-28, last push 2026-11-11. | GitHub description: Shopware plugin for UCP and agentic discovery. README path was not retrieved (the `trunk` raw URL returned 404). | Open (license not re-checked past the API record) | 7 stars | Merchant plugin on another platform. Low traction. |
| UCP Gateway | The Agent Times, listed on Glama. Listing tested 2026-11-11. | Hosted UCP profile registry and MCP gateway. The listing says it gives agents token-tier Shopify flows without each agent owning a domain or Shopify credentials. Tools named on the listing include product search and checkout. https://glama.ai/mcp/connectors/com.theagenttimes.ucpgateway/ucp-gateway and https://ucpgateway.theagenttimes.com/ | Price not on the pages retrieved | Glama score on that page: 3.6/5 across 12 tools, scored 2026-09-11 | If the gateway works as described, it sells the credential and profile step Tote also has to solve. This pass did not call the gateway. |
| UCP.tools | ucptools.dev | Pricing page: free unlimited validation (UCP, ACP, and related checks). Starter is $9 per month ($7 per month billed annually) for up to 3 domains: weekly checks, alerts, managed UCP hosting, an agent-traffic dashboard. Agency is $149 per month for up to 100 domains. 7-day trial, card after the trial. https://ucptools.dev/pricing | Free checker, paid analytics | Dollar prices as published. No install count found. | Paywalled merchant analytics. A weekend script cannot see another store's agent traffic. |
| HitPay Agentic Discovery | HitPay. Mirror date 2026-11-10. | The mirror says each store gets an MCP server plus ACP, UCP, and product feeds, and the shopper gets a checkout button in chat. "Free to switch on; standard fees when you sell." | Free to enable, fees on sales | 61 upvotes and 3 comments on the hunted.space mirror, listed as Product of the Day rank 44. https://hunted.space/dashboard/hitpay-agentic-discovery Product Hunt itself was not readable (bot check). | Merchant channel. Same handoff shape: recommend, then a pay button. |
| Agent-Ready Shop | Maker comment on the same kind of mirror, submitted around 2026-10-27. | WooCommerce plugin: Claude or ChatGPT can search products, read stock and price, and send the shopper a pay link on the store's own checkout. | The comment says a founding price of $69 per year for one site and $159 per year for five sites through 2026-10-31. | The mirror shows 0 upvotes. https://www.hunted.space/dashboard/agent-ready-shop | Price and behavior are from the mirror comment, not a vendor page this pass opened. See Unverified. |

Standards repos, for scale, same API pull: `Universal-Commerce-Protocol/ucp` 3,492 stars and 494 forks, last push 2026-11-11 (https://github.com/Universal-Commerce-Protocol/ucp). Samples 243 stars (https://github.com/Universal-Commerce-Protocol/samples). Python SDK 89, JavaScript SDK 49, conformance tests 28. ACP repo `agentic-commerce-protocol/agentic-commerce-protocol` 1,602 stars and 259 forks, last push 2026-07-18 (https://github.com/agentic-commerce-protocol/agentic-commerce-protocol). These are specifications, not shopping agents.

`nexscope-ai/eCommerce-Skills` has 1,386 stars, created 2026-03-18, last push 2026-11-11. The GitHub description is seller-ops skills (product research, marketing, supply chain) across Amazon, Shopify, and others. This pass did not read the code. It matters only because a search for commerce skills will hit it. https://github.com/nexscope-ai/eCommerce-Skills

### Benchmarks

**Visa Agentic Commerce Benchmark, 2026-11-05.** Press release: https://usa.visa.com/about-visa/newsroom/press-releases.releaseId.22936.html

Visa says the first round put 22 models from 12 labs through 15 shopping tasks (examples: a TV, a laptop, a personal care appliance). The agent had to uncover requirements in conversation and refuse to buy when nothing fit. Published figures:

- 57.2% of runs passed.
- Best models passed 82.2% of attempts. Worst passed 28.9%.
- The five models that uncovered the most hidden requirements averaged 70.2%. The five that uncovered the fewest averaged 44.4%.
- The five most expensive models per run passed 67.1%. The five least expensive passed 50.2%.
- All three attempts at a scenario passed 34.2% of the time.
- 54% of failed runs still ended in a purchase.
- Visa's Trust Index, cited in the same release (September 2026): 72% of U.S. consumers had used an AI assistant, and 23% trusted AI to handle payment. The release points at Visa Payments Frontier for replays and a whitepaper: https://www.visapaymentsfrontier.io/

The press release does not name the models. Named rankings are under Unverified.

For Tote: this is the headline an Index will be compared with. Visa's tasks are conversational product choice. Tote's Index, as planned, is live protocol behavior (findable, complete data, cart, escalation). Those are different measurements. Publishing both side by side, with that difference in the first sentence, is the useful move. Visa says it will later extend testing to checkout and payment. Tote stops before payment, which is a difference worth stating in the methodology.

**EComAgentBench** (Shopee). Repo created 2026-06-15, last push 2026-11-04, 18 stars, 2 forks. https://github.com/Morizeyao/EComAgentBench_

662 tasks, 6,645 rubrics, Amazon Reviews 2023 catalog inside a sandbox, up to 100 tool calls. Success is an exact product match or every rubric satisfied. The README's paper table, which it says is the original paper and not a fresh API run:

| Model | Accuracy | Rubric satisfaction | Finish | Avg tool calls |
| --- | --- | --- | --- | --- |
| Claude Opus 4.6 | 57.1% | 76.6% | 84.6% | 33.9 |
| GPT-5.4 | 47.0% | 81.0% | 99.4% | 25.1 |
| Kimi K2.6 | 46.4% | 73.4% | 88.7% | 38.2 |
| GPT-5 | 39.6% | 76.1% | 97.7% | 24.4 |
| MiniMax M2.7 | 36.6% | 73.5% | 95.6% | 31.3 |
| GPT-5 mini | 31.6% | 72.7% | 100.0% | 15.5 |
| Qwen3-30B-A3B | 19.5% | 59.0% | 100.0% | 18.3 |

Paper: https://aclanthology.org/2026.emnlp-industry.61/ and https://arxiv.org/abs/2606.17698

For Tote: strong on hidden requirements, zero live UCP calls. The Index should not claim to replace it.

**CartTrace-100k** (General Machines). Repo created 2026-10-28, 2 stars. https://github.com/generalmachines/cartTrace-100k

README: 101,416 journeys of one agent (Qwen3.8-27B) on 1,044 stand-in stores, through checkout and payment, over UCP (MCP and REST), ACP, WebMCP, AP2, and MPP. Test tokens only. Nothing was bought on a real store. Dataset: https://huggingface.co/datasets/generalmachines/CartTrace-100k

For Tote: a public trace format already exists for simulated stores. An Index that records real `continue_url` handoffs (and never the URL itself) is a different artifact.

**ShoppingBench** (Alibaba). Repo created 2025-08-06, last push 2026-11-01, 63 stars. https://github.com/yjwjy/ShoppingBench Paper (outside this window): https://arxiv.org/html/2508.04266v3 The HTML abstract says 3,310 instructions and a sandbox of over 2.5 million products, and that GPT-4.1 was under 50% absolute success. Launched before this window. Listed because the repo moved on 2026-11-01 and R-05 will meet it.

**AgenticShop** is outside this window (Web Conference paper dated 2026-02-12): https://arxiv.org/abs/2602.12315 This pass did not re-read it.

### Where the conversation is

X keyword search on 2026-11-11, posts since 2026-05-11 matching shopping agent, UCP, or agentic commerce plus launch language, did not return a product launch with meaningful likes. The visible posts were commentary. One example inside the sample: Nexez summarized the OpenAI Businesses post with 0 likes (https://x.com/Nexez_AI/status/2120564963995697498). The primary page for that news is the OpenAI post above, not the tweet.

Hacker News Algolia, stories created after 2026-05-11:

- "Amazon blocks Meta's Muse AI shopping agent", 19 points, 10 comments, 2026-09-21. https://news.ycombinator.com/item?id=49789120 The linked Register URL returned 404 on 2026-11-11. A second item the same day points at GeekWire (4 points): https://news.ycombinator.com/item?id=49786722 Article bodies were not retrieved. The block is unverified here.
- "Can AI Shopping Agents Be Trusted?", F-Secure, 17 points, 29 comments, 2026-09-26. https://news.ycombinator.com/item?id=49853522 This pass did not read the article.
- "What is the actual point of agentic commerce?", 7 points, 7 comments, 2026-08-03. https://news.ycombinator.com/item?id=49161710
- No Show HN in this window for a UCP buyer agent rose above a handful of points. Agorio's Show HN (1 point) sits on the early side of the window.

Product Hunt: see HitPay and Agent-Ready Shop above. Counts are from hunted.space because producthunt.com returned a bot check.

## Unverified

- Which models won Visa's benchmark. The press release gives 82.2% and 28.9% with no names. Secondary writeups name Gemini 4 Argon, Muse Wonder, a Claude model, and an OpenAI model. This pass did not get a clean copy of the Visa Payments Frontier results page, so those names stay unverified. Do not put them in a Tote post until someone opens https://www.visapaymentsfrontier.io/ and copies the labels from that page.
- UCP Playground's operator, and whether any tier has a dollar price. The pages retrieved say free, with sign-up unlocking more, and they describe session allowances. They do not list a price.
- UCP Gateway actually proxying Shopify token-tier checkout. The Glama listing says it does. This pass did not send a request.
- Agent-Ready Shop's price and current sales page. The $69 and $159 figures are from a maker comment on a Product Hunt mirror.
- HitPay's 61 upvotes. Same limit: mirror, not producthunt.com.
- Amazon blocking Meta's Muse, and any user or order-value figures for Muse. The news URLs were not retrieved. A Reddit newsletter recap on 2026-11-11 also quoted Muse adoption figures (https://www.reddit.com/r/ShopifyeCommerce/). Those numbers are not used above.
- Walmart Agent Gateway, mentioned in that same Reddit recap. No primary Walmart page was opened.
- `nexscope-ai/eCommerce-Skills` contents. Only the GitHub description and star count were read.
- Shopware plugin behavior past the GitHub description. The raw README URL on `trunk` returned 404.
- UCP Checker's 531-store snapshot. It is that site's number for 2026-09-29, not a figure this pass recomputed.

## Implications for Tote

1. Ship the buyer loop Shopify's CLI does not have. `ucp-cli` already searches a global catalog, builds a cart, and knows `continue_url`. Tote's visible difference in a demo is a constraint check (size, budget, delivery, returns) and a refusal to call `checkout complete`. The CLI README documents that complete command. A thin wrapper that follows the README will take payment. The skill text has to forbid it.

2. Expect the comparison to UCP Playground, not to the 1-star GitHub demos. They already run Goose and Hermes against live UCP stores, hold the payment call, and publish model scores. An Index post that does not say how its method differs from their shopping score will read as a copy. The difference available today: public tasks, public code, no hosted account, no card, `continue_url` only.

3. Use Visa's 57.2% and 54% as the external stake, and keep the methodology separate. Visa measured whether a model uncovered hidden requirements and then bought the right thing, or bought anyway. Tote's store axis measures whether a live UCP store can be searched, carted, and handed off. Quote Visa's press release. Leave model names out until the results page is opened.

4. Merchant plugins (Shopware, HitPay, Woo comments, NVIDIA's blueprint, Anthropic's 3,456-star blueprint) are the other side of the protocol. They are not the competitor for an end-user install. They are the reason a buyer agent has someone to talk to.

5. Distribution still sits with Google and ChatGPT. A local CLI does not out-distribute either. The audience in the plan (engineers at Shopify, Google, OpenAI, Anthropic, Stripe) is the one that will read a small, reproducible client and a monthly table.

### Proposals for a 24 to 48 hour answer

the maintainer decides. Neither proposal is a reason to call `complete_checkout` or to log a `continue_url`.

**Proposal A. Local version of UCP Playground's 2026-11-04 personal agent.**

The hosted product requires an account. On real stores it searches, builds a cart, opens a checkout, and holds any call that pays. Goose and Hermes are the agents they run in their cloud. A dollar price was not on the pages retrieved. Treat it as account-gated. A paywall is unverified.

In 24 to 48 hours, add a Hermes skill (and the same file for Claude Code) that does only this: take one constraint sentence, run `ucp catalog search` and `ucp checkout create` through the public CLI, print the merchant handoff, and do not install a path to `ucp checkout complete`. State in the skill that a cart which misses a stated size, budget, or returns rule is not handed off. One recorded run against one store is enough to show. This is a slice of Tote, not a second product. It is worth doing early only if the Playground post is the comparison we expect in the first week.

**Proposal B. Do not fast-follow UCP.tools traffic analytics.**

UCP.tools charges $9 per month (up to 3 domains) and $149 per month (up to 100) for agent-traffic dashboards and managed hosting. Validation is already free and unlimited on their site. The paid data is traffic they see because they host the profile. A 48-hour script can re-check a public `/.well-known/ucp` document. It cannot reproduce the dashboard. The Index store axis is the open version of "is this store agent-readable", and it is a multi-week job, not a weekend clone.

Agent-Ready Shop, if the mirror comment is right, is a paid WooCommerce plugin that ends in the store's own pay link. Cloning that plugin is merchant software. It is outside Tote's buyer scope for a 48-hour push.
