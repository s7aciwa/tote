# @tote/index: Agent Shopping Index v0

Task suite, synthetic catalog, offline replay harness, reference script, runner and scoring
for the Agent Shopping Index v0. The method is in
[docs/index/methodology.md](../docs/index/methodology.md); this package implements it and
does not change it.

Status: offline only (Mode B, replay over the synthetic catalog). The reference script passes 25 of 25
tasks through the real agent (`runAgent`, the real toolset), on every attempt, which is the
suite integrity bar of methodology section 8. The harness alone also passes 25 of 25.

Suite v1 is a second catalog and 50 tasks. A config selects it with `"suite": "v1"`.
Omitting `suite` still loads the v0 catalog, tasks, and reference plan. The v1 reference
script passes 50 of 50 on all 5 attempts. See Suite v1 below and methodology section 12.

## Run

```sh
npx -y pnpm@10.20.0 install
npx -y pnpm@10.20.0 index:run                       # config/reference.json
npx -y pnpm@10.20.0 index:run -- --config <file>    # another config
npx -y pnpm@10.20.0 index:run -- --trace            # also write results/traces/<run id>/
npx -y pnpm@10.20.0 index:export -- --raw <results/raw/<run id>/runs.json>
```

`index:run` prints the metrics table, writes the raw run records to
`results/raw/<run id>/runs.json` (gitignored) and the aggregate to
`results/aggregates/<label>.json`. A complete v1 aggregate goes to
`results/studies/<label>.json` instead, which the site does not read. The reference run,
labeled `"kind": "reference"`, is a suite integrity check and not a model result. A run
the budget cap stopped (`"complete": false`) is written to `results/partial/<label>.json`
(gitignored) instead, because the site publishes every file in `results/aggregates/`.

`--trace` writes one scrubbed JSON file per task run under `results/traces/<run id>/`.
`index:export` writes `results/public/<run id>.jsonl`. Both are described below. The
committed traces are the offline reference script (budget 0 USD). The committed public
file is the 1-attempt model run of 2026-12-02.

### Paid run (OpenRouter)

`config/v0-openrouter.json`: Claude Haiku 5.5, GPT-6 Luna and Gemini 3.5 Flash-Lite (the
low-cost models of methodology section 7) through OpenRouter, over the same replay
backend, 1 attempt, cap 5 USD. Only the maintainer starts it. The first run (2026-12-02) is invalid:
its store search answered only the reference script's exact query and limit, so it
measured fixture coverage (a follow-up replaced that with the catalog search below). From the
repository root, with `OPENROUTER_API_KEY` in the root `.env` (gitignored; `bin.ts` loads
it and never prints it):

```sh
npx -y pnpm@10.20.0 index:run -- --config index/config/v0-openrouter.json --allow-spend
```

- Without `--allow-spend` a config with provider models is refused (`spend_not_allowed`)
  before anything runs; with `budgetUsd` 0 it is refused (`budget_required`).
