/**
 * One owner message: the same agent run as `tote ask`, with override policy deny.
 * The continue_url stays in the vault. formatTurn never receives it.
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
  type HandoffRef,
  type RunAgent,
  type ShoppingTask,
  type StartCheckoutOutput,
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
  type UcpClient,
  type VariantId,
} from "@tote/core";
import type { BotConfig, Env } from "./config.js";
import {
  displayText,
  formatTurn,
  type HandoffKind,
  type OfferInfo,
  type ToolFailure,
  type UcpFailureCode,
} from "./format.js";
import { errorDetail, logLogger, type Writer } from "./io.js";
import { selectModel, type ModelRegistry } from "./models.js";

/** One handoff the chat may reveal later. The ref is opaque. The URL is not here. */
export interface TurnHandoff {
  readonly ref: HandoffRef;
  readonly shop: string;
  readonly kind: HandoffKind;
}

/** What one owner message produces. reveal returns the URL once the owner asks for it. */
export interface TurnResult {
  readonly text: string;
  readonly handoffs: readonly TurnHandoff[];
}

/** What a turn needs besides the already-parsed configuration. */
export interface TurnDeps {
  /** The same environment readBotConfig parsed. selectModel reads provider keys from it. */
  readonly env: Env;
  readonly log: Writer;
  readonly createClient: (config: NetworkClientConfig) => UcpClient;
  readonly models: ModelRegistry;
  /** Test seam. Production uses runAgent. */
  readonly agent?: RunAgent;
}

/** Process-wide vault and the function that runs one message against it. */
export interface OwnerRuntime {
  /**
   * Runs one message. prompt is the owner's text, passed through as the task. Quantity
   * is read from those words inside the agent. The model is not given earlier turns or
   * any continue_url.
   */
  run(prompt: string, signal?: AbortSignal): Promise<TurnResult>;
  /**
   * The continue_url for a handoff from run(), or undefined when the ref is unknown.
   * Does not forget the vault entry. The chat layer shows it once.
   */
  reveal(ref: HandoffRef): string | undefined;
}

/** What the observed tools collect. */
interface Observed {
  readonly offers: Map<VariantId, OfferInfo>;
  readonly handoffs: Map<string, TurnHandoff>;
  readonly failures: ToolFailure[];
}

const FAILURE_CODES: Partial<Readonly<Record<ToolErrorCode, UcpFailureCode>>> = {
  rate_limited: "rate_limited",
  upstream: "upstream",
  agent_profile_required: "agent_profile_required",
  buyer_ip_required: "buyer_ip_required",
  cart_mismatch: "cart_mismatch",
};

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

function recordCandidate(observed: Observed, candidate: CandidateView): void {
  const title = displayText(candidate.title);
  for (const variant of candidate.variants) {
    observed.offers.set(variant.variantId, { title, price: variant.price });
  }
}

/** Handoff kind of a start_checkout result, when it has a handoff. */
function checkoutHandoff(
  output: StartCheckoutOutput,
): { readonly ref: HandoffRef; readonly kind: HandoffKind } | undefined {
  if (output.outcome === "escalation") return { ref: output.handoff, kind: "escalation" };
  if (output.outcome === "ready" || output.outcome === "incomplete") {
    if (output.handoff === undefined) return undefined;
    return { ref: output.handoff, kind: output.outcome };
  }
  return undefined;
}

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
        ref: output.handoff,
        shop: output.shop,
        kind: "cart",
      });
    }),
    start_checkout: observe(tools.start_checkout, observed, (input, output) => {
      const handoff = checkoutHandoff(output);
      if (handoff === undefined) return;
      // Replaces the cart handoff for this cartRef: the buyer continues from checkout.
      observed.handoffs.set(input.cartRef, {
        ref: handoff.ref,
        shop: output.shop,
        kind: handoff.kind,
      });
    }),
  };
}

/**
 * Forgets a handoff the agent withdrew (the store cannot deliver that cart), so the chat
 * never offers a button for it.
 */
function withdraw(observed: Observed, event: AgentEvent, log: Writer): void {
  if (event.type === "tool_call") {
    log.write(`tote-bot: ${event.name} ${event.ok ? "ok" : "failed"}\n`);
    return;
  }
  if (event.type === "override_attempted") {
    log.write("tote-bot: the agent asked to accept a constraint gap; denied.\n");
    return;
  }
  if (event.type === "handoff_withdrawn") {
    for (const [key, info] of observed.handoffs) {
      if (info.ref === event.handoff) observed.handoffs.delete(key);
    }
    log.write("tote-bot: the store cannot deliver one cart to your address; Tote cancelled it.\n");
  }
}

function failureText(error: unknown): string {
  if (error instanceof AgentError) return `${error.message} Hint: ${error.hint}`;
  if (error instanceof UcpError) return errorDetail(error);
  const name = error instanceof Error ? error.name : "unknown";
  return `unexpected error (${name}). Please report it.`;
}

/**
 * Builds the runtime for one process. One vault holds every continue_url until the
 * process exits or the vault's own cap drops the oldest. Nothing here writes a URL.
 */
export function createOwnerRuntime(config: BotConfig, deps: TurnDeps): OwnerRuntime {
  const vault: HandoffVault = createHandoffVault();
  const agent = deps.agent ?? runAgent;

  return {
    reveal(ref) {
      return vault.resolve(ref)?.reveal();
    },
    async run(prompt, signal) {
      const model = selectModel(config.modelId, config.modelSource, deps.models, deps.env);
      if (!model.ok) {
        const text = `${model.error.message} Hint: ${model.error.hint}`;
        deps.log.write(`tote-bot: ${text}\n`);
        return { text, handoffs: [] };
      }

      const observed: Observed = { offers: new Map(), handoffs: new Map(), failures: [] };
      const shipTo = config.shipTo;
      const task: ShoppingTask = {
        prompt,
        ...(shipTo !== undefined ? { constraints: [{ kind: "ship_to", country: shipTo }] } : {}),
      };

      let result: AgentRunResult;
      try {
        const client = deps.createClient({
          auth: config.auth,
          endpointPolicy: { mode: "discovered" },
          agentProfileUrl: config.agentProfileUrl,
          logger: logLogger(deps.log),
        });
        result = await agent({
          task,
          model: model.value,
          shopScope: { configuredShops: [], defaultSearchTarget: { kind: "global" } },
          tools: observedTools(createToteTools({ ucp: client, vault }), observed),
          limits: { ...DEFAULT_RUN_LIMITS },
          overridePolicy: { mode: "deny" },
          ...(config.buyer !== undefined ? { buyer: config.buyer } : {}),
          ...(signal !== undefined ? { signal } : {}),
          onEvent: (event) => {
            withdraw(observed, event, deps.log);
          },
        });
      } catch (error) {
        const text = failureText(error);
        deps.log.write(`tote-bot: ${text}\n`);
        return { text, handoffs: [] };
      }

      const handoffs = [...observed.handoffs.values()].filter((info) =>
        result.handoffs.includes(info.ref),
      );
      const text = formatTurn({
        result,
        constraints: extractConstraints(task).constraints,
        offers: observed.offers,
        handoffs: handoffs.map((info) => ({ shop: info.shop, kind: info.kind })),
        failures: observed.failures,
      });
      deps.log.write(
        `tote-bot: ${String(result.steps)} model steps, ${String(result.usage.inputTokens)} input and ${String(result.usage.outputTokens)} output tokens, model ${model.value.id}.\n`,
      );
      return { text, handoffs };
    },
  };
}
