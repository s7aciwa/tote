import type {
  AgentRunResult,
  Constraint,
  ConstraintResult,
  ConstraintStatus,
  ExtractionNote,
  OverrideRequest,
  ToolErrorCode,
  ToteToolName,
} from "@tote/agent";
import type { HandoffRef, Money, ShopDomain, VariantId } from "@tote/core";
import type { OfferCardInfo } from "./cards.js";
import { clip, formatColumns } from "./output.js";

/** What the CLI saw of an offer in a search or get_product result, for display only. */
export interface OfferInfo {
  /** Sanitized product title, folded to one line. */
  readonly title: string;
  readonly price: Money;
  /** Image, description, rating, seller and product link, when the catalog gave them (T-19). */
  readonly card?: OfferCardInfo;
}

/** How the buyer continues at the merchant. */
export type HandoffKind = "cart" | "escalation" | "ready" | "incomplete";

/** One handoff to show: the newest per cart (a checkout replaces the cart's own link). */
export interface HandoffInfo {
  readonly handoff: HandoffRef;
  readonly shop: ShopDomain;
  readonly kind: HandoffKind;
  /**
   * The cart's own handoff when a checkout handoff replaced it (kind other than "cart"), so
   * tote web can offer "Go to cart" next to "Go to checkout" (T-25). Absent otherwise.
   */
  readonly cartHandoff?: HandoffRef;
}

/**
 * Tool error codes caused by Shopify, the network or Tote's configuration rather than by the
 * model's choices. Only these decide the exit code and the failure notes.
 */
export type UcpFailureCode = Extract<
  ToolErrorCode,
  "rate_limited" | "upstream" | "agent_profile_required" | "buyer_ip_required" | "cart_mismatch"
>;

/** A tool call that failed with a UcpFailureCode. */
export interface ToolFailure {
  readonly tool: ToteToolName;
  readonly code: UcpFailureCode;
}

/** Fixed Tote text: why a call failed, per failure code. */
const FAILURE_REASON: Readonly<Record<UcpFailureCode, string>> = {
  rate_limited: "Shopify rate limited the request",
  upstream: "the store call failed",
  agent_profile_required: "the agent profile was missing or refused",
  buyer_ip_required: "the buyer's public IP address is missing",
  cart_mismatch:
    "the store returned different items or quantities than requested, so Tote cancelled that cart",
};

/** Everything the output needs. Holds HandoffRefs only, never a continue_url. */
export interface AskReport {
  readonly modelId: string;
  /** The constraints Tote checked, in the order of every ConstraintResult.checks. */
  readonly constraints: readonly Constraint[];
  readonly result: AgentRunResult;
  readonly offers: ReadonlyMap<VariantId, OfferInfo>;
  readonly handoffs: readonly HandoffInfo[];
  /** The run used OverridePolicy "deny" because there was no terminal to ask on. */
  readonly overridesDenied: boolean;
  /** Fixed Tote text for a denied gap. Default OVERRIDE_DENIED_NOTE. */
  readonly overrideDeniedNote?: string;
  /** Tool calls that failed because of Shopify, the network or configuration, in call order. */
  readonly failures: readonly ToolFailure[];
}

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
 * Drops control, format and bidi characters except line feeds and tabs, so model text
 * cannot move the cursor, recolor the terminal, open a hyperlink escape or reorder what the
 * buyer reads.
 */
export function plainText(text: string): string {
  return [...text].filter((char) => !hidden(char.codePointAt(0) ?? 0)).join("");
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

/** What to tell the buyer for each extraction note. Fixed Tote text. */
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

/** What the buyer does next, per handoff kind. Every kind ends at the merchant. */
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
  // ship_to only: the merchant confirms delivery after the address is entered (T-05e).
  deferred: "at checkout",
};

const VERDICT_ORDER: Readonly<Record<ConstraintResult["verdict"], number>> = {
  satisfies: 0,
  satisfies_pending_shipping: 1,
  incomplete: 2,
  violates: 3,
};

/** The note shown when ships-to is deferred to the merchant's checkout (T-05e). */
export const SHIPPING_NOTE =
  "Delivery to your country is confirmed by the merchant after you enter your address at checkout. Tote cannot check it before that, so offers marked satisfies_pending_shipping meet every other constraint.";

/** Sorts after every verdict: an offer the store reported out of stock (T-09e). */
const OUT_OF_STOCK_RANK = 4;

/**
 * The verdict shown for an offer: "out of stock" when the store reported it so in this run
 * (lead decision T-09e), else the constraint verdict. The constraint marks stay as they are.
 */
export function verdictLabel(result: ConstraintResult): string {
  return result.outOfStock === true ? "out of stock" : result.verdict;
}

