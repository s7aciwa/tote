// Shared single-step adapter over an AI SDK provider model (ADR-001 decision 5).
//
// It calls the provider's LanguageModelV4.doGenerate directly: exactly one HTTP request
// per attempt, no SDK tool loop, no SDK retries, no telemetry, no gateway. A fetch guard
// refuses any second request inside one attempt, because some provider code paths
// continue a response with a follow-up request on their own.
import { AsyncLocalStorage } from "node:async_hooks";
import { APICallError } from "@ai-sdk/provider";
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4FunctionTool,
  LanguageModelV4GenerateResult,
  LanguageModelV4Message,
  LanguageModelV4Prompt,
  SharedV4ProviderMetadata,
} from "@ai-sdk/provider";
import { DEFAULT_RETRY_POLICY, systemClock } from "@tote/core";
import type { Clock, RetryPolicy } from "@tote/core";
import type { ModelMessage, ModelStepInput, ToolCall } from "../index.js";
import { ModelAdapterError } from "./errors.js";
import type { ModelAdapterErrorCode } from "./errors.js";
import { stepCost, validatePricing } from "./pricing.js";
import type { ModelPricing, StepCost } from "./pricing.js";
import type {
  AdapterRuntimeConfig,
  AdapterStepOutput,
  FetchFunction,
  ModelProvider,
  ProviderModelAdapter,
  StepTokens,
} from "./types.js";

/** Index per-turn limit (docs/index/methodology.md section 7). */
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 120000;

/** Assistant turns kept for replay of provider reasoning state. */
const REPLAY_LIMIT = 512;

/** Per-attempt request counter. */
interface AttemptState {
  requests: number;
  secondRequestRefused: boolean;
}

/** Fetch wrapper that allows one request per attempt and resolves the base fetch late. */
export interface RequestGuard {
  readonly fetch: FetchFunction;
  run<T>(fn: () => Promise<T>): Promise<{ readonly value: T; readonly state: AttemptState }>;
}

/** Thrown into the SDK when it tries a second request inside one attempt. */
class SecondRequestError extends Error {
  constructor() {
    super("second request refused");
    this.name = "SecondRequestError";
  }
}

/**
 * Builds the guard. baseFetch undefined means globalThis.fetch, read at call time, so the
 * test network guard applies.
 */
export function createRequestGuard(baseFetch: FetchFunction | undefined): RequestGuard {
  const storage = new AsyncLocalStorage<AttemptState>();
  const guarded: FetchFunction = (input, init) => {
    const state = storage.getStore();
    if (state === undefined) return Promise.reject(new SecondRequestError());
    state.requests += 1;
    if (state.requests > 1) {
      state.secondRequestRefused = true;
      return Promise.reject(new SecondRequestError());
    }
    return (baseFetch ?? globalThis.fetch)(input, init);
  };
  return {
    fetch: guarded,
    async run(fn) {
      const state: AttemptState = { requests: 0, secondRequestRefused: false };
      try {
        const value = await storage.run(state, fn);
        return { value, state };
      } catch (error) {
        throw new AttemptFailure(error, state);
      }
    },
  };
}

/** An attempt's error together with its request count. */
class AttemptFailure extends Error {
  readonly error: unknown;
  readonly state: AttemptState;
  constructor(error: unknown, state: AttemptState) {
    super("attempt failed");
    this.error = error;
    this.state = state;
  }
}

/**
 * How a step's cost is found: from a published rate card ("priced"), or read from the
 * provider's raw response body ("reported"). read gets the parsed JSON body and must not
 * throw; it returns "not_reported" when the body has no cost.
 */
export type CostSource =
  | { readonly kind: "priced"; readonly pricing: ModelPricing }
  | { readonly kind: "reported"; readonly read: (body: unknown) => StepCost };

/** What a provider file hands to createSdkAdapter. */
export interface SdkAdapterSpec {
  readonly provider: ModelProvider;
  readonly config: AdapterRuntimeConfig;
  readonly cost: CostSource;
  /** Allowed model ids. Default: lower-case letters, digits, dots and hyphens. */
  readonly modelIdPattern?: RegExp;
  readonly model: LanguageModelV4;
  readonly guard: RequestGuard;
  /**
   * Request settings beyond prompt and tools: maxOutputTokens, headers, providerOptions.
   * Sampling fields (temperature, topP, topK) are never set by any adapter.
   */
  readonly callOptions: Pick<
    LanguageModelV4CallOptions,
    "maxOutputTokens" | "headers" | "providerOptions"
  >;
}

