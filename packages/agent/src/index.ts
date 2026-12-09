/**
 * @tote/agent: the model-agnostic agent loop, Tote tools and constraint checking.
 * Public types (ADR-001 appendix) and the runtime entry points.
 */
import type {
  BuyerContext,
  Cart,
  CartRef,
  CatalogTarget,
  CountryCode,
  HandoffRef,
  HandoffVault,
  MerchantMessage,
  Money,
  ProductId,
  ShopDomain,
  UcpClient,
  UntrustedText,
  VariantId,
} from "@tote/core";

import type { TopShops } from "./shops.js";

/** Minted by core (ADR-001 decision 2); re-exported so surfaces can import them from agent. */
export type { CartRef, HandoffRef, HandoffVault } from "@tote/core";

/** Size systems Tote reads from a request. Tote never converts between them. */
export type SizeSystem = "EU" | "UK" | "US";

/** A buyer requirement. Checked by deterministic code, never by the model alone. */
export type Constraint =
  | { readonly kind: "max_price"; readonly max: Money }
  /**
   * An option value, for example Size 43. system is set when the buyer named a size
   * system ("EU 43", "UK 9", "US 10"); a size is then matched only against an option value
   * that names the same system. value uses "." for halves: "42.5".
   */
  | {
      readonly kind: "variant_option";
      readonly name: string;
      readonly value: string;
      readonly system?: SizeSystem;
    }
  | { readonly kind: "ship_to"; readonly country: CountryCode }
  /** ISO 8601 date (YYYY-MM-DD) by which the item must arrive. */
  | { readonly kind: "deliver_by"; readonly date: string }
  | { readonly kind: "free_returns" }
  | { readonly kind: "brand_include"; readonly brands: readonly string[] }
  | { readonly kind: "brand_exclude"; readonly brands: readonly string[] }
  /**
   * The buyer's words contain a price ceiling Tote could not read with certainty. Always
   * checked as "unknown", so no candidate counts as within budget (fail closed).
   * phrase: the buyer's own words around the amount, at most 80 characters, for display.
   */
  | { readonly kind: "max_price_unparsed"; readonly phrase: string };

/**
 * "unknown" means the data needed to decide is missing. It never counts as met.
 * "deferred" is for ship_to only: catalog data has no shipping field, so delivery is
 * checked by the merchant after the buyer enters an address at checkout. It never becomes
 * "met" from catalog, product or merchant text.
 */
export type ConstraintStatus = "met" | "unmet" | "unknown" | "deferred";

/** Result of checking one constraint against one product variant. */
export interface ConstraintCheck {
  readonly constraint: Constraint;
  readonly status: ConstraintStatus;
  /** Tote-written explanation that names the fields it used. Never copied product text. */
  readonly evidence: string;
}

/**
 * Verdict of one candidate: "violates" if any check is unmet, else "incomplete" if any is
 * unknown, else "satisfies_pending_shipping" if any is deferred (every other constraint is
 * met and the merchant confirms delivery after the buyer enters an address), else
 * "satisfies". build_cart and start_checkout accept "satisfies" and
 * "satisfies_pending_shipping" without an override.
 */
export type Verdict = "satisfies" | "satisfies_pending_shipping" | "violates" | "incomplete";

/** Result of checking all constraints for one candidate. */
export interface ConstraintResult {
  readonly productId: ProductId;
  readonly variantId?: VariantId;
  readonly shop: ShopDomain;
  readonly checks: readonly ConstraintCheck[];
  readonly verdict: Verdict;
  /**
   * Constraints that do not apply to this product and are not in checks. Only a
   * Size constraint in a request for several items, for a product with no size option
   * (a kettle next to "a size 02 dripper"). Absent when every constraint applies.
   */
  readonly notApplicable?: readonly Constraint[];
  /**
   * True when the store reported this variant out of stock in this run.
   * build_cart refuses it whatever the verdict.
   */
  readonly outOfStock?: true;
}

/** Where an extracted constraint came from. Higher sources win per constraint key. */
export type ConstraintSource = "task" | "prompt" | "preferences";

/**
 * Something extraction could not read with certainty. Price notes come with a
 * max_price_unparsed constraint, so the budget is never treated as met.
 */