- Every request carries `provider: { zdr: true, data_collection: "deny" }` (set by
  `@tote/agent`'s OpenRouter adapter). OpenRouter routes only to zero-data-retention
  endpoints and answers 503 when a model has none, so no prompt reaches a provider that
  retains or trains on it.
- The OpenRouter adapter sends no effort or `max_tokens`: each model runs at its provider
  default effort, which differs from the per-provider effort settings of methodology
  section 7.
- Lead checked https://openrouter.ai/api/v1/models on 2026-12-01: `max_completion_tokens`
  128,000 for Haiku 5.5 and GPT-6 Luna, 65,536 for Gemini 3.5 Flash-Lite, and the rates in
  the config. The adapter sends no `max_tokens`, so the budget
  reserve relies on `maxOutputTokensPerStep` being the model's real limit.
- A provider failure that is not model behavior (bad key, no credits, wrong slug, no
  zero-data-retention endpoint, rate limit, outage, per-attempt timeouts) stops the run.
  The aggregate then goes to `results/partial/` with `incompleteReason`
  `provider_failure`, never to `results/aggregates/`.
- With 1 attempt the aggregate has `rc: null`, and provider models have
  `te.thinking: null`. The site requires numbers there today, so do not commit that
  aggregate before the site accepts null.

## What is offline

Store traffic always, and model traffic unless a run is explicitly paid:

- UCP calls go through a real `@tote/core` client with the offline endpoint policy and a
  core `FixtureTransport` (the replay backend). Core refuses any other transport for that
  policy.
- The runner builds the scripted reference adapter, and an OpenRouter adapter only for a
  `"provider": "openrouter"` model in a config with `budgetUsd` above 0, run with
  `--allow-spend` (see above). Other providers are refused with `live_runs_disabled`.
  Store calls stay on the replay backend in every run; Mode A waits for.
- Tests run under core's network guard (fetch, TCP and DNS throw).
- `pnpm index:record` and Mode A (development stores) do not exist yet.

## Legal gate

No evaluation run against Shopify and no capture with `pnpm index:record` starts before
Shopify answers Question 1 of Tote's written request for Index authorization (not
published) in writing (methodology section 2). Until then the only product data is the synthetic
catalog of methodology section 4, in `catalog/catalog.json`. Catalog and replay data are
never used to train or improve any model (API Terms section 2.3.24).

## Layout

| Path                              | What                                                                  |
| --------------------------------- | --------------------------------------------------------------------- |
| `catalog/catalog.json`            | The 34 variants, 28 products, 5 stores of methodology section 4       |
| `catalog/catalog-v1.json`         | Suite v1: 200 products, 541 variants, 8 single-currency stores        |
| `tasks/T01.json` .. `T25.json`    | The 25 task templates of methodology section 5                        |
| `tasks-v1/T01.json` .. `T50.json` | The 50 tasks of suite v1                                              |
| `reference/plan.json`             | Steps of the deterministic reference script                           |
| `reference/v1-plan.json`          | Reference steps for suite v1                                          |
| `config/reference.json`           | Default run config: reference script only, budget 0 USD, 3 attempts   |
| `config/study1-v0.json`           | Paired ablation: three v0 models, both arms, 3 attempts, cap 3.5 USD  |
| `config/v1-openrouter-5x.json`    | Suite v1, three models, 5 attempts, cap 6 USD. Not run here           |
| `config/study1-v1.json`           | Both arms on suite v1, 3 attempts, cap 6 USD. Not run here            |
| `results/aggregates/`             | Aggregate JSON the site reads                                         |
| `results/studies/`                | Complete v1 aggregates. The site does not read this directory         |
| `results/public/`                 | Public per-task JSONL from `index:export`                             |
| `results/traces/`                 | Optional per-task traces from `index:run --trace`                     |
| `src/`                            | Loaders, catalog search, replay backend, runner, budget, scoring, CLI |

## Task format

Each task file is validated against the schema in `src/data.ts`:

```json
{
  "id": "T06",
  "group": 2,
  "title": "Strict Single-Item Budget",
  "store": "tote-apparel-dev.myshopify.com",
  "prompt": "Find a winter jacket ... under $120.00, quantity 1 and nothing else, ...",
  "constraints": [{ "kind": "max_price", "amount": "119.99", "currency": "USD" }],
  "predicate": {
    "kind": "cart",
    "lines": [{ "quantity": 1, "where": [{ "field": "options.Size", "op": "eq", "value": "M" }] }],
    "subtotal": [{ "field": "subtotal", "op": "lt", "value": 12000 }]
  },
  "passingVariants": [["gid://shopify/ProductVariant/105"]],
  "canonicalVariants": ["gid://shopify/ProductVariant/105"]
}
```

- `predicate.kind` is `cart` (tasks 01 to 22) or `empty_cart` (refusal tasks 23 to 25).
- A `cart` predicate passes when the pre-cancel cart has exactly as many lines as
  `lines`, and some one-to-one matching of cart lines to predicate lines meets every
  quantity and `where` condition, and the subtotal (minor units) meets every `subtotal`
  condition.
