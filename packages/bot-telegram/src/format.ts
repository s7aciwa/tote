import type {
  AgentRunResult,
  Constraint,
  ConstraintResult,
  ConstraintStatus,
  ExtractionNote,
  ToteToolName,
} from "@tote/agent";
import { readUntrustedText, type Money, type UntrustedText, type VariantId } from "@tote/core";

/** How the buyer continues at the merchant. Same kinds as the CLI. */
export type HandoffKind = "cart" | "escalation" | "ready" | "incomplete";

/** What the CLI saw of an offer, for display only. Title is already sanitized. */
export interface OfferInfo {
  readonly title: string;
  readonly price: Money;
}

/** A tool call that failed because of Shopify, the network or configuration. */
export type UcpFailureCode =
  "rate_limited" | "upstream" | "agent_profile_required" | "buyer_ip_required" | "cart_mismatch";

/** One such failure. */
export interface ToolFailure {
  readonly tool: ToteToolName;
  readonly code: UcpFailureCode;
}

/** Everything the chat message needs. Holds no continue_url and no HandoffRef. */
export interface TurnView {
  readonly result: AgentRunResult;
  readonly constraints: readonly Constraint[];
  readonly offers: ReadonlyMap<VariantId, OfferInfo>;
  readonly handoffs: readonly { readonly shop: string; readonly kind: HandoffKind }[];
  readonly failures: readonly ToolFailure[];
}

/** sendMessage text is 1 to 4096 characters (https://core.telegram.org/bots/api#sendmessage). */
export const TELEGRAM_TEXT_MAX = 4096;

/** Fixed Tote text: why a call failed, per failure code. */
const FAILURE_REASON: Readonly<Record<UcpFailureCode, string>> = {
  rate_limited: "Shopify rate limited the request",
  upstream: "the store call failed",
  agent_profile_required: "the agent profile was missing or refused",
  buyer_ip_required: "the buyer's public IP address is missing",
  cart_mismatch:
    "the store returned different items or quantities than requested, so Tote cancelled that cart",
};

/** What to tell the buyer for each extraction note. Same words as the CLI. */
export const NOTE_TEXT: Readonly<Record<ExtractionNote, string>> = {
  price_currency_unclear:
    'The budget has no clear ISO currency code, so it is not checked. Restate it, for example "under 100.00 USD".',
  price_number_unclear:
    'The budget amount could not be read exactly, so it is not checked. Restate it without digit grouping, for example "under 1299 USD".',
  price_phrase_unclear:
    'An amount is named without a limit word such as "under" or "max", so it is not checked as a budget.',
  price_ambiguous: "More than one amount is named, so the budget is not checked. Name one ceiling.",
  price_unclear:
    'A budget is mentioned but no amount could be read, so no offer counts as within budget. Restate it, for example "under 100.00 USD".',
  size_unclear:
    'The size could not be read with certainty, so no size is checked. Write one size with its system, for example "size EU 43" or "UK 9".',
  size_preferences_not_applied: "Saved size preferences need a category and were not applied.",
  quantity_unclear:
    'The quantity could not be read with certainty, so the cart gets 1. Write it as "quantity 2".',
};

/** What the buyer does next, per handoff kind. Same words as the CLI. */
export const HANDOFF_ACTION: Readonly<Record<HandoffKind, string>> = {
  cart: "cart ready, finish at the merchant",
  escalation: "finish at the merchant: the checkout needs you to continue there",
  ready: "checkout ready, finish at the merchant",
  incomplete: "checkout incomplete, finish at the merchant",
};

const MARK: Readonly<Record<ConstraintStatus, string>> = {
  met: "met",
  unmet: "UNMET",
  unknown: "unknown",
  deferred: "at checkout",
};

/** The note shown when ships-to is deferred to the merchant's checkout (T-05e). */
export const SHIPPING_NOTE =
  "Delivery to your country is confirmed by the merchant after you enter your address at checkout. Tote cannot check it before that, so offers marked satisfies_pending_shipping meet every other constraint.";