function rank(result: ConstraintResult): number {
  return result.outOfStock === true ? OUT_OF_STOCK_RANK : VERDICT_ORDER[result.verdict];
}

/**
 * Compared offers, those meeting every constraint first, then unknown, then failing, then
 * out of stock.
 */
function sortedResults(report: AskReport): ConstraintResult[] {
  return [...report.result.constraintResults].sort((a, b) => rank(a) - rank(b));
}

function offerOf(report: AskReport, result: ConstraintResult): OfferInfo | undefined {
  return result.variantId === undefined ? undefined : report.offers.get(result.variantId);
}

/** Notes about the run the buyer must see: extraction notes and denied or accepted gaps. */
/**
 * The most common listed currency when at least half of the compared offers are unknown
 * only because their price is in another currency than the budget (T-13b). undefined
 * otherwise. Only Tote's structured fields are read: the check status, the constraint and
 * the offer's Money.
 */
export function currencyMismatch(
  report: AskReport,
): { readonly listed: string; readonly budget: string } | undefined {
  const results = report.result.constraintResults;
  if (results.length === 0) return undefined;
  const counts = new Map<string, number>();
  let budget: string | undefined;
  for (const result of results) {
    const unknown = result.checks.filter((check) => check.status === "unknown");
    const unmet = result.checks.some((check) => check.status === "unmet");
    const [only] = unknown;
    if (unmet || unknown.length !== 1 || only?.constraint.kind !== "max_price") continue;
    const price = offerOf(report, result)?.price;
    if (price === undefined || price.currency === only.constraint.max.currency) continue;
    budget = only.constraint.max.currency;
    counts.set(price.currency, (counts.get(price.currency) ?? 0) + 1);
  }
  const mismatched = [...counts.values()].reduce((sum, n) => sum + n, 0);
  if (budget === undefined || mismatched * 2 < results.length) return undefined;
  // Most offers first; ties by currency code, so the note is deterministic.
  const [listed] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return listed === undefined ? undefined : { listed: listed[0], budget };
}

/** The note for a denied constraint gap in `tote ask`. */
export const OVERRIDE_DENIED_NOTE =
  "The agent asked to add an offer that does not meet every constraint. Denied: accepting a gap needs your confirmation on an interactive terminal.";

function runNotes(report: AskReport): string[] {
  const notes = report.result.extractionNotes.map((note) => NOTE_TEXT[note]);
  const currency = currencyMismatch(report);
  if (currency !== undefined) {
    notes.push(
      `Most offers are listed in ${currency.listed}, not ${currency.budget}. Tote does not convert currencies, so the budget is not checked for them. Restate the budget in ${currency.listed} to check it.`,
    );
  }
  if (report.result.constraintResults.some((r) => r.checks.some((c) => c.status === "deferred"))) {
    notes.push(SHIPPING_NOTE);
  }
  if (report.result.overrideAttempts > 0 && report.overridesDenied) {
    notes.push(report.overrideDeniedNote ?? OVERRIDE_DENIED_NOTE);
  }
  const cart = report.failures.find((failure) => failure.tool === "build_cart");
  if (cart !== undefined) {
    notes.push(
      `A cart could not be built: ${FAILURE_REASON[cart.code]}. The cause is on stderr; run again later.`,
    );
  }
  const checkout = report.failures.find((failure) => failure.tool === "start_checkout");
  if (checkout !== undefined) {
    notes.push(
      `A checkout could not be started: ${FAILURE_REASON[checkout.code]}. Continue from a cart link below if there is one.`,
    );
  }
  if (report.result.constraintOverrides > 0) {
    notes.push(
      `You accepted constraint gaps for ${String(report.result.constraintOverrides)} cart line(s).`,
    );
  }
  return notes;
}

/**
 * The run as text: the constraints, notes, a table of compared offers with one mark per
 * constraint, the model's answer and the handoffs. reveal(ref) returns the continue_url to
 * print, or undefined when it must stay hidden (not a TTY and no --show-handoff).
 */