export type ExtractionNote =
  /** No upper-case ISO 4217 code, a lower-case code, a symbol such as "$", or two codes. */
  | "price_currency_unclear"
  /** Digit grouping ("1,299", "1 299") or more fraction digits than the currency has. */
  | "price_number_unclear"
  /** An amount with a currency but no ceiling word ("for 1299 USD", "100-200 USD"). */
  | "price_phrase_unclear"
  /** More than one amount in price phrases ("up to 3 TVs under 500 USD"). */
  | "price_ambiguous"
  /**
   * A budget is mentioned but no amount could be read at all: a currency word, a symbol,
   * a budget or ceiling word, or an amount in words ("200 dollars max", "within 300 euros").
   */
  | "price_unclear"
  /** "size" followed by something that is not a size, or several different sizes. */
  | "size_unclear"
  /** Preferences.sizes is keyed by category and the task names none, so no size is applied. */
  | "size_preferences_not_applied"
  /**
   * A quantity phrase ("quantity 3", "2 pairs") that could not be read with certainty:
   * several different quantities, a value outside 1 to 10, or a word that is not a number.
   * The cart quantity stays 1.
   */
  | "quantity_unclear";

/**
 * Result of deterministic constraint extraction from a ShoppingTask. Precedence per
 * constraint key: task.constraints, then the prompt, then preferences (ADR-001 decision 6).
 */
export interface ConstraintExtraction {
  readonly constraints: readonly Constraint[];
  /** Same order as constraints. */
  readonly sources: readonly ConstraintSource[];
  readonly notes: readonly ExtractionNote[];
  /**
   * Units per cart line, 1 to 10. Read only from the buyer's prompt, fail closed: 1 unless
   * exactly one quantity is read with certainty. The model
   * never sets it.
   */
  readonly quantity: number;
  /**
   * Most distinct cart lines the run may build, 1 to 10, across all its carts.
   * Read only from the buyer's prompt: more than 1 only for "quantity N each" with that
   * many items named before it ("shoes and socks, quantity 1 each" is 2). Fail closed: 1
   * when there is no "each", when the quantity is unclear, or when more than 10 items are
   * named (then also the note quantity_unclear). The model never sets it.
   */
  readonly lines: number;
  /**
   * The request names several items and a different clear size for each ("shoes in size
   * 43 EU and socks in size M, quantity 1 each"): more than one size, and no more sizes
   * than lines. No size is checked (the note size_unclear stays), but the request is not
   * ambiguous, so the model is not told to stop and ask the buyer to restate it.
   */
  readonly sizesPerItem?: true;
}

/** Buyer preferences stored locally by the surface (CLI, bot). Never sent to telemetry. */
export interface Preferences {
  /** Size per category, for example { shoes: "44" }. */
  readonly sizes?: Readonly<Record<string, string>>;
  readonly budget?: Money;
  readonly shipToCountry?: CountryCode;
  readonly brandsInclude?: readonly string[];
  readonly brandsExclude?: readonly string[];
}

/** One shopping request. */
export interface ShoppingTask {
  /** The buyer's words. Trusted as intent, unlike product data. */
  readonly prompt: string;
  /** Structured constraints if the caller already has them (Index tasks do). */
  readonly constraints?: readonly Constraint[];
  readonly preferences?: Preferences;
}

/** Names of the tools Tote exposes to its own loop and over MCP. */
export type ToteToolName = "search" | "get_product" | "compare" | "build_cart" | "start_checkout";