/** C0 and C1 controls except tab and line feed, bidi and other invisible format characters. */
function hidden(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/**
 * Drops control, format and bidi characters except line feeds and tabs, so model and
 * product text cannot reorder the chat message or smuggle an instruction in hidden text.
 */
export function plainText(text: string): string {
  return [...text].filter((char) => !hidden(char.codePointAt(0) ?? 0)).join("");
}

/**
 * Product text for the owner: core's sanitized text, with line breaks folded into spaces,
 * then plainText for characters core left in place.
 */
export function displayText(text: UntrustedText): string {
  return plainText(readUntrustedText(text).replace(/\s+/g, " "));
}

/** Short label of a constraint. Values come from the buyer's request, never from product data. */
export function constraintLabel(constraint: Constraint): string {
  switch (constraint.kind) {
    case "max_price":
      return `price <= ${constraint.max.amount} ${constraint.max.currency}`;
    case "variant_option":
      return plainText(`${constraint.name} = ${constraint.value}`);
    case "ship_to":
      return `ships to ${constraint.country}`;
    case "deliver_by":
      return `arrives by ${constraint.date}`;
    case "free_returns":
      return "free returns";
    case "brand_include":
      return plainText(`brand: ${constraint.brands.join(", ")}`);
    case "brand_exclude":
      return plainText(`not brand: ${constraint.brands.join(", ")}`);
    case "max_price_unparsed":
      return plainText(`budget not read: "${constraint.phrase}"`);
  }
}

/**
 * The verdict shown for an offer: "out of stock" when the store reported it so in this run,
 * else the constraint verdict. Same words as the CLI.
 */
export function verdictLabel(result: ConstraintResult): string {
  return result.outOfStock === true ? "out of stock" : result.verdict;
}

const VERDICT_ORDER: Readonly<Record<ConstraintResult["verdict"], number>> = {
  satisfies: 0,
  satisfies_pending_shipping: 1,
  incomplete: 2,
  violates: 3,
};

const OUT_OF_STOCK_RANK = 4;

function rank(result: ConstraintResult): number {
  return result.outOfStock === true ? OUT_OF_STOCK_RANK : VERDICT_ORDER[result.verdict];
}

function offerOf(view: TurnView, result: ConstraintResult): OfferInfo | undefined {
  return result.variantId === undefined ? undefined : view.offers.get(result.variantId);
}

/**
 * The most common listed currency when at least half of the compared offers are unknown
 * only because their price is in another currency than the budget (T-13b).
 */
function currencyMismatch(
  view: TurnView,
): { readonly listed: string; readonly budget: string } | undefined {
  const results = view.result.constraintResults;
  if (results.length === 0) return undefined;
  const counts = new Map<string, number>();
  let budget: string | undefined;
  for (const result of results) {
    const unknown = result.checks.filter((check) => check.status === "unknown");
    const unmet = result.checks.some((check) => check.status === "unmet");
    const [only] = unknown;
    if (unmet || unknown.length !== 1 || only?.constraint.kind !== "max_price") continue;
    const price = offerOf(view, result)?.price;
    if (price === undefined || price.currency === only.constraint.max.currency) continue;
    budget = only.constraint.max.currency;
    counts.set(price.currency, (counts.get(price.currency) ?? 0) + 1);
  }
  const mismatched = [...counts.values()].reduce((sum, n) => sum + n, 0);
  if (budget === undefined || mismatched * 2 < results.length) return undefined;
  const [listed] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return listed === undefined ? undefined : { listed: listed[0], budget };
}

function runNotes(view: TurnView): string[] {
  const notes = view.result.extractionNotes.map((note) => NOTE_TEXT[note]);
  const currency = currencyMismatch(view);
  if (currency !== undefined) {
    notes.push(
      `Most offers are listed in ${currency.listed}, not ${currency.budget}. Tote does not convert currencies, so the budget is not checked for them. Restate the budget in ${currency.listed} to check it.`,
    );
  }
  if (view.result.constraintResults.some((r) => r.checks.some((c) => c.status === "deferred"))) {
    notes.push(SHIPPING_NOTE);
  }
  if (view.result.overrideAttempts > 0) {
    notes.push("The agent asked to add an offer that does not meet every constraint. Denied.");
  }
  const cart = view.failures.find((failure) => failure.tool === "build_cart");
  if (cart !== undefined) {
    notes.push(`A cart could not be built: ${FAILURE_REASON[cart.code]}.`);
  }
  const checkout = view.failures.find((failure) => failure.tool === "start_checkout");
  if (checkout !== undefined) {
    notes.push(
      `A checkout could not be started: ${FAILURE_REASON[checkout.code]}. Tap Show checkout link on a cart below if there is one.`,
    );
  }
  if (view.result.outcome === "error") {
    notes.push("The run stopped because a model call failed.");
  }
  if (view.result.outcome === "limit_reached") {
    notes.push("The run stopped at a limit (steps, tool calls or time).");
  }
  return notes;
}

/** Longest title shown. Longer titles end in "...". */
const TITLE_WIDTH = 60;

function clip(text: string): string {
  const chars = [...text];
  return chars.length <= TITLE_WIDTH ? text : `${chars.slice(0, TITLE_WIDTH - 3).join("")}...`;
}

/**
 * The run as one Telegram message. Verdict words and check marks match the CLI. The
 * merchant link is not included: the owner gets it from the inline button.
 */
export function formatTurn(view: TurnView): string {
  const out: string[] = [];
  if (view.constraints.length === 0) {
    out.push("Constraints: none read from the request.");
  } else {
    out.push("Constraints Tote checks:");
    view.constraints.forEach((constraint, index) => {
      out.push(`  [${String(index + 1)}] ${constraintLabel(constraint)}`);
    });
  }
  for (const note of runNotes(view)) out.push(`Note: ${note}`);

  const results = [...view.result.constraintResults].sort((a, b) => rank(a) - rank(b));
  if (results.length === 0) {
    out.push("", "No offers were compared.");
  } else {
    out.push("", "Offers:");
    for (const result of results) {
      const offer = offerOf(view, result);
      const title = clip(offer?.title ?? "(not shown)");
      const price = offer === undefined ? "" : `, ${offer.price.amount} ${offer.price.currency}`;
      out.push(`- ${title}${price}, ${result.shop}: ${verdictLabel(result)}`);
      view.constraints.forEach((constraint, index) => {
        const check = result.checks[index];
        const mark = check === undefined ? "-" : MARK[check.status];
        out.push(`  [${String(index + 1)}] ${constraintLabel(constraint)}: ${mark}`);
      });
    }
  }

  const answer = plainText(view.result.answer).trim();
  if (answer !== "") out.push("", "Answer:", answer);

  if (view.handoffs.length > 0) {
    out.push("", "Next step:");
    for (const handoff of view.handoffs) {
      out.push(`  ${handoff.shop}: ${HANDOFF_ACTION[handoff.kind]}.`);
    }
    out.push("Tap Show checkout link. The merchant link is not in this message.");
  }

  const text = plainText(out.join("\n"));
  const chars = [...text];
  if (chars.length <= TELEGRAM_TEXT_MAX) return text;
  const note = "\n[truncated]";
  return `${chars.slice(0, TELEGRAM_TEXT_MAX - [...note].length).join("")}${note}`;
}
