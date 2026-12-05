/**
 * `tote ask`: one agent run from a natural-language request to a handoff (ADR-001
 * decisions 5 to 8). The CLI wraps the Tote tools only to observe their results for display
 * (titles, prices, which handoff belongs to which cart); it never changes a result.
 */
import {
  AgentError,
  createToteTools,
  DEFAULT_RUN_LIMITS,
  extractConstraints,
  runAgent,
  type AgentEvent,
  type AgentRunResult,
  type CandidateView,
  type OverridePolicy,
  type ShoppingTask,
  type ToolError,
  type ToolErrorCode,
  type ToteTool,
  type ToteToolName,
  type ToteToolset,
} from "@tote/agent";
import {
  createHandoffVault,
  UcpError,
  type HandoffVault,
  type NetworkClientConfig,
  type CallOptions,
  type CatalogSearchQuery,
  type GetProductRequest,
  type Product,
  type ProductId,
  type UcpClient,
  type VariantId,
} from "@tote/core";
import {
  formatAskJson,
  formatAskText,
  overrideQuestion,
  type AskReport,
  type HandoffInfo,
  type HandoffKind,
  type OfferInfo,
  type ToolFailure,
  type UcpFailureCode,
} from "./ask-output.js";
import { offerCards, type OfferCardInfo } from "./cards.js";
import { readAskConfig, type Env } from "./config.js";
import type { CliOptions, ExitCode } from "./index.js";
import { selectModel, type ModelRegistry } from "./models.js";
import { displayText } from "./output.js";
import { CONFIG_CODES, describeError, errorDetail, stderrLogger, type Writer } from "./io.js";

/**
 * Asks the human one question on the terminal and resolves their answer. Present only when
 * there is an interactive terminal to ask on.
 */
export type Prompt = (question: string) => Promise<string>;

/** What `tote ask` needs from its process. */
export interface AskDependencies {
  readonly env: Env;
  readonly stdout: Writer;
  readonly stderr: Writer;
  readonly createClient: (config: NetworkClientConfig) => UcpClient;
  readonly models: ModelRegistry;
  /** Whether stdout is a terminal. Only then is a continue_url printed without --show-handoff. */
  readonly stdoutIsTty: boolean;
  /** Absent off a terminal: constraint gaps are then denied (OverridePolicy "deny"). */
  readonly prompt?: Prompt;
}

/** What the observed tools collect for display. */
interface Observed {
  readonly offers: Map<VariantId, OfferInfo>;
  /** Card fields per offer, from every catalog response the client returned (T-19). */
  readonly cards: Map<VariantId, OfferCardInfo>;
  /**
   * Newest handoff per cart, keyed by cartRef, in the order carts were built. A checkout's
   * handoff replaces the cart's own, since the buyer continues from the checkout.
   */
  readonly handoffs: Map<string, HandoffInfo>;
  /** Tool calls that failed because of Shopify, the network or configuration. */
  readonly failures: ToolFailure[];
  /**
   * Core errors the UCP client threw, newest last. Tools turn them into ToolErrors without
   * the retry wait, so the CLI keeps them to name the cause and the wait on stderr.
   */
  readonly ucpErrors: UcpError[];
}

/** Tool error codes the CLI records as failures; the rest are the model's own choices. */
const FAILURE_CODES: Partial<Readonly<Record<ToolErrorCode, UcpFailureCode>>> = {
  rate_limited: "rate_limited",
  upstream: "upstream",
  agent_profile_required: "agent_profile_required",
  buyer_ip_required: "buyer_ip_required",
  cart_mismatch: "cart_mismatch",
};

/** Failure codes that mean configuration is missing or wrong: exit 2. */
const CONFIG_FAILURES: ReadonlySet<UcpFailureCode> = new Set<UcpFailureCode>([
  "agent_profile_required",
  "buyer_ip_required",
]);

/**
 * The same tool with a callback on every successful result, and failures caused by Shopify,
 * the network or configuration recorded in observed.failures. The result is returned unchanged.
 */
