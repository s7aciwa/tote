// The tote web page (T-18, T-19, T-25). Two tabs:
// - Browse: posts the search box and filters to api/browse (catalog only, no model) and
//   shows one card per product, with "Load more" while there is a next page. Each card can
//   add one of its offers to a cart kept in page memory only (no storage). The cart panel
//   groups the picked offers by shop and opens each shop's cart through api/cart.
// - Ask: sends one request at a time to api/ask, shows the progress lines it streams
//   (NDJSON), then the answer, the notes, one card per compared offer with its constraint
//   marks, and the handoffs with "Go to cart" and "Go to checkout".
// Every value from the server, product text included, is set with textContent, never as
// markup. Image sources must be https://cdn.shopify.com/ and links https://, else they are
// left out. A merchant link (continue_url) is fetched only when the buyer clicks "Go to
// cart" or "Go to checkout", opened in a new tab, and never shown or kept on the page.
/* global document, fetch, TextDecoder, window */

const MARK = { met: "met", unmet: "UNMET", unknown: "unknown", deferred: "at checkout" };

const OUTCOME = {
  0: "",
  1: "No offer met every constraint.",
  2: "The configuration is missing or wrong. The progress lines above say what to fix.",
  3: "The run stopped with an error or at a limit. The progress lines above say why.",
};

/** An element with an optional class and text. */
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

const IMAGE_PREFIX = "https://cdn.shopify.com/";

const form = document.getElementById("ask");
const promptBox = document.getElementById("prompt");
const submit = document.getElementById("submit");
const errorLine = document.getElementById("error");
const progress = document.getElementById("progress");
const steps = document.getElementById("steps");
const result = document.getElementById("result");

function showError(message) {
  errorLine.textContent = message;
  errorLine.hidden = false;
}

function price(offer) {
  return offer.price === null ? "-" : `${offer.price.amount} ${offer.price.currency}`;
}

function verdict(offer) {
  return offer.outOfStock === true ? "out of stock" : offer.verdict;
}

function isString(value) {
  return typeof value === "string";
}

/** "Seller name, domain": the public domain, or "Shopify store" when there is none. */
function sellerLine(seller) {
  const name = seller !== null && seller !== undefined && isString(seller.name) ? seller.name : "";
  const domain =
    seller !== null && seller !== undefined && isString(seller.domain)
      ? seller.domain
      : "Shopify store";
  return name === "" ? domain : `${name}, ${domain}`;
}

function ratingLine(rating) {
  const count = typeof rating.count === "number" ? ` (${String(rating.count)} ratings)` : "";
  return `Rating ${String(rating.value)} / ${String(rating.scaleMax)}${count}`;
}

/**
 * One product card: image, then a body with title, price, seller, two-line description,
 * rating and a "View offer" link. info holds the server's card fields; extra nodes go
 * before the link.
 */
function productCard(title, priceText, info, extra) {
  const card = el("article", "card");
  const media = el("div", "card-media");
  const body = el("div", "card-body");
  card.append(media, body);
  const image = info.image;
  if (
    image !== null &&
    image !== undefined &&
    isString(image.url) &&
    image.url.startsWith(IMAGE_PREFIX)
  ) {
    const img = el("img");
    img.setAttribute("src", image.url);
    img.setAttribute("alt", isString(image.alt) ? image.alt : "");
    img.setAttribute("loading", "lazy");
    img.setAttribute("referrerpolicy", "no-referrer");
    media.append(img);
  } else {
    media.append(el("div", "no-image", "No image"));
  }
  body.append(
    el("h3", "title", title),
    el("p", "price", priceText),
    el("p", "seller", sellerLine(info.seller)),
  );
  if (isString(info.description) && info.description !== "") {
    body.append(el("p", "description", info.description));
  }
  if (info.rating !== null && info.rating !== undefined) {
    body.append(el("p", "rating", ratingLine(info.rating)));
  }
  for (const node of extra) body.append(node);
  if (isString(info.url) && info.url.startsWith("https://")) {
    const link = el("a", "offer-link", "View offer");
    link.setAttribute("href", info.url);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    body.append(link);
  }
  return card;
}