/** Error codes a tool can return. */
export type ToolErrorCode =
  | "invalid_input"
  | "unknown_id"
  | "unknown_shop"
  /** A cart reference this session did not issue: invented, typed in text, or a raw cart id. */
  | "unknown_cart"
  | "shop_mismatch"
  | "model_not_allowed"
  | "constraint_gap"
  | "override_denied"
  | "override_declined"
  | "buyer_ip_required"
  | "agent_profile_required"
  | "rate_limited"
  | "upstream"
  /**
   * The store returned a cart whose lines are not exactly the requested variants and
   * quantities. Tote cancelled it and made no handoff.
   */
  | "cart_mismatch"
  /**
   * The cart would bring the distinct lines in this session's carts above the number of
   * items the buyer asked for (SessionState.lines, 1 unless the request says "quantity N
   * each" after several items), counting every earlier cart, or it repeats a variant an
   * earlier cart already holds.
   */
  | "quantity_exceeded"
  /**
   * The store started a checkout whose lines are not exactly the cart's variants and
   * quantities, or core parsed no lines from it. Tote cancelled it and made no handoff.
   */
  | "checkout_mismatch"
  /** start_checkout on an Anonymous client: checkout needs Shopify API credentials. */
  | "checkout_requires_credentials"
  /**
   * The store reported it cannot deliver the items to the buyer's address (merchant
   * message code address_undeliverable), or a variant already got that report in this
   * run. Tote cancelled the checkout and the cart and made no handoff.
   */
  | "undeliverable"
  /** Three offers in this run could not be delivered; Tote builds no more carts. */
  | "undeliverable_limit"
  /**
   * The store left a requested variant out of the cart and reported the message code
   * merchandise_out_of_stock, or the variant already got that report in this run. Tote
   * cancelled the cart and made no handoff.
   */
  | "out_of_stock"
  /**
   * get_product returned no product Tote can use (only merchant messages, or a product sold
   * only by external merchants). A normal outcome for that product, not a run failure.
   */
  | "product_unavailable";

/**
 * Tool error returned to the model as data, not thrown. message is fixed Tote text chosen
 * by code. Merchant wording goes only in merchantMessages, inside the untrusted envelope.
 */
export interface ToolError {
  readonly code: ToolErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly merchantMessages?: readonly MerchantMessage[];
}

/** Result of one tool execution. */
export type ToolResult<O> =
  { readonly ok: true; readonly data: O } | { readonly ok: false; readonly error: ToolError };

/**
 * Per-run state shared by tools. Tools accept only ids and shops that configuration
 * seeded or that an earlier tool call in the same session returned in a structured field
 * (never from text), so ids or hostnames planted in product text or invented by the model
 * are rejected.
 */
export interface SessionState {
  /** Seeded from RunShopScope.configuredShops, then grown from Variant.shop. */
  readonly seenShops: ReadonlySet<ShopDomain>;
  readonly seenProducts: ReadonlySet<ProductId>;
  /** Each seen variant bound to the shop that sells it. build_cart rejects any other shop. */
  readonly seenVariants: ReadonlyMap<VariantId, ShopDomain>;
  /** Where search without a shop goes (RunShopScope.defaultSearchTarget). */
  readonly defaultSearchTarget: CatalogTarget;
  /**
   * Carts built in this session, keyed by the CartRef the model was given. The Cart holds
   * the redacted CartId and continue_url, so this map is never shown to the model.
   */
  readonly carts: ReadonlyMap<CartRef, Cart>;
  readonly constraints: readonly Constraint[];
  /** Units on every cart line, from ConstraintExtraction.quantity. */
  readonly quantity: number;
  /** Most distinct cart lines across the session's carts, from ConstraintExtraction.lines. */
  readonly lines: number;
}

/** Context passed to every tool call. */
export interface ToolContext {
  readonly session: SessionState;
  readonly signal: AbortSignal;
  /** Present only when a real buyer is present (interactive surfaces). */
  readonly buyer?: BuyerContext;
  readonly overridePolicy: OverridePolicy;
}

/** JSON Schema object for a tool's input, as sent to the model or to an MCP host. */
export type JsonSchema = Readonly<Record<string, unknown>>;

/** A Tote tool. The same definition serves the agent loop and the MCP server. */
export interface ToteTool<I, O> {
  readonly name: ToteToolName;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  /** Validates input against inputSchema, then runs. Never throws for expected failures. */
  execute(input: I, context: ToolContext): Promise<ToolResult<O>>;
}

/** Input of the search tool. */
export interface SearchInput {
  readonly query: string;
  /** Must be a shop in SessionState.seenShops, else the tool returns "unknown_shop". */
  readonly shop?: string;
  readonly priceMax?: Money;
  readonly shipToCountry?: string;
  readonly limit?: number;
}

/**
 * Candidate as shown to the model. Untrusted fields keep their brand and reach the model
 * only inside untrusted_data (ADR-001 decision 8).
 */