function observe<I, O>(
  tool: ToteTool<I, O>,
  observed: Observed,
  seen: (input: I, output: O) => void = () => undefined,
): ToteTool<I, O> {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    async execute(input, context) {
      const result = await tool.execute(input, context);
      try {
        if (result.ok) seen(input, result.data);
        else recordFailure(observed, tool.name, result.error);
      } catch {
        // Display bookkeeping must never change the run.
      }
      return result;
    },
  };
}

function recordFailure(observed: Observed, tool: ToteToolName, error: ToolError): void {
  const code = FAILURE_CODES[error.code];
  if (code !== undefined) observed.failures.push({ tool, code });
}

/**
 * The same client, recording every UcpError it throws before rethrowing it unchanged. Only
 * the error object is kept, which holds fixed Tote text and no merchant text or secrets.
 */
function recordingClient(ucp: UcpClient, observed: Observed): UcpClient {
  const guard =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await call(...args);
      } catch (error) {
        if (error instanceof UcpError) observed.ucpErrors.push(error);
        throw error;
      }
    };
  const remember = (products: readonly Product[]): void => {
    try {
      for (const product of products) {
        for (const [id, card] of offerCards(product)) observed.cards.set(id, card);
      }
    } catch {
      // Display bookkeeping must never change the run.
    }
  };
  return {
    tier: ucp.tier,
    searchCatalog: guard(async (query: CatalogSearchQuery, options?: CallOptions) => {
      const page = await ucp.searchCatalog(query, options);
      remember(page.products);
      return page;
    }),
    lookupCatalog: guard(async (ids: readonly (ProductId | VariantId)[], options?: CallOptions) => {
      const products = await ucp.lookupCatalog(ids, options);
      remember(products);
      return products;
    }),
    getProduct: guard(async (request: GetProductRequest, options?: CallOptions) => {
      const product = await ucp.getProduct(request, options);
      remember([product]);
      return product;
    }),
    createCart: guard(ucp.createCart.bind(ucp)),
    getCart: guard(ucp.getCart.bind(ucp)),
    updateCart: guard(ucp.updateCart.bind(ucp)),
    cancelCart: guard(ucp.cancelCart.bind(ucp)),
    createCheckout: guard(ucp.createCheckout.bind(ucp)),
    getCheckout: guard(ucp.getCheckout.bind(ucp)),
    updateCheckout: guard(ucp.updateCheckout.bind(ucp)),
    cancelCheckout: guard(ucp.cancelCheckout.bind(ucp)),
  };
}

/**
 * Core codes that the agent's toolErrorFromThrown maps to something other than "upstream".
 * Every other core code becomes "upstream".
 */
const NOT_UPSTREAM: ReadonlySet<string> = new Set([
  "rate_limited",
  "agent_profile_required",
  "buyer_ip_required",
  "invalid_input",
  "endpoint_not_allowed",
]);

/** Whether core's error becomes the given tool failure code. */
function causes(error: UcpError, code: UcpFailureCode): boolean {
  return code === "upstream" ? !NOT_UPSTREAM.has(error.code) : error.code === code;
}

/** Fallback hints when no core error is on record for a failure (fixed Tote text). */
const FAILURE_HINT: Readonly<Record<UcpFailureCode, string>> = {
  rate_limited: "Wait a minute, then run again.",
  upstream: "Try again later.",
  agent_profile_required: "Set TOTE_AGENT_PROFILE_URL to the https URL of the Tote agent profile.",
  buyer_ip_required:
    "Set TOTE_BUYER_IP in .env or pass --buyer-ip with your own public IP address.",
  cart_mismatch: "Run again later. If it repeats, the store may be adjusting quantities.",
};

const FAILURE_TEXT: Readonly<Record<UcpFailureCode, string>> = {
  rate_limited: "The store or catalog is rate limiting requests.",
  upstream: "The catalog or store call failed.",
  agent_profile_required: "No agent profile URL is configured, so catalog and cart calls fail.",
  buyer_ip_required: "This call needs the buyer's public IP address, which this run does not have.",
  cart_mismatch:
    "The store returned a cart with different items or quantities than requested; Tote cancelled it.",
};