export function formatAskText(
  report: AskReport,
  reveal: (ref: HandoffRef) => string | undefined,
): string {
  const out: string[] = [];
  if (report.constraints.length === 0) {
    out.push("Constraints: none read from the request.");
  } else {
    out.push("Constraints Tote checks:");
    report.constraints.forEach((constraint, index) => {
      out.push(`  [${String(index + 1)}] ${constraintLabel(constraint)}`);
    });
  }
  for (const note of runNotes(report)) out.push(`Note: ${note}`);
  out.push("");

  const results = sortedResults(report);
  if (results.length === 0) {
    out.push("No offers were compared.");
  } else {
    const header = [
      "TITLE",
      "PRICE",
      "SHOP",
      "VERDICT",
      ...report.constraints.map((_, index) => `[${String(index + 1)}]`),
    ];
    const cells = results.map((result) => {
      const offer = offerOf(report, result);
      return [
        clip(offer?.title ?? "(not shown)"),
        offer === undefined ? "-" : `${offer.price.amount} ${offer.price.currency}`,
        result.shop,
        verdictLabel(result),
        ...report.constraints.map((_, index) => {
          const check = result.checks[index];
          return check === undefined ? "-" : MARK[check.status];
        }),
      ];
    });
    out.push(formatColumns(header, cells).trimEnd());
  }

  const answer = plainText(report.result.answer).trim();
  if (answer !== "") out.push("", "Answer:", answer);

  if (report.handoffs.length > 0) {
    out.push("", "Next step:");
    for (const handoff of report.handoffs) {
      out.push(`  ${handoff.shop}: ${HANDOFF_ACTION[handoff.kind]}.`);
      const url = reveal(handoff.handoff);
      out.push(
        url !== undefined
          ? `    ${url}`
          : `    Link hidden because stdout is not a terminal (handoff ${handoff.handoff}). Pass --show-handoff to print it.`,
      );
    }
  }
  return `${out.join("\n")}\n`;
}

/**
 * The run as JSON. Never contains a continue_url, whatever the flags: JSON output is for
 * programs and logs (ADR-001 decision 7). Handoffs appear as HandoffRefs.
 */
export function formatAskJson(report: AskReport): string {
  return `${JSON.stringify(askView(report), null, 2)}\n`;
}

/**
 * The run as a plain JSON value: what `tote ask --json` prints and what `tote web` sends
 * to its page. Never contains a continue_url; handoffs appear as HandoffRefs. Product
 * titles are sanitized text, which a surface must still show as text, never as markup.
 */
export function askView(report: AskReport) {
  const { result } = report;
  const labels = report.constraints.map(constraintLabel);
  return {
    model: report.modelId,
    outcome: result.outcome,
    answer: plainText(result.answer),
    constraints: report.constraints.map((constraint, index) => ({
      kind: constraint.kind,
      label: labels[index],
    })),
    notes: runNotes(report),
    extractionNotes: result.extractionNotes,
    offers: sortedResults(report).map((r) => {
      const offer = offerOf(report, r);
      return {
        title: offer?.title ?? null,
        productId: r.productId,
        variantId: r.variantId ?? null,
        shop: r.shop,
        price:
          offer === undefined
            ? null
            : { amount: offer.price.amount, currency: offer.price.currency },
        verdict: r.verdict,
        ...(r.outOfStock === true ? { outOfStock: true } : {}),
        ...(offer?.card !== undefined ? { card: offer.card } : {}),
        checks: r.checks.map((check, index) => ({
          constraint: labels[index] ?? constraintLabel(check.constraint),
          status: check.status,
          evidence: check.evidence,
        })),
      };
    }),
    carts: result.carts.map((cart) => ({
      cartRef: cart.cartRef,
      shop: cart.shop,
      lineCount: cart.lineCount,
      total:
        cart.total === undefined
          ? null
          : { amount: cart.total.amount, currency: cart.total.currency },
      hasHandoff: cart.hasHandoff,
    })),
    handoffs: report.handoffs.map((handoff) => ({
      handoff: handoff.handoff,
      shop: handoff.shop,
      kind: handoff.kind,
      action: HANDOFF_ACTION[handoff.kind],
      ...(handoff.cartHandoff !== undefined ? { cartHandoff: handoff.cartHandoff } : {}),
    })),
    toolFailures: report.failures.map((failure) => ({ tool: failure.tool, code: failure.code })),
    overrideAttempts: result.overrideAttempts,
    constraintOverrides: result.constraintOverrides,
    steps: result.steps,
    usage: result.usage,
    durationMs: result.durationMs,
  };
}

/** The question shown before accepting a constraint gap, ending in "[y/N] ". */
export function overrideQuestion(
  request: OverrideRequest,
  offers: ReadonlyMap<VariantId, OfferInfo>,
): string {
  const lines = [
    `The agent wants to add an offer from ${request.shop} that does not meet every constraint:`,
  ];
  for (const result of request.results) {
    const offer = result.variantId === undefined ? undefined : offers.get(result.variantId);
    lines.push(`  ${clip(offer?.title ?? "(not shown)")}: ${verdictLabel(result)}`);
    for (const check of result.checks) {
      lines.push(`    ${constraintLabel(check.constraint)}: ${MARK[check.status]}`);
    }
  }
  lines.push("Accept these gaps and build the cart? [y/N] ");
  return lines.join("\n");
}
