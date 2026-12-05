// T-13b: the model must never estimate, convert or compare prices across currencies. A
// scripted model cannot check what a real model writes, so this checks the fixed rule.
import { describe, expect, it } from "vitest";
import { extractConstraints, SYSTEM_PROMPT } from "../src/index.js";

describe("system prompt: no currency guesses", () => {
  it("forbids estimates, conversions and comparisons across currencies", () => {
    expect(SYSTEM_PROMPT).toContain(
      "Never estimate, convert or compare prices across currencies, not even as a labeled estimate or with an approximate exchange rate.",
    );
  });

  it("tells the model to say Tote does not convert and to suggest the listed currency", () => {
    expect(SYSTEM_PROMPT).toContain("say that Tote does not convert currencies");
    expect(SYSTEM_PROMPT).toContain(
      "suggest the buyer restate the budget in the currency most offers are listed in, naming that currency",
    );
  });
});

describe("scripts/demo.sh prompts parse as intended (T-13b)", () => {
  const cases: readonly [string, unknown[]][] = [
    [
      "running shoes size EU 43 under 120 EUR, put the best one in a cart and start checkout",
      [
        { kind: "max_price", currency: "EUR", amount: "120.00" },
        { kind: "variant_option", name: "Size", value: "43", system: "EU" },
      ],
    ],
    [
      "a reusable water bottle under 120 PLN, put the cheapest one in a cart and start checkout",
      [{ kind: "max_price", currency: "PLN", amount: "120.00" }],
    ],
    [
      "running shoes size EU 43 under 10 EUR",
      [
        { kind: "max_price", currency: "EUR", amount: "10.00" },
        { kind: "variant_option", name: "Size", value: "43", system: "EU" },
      ],
    ],
  ];
  for (const [prompt, wanted] of cases) {
    it(prompt, () => {
      const extraction = extractConstraints({ prompt });
      const got = extraction.constraints.map((c) =>
        c.kind === "max_price"
          ? { kind: c.kind, currency: c.max.currency, amount: c.max.amount }
          : c,
      );
      expect(got).toEqual(wanted);
      expect(extraction.quantity).toBe(1);
      expect(extraction.notes).toEqual([]);
    });
  }
});

describe("system prompt: answer polish from the live demo (T-13c)", () => {
  it("keeps handoff and cart references out of the buyer's answer", () => {
    expect(SYSTEM_PROMPT).toContain(
      "Handoff references (handoff_...) and cart references (cart_...) are for tool calls only: never print them to the buyer.",
    );
    expect(SYSTEM_PROMPT).toContain("say that the checkout link is shown below");
    expect(SYSTEM_PROMPT).not.toContain("give the handoff reference");
    expect(SYSTEM_PROMPT).not.toContain("mention it in your final answer");
  });

  it("takes verdicts only from compare", () => {
    expect(SYSTEM_PROMPT).toContain("Verdicts come only from compare");
    expect(SYSTEM_PROMPT).toContain(
      "if you did not call compare for an offer, say that the offer was not checked",
    );
  });
});