/** One stderr line naming the failed tool, the cause and, for a rate limit, the wait. */
function failureLine(failure: ToolFailure, ucpErrors: readonly UcpError[]): string {
  const cause = [...ucpErrors].reverse().find((error) => causes(error, failure.code));
  const detail =
    cause !== undefined
      ? errorDetail(cause)
      : `${FAILURE_TEXT[failure.code]} Hint: ${FAILURE_HINT[failure.code]}`;
  return `tote: ${failure.tool} failed. ${detail}\n`;
}

function recordCandidate(observed: Observed, candidate: CandidateView): void {
  const title = displayText(candidate.title);
  for (const variant of candidate.variants) {
    observed.offers.set(variant.variantId, { title, price: variant.price });
  }
}

/** The offers seen by the tools, each with its card fields when a catalog response gave them. */
function withCards(observed: Observed): Map<VariantId, OfferInfo> {
  const offers = new Map<VariantId, OfferInfo>();
  for (const [id, offer] of observed.offers) {
    const card = observed.cards.get(id);
    offers.set(id, card === undefined ? offer : { ...offer, card });
  }
  return offers;
}

/** The toolset with observers on search, get_product, build_cart and start_checkout. */
function observedTools(tools: ToteToolset, observed: Observed): ToteToolset {
  return {
    search: observe(tools.search, observed, (_, output) => {
      for (const candidate of output.candidates) recordCandidate(observed, candidate);
    }),
    get_product: observe(tools.get_product, observed, (_, output) => {
      recordCandidate(observed, output);
    }),
    compare: observe(tools.compare, observed),
    build_cart: observe(tools.build_cart, observed, (_, output) => {
      if (output.handoff === undefined) return;
      observed.handoffs.set(output.cartRef, {
        handoff: output.handoff,
        shop: output.shop,
        kind: "cart",
      });
    }),
    start_checkout: observe(tools.start_checkout, observed, (input, output) => {
      if (!("handoff" in output) || output.handoff === undefined) return;
      const kind: HandoffKind = output.outcome;
      // The tool accepted input.cartRef, so it is a ref this session issued. The cart's own
      // handoff stays reachable next to the checkout's (T-25: "Go to cart" in tote web).
      const previous = observed.handoffs.get(input.cartRef);
      const cartHandoff = previous?.kind === "cart" ? previous.handoff : previous?.cartHandoff;
      observed.handoffs.set(input.cartRef, {
        handoff: output.handoff,
        shop: output.shop,
        kind,
        ...(cartHandoff !== undefined ? { cartHandoff } : {}),
      });
    }),
  };
}

/**
 * Forgets a handoff the agent withdrew (the store cannot deliver that cart, T-05c), so the
 * CLI never prints it.
 */
function withdraw(observed: Observed, event: AgentEvent): void {
  if (event.type !== "handoff_withdrawn") return;
  for (const [cartRef, info] of observed.handoffs) {
    if (info.handoff === event.handoff || info.cartHandoff === event.handoff) {
      observed.handoffs.delete(cartRef);
    }
  }
}

/** Progress on stderr. Events never hold a continue_url or product text. */
function progress(stderr: Writer): (event: AgentEvent) => void {
  return (event) => {
    switch (event.type) {
      case "tool_call":
        stderr.write(`tote: ${event.name} ${event.ok ? "ok" : "failed"}\n`);
        return;
      case "override_attempted":
        stderr.write("tote: the agent asked to accept a constraint gap; denied.\n");
        return;
      case "constraint_override":
        stderr.write("tote: constraint gap accepted by the buyer.\n");
        return;
      case "handoff_withdrawn":
        stderr.write(
          "tote: the store cannot deliver one cart to your address; Tote cancelled it.\n",
        );
        return;
      default:
        return;
    }
  };
}

/** Builds the override policy: ask the human on a terminal, deny otherwise. */
function overridePolicy(
  prompt: Prompt | undefined,
  offers: ReadonlyMap<VariantId, OfferInfo>,
): OverridePolicy {
  if (prompt === undefined) return { mode: "deny" };
  return {
    mode: "ask_buyer",
    confirm: async (request) => {
      const answer = await prompt(overrideQuestion(request, offers));
      return /^(y|yes)$/i.test(answer.trim());
    },
  };
}