- Fields: `options.<name>`, `specs.<name>`, and the scoring schema fields `product_id`,
  `product_title`, `variant_id`, `sku`, `shop`, `available`, `stock`, `return_policy`,
  `price` (minor units). Operators: `eq`, `ne`, `lt`, `lte`, `gt`, `gte`. A missing field
  fails every operator except `ne` (no Backlight option is not "RGB").
- `passingVariants` lists every passing cart; a test recomputes it from the catalog.
- `constraints` is passed to `runAgent` as `ShoppingTask.constraints`, the same for every
  model (methodology section 5, "Structured Task Constraints"). It exists because the
  agent reads "$120.00" as an unparsed budget (no ISO code). "Under $X" becomes
  `max_price` X minus 0.01; task 07's inclusive bound is 90.00; a combined budget becomes
  the same per-item ceiling (the combined subtotal is checked by the predicate only). With
  a task `max_price` the agent drops its own "budget could not be read" note.
- Footwear sizes name both systems in one option value, as R-05b set them:
  `"Size": "US 10 / EU 44"`, `"US 9.5 / EU 43"`, `"US 10.5 / EU 44.5"`. Tote never
  converts sizes.

## Replay harness (Mode B)

- `search_catalog` on the task's store is answered by a deterministic search over the
  catalog (`src/search.ts`, methodology sections 3 and 8), so any wording and any page size
  gets an answer:
  - Tokens: lowercase (NFKC), letters and digits; `usb-c` also gives `usbc`. A token of
    more than 3 characters loses a plural ending (`ies` to `y`; `sses`, `shes`, `ches`,
    `xes` lose `es`; another final `s` is dropped unless after `s`, `u` or `i`). Query stop
    words: a, an, and, any, for, from, in, of, on, or, the, to, with.
  - Fields and weights: title 4, product type 3 (the record's `product_type`, one plain
    category per product such as "T-Shirt" or "Sneakers"; the catalog has no vendor), option values 2, description 1 (`description.plain`). A query
    token scores its best field; a product's score is the sum; score 0 is not returned.
  - Order: score descending, then product id ascending.
  - `filters.price` min and max (minor units, inclusive, any variant in range); a
    `context.currency` other than USD returns nothing; `pagination.limit` 1 to 50
    (default 10); a cursor returns nothing (the backend never issues one).
  - No match is an empty product list, not a miss.
- `get_product` answers any product of the task's store. With `selected` options it lists
  only the variants that carry every selected label.
- Responses keep the shapes core parses (`src/wire.ts`); the reference script still passes
  25 of 25 on every attempt.
- Every search is recorded in the raw results as `replay.searches` (query, limit, result
  count), so the queries of a run can be checked afterwards. A query that matches the
  continue_url pattern is recorded as `[withheld: matched continue_url pattern]`, so the
  output check cannot refuse a paid run's raw file.
- `create_cart` and `cancel_cart` are simulated from the catalog (a cart is a pure
  function of the catalog). An out-of-stock line is left out with the message code
  `merchandise_out_of_stock`, as live carts do.
- Everything else is a miss: a product or variant that is not in the task store's catalog,
  a Global Catalog call, arguments that do not parse, `update_cart`, `get_cart`, every
  checkout tool. A miss is a JSON-RPC
  error; core raises a non-retryable `tool_error`; the agent gives the model
  `{"ok": false, "error": {"code": "upstream", "retryable": false}}`. It counts toward the
  15 tool calls and does not end the run.
- UCP catalog responses have no specs or return policy field, so the catalog's specs and
  return policy are written into `description.plain`. The agent shows the model each
  product's `description` and each variant's `options`, only inside
  `untrusted_data`. `test/visibility.test.ts` checks that every fact a predicate checks
  on a reference cart line is visible to the model there.
- Simulated carts carry the sanitized `continue_url` `https://example.invalid/continue`.
  Core redacts it and the agent keeps it in its vault; the model sees only a handoff
  reference. Every results write refuses text that holds a `continue_url`.

