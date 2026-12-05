// End-to-end suite (T-13): the real `tote ask` CLI and the real tote-mcp binary as child
// processes, against e2e/fake-server.mjs on 127.0.0.1 (Shopify token, catalog and shop UCP
// endpoints, and a scripted OpenRouter model). Offline: e2e/preload.mjs routes every
// outside call of the children to the fake and refuses anything else. Run: pnpm e2e.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import process from "node:process";
import { after, describe, it } from "node:test";
import { URL } from "node:url";
import { CONTINUE_PREFIX, SENTINEL, startFake, variant } from "./fake-server.mjs";
import {
  BUYER_IP,
  childEnv,
  CLIENT_SECRET,
  MCP_BIN,
  OPENROUTER_KEY,
  PRELOAD,
  ROOT,
  runCli,
} from "./helpers.mjs";

const SDK = join(
  ROOT,
  "packages",
  "mcp",
  "node_modules",
  "@modelcontextprotocol",
  "sdk",
  "dist",
  "esm",
);
const { Client } = await import(join(SDK, "client", "index.js"));
const { StdioClientTransport } = await import(join(SDK, "client", "stdio.js"));

const SHOP = "e2e-shoes.myshopify.com";
const SHOES = "running shoes size EU 43 under 120 EUR";
const vid = (id) => `gid://shopify/ProductVariant/${id}`;

/** Two products: two EU 43 offers under 120 EUR, and one EU 44 offer. */
function shoes() {
  return [
    {
      id: "gid://shopify/p/1",
      title: "E2E Runner",
      variants: [
        variant({ id: "4301", title: "Black / 43", amount: 11500, size: "43", shop: SHOP }),
        variant({ id: "4401", title: "Black / 44", amount: 11500, size: "44", shop: SHOP }),
      ],
    },
    {
      id: "gid://shopify/p/2",
      title: "E2E Trail",
      variants: [
        variant({ id: "4302", title: "Blue / 43", amount: 11900, size: "EU 43", shop: SHOP }),
      ],
    },
  ];
}

const fakes = [];
async function fake(scenario) {
  const started = await startFake({ query: "running shoes", checkout: true, ...scenario });
  fakes.push(started);
  return started;
}
after(async () => {
  await Promise.all(fakes.map((f) => f.close()));
});

const tools = (f) => f.calls.filter((c) => c.tool !== "model").map((c) => c.tool);
const count = (f, tool) => tools(f).filter((t) => t === tool).length;

/** No secret of any kind in a text: continue_url, checkout key, tokens, secret, buyer IP. */
function assertNoSecrets(text, label) {
  assert.ok(!text.includes(SENTINEL), `${label} contains a sentinel secret`);
  assert.ok(!text.includes(BUYER_IP), `${label} contains the buyer IP`);
  assert.ok(!text.includes(CLIENT_SECRET), `${label} contains the client secret`);
  assert.ok(!text.includes(OPENROUTER_KEY), `${label} contains the model key`);
}

describe("tote ask (CLI child process)", () => {
  it("(a) shoes EU 43 under 120 EUR --ships-to PL reaches checkout with satisfies_pending_shipping", async () => {
    const f = await fake({ products: shoes() });
    const run = await runCli(["ask", SHOES, "--ships-to", "PL"], childEnv(f.port));
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(tools(f), ["token", "search_catalog", "create_cart", "create_checkout"]);
    const search = f.calls.find((c) => c.tool === "search_catalog");
    assert.ok(JSON.stringify(search.args).includes('"address_country":"PL"'));
    assert.match(run.stdout, /satisfies_pending_shipping\s+at checkout\s+met\s+met/);
    assert.match(run.stdout, /Delivery to your country is confirmed by the merchant/);
    assert.match(run.stdout, /finish at the merchant/);
    assert.match(run.stdout, /Link hidden because stdout is not a terminal/);
    assertNoSecrets(run.stdout, "stdout");
    assertNoSecrets(run.stderr, "stderr");
  });

  it("(b) out of stock, then the next offer", async () => {
    const f = await fake({ products: shoes(), outOfStock: new Set([vid("4301")]) });
    const run = await runCli(["ask", SHOES, "--ships-to", "PL"], childEnv(f.port));
    assert.equal(run.code, 0, run.stderr);
    assert.equal(count(f, "create_cart"), 2);
    assert.equal(count(f, "cancel_cart"), 1);
    assert.equal(count(f, "create_checkout"), 1);
    const carted = f.calls
      .filter((c) => c.tool === "create_cart")
      .map((c) => c.args.cart.line_items[0].item.id);
    assert.deepEqual(carted, [vid("4301"), vid("4302")]);
    assert.match(run.stdout, /out of stock/);
    assert.match(run.stdout, /finish at the merchant/);
    assertNoSecrets(run.stdout + run.stderr, "output");
  });

  it("(c) address_undeliverable drops the offer and the next one is checked out", async () => {
    const f = await fake({ products: shoes(), undeliverable: new Set([vid("4301")]) });
    const run = await runCli(["ask", SHOES, "--ships-to", "PL"], childEnv(f.port));
    assert.equal(run.code, 0, run.stderr);
    assert.equal(count(f, "create_checkout"), 2);
    assert.equal(count(f, "cancel_checkout"), 1);
    assert.equal(count(f, "cancel_cart"), 1);
    assert.match(run.stderr, /the store cannot deliver one cart to your address/);
    // The dropped offer's final row: ships-to UNMET, verdict violates (T-05g).
    const rows = run.stdout.split("\n").filter((line) => line.includes(SHOP));
    const runner43 = rows.filter(
      (row) => row.startsWith("E2E Runner") && /UNMET\s+met\s+met/.test(row),
    );
    assert.equal(runner43.length, 1, rows.join("\n"));
    assert.match(runner43[0], /violates\s+UNMET\s+met\s+met/);
    assert.match(run.stdout, /E2E Trail .*satisfies_pending_shipping\s+at checkout\s+met\s+met/);
    // One handoff: the second offer's checkout.
    assert.equal((run.stdout.match(/finish at the merchant/g) ?? []).length, 1);
    const checkouts = f.calls.filter((c) => c.tool === "create_checkout").length;
    assert.equal(checkouts, 2);
    assertNoSecrets(run.stdout + run.stderr, "output");
  });

  it("(e) the checkout link appears only with --show-handoff, on stdout only", async () => {
    const f = await fake({ products: shoes() });
    const run = await runCli(
      ["ask", SHOES, "--ships-to", "PL", "--show-handoff"],
      childEnv(f.port),
    );
    assert.equal(run.code, 0, run.stderr);
    assert.ok(run.stdout.includes(CONTINUE_PREFIX), "the link is printed");
    assertNoSecrets(run.stderr, "stderr");
    const withoutLink = run.stdout.split(CONTINUE_PREFIX).join("");
    assert.ok(!withoutLink.includes(BUYER_IP) && !withoutLink.includes(CLIENT_SECRET));
    const json = await runCli(
      ["ask", SHOES, "--ships-to", "PL", "--json", "--show-handoff"],
      childEnv(f.port),
    );
    assertNoSecrets(json.stdout + json.stderr, "--json output");
  });
});

