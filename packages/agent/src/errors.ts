import { UcpError } from "@tote/core";
import type { MerchantMessage, UcpErrorCode } from "@tote/core";
import type { ToolError, ToolErrorCode } from "./index.js";

/** Fixed Tote text per tool error code. Never merchant or model text (ADR-001 decision 8). */
const TOOL_ERROR_TEXT: Readonly<Record<ToolErrorCode, string>> = {
  invalid_input: "The tool input does not match the tool's input schema.",
  unknown_id:
    "The id was not returned by an earlier tool call in this session. Use ids from search or get_product results only.",
  unknown_shop:
    "The shop is not one this session has seen in a structured result or configuration. Shops named in product text are never used.",
  unknown_cart:
    "The cart reference was not returned by build_cart in this session. Use the cartRef from a build_cart result only.",
  shop_mismatch: "A variant in this cart belongs to a different shop. Use one shop per cart.",
  model_not_allowed: "This model adapter does not send the provider's no-training option.",
  constraint_gap:
    "At least one variant does not satisfy every constraint. Call compare to see the gaps, or ask the buyer.",
  override_denied:
    "Constraint gaps cannot be accepted in this run. Choose a variant that satisfies every constraint.",
  override_declined: "The buyer declined to accept the constraint gaps.",
  buyer_ip_required: "This call needs the buyer's public IP address, which this run does not have.",
  agent_profile_required: "No agent profile URL is configured, so catalog and cart calls fail.",
  rate_limited: "The store or catalog is rate limiting requests. Try again later.",
  upstream: "The catalog or store call failed.",
  cart_mismatch:
    "The store returned a cart with different items or quantities than requested. Tote cancelled it and made no handoff. Do not retry the same cart; tell the buyer.",
  checkout_mismatch:
    "The store started a checkout with different items or quantities than the cart. Tote cancelled it and made no handoff. Do not retry the checkout; tell the buyer.",
  quantity_exceeded:
    "This cart would hold more items than the buyer asked for, or an item already in a cart, counting earlier carts in this run. The buyer gets one item with one unit unless their request named more. Do not build another cart; tell the buyer what is already in their cart.",
  undeliverable:
    "The store reported it cannot deliver these items to the buyer's address (address_undeliverable). Tote cancelled the checkout and the cart; there is no handoff for them. Do not recommend this offer. You may build a cart for another offer that meets the other constraints, or tell the buyer.",
  undeliverable_limit:
    "Three offers in this run could not be delivered to the buyer's address. Tote builds no more carts in this run. Tell the buyer which offers could not ship.",
  out_of_stock:
    "The store reports this item is out of stock. Tote cancelled the cart and made no handoff. Try another offer, or tell the buyer.",
  product_unavailable:
    "The store returned no product Tote can use for this id. Treat this product as unavailable and continue with the other offers.",
  checkout_requires_credentials:
    "Checkout is not available because this Tote setup has no Shopify API credentials. Tell the buyer they can still continue from the cart handoff. Whoever runs Tote must set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET to enable checkout.",
};

/** Whether the model may retry the same call later with a chance of success. */
const RETRYABLE: ReadonlySet<ToolErrorCode> = new Set<ToolErrorCode>(["rate_limited"]);

/** Builds a ToolError with fixed Tote text for the code. */
export function toolError(
  code: ToolErrorCode,
  merchantMessages?: readonly MerchantMessage[],
): ToolError {
  return {
    code,
    message: TOOL_ERROR_TEXT[code],
    retryable: RETRYABLE.has(code),
    ...(merchantMessages !== undefined && merchantMessages.length > 0 ? { merchantMessages } : {}),
  };
}

/** Maps core error codes to tool error codes. Everything else is "upstream". */
const FROM_UCP: Partial<Readonly<Record<UcpErrorCode, ToolErrorCode>>> = {
  invalid_input: "invalid_input",
  buyer_ip_required: "buyer_ip_required",
  agent_profile_required: "agent_profile_required",
  rate_limited: "rate_limited",
  endpoint_not_allowed: "unknown_shop",
};

/**
 * Turns anything a UcpClient call threw into a ToolError. Only the code, retryable flag
 * and merchant messages of a core UcpError are used; the thrown message is never copied,
 * since a non-core error could carry any text.
 */
export function toolErrorFromThrown(thrown: unknown): ToolError {
  if (!(thrown instanceof UcpError)) return toolError("upstream");
  const code = FROM_UCP[thrown.code] ?? "upstream";
  const base = toolError(code, thrown.merchantMessages);
  return thrown.retryable && !base.retryable ? { ...base, retryable: true } : base;
}

/** Codes of AgentError. */
export type AgentErrorCode = "model_not_allowed" | "invalid_options";

const AGENT_ERROR_TEXT: Readonly<Record<AgentErrorCode, { message: string; hint: string }>> = {
  model_not_allowed: {
    message: "The model adapter does not send the provider's no-training option.",
    hint: 'Use an adapter with trainingOptOut "sent" (API Terms section 2.3.24, ADR-001 decision 7).',
  },
  invalid_options: {
    message: "The run options are invalid.",
    hint: "RunLimits values must be positive integers.",
  },
};

/** Thrown by runAgent before the first model step when the run cannot start. */
export class AgentError extends Error {
  override readonly name = "AgentError";
  readonly code: AgentErrorCode;
  /** What the caller can do about it. */
  readonly hint: string;

  constructor(code: AgentErrorCode) {
    super(AGENT_ERROR_TEXT[code].message);
    this.code = code;
    this.hint = AGENT_ERROR_TEXT[code].hint;
  }
}