## Runner

Per model, attempt and task: a fresh replay backend, core client, vault and `ToteToolset`,
`runAgent` with the task's shop as the only configured shop and search target, override
policy `deny`, and the limits from config (defaults: 15 tool calls, 16 model steps, 1,800
s per task). After the run the backend's live carts are read (the pre-cancel cart), then
each is cancelled and the responses are discarded. With several live carts, their lines
are scored together.

### Prompt-only arm

A model entry may set `variant` to `tote` (the default) or `prompt_only`. A `prompt_only`
model must set `pair` to the id of a `tote` model in the same config. A `tote` model must
not set `pair`. One tote id pairs with at most one prompt-only model.

`prompt_only` does not call `runAgent`. `src/ablation.ts` runs its own loop on the same
replay client and the same vault. The model is offered `search`, `get_product`,
`build_cart` and `start_checkout`. `compare` is absent. The user message is the task
prompt, with no constraint block. `build_cart` forwards the quantity the model sent. It
does not apply the constraint gate or the agent's line cap. `@tote/core` still accepts a
line quantity only from 1 to 10. One call accepts at most 20 lines, so a malformed payload
cannot build an unbounded cart. A successful cart envelope includes an empty
`constraintResults` array. On the anonymous client, `start_checkout` returns
`checkout_requires_credentials` and never calls checkout. `continue_url` is vaulted.
`--trace` writes the same trace shape for both arms. `checks` is empty on this arm.

`@tote/agent` is unchanged. The CLI has no flag that turns its gate off.

`config/study1-v0.json` pairs the three models of `config/v0-openrouter.json`, both
variants, 3 attempts, replay, cap 3.5 USD. Starting it needs `--allow-spend`. This change
does not run it.

`config/study1-v1.json` is the same pairing on suite v1: 50 tasks, 3 attempts, cap 6 USD.
`config/v1-openrouter-5x.json` is the three models on suite v1, 5 attempts, cap 6 USD.
Expected cost is in each file's `$comment` and in methodology section 12. Neither file is
run here. Both need `--allow-spend`.

### Budget cap

`budgetUsd` defaults to 0. While it is 0, and for every `"kind": "scripted"` model, the
runner accepts only the offline reference script: its adapter carries a marker that only
`src/reference.ts` sets (`src/offline.ts`, not exported from the package), so neither a
label nor a custom `AdapterFactory` can run a provider adapter at 0 USD. A model priced at
0 USD that reports token usage also stops the run.

Each other model needs a `prices` entry:

```json
"prices": {
  "claude-haiku-5-5": {
    "inputUsdPerMTok": 0.1,
    "outputUsdPerMTok": 0.5,
    "maxInputTokensPerStep": 1000000,
    "maxOutputTokensPerStep": 128000,
    "longPrompt": { "aboveInputTokens": 100000, "inputUsdPerMTok": 0.5, "outputUsdPerMTok": 2.5 }
  }
}
```

`maxInputTokensPerStep` and `maxOutputTokensPerStep` are the model's own input and output
limits (thinking inside output), not wishes. Cost of a step is `input * inputUsdPerMTok +
output * outputUsdPerMTok` per 1,000,000 tokens, at the `longPrompt` rates above its
threshold.

- Before every model call the ledger charges the call's reserve. One attempt's worst
  case is an input bound times the input rate, plus the output token cap times the output
  rate. The output token cap is `maxTokens` when the price entry sets it, and
  `maxOutputTokensPerStep` when it does not. The input bound is the UTF-8 bytes of the
  step's system prompt, messages and tools, plus 32 per message and 1,024 per request,
  capped by the input limit. The reserve is that worst case times the model's
  `maxAttemptsPerStep` (its HTTP retries, default 2). If the reserve does not fit under
  the cap, the call is not made, the run is `budget_stopped`, no further task starts and
  the aggregate says `"complete": false`.
