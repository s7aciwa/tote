/**
 * Shape validation of raw tool input (model output or MCP arguments). Every function takes
 * unknown and returns the typed input or undefined; unknown keys are refused. Brands
 * (ShopDomain, ids, Money) are minted afterwards through core parsers only.
 */
import { parseMoney } from "@tote/core";
import type { Money } from "@tote/core";
import type {
  BuildCartInput,
  CompareInput,
  JsonSchema,
  SearchInput,
  StartCheckoutInput,
} from "./index.js";

/** Longest query string accepted. */
const MAX_QUERY_LENGTH = 300;
/** Longest id or shop string accepted before parsing. */
const MAX_ID_LENGTH = 300;
/** Most variants per compare call and lines per cart. */
export const MAX_ITEMS = 20;
/** Search page size bounds (CatalogSearchQuery.limit is 1 to 50). */
const LIMIT_MAX = 50;

/** The own enumerable fields of a plain object, or undefined for anything else. */
function record(value: unknown): Map<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const fields = new Map<string, unknown>();
  for (const key of Object.keys(value)) {
    const field: unknown = Object.getOwnPropertyDescriptor(value, key)?.value;
    fields.set(key, field);
  }
  return fields;
}

/** True when every key is allowed. */
function onlyKeys(fields: Map<string, unknown>, allowed: readonly string[]): boolean {
  for (const key of fields.keys()) if (!allowed.includes(key)) return false;
  return true;
}

function boundedString(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;
}

function list(value: unknown): readonly unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: readonly unknown[] = value;
  return items.length > 0 && items.length <= MAX_ITEMS ? items : undefined;
}

/**
 * Money from {"amount": "200.00", "currency": "USD"} through core's parseMoney. A typed
 * caller may also pass minorUnits; it must then equal the value parsed from amount.
 */
function money(value: unknown): Money | undefined {
  const fields = record(value);
  if (fields === undefined || !onlyKeys(fields, ["amount", "currency", "minorUnits"])) {
    return undefined;
  }
  const amount = fields.get("amount");
  if (typeof amount !== "string") return undefined;
  const parsed = parseMoney({ amount, currency: fields.get("currency") });
  if (!parsed.ok) return undefined;
  if (fields.has("minorUnits") && fields.get("minorUnits") !== parsed.value.minorUnits) {
    return undefined;
  }
  return parsed.value;
}

/** search input, or undefined. */
export function validateSearchInput(input: unknown): SearchInput | undefined {
  const fields = record(input);
  if (
    fields === undefined ||
    !onlyKeys(fields, ["query", "shop", "priceMax", "shipToCountry", "limit"])
  ) {
    return undefined;
  }
  const query = boundedString(fields.get("query"), MAX_QUERY_LENGTH);
  if (query === undefined) return undefined;
  let result: SearchInput = { query };
  if (fields.has("shop")) {
    const shop = boundedString(fields.get("shop"), MAX_ID_LENGTH);
    if (shop === undefined) return undefined;
    result = { ...result, shop };
  }
  if (fields.has("priceMax")) {
    const priceMax = money(fields.get("priceMax"));
    if (priceMax === undefined) return undefined;
    result = { ...result, priceMax };
  }
  if (fields.has("shipToCountry")) {
    const shipToCountry = boundedString(fields.get("shipToCountry"), 2);
    if (shipToCountry === undefined) return undefined;
    result = { ...result, shipToCountry };
  }
  if (fields.has("limit")) {
    const limit = fields.get("limit");
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > LIMIT_MAX) {
      return undefined;
    }
    result = { ...result, limit };
  }
  return result;
}

/** get_product input, or undefined. */
export function validateGetProductInput(input: unknown): { productId: string } | undefined {
  const fields = record(input);
  if (fields === undefined || !onlyKeys(fields, ["productId"])) return undefined;
  const productId = boundedString(fields.get("productId"), MAX_ID_LENGTH);
  return productId === undefined ? undefined : { productId };
}

function stringList(value: unknown): readonly string[] | undefined {
  const items = list(value);
  if (items === undefined) return undefined;
  const out: string[] = [];
  for (const item of items) {
    const id = boundedString(item, MAX_ID_LENGTH);
    if (id === undefined) return undefined;
    out.push(id);
  }
  return out;
}