const DEFAULT_MODEL_ID = /^[a-z0-9][a-z0-9.-]{0,99}$/;

/** Checks the model id against pattern (default: lower-case letters, digits, dots, hyphens). */
export function validateModelId(
  provider: string,
  model: string,
  pattern: RegExp = DEFAULT_MODEL_ID,
): void {
  if (!pattern.test(model)) {
    throw new ModelAdapterError("config", {
      provider,
      hint: "The model id must be a provider model id such as claude-sonnet-5-5.",
    });
  }
}

/** Builds a ProviderModelAdapter from a provider model. */
export function createSdkAdapter(spec: SdkAdapterSpec): ProviderModelAdapter {
  const { provider, config } = spec;
  validateModelId(provider, config.model, spec.modelIdPattern);
  const { cost } = spec;
  if (cost.kind === "priced") validatePricing(provider, cost.pricing);
  const retry: RetryPolicy = { ...DEFAULT_RETRY_POLICY, ...config.retry };
  if (!Number.isInteger(retry.maxAttempts) || retry.maxAttempts < 1) {
    throw new ModelAdapterError("config", {
      provider,
      hint: "retry.maxAttempts must be an integer >= 1.",
    });
  }
  const attemptTimeoutMs = config.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  if (!Number.isFinite(attemptTimeoutMs) || attemptTimeoutMs <= 0) {
    throw new ModelAdapterError("config", {
      provider,
      hint: "attemptTimeoutMs must be a positive number.",
    });
  }
  const clock: Clock = config.clock ?? systemClock;
  const random = config.random ?? Math.random;
  const replay = new ReplayCache();
  const id = `${provider}:${config.model}`;

  return {
    id,
    trainingOptOut: "sent",
    provider,
    modelId: config.model,
    async step(input, signal) {
      const started = clock.now();
      const prompt = toPrompt(input, replay);
      const tools = input.tools.map((tool): LanguageModelV4FunctionTool => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        inputSchema: { ...tool.inputSchema },
      }));
      let attempts = 0;
      for (;;) {
        if (signal.aborted) throw new ModelAdapterError("aborted", { provider, attempts });
        attempts += 1;
        const timeout = AbortSignal.timeout(attemptTimeoutMs);
        const abortSignal = AbortSignal.any([signal, timeout]);
        let result: LanguageModelV4GenerateResult;
        try {
          const { value } = await spec.guard.run(async () =>
            spec.model.doGenerate({ ...spec.callOptions, prompt, tools, abortSignal }),
          );
          result = value;
        } catch (failure) {
          const decision = classify(failure, signal, timeout, clock.now(), retry, attempts);
          if (decision.kind === "fail") {
            throw new ModelAdapterError(decision.code, {
              provider,
              attempts,
              ...(decision.status === undefined ? {} : { status: decision.status }),
            });
          }
          try {
            await clock.sleep(decision.delayMs ?? backoffMs(retry, attempts - 1, random), signal);
          } catch {
            throw new ModelAdapterError("aborted", { provider, attempts });
          }
          continue;
        }
        return toOutput(result, {
          provider,
          id,
          attempts,
          durationMs: clock.now() - started,
          cost: (tokens) =>
            cost.kind === "priced"
              ? stepCost(cost.pricing, tokens.inputTokens, tokens.outputTokens, clock.now())
              : cost.read(result.response?.body),
          replay,
        });
      }
    },
  };
}

/** Full-jitter backoff, the same formula as core (ADR-001 decision 4). */
function backoffMs(policy: RetryPolicy, retryIndex: number, random: () => number): number {
  const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** retryIndex);
  return Math.floor(random() * cap);
}

/** Retry-After as delay seconds or an HTTP date, in milliseconds. */
export function parseRetryAfterMs(value: string | undefined, nowMs: number): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (/^[0-9]+$/.test(trimmed)) return Number(trimmed) * 1000;
  if (!/[a-z]/i.test(trimmed)) return undefined;
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - nowMs);
}

type Decision =
  | { readonly kind: "retry"; readonly delayMs?: number }
  | { readonly kind: "fail"; readonly code: ModelAdapterErrorCode; readonly status?: number };