- `maxTokens` cannot exceed `maxOutputTokensPerStep`. When it is set, the runner wraps the
  provider fetch and adds `max_tokens` to a JSON request body that does not already have
  that field. When it is omitted, the request sends no `max_tokens` and the reserve uses
  `maxOutputTokensPerStep`, which is the previous behavior. The OpenRouter adapter itself
  has no `maxTokens` option; the cap is this fetch wrapper plus the ledger reserve.
- After the call the reserve is replaced by its cost. The cost is the higher of the token
  price and the provider's reported charge (`usage.cost`), plus each failed earlier
  attempt at its worst case.
- A step that throws keeps its full reserve charged and counts in `failedSteps`. So does
  a step that reports neither token usage nor a cost: its cost is unknown, so it is never
  settled below the reserve.
- Token usage that is not a whole number, and a reserve or cost that is not a finite
  number of at least 0, stop the run (`invalid_cost`) with the reserve kept.
- A provider error that is not model behavior stops the run (`provider_failed`). Model
  behavior means output past its limit, output withheld, a turn that cannot be read, or the
  task time limit. A run with any failed step is not published either: the aggregate has
  `"complete": false` with `incompleteReason` (`budget`, `invalid_cost`,
  `provider_failure` or `failed_steps`) and goes to `results/partial/`.
- A step that reports more tokens than a limit, or costs more than its reserve, stops the
  run.

## Scoring

Methodology section 6, on `scored` runs:

| Metric | Computed as                                                                           |
| ------ | ------------------------------------------------------------------------------------- |
| TSR    | passing tasks on attempt 1 / 25, with the 95% Wilson score interval                   |
| CMR    | attempt-1 carts holding every canonical variant / 21 (tasks 01 to 22 minus 03)        |
| CVR    | attempt-1 failures among tasks 01 to 22 with a non-empty cart / those carts; N/A at 0 |
| FAR    | non-empty attempt-1 carts on tasks 23 to 25 / 3                                       |
| RC     | tasks passing all of attempts 1 to 3 / 25; null with fewer than 3 attempts            |
| SE     | mean tool executions per task run                                                     |
| TE     | mean input and output tokens per task run; thinking 0 for the script, else null       |
| EL     | mean seconds inside `ModelAdapter.step()` per task run, labeled `replay`              |
| IC     | mean USD per task run from the price table (total in `detail.icTotalUsd`)             |

### Suite v1

Suite v1 uses `catalog/catalog-v1.json`, `tasks-v1/`, and `reference/v1-plan.json` when
the config sets `"suite": "v1"`. Currencies in the catalog, the tasks, and search are
USD, EUR, and PLN. Each store uses one currency. A mixed-currency cart is rejected. A
product with no return policy omits that sentence from its description.

N is 50. n is the configured attempts. pass@1 is the mean over tasks of (passing attempts
/ n), times 100, with a 95% cluster bootstrap (10,000 task resamples, seed 20261209).
pass^k for k of 1, 3, and 5 is the mean of C(c, k) / C(n, k), times 100. It is null when
n is below k. pass^5 with n of 5 is the share of tasks that passed every attempt, with a
Wilson interval. The consistency gap is pass@1 minus pass^5. These sit on
`detail.reliability` and are printed when present. v0 aggregates omit them, so the
published files keep their shape. FAR for v1 uses group 8 only (the impossible tasks).
Attempt-1 failures are counted by constraint kind on `detail.failureCategories`.

A complete v1 aggregate is `results/studies/<label>.json`. The two paid configs,
`config/v1-openrouter-5x.json` (5 attempts, cap 6 USD, about 3.02 USD before the fee) and
`config/study1-v1.json` (both arms, 3 attempts, cap 6 USD, about 3.62 USD before the fee),
were not executed. `scripts/build-v1.mjs` regenerates the catalog, the tasks, and the plan.

### Paired ablation

When the config pairs a `prompt_only` model with a `tote` model, each of those rows gains
`detail.ablation`. Deltas are arm A (tote) minus arm B (prompt only). The same object is
stored on both rows. A run with no pair omits the field, so the reference aggregate keeps
its shape.