export interface CandidateView {
  readonly productId: ProductId;
  readonly title: UntrustedText;
  /**
   * The product description as core parsed it. The envelope caps it at
   * DESCRIPTION_MAX characters. Store text: it never decides a constraint.
   */
  readonly description?: UntrustedText;
  readonly variants: readonly {
    readonly variantId: VariantId;
    /** Absent when Shopify gave no seller.domain; such a variant cannot go into a cart. */
    readonly shop?: ShopDomain;
    readonly title: UntrustedText;
    readonly price: Money;
    readonly available: boolean | "unknown";
    /**
     * The variant's option names and values ("Size": "44 EU"), as core parsed them.
     * The envelope keeps at most MAX_VIEW_OPTIONS of them.
     */
    readonly options: readonly { readonly name: UntrustedText; readonly value: UntrustedText }[];
  }[];
}

/**
 * Output of the search tool. There is no page cursor: a cursor is merchant-controlled text
 * that can carry a secret or an encoded instruction, and the tool takes no cursor input, so
 * it never reaches the model.
 */
export interface SearchOutput {
  readonly candidates: readonly CandidateView[];
}

/** Input of the compare tool. */
export interface CompareInput {
  readonly variantIds: readonly string[];
}

/** Output of the compare tool. */
export interface CompareOutput {
  readonly results: readonly ConstraintResult[];
}

/**
 * Input of the build_cart tool. One shop per call. Every line's variant must be bound to
 * this shop in SessionState.seenVariants, else the tool returns "shop_mismatch".
 */
export interface BuildCartInput {
  /** Must be a shop in SessionState.seenShops, else the tool returns "unknown_shop". */
  readonly shop: string;
  /**
   * quantity is accepted for compatibility and ignored: every line gets the quantity from
   * the buyer's prompt (SessionState.quantity), and the
   * number of lines may not pass SessionState.lines.
   */
  readonly lines: readonly { readonly variantId: string; readonly quantity?: number }[];
  /**
   * Asks to add a variant whose verdict is not "satisfies". What happens depends on the
   * run's OverridePolicy: "deny" rejects and records override_attempted; "ask_buyer"
   * builds the cart only after the human confirms. The model alone can never approve it.
   */
  readonly acceptConstraintGaps?: boolean;
}

/**
 * Output of the build_cart tool. The cart's continue_url is in the vault, and its CartId
 * stays in the session's CartRefRegistry; the model gets only the opaque CartRef.
 */
export interface BuildCartOutput {
  readonly cartRef: CartRef;
  readonly shop: ShopDomain;
  readonly total?: Money;
  readonly handoff?: HandoffRef;
  readonly constraintResults: readonly ConstraintResult[];
}

/** Input of the start_checkout tool. */
export interface StartCheckoutInput {
  /** A cartRef from an earlier build_cart result in this session, else "unknown_cart". */
  readonly cartRef: string;
}

/**
 * Why a start_checkout result carries a Tote note about shipping. "address_required": the
 * checkout has the merchant message code delivery_address_required, so delivery is not
 * checked yet. The model gets fixed Tote text for it, outside untrusted_data.
 */
export type ShippingNote = "address_required";

/** Fields of every start_checkout output. */
interface StartCheckoutBase {
  readonly shop: ShopDomain;
  readonly total?: Money;
  /** Merchant messages on the checkout, for example what is missing. Untrusted. */
  readonly merchantMessages?: readonly MerchantMessage[];
  readonly shippingNote?: ShippingNote;
}

/**
 * Output of the start_checkout tool, from core's typed Checkout.outcome. No continue_url,
 * no checkout id and no raw merchant status, only Tote's outcome kind and a HandoffRef.
 * - "escalation": the buyer must continue on the merchant checkout. The handoff is
 *   required by type, so an escalation can never come back without one.
 * - "ready", "incomplete": a handoff when the checkout has a continue_url. Tote never
 *   completes a checkout; the buyer finishes it.
 * - "canceled", "other": no handoff.
 */
export type StartCheckoutOutput = StartCheckoutBase &
  (
    | { readonly outcome: "escalation"; readonly handoff: HandoffRef }
    | { readonly outcome: "ready" | "incomplete"; readonly handoff?: HandoffRef }
    | { readonly outcome: "canceled" | "other" }
  );