/** The cards of the compared offers, each with its verdict and one mark per constraint. */
function offerCards(view) {
  const grid = el("div", "cards");
  for (const offer of view.offers) {
    const info = offer.card ?? { seller: { name: null, domain: null } };
    const marks = el("ul", "marks");
    view.constraints.forEach((constraint, index) => {
      const check = offer.checks[index];
      const item =
        check === undefined
          ? el("li", "", `${constraint.label}: -`)
          : el("li", check.status, `${constraint.label}: ${MARK[check.status] ?? check.status}`);
      if (check !== undefined) item.setAttribute("title", check.evidence);
      marks.append(item);
    });
    const extra = [el("p", "verdict", `Verdict: ${verdict(offer)}`)];
    if (view.constraints.length > 0) extra.push(marks);
    grid.append(productCard(offer.title ?? "(not shown)", price(offer), info, extra));
  }
  return grid;
}

/** A host name a top shops link may point at: letters, digits, dots and hyphens only. */
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

function plural(count, word) {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * Fills a "Top shops" box (T-28) with at most three shops, or hides it when there are none.
 * view is { offersChecked, shops: [{ name, domain, matching, confirmed }] }. The name is
 * store text, set as text; the only link is https://<public domain>, in a new tab.
 */
function fillTopShops(box, view, mode) {
  box.replaceChildren();
  const shops = view !== null && view !== undefined && Array.isArray(view.shops) ? view.shops : [];
  if (shops.length === 0) {
    box.hidden = true;
    return;
  }
  const checked = plural(Number(view.offersChecked) || 0, "offer");
  box.append(
    el("h2", "section-title", "Top shops"),
    el(
      "p",
      "top-shops__scope",
      mode === "ask"
        ? `Most matching offers in the ${checked} Tote checked in this run, not the whole catalog.`
        : `Most offers in the ${checked} shown, not the whole catalog.`,
    ),
  );
  const list = el("ol", "top-shops__list");
  for (const shop of shops.slice(0, 3)) {
    const item = el("li", "top-shop");
    const domain = isString(shop.domain) && DOMAIN.test(shop.domain) ? shop.domain : null;
    const name = isString(shop.name) && shop.name.trim() !== "" ? shop.name : null;
    if (name !== null || domain === null) {
      item.append(el("span", "top-shop__name", name ?? "Shopify store"));
    }
    if (domain !== null) {
      const link = el("a", "top-shop__link", domain);
      link.setAttribute("href", `https://${domain}`);
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
      item.append(link);
    }
    const confirmed = Number(shop.confirmed) || 0;
    item.append(
      el(
        "span",
        "top-shop__count",
        mode === "ask"
          ? `${plural(Number(shop.matching) || 0, "matching offer")}, ${String(confirmed)} ${confirmed === 1 ? "meets" : "meet"} every constraint${shop.pendingShipping === true ? " (shipping is checked at the cart)" : ""}`
          : plural(Number(shop.matching) || 0, "offer"),
      ),
    );
    list.append(item);
  }
  box.append(list);
  box.hidden = false;
}

/** A hidden error line for a box, shown by openMerchantTab. */
function errorSlot() {
  const line = el("p", "error");
  line.setAttribute("role", "alert");
  line.hidden = true;
  return line;
}

/**
 * Fetches one merchant link from the server. Resolves with the https URL, or rejects with
 * an Error whose message is the server's fixed text.
 */
async function fetchLink(route, payload) {
  let response;
  try {
    response = await fetch(route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error("The connection to tote web was lost. Is it still running?");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      isString(body.error) ? body.error : `The request failed (HTTP ${String(response.status)}).`,
    );
  }
  if (!isString(body.url) || !body.url.startsWith("https://")) {
    throw new Error("The store sent no usable link.");
  }
  return body.url;
}

/**
 * One click, one merchant tab. The blank tab opens synchronously in the click handler, so
 * the browser counts it as the buyer's own action, and loses its opener at once (the same
 * effect as rel noopener, which window.open cannot ask for without losing the tab). Then
 * the link is fetched and the tab goes there; on any failure the tab is closed and the
 * error shown in the error line. The link itself is never put on the page.
 */
function openMerchantTab(button, error, route, payload) {
  error.hidden = true;
  const tab = window.open("about:blank", "_blank");
  if (tab === null || tab === undefined) {
    error.textContent =
      "The browser blocked the new tab. Allow pop-ups for this page and try again.";
    error.hidden = false;
    return Promise.resolve();
  }
  tab.opener = null;
  button.disabled = true;
  return fetchLink(route, payload)
    .then((url) => {
      tab.location.replace(url);
    })
    .catch((failure) => {
      tab.close();
      error.textContent =
        failure instanceof Error ? failure.message : "The link could not be loaded.";
      error.hidden = false;
    })
    .finally(() => {
      button.disabled = false;
    });
}

/** A button that opens one handoff of a run in a new tab. */
function handoffButton(label, className, run, ref, error) {
  const button = el("button", className, label);
  button.setAttribute("type", "button");
  button.addEventListener("click", () => {
    void openMerchantTab(button, error, "api/handoff", { run, handoff: ref });
  });
  return button;
}

/** One handoff: "Go to cart" for the cart, "Go to checkout" when there is a checkout. */
function handoffBox(run, handoff) {
  const box = el("div", "handoff");
  box.append(el("p", "handoff-text", `${handoff.shop}: ${handoff.action}.`));
  const actions = el("div", "handoff-actions");
  const error = errorSlot();
  const checkout = handoff.kind !== "cart";
  const cartRef = checkout ? handoff.cartHandoff : handoff.handoff;
  if (isString(cartRef)) {
    const className = checkout ? "btn btn--secondary" : "btn btn--primary";
    actions.append(handoffButton("Go to cart", className, run, cartRef, error));
  }
  if (checkout) {
    actions.append(
      handoffButton("Go to checkout", "btn btn--primary", run, handoff.handoff, error),
    );
  }
  box.append(actions, error);
  return box;
}

/** Shows the finished run. */
function showResult(event) {
  result.replaceChildren();
  const outcome = OUTCOME[event.code] ?? "";
  if (outcome !== "") result.append(el("p", event.code === 1 ? "notice" : "error", outcome));
  const view = event.view;
  if (view === undefined) {
    result.hidden = false;
    return;
  }
  if (view.answer.trim() !== "") {
    result.append(el("h2", "section-title", "Answer"), el("p", "answer", view.answer.trim()));
  }
  result.append(el("h2", "section-title", "Constraints Tote checks"));
  if (view.constraints.length === 0) {
    result.append(el("p", "muted", "None read from the request."));
  } else {
    const list = el("ol", "chips");
    for (const constraint of view.constraints) list.append(el("li", "", constraint.label));
    result.append(list);
  }
  if (view.notes.length > 0) {
    const notes = el("ul", "notes");
    for (const note of view.notes) notes.append(el("li", "", note));
    result.append(el("h2", "section-title", "Notes"), notes);
  }
  if (view.topShops !== null && view.topShops !== undefined) {
    const box = el("section", "top-shops");
    box.setAttribute("aria-label", "Top shops");
    fillTopShops(box, view.topShops, "ask");
    if (!box.hidden) result.append(box);
  }
  result.append(el("h2", "section-title", "Offers compared"));
  if (view.offers.length === 0) result.append(el("p", "muted", "No offers were compared."));
  else result.append(offerCards(view));
  if (view.handoffs.length > 0) {
    result.append(el("h2", "section-title", "Next step"));
    for (const handoff of view.handoffs) result.append(handoffBox(event.run, handoff));
  }
  result.hidden = false;
}

/** Shows one streamed event. Returns true for the events that end a run: result and error. */
function handleEvent(event) {
  if (event.type === "progress") steps.append(el("li", "step", event.text));
  else if (event.type === "error") showError(event.message);
  else if (event.type === "result") showResult(event);
  return event.type === "result" || event.type === "error";
}

/** Sends the request and handles the NDJSON lines as they arrive. */
async function ask(prompt) {
  const response = await fetch("api/ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    showError(body.error ?? `The request failed (HTTP ${String(response.status)}).`);
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let ended = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    let end = pending.indexOf("\n");
    while (end >= 0) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (line.trim() !== "" && handleEvent(JSON.parse(line))) ended = true;
      end = pending.indexOf("\n");
    }
  }
  // The stream closed without a result or an error line, for example a cut connection.
  if (!ended) showError("The run ended without a result.");
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const prompt = promptBox.value.trim();
  if (prompt === "") return;
  errorLine.hidden = true;
  steps.replaceChildren();
  result.replaceChildren();
  result.hidden = true;
  progress.hidden = false;
  progress.className = "progress is-running";
  submit.disabled = true;
  ask(prompt)
    .catch(() => {
      showError("The connection to tote web was lost. Is it still running?");
    })
    .finally(() => {
      progress.className = "progress";
      submit.disabled = false;
    });
});

