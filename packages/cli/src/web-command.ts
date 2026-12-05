/**
 * `tote web`: checks the configuration once, starts the local page and runs every request
 * from it as `tote ask` would, with the same .env, model and buyer settings (T-18).
 */
import type { NetworkClientConfig, UcpClient } from "@tote/core";
import { executeAsk } from "./ask.js";
import { browse } from "./browse.js";
import { createBrowseCart } from "./cart.js";
import { readAskConfig, type Env } from "./config.js";
import type { ExitCode, WebOptions } from "./index.js";
import type { Writer } from "./io.js";
import { selectModel, type ModelRegistry } from "./models.js";
import { startWebServer, WebListenError, type WebServer } from "./web.js";

/** The note for a denied constraint gap in the page, which never asks to accept one. */
export const WEB_OVERRIDE_DENIED_NOTE =
  "The agent asked to add an offer that does not meet every constraint. Denied: the web page does not accept constraint gaps. Use tote ask on a terminal to accept one.";

/** What `tote web` needs from its process. */
export interface WebDependencies {
  readonly env: Env;
  readonly stdout: Writer;
  readonly stderr: Writer;
  readonly createClient: (config: NetworkClientConfig) => UcpClient;
  readonly models: ModelRegistry;
  /** Stops the server when aborted. bin.ts aborts it on Ctrl+C. Absent: runs until killed. */
  readonly stopSignal?: AbortSignal;
  /** Called once the page listens. Tests use it to reach the server. */
  readonly onListening?: (server: WebServer) => void;
}

/** Resolves when the signal aborts, or never without one. */
function stopped(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal === undefined) return;
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * Runs `tote web` until the stop signal. Exit codes: 0 stopped normally, 2 bad
 * configuration or the port cannot be used. Writes the page address to stdout and nothing
 * per request anywhere: run progress goes to the page only.
 */
export async function runWeb(options: WebOptions, deps: WebDependencies): Promise<ExitCode> {
  const { stdout, stderr } = deps;
  const overrides = {
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.buyerIp !== undefined ? { buyerIp: options.buyerIp } : {}),
    ...(options.shipsTo !== undefined ? { shipsTo: options.shipsTo } : {}),
  };
  // Fail at start, not at the first request from the page.
  const config = readAskConfig(deps.env, overrides);
  if (!config.ok) {
    stderr.write(`tote: ${config.error.message} Hint: ${config.error.hint}\n`);
    return 2;
  }
  const model = selectModel(config.value.modelId, config.value.modelSource, deps.models, deps.env);
  if (!model.ok) {
    stderr.write(`tote: ${model.error.message} Hint: ${model.error.hint}\n`);
    return 2;
  }

  // One client for every browse search and browse cart, so its rate limiter spans them. No
  // logger: the server writes nothing per request.
  let browseClient: UcpClient | undefined;
  const client = (): UcpClient =>
    (browseClient ??= deps.createClient({
      auth: config.value.auth,
      endpointPolicy: { mode: "discovered" },
      agentProfileUrl: config.value.agentProfileUrl,
    }));
  const { shipTo, buyer } = config.value;

  let server: WebServer;
  try {
    server = await startWebServer({
      ...(options.port !== undefined ? { port: options.port } : {}),
      run: async (prompt, progress, signal) =>
        executeAsk(
          {
            prompt,
            ...overrides,
            ...(options.limits !== undefined ? { limits: options.limits } : {}),
          },
          {
            env: deps.env,
            stderr: progress,
            createClient: deps.createClient,
            models: deps.models,
            signal,
            overrideDeniedNote: WEB_OVERRIDE_DENIED_NOTE,
          },
        ),
      browse: (request, signal) => browse(client(), request, shipTo, signal),
      // The buyer IP and agent profile as in tote ask; no model is involved.
      cart: (request, signal) =>
        createBrowseCart(client(), request, {
          signal,
          ...(buyer !== undefined ? { buyer } : {}),
          ...(shipTo !== undefined ? { shipTo } : {}),
        }),
    });
  } catch (error) {
    if (!(error instanceof WebListenError)) throw error;
    stderr.write(
      `tote: ${error.message} Hint: pass another --port, or leave it out to use a free port.\n`,
    );
    return 2;
  }
  stdout.write(
    `Tote web is running. Open this address in your browser:\n  ${server.url}\nThe address holds a session token: do not share it. Press Ctrl+C to stop.\n`,
  );
  deps.onListening?.(server);
  await stopped(deps.stopSignal);
  await server.close();
  return 0;
}