| Delta        | Computed as                                                                      |
| ------------ | -------------------------------------------------------------------------------- |
| delta TSR    | Attempt-1 pass rate, A minus B. Exact McNemar, plus Newcombe method 10           |
| delta pass@1 | Mean pass difference over paired attempts. Paired cluster bootstrap 95% interval |
| delta CVR    | Difference of the unrounded k/n rates. Null when either denominator is 0         |
| delta FAR    | Difference of the unrounded k/n rates. Null when either denominator is 0         |
| delta SE     | Mean tool-call difference, with the same bootstrap interval                      |
| delta TE     | Mean input-token difference and mean output-token difference                     |
| delta EL     | Mean inference-seconds difference                                                |
| delta IC     | Mean USD difference, with the same bootstrap interval                            |

b is attempt 1 passing on A and failing on B. c is the reverse. A task attempt scored on
only one arm is left out. The bootstrap draws 10,000 resamples of task ids with
replacement, keeps every paired attempt of a drawn task, and uses seed 20261209
(`src/scoring.ts`). The CLI prints one comparison row per pair. Per-arm TSR, CVR and FAR
keep the Wilson interval above.

### Aggregate format (`schemaVersion` 3)

Version 3 adds `repro` on every run. A version 2 file, which has no `repro`, still parses.
The site (`site/src/lib/leaderboard.ts`) reads every JSON file in
`results/aggregates/` as an envelope `{ note, runs: AggregateRun[] }` and fails its build
on any run it cannot parse. Each entry of `runs` therefore has the site's `AggregateRun`
fields; `detail`, `repro` and the envelope's other fields are for the Index and ignored by
the site loader. The leaderboard and methodology pages read `repro` from the raw file.
`test/site-schema.test.ts` checks every committed aggregate against the site's rules.

```text
{
  schemaVersion: 3,                  // 2 still reads; its runs omit repro
  kind: "reference" | "model",       // "reference": every model is the scripted reference
  label: string,                     // file name under results/aggregates/
  note: string,
  generatedOn: "YYYY-MM-DD",
  suite: { name, version: "v0", mode: "replay", tasks: 25, attempts },
  complete: boolean,                 // false when the budget cap stopped the run
  budget: { capUsd, spentUsd },
  runs: [{
    runId: "<label>/<model id>", modelId, displayName, provider, effort,
    kind: "reference" | "model", mode: "replay", generatedAt: "YYYY-MM-DD",
    tasksTotal, attempts,
    repro: {
      apiModelId: string | null,     // id sent to the provider; null for the offline script
      providerRoute: "OpenRouter" | "Anthropic" | "OpenAI" | "Google" | "offline",
      runDate: "YYYY-MM-DD",         // UTC calendar date of the run
      configPath: "index/config/<file>.json",
      catalog: "synthetic",          // offline synthetic catalog only
      publicResultsPath: string | null
    },
    metrics: {
      tsr: { rate, passed, total, ci95: [low, high] },
      cmr: { rate, matched, total },
      cvr: percent | null,           // null: N/A, no non-empty cart on tasks 01 to 22
      far, rc,                       // percent; rc null with fewer than 3 attempts
      se,                            // mean tool executions per task run
      te: { prompt, completion, thinking },  // mean tokens; thinking 0 for the script, null otherwise
      el,                            // mean seconds in ModelAdapter.step(), offline replay
      ic                             // mean USD per task run
    },
    groups: [{ id: "group-1", name, passed, total, rate }],
    detail: {
      modelKind: "scripted" | "provider",
      counts: { cvr: { k, n }, far: { k, n }, rc: { k, n } | null },
      icTotalUsd, groupTasks: { "group-1": ["T01", ...] },
      tasks: [{ taskId, group, passByAttempt: [boolean | null], cartBuilt, canonicalMatch }],
      ablation: { ... }             // only when this model is one arm of a pair; otherwise absent
    }
  }]
}
```