// Tabs.
const tabs = {
  browse: {
    tab: document.getElementById("tab-browse"),
    panel: document.getElementById("browse-panel"),
  },
  ask: { tab: document.getElementById("tab-ask"), panel: document.getElementById("ask-panel") },
};

function showTab(name) {
  for (const [key, { tab, panel }] of Object.entries(tabs)) {
    tab.setAttribute("aria-selected", key === name ? "true" : "false");
    panel.hidden = key !== name;
  }
}

tabs.browse.tab.addEventListener("click", () => showTab("browse"));
tabs.ask.tab.addEventListener("click", () => showTab("ask"));

// Browse mode.
const browseForm = document.getElementById("browse");
const queryBox = document.getElementById("query");
const maxPriceBox = document.getElementById("max-price");
const currencyBox = document.getElementById("currency");
const shipsToBox = document.getElementById("ships-to");
const browseSubmit = document.getElementById("browse-submit");
const browseError = document.getElementById("browse-error");
const browseStatus = document.getElementById("browse-status");
const cards = document.getElementById("cards");
const more = document.getElementById("more");
const browseShops = document.getElementById("browse-shops");

/** The cards of the current search, all pages, in page memory only (never stored). */
let loaded = [];

/**
 * Top shops of the cards shown (T-28). Mirrors topShopsOf in packages/agent/src/shops.ts
 * (a test checks both rank the same fixture alike): every distinct offer counts once in
 * offersChecked; an offer with a shop matches unless its structured availability is false;
 * ranked by matching offers, then name (case-insensitive), then shop.
 */