/** compare input, or undefined. */
export function validateCompareInput(input: unknown): CompareInput | undefined {
  const fields = record(input);
  if (fields === undefined || !onlyKeys(fields, ["variantIds"])) return undefined;
  const variantIds = stringList(fields.get("variantIds"));
  return variantIds === undefined ? undefined : { variantIds };
}

/**
 * build_cart input, or undefined. A line's quantity, when present, must be a number; the
 * tool ignores it (the quantity comes from the buyer's prompt only).
 */
export function validateBuildCartInput(input: unknown): BuildCartInput | undefined {
  const fields = record(input);
  if (fields === undefined || !onlyKeys(fields, ["shop", "lines", "acceptConstraintGaps"])) {
    return undefined;
  }
  const shop = boundedString(fields.get("shop"), MAX_ID_LENGTH);
  const rawLines = list(fields.get("lines"));
  if (shop === undefined || rawLines === undefined) return undefined;
  const lines: { variantId: string; quantity?: number }[] = [];
  for (const raw of rawLines) {
    const line = record(raw);
    if (line === undefined || !onlyKeys(line, ["variantId", "quantity"])) return undefined;
    const variantId = boundedString(line.get("variantId"), MAX_ID_LENGTH);
    const quantity = line.get("quantity");
    if (variantId === undefined) return undefined;
    if (quantity !== undefined && typeof quantity !== "number") return undefined;
    lines.push(quantity === undefined ? { variantId } : { variantId, quantity });
  }
  const accept = fields.get("acceptConstraintGaps");
  if (accept !== undefined && typeof accept !== "boolean") return undefined;
  return accept === undefined ? { shop, lines } : { shop, lines, acceptConstraintGaps: accept };
}

/** start_checkout input, or undefined. */
export function validateStartCheckoutInput(input: unknown): StartCheckoutInput | undefined {
  const fields = record(input);
  if (fields === undefined || !onlyKeys(fields, ["cartRef"])) return undefined;
  const cartRef = boundedString(fields.get("cartRef"), MAX_ID_LENGTH);
  return cartRef === undefined ? undefined : { cartRef };
}

const moneySchema: JsonSchema = {
  type: "object",
  properties: {
    amount: { type: "string", description: 'Major-unit decimal, for example "200.00".' },
    currency: { type: "string", description: 'ISO 4217 code, for example "USD".' },
  },
  required: ["amount", "currency"],
  additionalProperties: false,
};

/** Input schemas sent to the model and to MCP hosts. They match the validators above. */
export const INPUT_SCHEMAS = {
  search: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1, maxLength: MAX_QUERY_LENGTH },
      shop: { type: "string", description: "A shop from an earlier result. Optional." },
      priceMax: moneySchema,
      shipToCountry: { type: "string", minLength: 2, maxLength: 2 },
      limit: { type: "integer", minimum: 1, maximum: LIMIT_MAX },
    },
    required: ["query"],
    additionalProperties: false,
  },
  get_product: {
    type: "object",
    properties: { productId: { type: "string" } },
    required: ["productId"],
    additionalProperties: false,
  },
  compare: {
    type: "object",
    properties: {
      variantIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_ITEMS },
    },
    required: ["variantIds"],
    additionalProperties: false,
  },
  build_cart: {
    type: "object",
    properties: {
      shop: { type: "string" },
      lines: {
        type: "array",
        minItems: 1,
        maxItems: MAX_ITEMS,
        items: {
          type: "object",
          properties: {
            variantId: { type: "string" },
            quantity: {
              type: "integer",
              description:
                "Ignored. Tote sets the quantity from the buyer's own request, 1 unless the buyer named one.",
            },
          },
          required: ["variantId"],
          additionalProperties: false,
        },
      },
      acceptConstraintGaps: { type: "boolean" },
    },
    required: ["shop", "lines"],
    additionalProperties: false,
  },
  start_checkout: {
    type: "object",
    properties: {
      cartRef: { type: "string", description: "The cartRef from an earlier build_cart result." },
    },
    required: ["cartRef"],
    additionalProperties: false,
  },
} as const satisfies Readonly<Record<string, JsonSchema>>;