/** Decides whether a failed attempt is retried, and maps it to a typed code otherwise. */
function classify(
  failure: unknown,
  signal: AbortSignal,
  timeout: AbortSignal,
  nowMs: number,
  retry: RetryPolicy,
  attempts: number,
): Decision {
  const error = failure instanceof AttemptFailure ? failure.error : failure;
  if (failure instanceof AttemptFailure && failure.state.secondRequestRefused) {
    return { kind: "fail", code: "unexpected_request" };
  }
  if (signal.aborted) return { kind: "fail", code: "aborted" };
  const lastAttempt = attempts >= retry.maxAttempts;
  if (timeout.aborted) return lastAttempt ? { kind: "fail", code: "timeout" } : { kind: "retry" };
  if (!APICallError.isInstance(error)) return { kind: "fail", code: "invalid_response" };

  const status = error.statusCode;
  const withStatus = (code: ModelAdapterErrorCode): Decision =>
    status === undefined ? { kind: "fail", code } : { kind: "fail", code, status };
  if (status === 401 || status === 403) return withStatus("auth");
  // A 402 may carry Retry-After only for OpenRouter's in-flight budget; "A `402` without the
  // header is not a wait-and-retry case" (openrouter.ai/docs/api_reference/errors-and-debugging.md).
  // Tote never retries spending, so every 402 fails at once.
  if (status === 402) return withStatus("insufficient_credits");
  if (!error.isRetryable) {
    if (status === undefined) return withStatus("provider_error");
    if (status === 429) return withStatus("rate_limited");
    if (status >= 500) return withStatus("provider_unavailable");
    if ([400, 404, 413, 422].includes(status)) return withStatus("invalid_request");
    return withStatus("provider_error");
  }
  const finalCode: ModelAdapterErrorCode = status === 429 ? "rate_limited" : "provider_unavailable";
  const retryAfter = parseRetryAfterMs(headerValue(error.responseHeaders, "retry-after"), nowMs);
  if (retryAfter !== undefined && retryAfter > retry.maxRetryAfterMs) return withStatus(finalCode);
  if (lastAttempt) return withStatus(finalCode);
  return retryAfter === undefined ? { kind: "retry" } : { kind: "retry", delayMs: retryAfter };
}

function headerValue(
  headers: Readonly<Record<string, string>> | undefined,
  name: string,
): string | undefined {
  if (headers === undefined) return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}

/** Assistant content the SDK needs back on the next step (reasoning signatures and ids). */
type AssistantPart = Extract<LanguageModelV4Message, { role: "assistant" }>["content"][number];

/**
 * Keeps each assistant turn that ended in tool calls, keyed by its tool call ids, so the
 * next step can resend the provider's reasoning parts and signatures (Anthropic thinking
 * signatures, Gemini thoughtSignature, OpenAI encrypted reasoning). The loop's
 * ModelMessage has no field for them. In memory only, bounded, never logged.
 */
class ReplayCache {
  private readonly turns = new Map<string, readonly AssistantPart[]>();

  put(calls: readonly ToolCall[], parts: readonly AssistantPart[]): void {
    const key = replayKey(calls);
    this.turns.delete(key);
    this.turns.set(key, parts);
    while (this.turns.size > REPLAY_LIMIT) {
      const oldest = this.turns.keys().next();
      if (oldest.done === true) break;
      this.turns.delete(oldest.value);
    }
  }

  get(calls: readonly ToolCall[]): readonly AssistantPart[] | undefined {
    return this.turns.get(replayKey(calls));
  }
}

function replayKey(calls: readonly ToolCall[]): string {
  return JSON.stringify(calls.map((call) => [call.id, call.name]));
}

/** Converts the loop's provider-neutral messages into an AI SDK prompt. */
function toPrompt(input: ModelStepInput, replay: ReplayCache): LanguageModelV4Prompt {
  const prompt: LanguageModelV4Message[] = [{ role: "system", content: input.system }];
  const toolNames = new Map<string, string>();
  for (const message of input.messages) {
    appendMessage(prompt, message, toolNames, replay);
  }
  return prompt;
}