function browseTally(list) {
  const seen = new Set();
  const shops = new Map();
  for (const card of list) {
    for (const variant of Array.isArray(card.variants) ? card.variants : []) {
      if (!isString(variant.variantId) || seen.has(variant.variantId)) continue;
      seen.add(variant.variantId);
      if (!isString(variant.shop)) continue;
      const seller = variant.seller ?? {};
      const tally = shops.get(variant.shop) ?? {
        shop: variant.shop,
        name: null,
        domain: null,
        matching: 0,
        confirmed: 0,
      };
      if (tally.name === null && isString(seller.name) && seller.name.trim() !== "") {
        tally.name = seller.name;
      }
      if (tally.domain === null && isString(seller.domain)) tally.domain = seller.domain;
      if (variant.available !== false) {
        tally.matching += 1;
        tally.confirmed += 1;
      }
      shops.set(variant.shop, tally);
    }
  }
  const raw = (tally) => tally.name ?? tally.domain ?? tally.shop;
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const ranked = [...shops.values()]
    .filter((tally) => tally.matching > 0)
    .sort(
      (a, b) =>
        b.matching - a.matching ||
        order(raw(a).toLowerCase(), raw(b).toLowerCase()) ||
        order(raw(a), raw(b)) ||
        order(a.shop, b.shop),
    );
  return { offersChecked: seen.size, shops: ranked.slice(0, 3) };
}