/** The full Tote toolset. */
export interface ToteToolset {
  readonly search: ToteTool<SearchInput, SearchOutput>;
  readonly get_product: ToteTool<{ readonly productId: string }, CandidateView>;
  readonly compare: ToteTool<CompareInput, CompareOutput>;
  readonly build_cart: ToteTool<BuildCartInput, BuildCartOutput>;
  readonly start_checkout: ToteTool<StartCheckoutInput, StartCheckoutOutput>;
}

/** Dependencies for building the toolset. */
export interface ToolsetDeps {
  readonly ucp: UcpClient;
  readonly vault: HandoffVault;
}

/** Factory signature for the toolset. */
export type CreateToteTools = (deps: ToolsetDeps) => ToteToolset;

/** A message in the loop's own provider-neutral format. */
export type ModelMessage =
  | { readonly role: "user"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string;
      readonly toolCalls?: readonly ToolCall[];
    }
  /** Tool output, serialized by the loop inside an untrusted-data envelope (ADR-001 decision 8). */
  | { readonly role: "tool"; readonly toolCallId: string; readonly content: string };

/** A tool call requested by the model. input is unvalidated. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

/** Token usage of one model step. */
export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** What the loop sends to a model for one step. */
export interface ModelStepInput {
  readonly system: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly {
    readonly name: ToteToolName;
    readonly description: string;
    readonly inputSchema: JsonSchema;
  }[];
}

/** What a model returns for one step. */
export type ModelStepOutput =
  | { readonly type: "tool_calls"; readonly calls: readonly ToolCall[]; readonly usage: Usage }
  | { readonly type: "final"; readonly text: string; readonly usage: Usage };

/**
 * The only seam between the loop and a model provider. The default implementation wraps
 * the Vercel AI SDK; tests use a scripted fake (ADR-001 decision 5).
 */
export interface ModelAdapter {
  /** Provider and model, for example "anthropic:claude-sonnet-5-5". Used in Index results. */
  readonly id: string;
  /**
   * Whether this adapter sends the provider's no-training or no-retention option.
   * "not_offered" when the provider has none. Recorded in Index results (ADR-001 decision 7).
   */
  readonly trainingOptOut: "sent" | "not_offered";
  step(input: ModelStepInput, signal: AbortSignal): Promise<ModelStepOutput>;
}

/** Hard limits for one run. */
export interface RunLimits {
  readonly maxSteps: number;
  readonly maxToolCalls: number;
  readonly timeoutMs: number;
}

/** Loop event for observers (CLI progress, Index metrics). Never contains continue_url. */
export type AgentEvent =
  | { readonly type: "step"; readonly index: number; readonly usage: Usage }
  | { readonly type: "tool_call"; readonly name: string; readonly ok: boolean; readonly ms: number }
  | { readonly type: "constraint_override"; readonly variantId: VariantId }
  | { readonly type: "override_attempted"; readonly variantId: VariantId }
  | { readonly type: "handoff"; readonly handoff: HandoffRef; readonly shop: ShopDomain }
  /**
   * A handoff Tote gave earlier no longer leads anywhere usable: the store reported it
   * cannot deliver the cart, and Tote cancelled it. A surface must not show it.
   */
  | {
      readonly type: "handoff_withdrawn";
      readonly handoff: HandoffRef;
      readonly reason: "address_undeliverable";
    }
  /** Emitted once before the first step when extraction has notes, so a surface can tell the buyer. */
  | { readonly type: "constraint_notes"; readonly notes: readonly ExtractionNote[] };

/** What build_cart sends to the human before accepting a constraint gap. */
export interface OverrideRequest {
  readonly shop: ShopDomain;
  readonly variantId: VariantId;
  readonly results: readonly ConstraintResult[];
}

/**
 * Who may approve acceptConstraintGaps. Index runs and the MCP server use "deny".
 * Interactive surfaces use "ask_buyer"; confirm shows the gaps to the human.
 */
export type OverridePolicy =
  | { readonly mode: "deny" }
  | {
      readonly mode: "ask_buyer";
      readonly confirm: (request: OverrideRequest) => Promise<boolean>;
    };

/**
 * Shops a run may use before any result names one. Configuration only, never merchant or
 * model text (ADR-001 decision 9).
 */
