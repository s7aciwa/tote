import { describe, expect, it } from "vitest";
import { extractConstraints, type AgentRunOptions, type RunAgent } from "@tote/agent";
import { fakeUcpClient } from "@tote/core/testing";
import { createOwnerRuntime, readBotConfig, type ModelRegistry } from "../src/index.js";
import { answered, captureLog, fakeRegistry, ownerEnv, unusedModel } from "./helpers.js";

describe("createOwnerRuntime", () => {
  it("passes the owner's words through, denies overrides, and adds ship_to from the env", async () => {
    const env = ownerEnv({ TOTE_SHIPS_TO: "PL" });
    const config = readBotConfig(env);
    expect(config.ok).toBe(true);
    if (!config.ok) return;

    const seen: AgentRunOptions[] = [];
    const agent: RunAgent = (options) => {
      seen.push(options);
      return Promise.resolve(answered("Two wool hats."));
    };
    const captured = captureLog();
    const runtime = createOwnerRuntime(config.value, {
      env,
      log: captured.log,
      createClient: () => fakeUcpClient({}),
      models: fakeRegistry(unusedModel()),
      agent,
    });

    const prompt = "wool hats, quantity 2, under 40.00 USD";
    const turn = await runtime.run(prompt);
    expect(seen).toHaveLength(1);
    const options = seen[0];
    if (options === undefined) return;
    expect(options.task.prompt).toBe(prompt);
    expect(options.overridePolicy).toEqual({ mode: "deny" });
    expect(options.task.constraints).toEqual([{ kind: "ship_to", country: "PL" }]);
    expect(options.buyer).toBeDefined();
    expect(extractConstraints({ prompt }).quantity).toBe(2);
    expect(turn.handoffs).toEqual([]);
    expect(turn.text).toContain("Two wool hats.");
    expect(turn.text).toContain("ships to PL");
    expect(captured.text()).not.toContain(prompt);
  });

  it("runs the real agent on a scripted model and keeps secrets out of the model input", async () => {
    const env = ownerEnv();
    const config = readBotConfig(env);
    expect(config.ok).toBe(true);
    if (!config.ok) return;

    const inputs: unknown[] = [];
    const model = {
      id: "fake:scripted",
      trainingOptOut: "sent" as const,
      step(input: { messages: readonly { role: string; content: string }[] }) {
        inputs.push(input);
        return Promise.resolve({
          type: "final" as const,
          text: "Nothing in the catalog matched.",
          usage: { inputTokens: 11, outputTokens: 5 },
        });
      },
    };
    const registry: ModelRegistry = new Map([
      ["fake", () => ({ ok: true as const, value: model })],
    ]);
    const captured = captureLog();
    const runtime = createOwnerRuntime(config.value, {
      env,
      log: captured.log,
      createClient: () => fakeUcpClient({}),
      models: registry,
    });

    const prompt = "blue mugs under 15.00 USD";
    const turn = await runtime.run(prompt);
    expect(turn.text).toContain("Nothing in the catalog matched.");
    expect(inputs.length).toBeGreaterThan(0);
    const blob = JSON.stringify(inputs);
    expect(blob).toContain(prompt);
    expect(blob).not.toContain("999001:telegram-sentinel-token-EEE");
    expect(blob).not.toContain("sentinel-provider-key-BBB");
    expect(blob).not.toContain("81.2.69.142");
    expect(blob).not.toContain("shopify-sentinel-secret-DDD");
    expect(blob).not.toContain("https://example.invalid/continue");
    const log = captured.text();
    expect(log).not.toContain(prompt);
    expect(log).toContain("model fake:scripted");
  });
});