/** The search the shown cards belong to, and the cursor of its next page. */
let search = null;
let nextCursor = null;

function browseCard(card) {
  const offers = card.offerCount > 1 ? ` (${String(card.offerCount)} offers)` : "";
  return productCard(card.title, `${price(card)}${offers}`, card, [addControls(card)]);
}

// The Browse cart: picked offers in page memory only, never stored. Each shop gets its own
// merchant cart through api/cart, which accepts only offers api/browse returned.
const cartPanel = document.getElementById("cart");
const cartSummary = document.getElementById("cart-summary");
const cartGroups = document.getElementById("cart-groups");

/** Smallest and largest quantity of one line, as the server accepts it. */
const MIN_QUANTITY = 1;
const MAX_QUANTITY = 10;

/** Picked offers by variant id, in the order first added. */
const picked = new Map();

/** Whether an offer from a card can go in a cart: it names a shop and is not sold out. */
function cartable(variant) {
  return (
    variant !== null &&
    typeof variant === "object" &&
    isString(variant.variantId) &&
    isString(variant.shop) &&
    variant.available !== false &&
    variant.price !== null &&
    typeof variant.price === "object" &&
    isString(variant.price.amount) &&
    isString(variant.price.currency)
  );
}

/** The text of one offer in a card's variant select. */
function variantText(variant) {
  const parts = [variant.label, price(variant), sellerLine(variant.seller)];
  if (variant.available === false) parts.push("out of stock");
  else if (!isString(variant.shop)) parts.push("cannot be added");
  return parts.join(", ");
}

/** A quantity stepper from MIN_QUANTITY to MAX_QUANTITY. Returns its node and a reader. */
function stepper(label) {
  let quantity = MIN_QUANTITY;
  const box = el("div", "stepper");
  const less = el("button", "step-btn", "-");
  const value = el("output", "step-value", String(quantity));
  const more = el("button", "step-btn", "+");
  less.setAttribute("type", "button");
  more.setAttribute("type", "button");
  less.setAttribute("aria-label", `Fewer: ${label}`);
  more.setAttribute("aria-label", `More: ${label}`);
  value.setAttribute("aria-live", "polite");
  const set = (next) => {
    quantity = Math.min(MAX_QUANTITY, Math.max(MIN_QUANTITY, next));
    value.textContent = String(quantity);
    less.disabled = quantity === MIN_QUANTITY;
    more.disabled = quantity === MAX_QUANTITY;
  };
  less.addEventListener("click", () => set(quantity - 1));
  more.addEventListener("click", () => set(quantity + 1));
  set(quantity);
  box.append(less, value, more);
  return { node: box, read: () => quantity, reset: () => set(MIN_QUANTITY) };
}

/**
 * "Add to cart" for one card: a variant select when the product has several offers, a
 * quantity stepper and the button. A card without a cartable offer says why instead.
 */