describe("tote --help (T-13 item 3)", () => {
  it("describes --ships-to the way the output shows it", async () => {
    const run = await runCli(["--help"], childEnv(1));
    assert.equal(run.code, 0);
    const text = run.stdout.slice(
      run.stdout.indexOf("--ships-to"),
      run.stdout.indexOf("--max-steps"),
    );
    assert.ok(text.includes('"at checkout"'), text);
    assert.ok(text.includes("satisfies_pending_shipping"), text);
    assert.ok(!text.includes("unknown"), text);
  });
});

describe("tote-mcp (stdio child process, MCP SDK client)", () => {
  it("(d) start_request, search, compare, build_cart, start_checkout, buyer_link page 303", async () => {
    const f = await fake({ products: shoes() });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", PRELOAD, MCP_BIN],
      env: childEnv(f.port),
      cwd: ROOT,
      stderr: "pipe",
    });
    let stderr = "";
    transport.stderr?.on("data", (chunk) => (stderr += chunk));
    const client = new Client({ name: "e2e-host", version: "0.0.0" });
    await client.connect(transport);
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      return { envelope: JSON.parse(result.content[0].text), raw: JSON.stringify(result) };
    };
    try {
      const listed = await client.listTools();
      assert.deepEqual(
        listed.tools.map((t) => t.name),
        ["start_request", "search", "get_product", "compare", "build_cart", "start_checkout"],
      );
      const started = await call("start_request", { request: SHOES });
      assert.equal(started.envelope.task.constraints.length, 2);
      const searched = await call("search", { query: "running shoes", shipToCountry: "PL" });
      const ids = searched.envelope.untrusted_data.candidates.flatMap((c) =>
        c.variants.map((v) => v.variantId),
      );
      const compared = await call("compare", { variantIds: ids });
      const verdicts = Object.fromEntries(
        compared.envelope.untrusted_data.results.map((r) => [r.variantId, r.verdict]),
      );
      assert.equal(verdicts[vid("4301")], "satisfies");
      assert.equal(verdicts[vid("4401")], "violates");
      const cart = await call("build_cart", { shop: SHOP, lines: [{ variantId: vid("4301") }] });
      assert.equal(cart.envelope.ok, true);
      const checkout = await call("start_checkout", {
        cartRef: cart.envelope.untrusted_data.cartRef,
      });
      assert.equal(checkout.envelope.untrusted_data.outcome, "escalation");
      const link = checkout.envelope.buyer_link.url;
      assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/handoff\/[A-Za-z0-9_-]{43}$/);
      for (const raw of [started.raw, searched.raw, compared.raw, cart.raw, checkout.raw]) {
        assertNoSecrets(raw, "tool result");
      }

      const page = await globalThis.fetch(link);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.ok(html.includes(SHOP) && !html.includes(SENTINEL));
      const origin = new URL(link).origin;
      const foreign = await globalThis.fetch(link, {
        method: "POST",
        headers: { origin: "http://evil.example" },
        redirect: "manual",
      });
      assert.equal(foreign.status, 403);
      const opened = await globalThis.fetch(link, {
        method: "POST",
        headers: { origin },
        redirect: "manual",
      });
      assert.equal(opened.status, 303);
      assert.ok(String(opened.headers.get("location")).startsWith(CONTINUE_PREFIX));
      const reused = await globalThis.fetch(link, {
        method: "POST",
        headers: { origin },
        redirect: "manual",
      });
      assert.equal(reused.status, 404);
    } finally {
      await client.close();
    }
    assertNoSecrets(stderr, "tote-mcp stderr");
  });
});