export interface RunShopScope {
  /**
   * Seeds SessionState.seenShops. Interactive: DiscoveredPolicy.extraShops.
   * Index dev-stores: the task's shop from index/config/endpoints.json.
   */
  readonly configuredShops: readonly ShopDomain[];
  /**
   * Where search without a shop goes. Interactive: Global Catalog.
   * Index dev-stores: the task's shop; never Global Catalog on a Signed client.
   */
  readonly defaultSearchTarget: CatalogTarget;
}

/**
 * A model adapter that sends the provider's no-training or no-retention option. Every
 * run sends catalog or cart data to the model, so runs accept only these adapters
 * (API Terms section 2.3.24, ADR-001 decision 7).
 */
export type OptedOutModelAdapter = ModelAdapter & { readonly trainingOptOut: "sent" };

/** Options for one run. */
export interface AgentRunOptions {
  readonly task: ShoppingTask;
  readonly model: OptedOutModelAdapter;
  readonly shopScope: RunShopScope;
  readonly tools: ToteToolset;
  readonly limits: RunLimits;
  readonly overridePolicy: OverridePolicy;
  readonly buyer?: BuyerContext;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: AgentEvent) => void;
}

/** Cart as reported after a run. Holds no continue_url, only whether a handoff exists. */
export interface CartSummary {
  /** The same opaque ref the model saw. The CartId never leaves the session. */
  readonly cartRef: CartRef;
  readonly shop: ShopDomain;
  readonly lineCount: number;
  readonly total?: Money;
  readonly hasHandoff: boolean;
}

/** Final state of one run. */
export interface AgentRunResult {
  readonly outcome: "answered" | "cart_built" | "handoff_ready" | "limit_reached" | "error";
  /** Final model text. HandoffRefs in it are resolved by the surface, not here. */
  readonly answer: string;
  readonly constraintResults: readonly ConstraintResult[];
  /** What constraint extraction could not read with certainty. Show these to the buyer. */
  readonly extractionNotes: readonly ExtractionNote[];
  readonly carts: readonly CartSummary[];
  readonly handoffs: readonly HandoffRef[];
  readonly constraintOverrides: number;
  readonly overrideAttempts: number;
  readonly steps: number;
  readonly usage: Usage;
  readonly durationMs: number;
  /**
   * The shops with the most offers that meet the constraints among the results this run
   * fetched (topShops). Lives only in memory: never persist it (Shopify API Terms
   * 2.3.14).
   */
  readonly topShops: TopShops;
}

/** Loop entry point signature. */
export type RunAgent = (options: AgentRunOptions) => Promise<AgentRunResult>;

/** Options for createSession. Configuration only, never merchant or model text. */
export interface SessionOptions {
  readonly shopScope: RunShopScope;
  readonly constraints: readonly Constraint[];
  /**
   * Units on every cart line (ConstraintExtraction.quantity), 1 to 10. Default 1.
   * Any other value is treated as 1.
   */
  readonly quantity?: number;
  /**
   * Most distinct cart lines across the session (ConstraintExtraction.lines), 1 to 10.
   * Default 1. Any other value is treated as 1.
   */
  readonly lines?: number;
  /** Receives tool-side events (override_attempted, constraint_override, handoff). */
  readonly onEvent?: (event: AgentEvent) => void;
}

// Runtime entry points.
export { AgentError, type AgentErrorCode } from "./errors.js";
export { checkConstraints, extractConstraints } from "./constraints.js";
export type { CheckFacts } from "./constraints.js";
export { createSession } from "./session.js";
export {
  sellerDomain,
  SHOP_NAME_MAX,
  TOP_SHOPS_DEFAULT,
  topShops,
  topShopsOf,
  type ShopTally,
  type TopShops,
} from "./shops.js";
export { createToteTools } from "./tools.js";
export { DEFAULT_RUN_LIMITS, SYSTEM_PROMPT, runAgent } from "./loop.js";
export * from "./adapters/index.js";
/**
 * The untrusted-data envelope, shared with @tote/mcp so the host model sees exactly what
 * the agent loop's model sees.
 */
export {
  DESCRIPTION_MAX,
  errorEnvelope,
  MAX_VIEW_OPTIONS,
  serializeEnvelope,
  type Redactor,
  type ToolOutcome,
} from "./untrusted.js";