function addControls(card) {
  const variants = Array.isArray(card.variants) ? card.variants : [];
  const box = el("div", "add");
  const usable = variants.filter(cartable);
  if (usable.length === 0) {
    box.append(el("p", "muted add-none", "Cannot be added to a cart here."));
    return box;
  }
  let select = null;
  if (variants.length > 1) {
    const label = el("label", "add-label", "Option");
    select = el("select", "add-select");
    for (const variant of variants) {
      const option = el("option", "", variantText(variant));
      option.setAttribute("value", isString(variant.variantId) ? variant.variantId : "");
      if (!cartable(variant)) option.disabled = true;
      select.append(option);
    }
    select.value = usable[0].variantId;
    label.append(select);
    box.append(label);
  }
  const quantity = stepper(card.title);
  const add = el("button", "btn btn--secondary add-btn", "Add to cart");
  add.setAttribute("type", "button");
  add.addEventListener("click", () => {
    const id = select === null ? usable[0].variantId : select.value;
    const variant = usable.find((one) => one.variantId === id);
    if (variant === undefined) return;
    addToCart(card, variant, quantity.read());
    quantity.reset();
  });
  box.append(quantity.node, add);
  return box;
}

/** Adds an offer, or more of it, up to MAX_QUANTITY. */
function addToCart(card, variant, quantity) {
  const known = picked.get(variant.variantId);
  const total = Math.min(MAX_QUANTITY, (known === undefined ? 0 : known.quantity) + quantity);
  picked.set(variant.variantId, {
    variantId: variant.variantId,
    title: card.title,
    label: card.variants.length > 1 ? variant.label : null,
    price: variant.price,
    seller: variant.seller,
    shop: variant.shop,
    quantity: total,
  });
  renderCart();
}

/** A decimal amount as an integer of minor units at scale digits, or null if not plain. */
function toMinor(amount, scale) {
  if (!/^\d+(\.\d+)?$/.test(amount)) return null;
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
}

/** An integer of minor units at scale digits as a decimal amount. */
function fromMinor(minor, scale) {
  if (scale === 0) return minor.toString();
  const digits = minor.toString().padStart(scale + 1, "0");
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

/**
 * The subtotal of lines per currency, exact, never converted: "179.98 USD, 12.00 EUR".
 * A currency with an amount that is not a plain decimal shows as "unknown".
 */
function subtotalText(lines) {
  const byCurrency = new Map();
  for (const line of lines) {
    const list = byCurrency.get(line.price.currency) ?? [];
    list.push(line);
    byCurrency.set(line.price.currency, list);
  }
  const parts = [];
  for (const [currency, list] of byCurrency) {
    const scale = Math.max(
      ...list.map((line) => {
        const dot = line.price.amount.indexOf(".");
        return dot < 0 ? 0 : line.price.amount.length - dot - 1;
      }),
    );
    let sum = BigInt(0);
    let known = true;
    for (const line of list) {
      const minor = toMinor(line.price.amount, scale);
      if (minor === null) known = false;
      else sum += minor * BigInt(line.quantity);
    }
    parts.push(known ? `${fromMinor(sum, scale)} ${currency}` : `unknown ${currency}`);
  }
  return parts.join(", ");
}

/** The picked offers grouped by shop, in the order each shop was first picked. */
function groupsByShop() {
  const groups = new Map();
  for (const line of picked.values()) {
    const group = groups.get(line.shop) ?? { shop: line.shop, seller: line.seller, lines: [] };
    group.lines.push(line);
    groups.set(line.shop, group);
  }
  return [...groups.values()];
}

/** The seller as a button names it: the name, else the public domain, else "Shopify store". */
function sellerName(seller) {
  if (seller !== null && seller !== undefined && isString(seller.name) && seller.name !== "") {
    return seller.name;
  }
  return sellerLine(seller);
}

/** One shop's part of the cart panel. */
function shopBox(group) {
  const box = el("section", "cart-shop");
  box.append(el("h3", "cart-seller", sellerLine(group.seller)));
  const list = el("ul", "cart-lines");
  for (const line of group.lines) {
    const item = el("li", "cart-line");
    const name = line.label === null ? line.title : `${line.title} (${line.label})`;
    item.append(
      el("span", "cart-name", name),
      el("span", "cart-qty", `${String(line.quantity)} x ${price(line)}`),
    );
    const remove = el("button", "btn-link cart-remove", "Remove");
    remove.setAttribute("type", "button");
    remove.setAttribute("aria-label", `Remove ${name}`);
    remove.addEventListener("click", () => {
      picked.delete(line.variantId);
      renderCart();
    });
    item.append(remove);
    list.append(item);
  }
  const error = errorSlot();
  const go = el("button", "btn btn--primary", `Go to cart at ${sellerName(group.seller)}`);
  go.setAttribute("type", "button");
  go.addEventListener("click", () => {
    void openMerchantTab(go, error, "api/cart", {
      shop: group.shop,
      lines: group.lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity })),
    });
  });
  const foot = el("div", "cart-foot");
  foot.append(el("p", "cart-subtotal", `Subtotal: ${subtotalText(group.lines)}`), go);
  box.append(list, foot, error);
  return box;
}