function appendMessage(
  prompt: LanguageModelV4Message[],
  message: ModelMessage,
  toolNames: Map<string, string>,
  replay: ReplayCache,
): void {
  switch (message.role) {
    case "user":
      prompt.push({ role: "user", content: [{ type: "text", text: message.content }] });
      return;
    case "assistant": {
      const calls = message.toolCalls ?? [];
      for (const call of calls) toolNames.set(call.id, call.name);
      const replayed = calls.length > 0 ? replay.get(calls) : undefined;
      if (replayed !== undefined) {
        prompt.push({ role: "assistant", content: [...replayed] });
        return;
      }
      const content: AssistantPart[] = [];
      if (message.content !== "") content.push({ type: "text", text: message.content });
      for (const call of calls) {
        content.push({
          type: "tool-call",
          toolCallId: call.id,
          toolName: call.name,
          input: call.input,
        });
      }
      prompt.push({ role: "assistant", content });
      return;
    }
    case "tool": {
      const part = {
        type: "tool-result" as const,
        toolCallId: message.toolCallId,
        toolName: toolNames.get(message.toolCallId) ?? "unknown",
        output: { type: "text" as const, value: message.content },
      };
      const last = prompt.at(-1);
      // Results of one assistant turn travel together, as every provider expects.
      if (last?.role === "tool") last.content.push(part);
      else prompt.push({ role: "tool", content: [part] });
      return;
    }
  }
}

interface OutputContext {
  readonly provider: string;
  readonly id: string;
  readonly attempts: number;
  readonly durationMs: number;
  readonly cost: (tokens: StepTokens) => StepCost;
  readonly replay: ReplayCache;
}

/** Maps one provider result to a loop step output with metrics. */
function toOutput(
  result: LanguageModelV4GenerateResult,
  context: OutputContext,
): AdapterStepOutput {
  const tokens = toTokens(result);
  const usage = { inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens };
  const metrics = {
    adapterId: context.id,
    tokens,
    durationMs: context.durationMs,
    attempts: context.attempts,
    cost: context.cost(tokens),
    finishReason: result.finishReason.raw,
  };
  const calls: ToolCall[] = [];
  const parts: AssistantPart[] = [];
  const texts: string[] = [];
  for (const item of result.content) {
    const part = replayPart(item);
    if (part !== undefined) parts.push(part);
    if (item.type === "text") texts.push(item.text);
    if (item.type === "tool-call" && item.providerExecuted !== true) {
      calls.push({ id: item.toolCallId, name: item.toolName, input: parseToolInput(item.input) });
    }
  }
  if (calls.length > 0) {
    context.replay.put(calls, parts);
    return { type: "tool_calls", calls, usage, metrics };
  }
  const failure = (code: ModelAdapterErrorCode): ModelAdapterError =>
    new ModelAdapterError(code, { provider: context.provider, attempts: context.attempts });
  switch (result.finishReason.unified) {
    case "length":
      throw failure("output_truncated");
    case "content-filter":
      throw failure("content_filtered");
    case "stop":
      return { type: "final", text: texts.join(""), usage, metrics };
    default:
      if (texts.length > 0) return { type: "final", text: texts.join(""), usage, metrics };
      throw failure("invalid_response");
  }
}

/**
 * Tool input as JSON. Text that is not JSON is passed on as the raw string, and the loop's
 * schema validation rejects it with invalid_input.
 */
function parseToolInput(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return text;
  }
}

/** The prompt part that resends one piece of generated content, or undefined to drop it. */
function replayPart(item: LanguageModelV4Content): AssistantPart | undefined {
  const options = (metadata: SharedV4ProviderMetadata | undefined) =>
    metadata === undefined ? {} : { providerOptions: metadata };
  switch (item.type) {
    case "text":
      return { type: "text", text: item.text, ...options(item.providerMetadata) };
    case "reasoning":
      return { type: "reasoning", text: item.text, ...options(item.providerMetadata) };
    case "tool-call":
      if (item.providerExecuted === true) return undefined;
      return {
        type: "tool-call",
        toolCallId: item.toolCallId,
        toolName: item.toolName,
        input: parseToolInput(item.input),
        ...options(item.providerMetadata),
      };
    default:
      return undefined;
  }
}

function toTokens(result: LanguageModelV4GenerateResult): StepTokens {
  const input = result.usage.inputTokens;
  const output = result.usage.outputTokens;
  return {
    inputTokens: input.total ?? 0,
    outputTokens: output.total ?? 0,
    ...(output.reasoning === undefined ? {} : { reasoningTokens: output.reasoning }),
    ...(input.cacheRead === undefined ? {} : { cachedInputTokens: input.cacheRead }),
    reported: input.total !== undefined && output.total !== undefined,
  };
}
