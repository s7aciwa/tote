/**
 * @tote/index: Agent Shopping Index v0. Task suite, synthetic catalog, offline replay
 * harness, reference script, runner with a hard budget cap, and scoring
 * (docs/index/methodology.md).
 */
export {
  BudgetStop,
  Ledger,
  attemptWorstUsd,
  costUsd,
  inputTokenBound,
  meterAdapter,
  type StepMeter,
} from "./budget.js";
export { createCatalog, fieldValue, type Catalog, type CatalogProduct } from "./catalog.js";
export { main, type CliEnv, type CliIo } from "./cli.js";
export {
  attemptsPerStep,
  checkBudgetPolicy,
  loadRunConfig,
  parseRunConfig,
  type ModelConfig,
  type ModelPrice,
  type RunConfig,
} from "./config.js";
export {
  INDEX_ROOT,
  loadCatalogFile,
  loadPlan,
  loadTasks,
  type PlanEntry,
  type Predicate,
  type Task,
  type VariantRecord,
} from "./data.js";
export { IndexError, type IndexErrorCode } from "./errors.js";
export { assertSafe, summaryTable, writeAggregate, writeRawResults } from "./output.js";
export {
  evaluatePredicate,
  passingCarts,
  type PredicateResult,
  type ScoredLine,
} from "./predicate.js";
export { createReferenceAdapter, REFERENCE_ADAPTER_ID } from "./reference.js";
export {
  createReplayBackend,
  OFFLINE_AGENT_PROFILE_URL,
  type ReplayBackend,
  type ReplaySearch,
} from "./replay.js";
export { createCatalogSearch, parseSearchRequest, tokenize, type SearchRequest } from "./search.js";
export {
  defaultAdapterFactory,
  runSuite,
  type AdapterFactory,
  type ProviderDeps,
  type RunRecord,
  type SuiteResult,
} from "./runner.js";
export {
  buildAggregate,
  modelLabels,
  wilson95,
  type Aggregate,
  type AggregateRun,
} from "./scoring.js";