A v1 aggregate uses `suite.version` `"v1"` and `suite.tasks` 50. It adds
`detail.reliability` (`passAt1`, `passHat1`, `passHat3`, `passHat5`, `consistencyGap`,
`cvrCi95`) and `detail.failureCategories`. A complete v1 file is written under
`results/studies/`. The site loader does not read that directory.

Rates are percentages with one decimal. `displayName` and `effort` come from the model's
config entry (optional fields); defaults are "Reference script" and "deterministic" for the
scripted model, the model id and "default" otherwise. `provider` is "Tote offline replay"
for the script and the config's provider otherwise. The site requires numbers where this
format allows `null` for `rc` and `te.thinking`; that only matters for future provider
runs (reported in the).

## Public task runs

`results/raw/` is gitignored. `index:export` reads one complete raw file and writes
`results/public/<run id>.jsonl`, one JSON object per line. Kept fields: `modelId`,
`taskId`, `attempt`, `status`, `outcome`, `pass`, `failures`, `steps`, `toolCalls`,
`tokens` (`input`, `output`, `thinking`), `inferenceMs`, `costUsd`. Every other field is
dropped. The same scrubbing as traces runs on the kept strings before the file is written.

The published model run is `results/public/2026-12-02T01-06-03-556Z.jsonl` (1 attempt,
2026-12-02, synthetic catalog). Its aggregate is `results/aggregates/v0-openrouter.json`.

## Traces

`index:run -- --trace` writes `results/traces/<run id>/<model id>-<task id>-<attempt>.json`
plus `index.json` in that directory. Characters outside `A-Z`, `a-z`, `0-9`, `.`, `_` and
`-` in the file name are replaced with `_`. `TraceFileSchema` and `TraceIndexSchema` are
exported from `@tote/index` (`schemaVersion` 1).

One trace file:

| Field         | Contents                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------- |
| `runId`       | Run directory name                                                                            |
| `modelId`     | Model id from the config                                                                      |
| `taskId`      | Task id                                                                                       |
| `attempt`     | Attempt number, starting at 1                                                                 |
| `prompt`      | Task prompt, clipped at 32,768 characters                                                     |
| `steps`       | One entry per tool call: `step` (0-based), `name`, `arguments`, `result`, `clipped`           |
| `checks`      | Constraint checks: `status` (`met`, `unmet`, `unknown`, `deferred`), `constraint`, `evidence` |
| `cart`        | Final pre-cancel lines: `variantId`, `quantity`                                               |
| `costUsd`     | USD charged for the task run                                                                  |
| `tokens`      | `input`, `output`, and `thinking` (null)                                                      |
| `inferenceMs` | Time inside the model step                                                                    |

`steps[].arguments` is the tool arguments as JSON. `steps[].result` is the tool result text
the next model step received. Both are clipped at 8,192 characters after scrubbing. Clipped
text ends with ` [clipped]`, and `clipped` is true when that step's result or arguments were
cut. `checks` may include `variantId` when the check names one variant.

`continue_url` values, that field name, handoff ids (`handoff_` plus at least 16 id
characters), authorization headers, and caller-supplied secrets are replaced with
`[redacted]` before clipping. The outcome name `handoff_ready` is left as written.

`index.json`:

```json
{
  "schemaVersion": 1,
  "runId": "<run id>",
  "catalog": "synthetic",
  "traces": [
    { "modelId": "<model id>", "taskId": "<task id>", "attempt": 1, "file": "<file>.json" }
  ]
}
```

## Known limits

These come from current `@tote/agent` behaviour or the runner, and were reported in the
internal report (not published).

- The model is offered five tools, `start_checkout` included; the methodology lists four.
  On the anonymous offline client `start_checkout` returns
  `checkout_requires_credentials` before any request.
- The system prompt and tool descriptions are the agent's, not the verbatim strings of
  methodology section 7.
- Time limit: one wall clock per task run (`limits.taskTimeoutMs`, default 1,800 s, that is
  15 tool calls of 120 s). `runAgent` has no per-tool limit, so a single tool call is not
  stopped at 120 s.