/**
 * Exit code and stderr lines for a finished run (ADR-001 appendix, ExitCode). Tools return
 * Shopify and network failures as data, so they are read from what the observers recorded:
 * a configuration failure gives 2; a Shopify or network failure with no handoff gives 3.
 */
function finish(result: AgentRunResult, observed: Observed, stderr: Writer): ExitCode {
  const config = observed.failures.find((failure) => CONFIG_FAILURES.has(failure.code));
  if (config !== undefined) {
    stderr.write(failureLine(config, observed.ucpErrors));
    return 2;
  }
  const upstream = observed.failures[observed.failures.length - 1];
  if (result.outcome === "error") {
    stderr.write(
      "tote: the run stopped because a model call failed. Hint: check the model provider, its API key and its status, then try again.\n",
    );
    return 3;
  }
  if (result.outcome === "limit_reached") {
    stderr.write(
      "tote: the run stopped at a limit (steps, tool calls or time). Hint: raise --max-steps, --max-tool-calls or --timeout.\n",
    );
    if (upstream !== undefined) stderr.write(failureLine(upstream, observed.ucpErrors));
    return 3;
  }
  if (result.handoffs.length > 0) return 0;
  if (upstream !== undefined) {
    stderr.write(failureLine(upstream, observed.ucpErrors));
    return 3;
  }
  // An offer meeting every constraint, ships-to pending at the merchant included (T-05e),
  // that the store did not report out of stock (T-09e).
  if (
    result.constraintResults.some(
      (r) =>
        r.outOfStock !== true &&
        (r.verdict === "satisfies" || r.verdict === "satisfies_pending_shipping"),
    )
  ) {
    return 0;
  }
  stderr.write("tote: no offer met every constraint.\n");
  return 1;
}

/** One agent run as `tote ask` and `tote web` start it: the request and the flags that change it. */
export type AskRequest = Pick<CliOptions, "prompt" | "model" | "buyerIp" | "shipsTo" | "limits">;

/** What executeAsk needs from its surface. */
export interface ExecuteDependencies {
  readonly env: Env;
  /** Progress, errors and the closing usage line. Never receives a continue_url. */
  readonly stderr: Writer;
  readonly createClient: (config: NetworkClientConfig) => UcpClient;
  readonly models: ModelRegistry;
  /** Absent: constraint gaps are denied (OverridePolicy "deny"). */
  readonly prompt?: Prompt;
  /** Stops the run, for example when the web page that started it goes away. */
  readonly signal?: AbortSignal;
  /** Fixed Tote text shown when a constraint gap was denied. Default: the terminal note. */
  readonly overrideDeniedNote?: string;
}

/** A finished run: the exit code and, when the run got that far, its report and vault. */
export interface AskOutcome {
  readonly code: ExitCode;
  /** Absent when configuration, the model or the client failed before the run. */
  readonly run?: {
    readonly report: AskReport;
    /** Resolves the report's HandoffRefs. Only the surface that shows the buyer may use it. */
    readonly vault: HandoffVault;
  };
}

/**
 * Runs the agent once, as `tote ask` does, and writes progress and the closing lines to
 * deps.stderr. Writes nothing to stdout: the surface shows the report. Exit codes as runAsk.
 */