/** Redraws the cart panel from the picked offers. */
function renderCart() {
  const lines = [...picked.values()];
  cartPanel.hidden = lines.length === 0;
  const units = lines.reduce((sum, line) => sum + line.quantity, 0);
  const groups = groupsByShop();
  const shops = groups.length === 1 ? "1 shop" : `${String(groups.length)} shops`;
  cartSummary.textContent = `${String(units)} ${units === 1 ? "item" : "items"} from ${shops}. Each shop has its own cart; prices are not converted.`;
  cartGroups.replaceChildren(...groups.map(shopBox));
}

/** How many placeholder cards the first page of a search shows while it loads. */
const SKELETONS = 6;

/** A grey placeholder card, hidden from assistive technology, shown while a search loads. */
function skeletonCard() {
  const card = el("div", "skeleton");
  card.setAttribute("aria-hidden", "true");
  card.append(el("div", "skeleton-media"), el("div", "skeleton-line"), el("div", "skeleton-line"));
  return card;
}

/** Fetches one page of the current search and appends its cards. */
async function loadPage(cursor) {
  browseError.hidden = true;
  browseSubmit.disabled = true;
  more.disabled = true;
  browseStatus.textContent = "Searching...";
  if (cursor === null) {
    cards.replaceChildren(...Array.from({ length: SKELETONS }, skeletonCard));
  }
  try {
    const response = await fetch("api/browse", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(cursor === null ? search : { ...search, cursor }),
    });
    const body = await response.json().catch(() => ({}));
    if (cursor === null) cards.replaceChildren();
    if (!response.ok || !Array.isArray(body.cards)) {
      browseError.textContent =
        body.error ?? `The search failed (HTTP ${String(response.status)}).`;
      browseError.hidden = false;
      browseStatus.textContent = "";
      return;
    }
    for (const card of body.cards) cards.append(browseCard(card));
    loaded = cursor === null ? [...body.cards] : [...loaded, ...body.cards];
    fillTopShops(browseShops, browseTally(loaded), "browse");
    nextCursor = isString(body.nextCursor) ? body.nextCursor : null;
    more.hidden = nextCursor === null;
    const shown = cards.children.length;
    browseStatus.textContent =
      shown === 0 ? "No products found." : `${String(shown)} products shown.`;
  } catch {
    if (cursor === null) cards.replaceChildren();
    browseError.textContent = "The connection to tote web was lost. Is it still running?";
    browseError.hidden = false;
    browseStatus.textContent = "";
  } finally {
    browseSubmit.disabled = false;
    more.disabled = false;
  }
}

browseForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const query = queryBox.value.trim();
  if (query === "") return;
  search = { query };
  for (const [name, box] of [
    ["maxPrice", maxPriceBox],
    ["currency", currencyBox],
    ["shipsTo", shipsToBox],
  ]) {
    const value = box.value.trim();
    if (value !== "") search[name] = value;
  }
  cards.replaceChildren();
  more.hidden = true;
  nextCursor = null;
  loaded = [];
  fillTopShops(browseShops, null, "browse");
  void loadPage(null);
});

more.addEventListener("click", () => {
  if (search !== null && nextCursor !== null) void loadPage(nextCursor);
});