export async function executeAsk(
  request: AskRequest,
  deps: ExecuteDependencies,
): Promise<AskOutcome> {
  const { stderr } = deps;
  const config = readAskConfig(deps.env, {
    ...(request.model !== undefined ? { model: request.model } : {}),
    ...(request.buyerIp !== undefined ? { buyerIp: request.buyerIp } : {}),
    ...(request.shipsTo !== undefined ? { shipsTo: request.shipsTo } : {}),
  });
  if (!config.ok) {
    stderr.write(`tote: ${config.error.message} Hint: ${config.error.hint}\n`);
    return { code: 2 };
  }
  const model = selectModel(config.value.modelId, config.value.modelSource, deps.models, deps.env);
  if (!model.ok) {
    stderr.write(`tote: ${model.error.message} Hint: ${model.error.hint}\n`);
    return { code: 2 };
  }

  const observed: Observed = {
    offers: new Map(),
    cards: new Map(),
    handoffs: new Map(),
    failures: [],
    ucpErrors: [],
  };
  const vault: HandoffVault = createHandoffVault();
  // --ships-to or TOTE_SHIPS_TO: a task constraint, which the tools also send as search and
  // cart context. The country is never read from the request text (lead decision T-09d C).
  const shipTo = config.value.shipTo;
  const task: ShoppingTask = {
    prompt: request.prompt,
    ...(shipTo !== undefined ? { constraints: [{ kind: "ship_to", country: shipTo }] } : {}),
  };
  let result: AgentRunResult;
  try {
    const client = deps.createClient({
      auth: config.value.auth,
      endpointPolicy: { mode: "discovered" },
      agentProfileUrl: config.value.agentProfileUrl,
      logger: stderrLogger(stderr),
    });
    const ucp = recordingClient(client, observed);
    result = await runAgent({
      task,
      model: model.value,
      shopScope: { configuredShops: [], defaultSearchTarget: { kind: "global" } },
      tools: observedTools(createToteTools({ ucp, vault }), observed),
      limits: { ...DEFAULT_RUN_LIMITS, ...request.limits },
      overridePolicy: overridePolicy(deps.prompt, observed.offers),
      ...(config.value.buyer !== undefined ? { buyer: config.value.buyer } : {}),
      ...(deps.signal !== undefined ? { signal: deps.signal } : {}),
      onEvent: (event) => {
        withdraw(observed, event);
        progress(stderr)(event);
      },
    });
  } catch (error) {
    if (error instanceof AgentError) {
      stderr.write(`tote: ${error.message} Hint: ${error.hint}\n`);
      return { code: 2 };
    }
    if (error instanceof UcpError) {
      stderr.write(`${describeError(error)}\n`);
      return { code: CONFIG_CODES.has(error.code) ? 2 : 3 };
    }
    // Anything else is a bug. Its message could hold anything, so only the name is shown.
    const name = error instanceof Error ? error.name : "unknown";
    stderr.write(`tote: unexpected error (${name}). Please report it.\n`);
    return { code: 3 };
  }

  const report: AskReport = {
    modelId: model.value.id,
    constraints: extractConstraints(task).constraints,
    result,
    offers: withCards(observed),
    // Only handoffs the run still holds: a withdrawn one is never shown, even if an
    // observer missed the event.
    handoffs: [...observed.handoffs.values()].filter((info) =>
      result.handoffs.includes(info.handoff),
    ),
    overridesDenied: deps.prompt === undefined,
    ...(deps.overrideDeniedNote !== undefined
      ? { overrideDeniedNote: deps.overrideDeniedNote }
      : {}),
    failures: observed.failures,
  };
  stderr.write(
    `tote: ${String(result.steps)} model steps, ${String(result.usage.inputTokens)} input and ${String(result.usage.outputTokens)} output tokens, model ${model.value.id}.\n`,
  );
  return { code: finish(result, observed, stderr), run: { report, vault } };
}

/**
 * Runs `tote ask`. Exit codes: 0 a handoff or an offer meeting every constraint, 1 the run
 * finished but no offer met every constraint, 2 bad configuration, 3 UCP, model or run
 * error, or a run limit.
 */
export async function runAsk(options: CliOptions, deps: AskDependencies): Promise<ExitCode> {
  const { stdout, stderr } = deps;
  if (options.json && options.showHandoff) {
    stderr.write(
      "tote: --show-handoff has no effect with --json; JSON never contains the merchant link.\n",
    );
  }
  const outcome = await executeAsk(options, {
    env: deps.env,
    stderr,
    createClient: deps.createClient,
    models: deps.models,
    ...(deps.prompt !== undefined ? { prompt: deps.prompt } : {}),
  });
  if (outcome.run === undefined) return outcome.code;
  const { report, vault } = outcome.run;
  if (options.json) {
    stdout.write(formatAskJson(report));
  } else {
    const showLinks = deps.stdoutIsTty || options.showHandoff;
    // The only place `tote ask` reveals a continue_url: printed to the buyer, never logged.
    stdout.write(
      formatAskText(report, (ref) => (showLinks ? vault.resolve(ref)?.reveal() : undefined)),
    );
  }
  return outcome.code;
}
