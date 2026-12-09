import { topShopsOf } from "@tote/agent";
import { createUcpClient, UcpError, type NetworkClientConfig, type UcpClient } from "@tote/core";
import { parseCommand, USAGE } from "./args.js";
import { runAsk, type Prompt } from "./ask.js";
import { readSearchConfig, type Env } from "./config.js";
import type { ExitCode, RunCli } from "./index.js";
import { CONFIG_CODES, describeError, stderrLogger, type Writer } from "./io.js";
import { MODEL_PROVIDERS, type ModelRegistry } from "./models.js";
import { formatJson, formatTable, formatTopShops, offerRows, topShopsView } from "./output.js";
import { runWeb } from "./web-command.js";
import type { WebServer } from "./web.js";

export { describeError, type Writer } from "./io.js";

/** What the CLI needs from its process. bin.ts passes the real ones. */
export interface CliDependencies {
  /** Environment after .env is loaded. */
  readonly env: Env;
  readonly stdout: Writer;
  readonly stderr: Writer;
  /**
   * Builds the UCP client. Default: createUcpClient. Tests pass a factory that builds an
   * offline client over a FixtureTransport, since core accepts a fixture transport only
   * with the offline policy and Anonymous auth.
   */
  readonly createClient?: (config: NetworkClientConfig) => UcpClient;
  /** Model providers for `tote ask`. Default: MODEL_PROVIDERS. */
  readonly models?: ModelRegistry;
  /**
   * Whether stdout is a terminal. Default false, so a continue_url is printed only with
   * --show-handoff unless the process says otherwise (ADR-001 decision 7).
   */
  readonly stdoutIsTty?: boolean;
  /**
   * Asks the human on the terminal. bin.ts passes it only when stdin and stderr are both
   * terminals; without it `tote ask` denies every constraint gap.
   */
  readonly prompt?: Prompt;
  /** Stops `tote web` when aborted. bin.ts aborts it on Ctrl+C. */
  readonly stopSignal?: AbortSignal;
  /** Called once `tote web` listens. Tests use it to reach the server. */
  readonly onWebListening?: (server: WebServer) => void;
}

/**
 * Builds the `tote` entry point. `tote web` resolves only after deps.stopSignal aborts.
 * Exit codes: 0 ok (or help), 1 no offers (search) or no
 * offer met every constraint (ask), 2 bad flags or configuration, 3 UCP, model or network
 * error after retries, a run limit, or an unexpected error.
 */
export function createRunCli(deps: CliDependencies): RunCli {
  const { stdout, stderr } = deps;
  const build = deps.createClient ?? createUcpClient;
  return async (argv): Promise<ExitCode> => {
    const command = parseCommand(argv);
    if (!command.ok) {
      stderr.write(`tote: ${command.error.message}\n\n${USAGE}`);
      return 2;
    }
    if (command.value.kind === "help") {
      stdout.write(USAGE);
      return 0;
    }
    if (command.value.kind === "ask") {
      return runAsk(command.value.options, {
        env: deps.env,
        stdout,
        stderr,
        createClient: build,
        models: deps.models ?? MODEL_PROVIDERS,
        stdoutIsTty: deps.stdoutIsTty ?? false,
        ...(deps.prompt !== undefined ? { prompt: deps.prompt } : {}),
      });
    }
    if (command.value.kind === "web") {
      return runWeb(command.value.options, {
        env: deps.env,
        stdout,
        stderr,
        createClient: build,
        models: deps.models ?? MODEL_PROVIDERS,
        ...(deps.stopSignal !== undefined ? { stopSignal: deps.stopSignal } : {}),
        ...(deps.onWebListening !== undefined ? { onListening: deps.onWebListening } : {}),
      });
    }
    const config = readSearchConfig(deps.env);
    if (!config.ok) {
      stderr.write(`tote: ${config.error.message} Hint: ${config.error.hint}\n`);
      return 2;
    }
    try {
      const client = build({
        auth: config.value.auth,
        endpointPolicy: { mode: "discovered" },
        agentProfileUrl: config.value.agentProfileUrl,
        logger: stderrLogger(stderr),
      });
      const page = await client.searchCatalog(command.value.query);
      const rows = offerRows(page);
      if (command.value.json) stdout.write(formatJson(rows));
      else if (rows.length > 0) {
        stdout.write(formatTable(rows));
        // Counted from this response only, in memory; never kept (API Terms 2.3.14).
        const shops = formatTopShops(topShopsView(topShopsOf(page.products)), "search");
        if (shops !== "") stdout.write(`\n${shops}`);
      }
      if (rows.length === 0) {
        stderr.write("tote: no offers found.\n");
        return 1;
      }
      return 0;
    } catch (error) {
      if (error instanceof UcpError) {
        stderr.write(`${describeError(error)}\n`);
        return CONFIG_CODES.has(error.code) ? 2 : 3;
      }
      // Anything else is a bug. Its message could hold anything, so only the name is shown.
      const name = error instanceof Error ? error.name : "unknown";
      stderr.write(`tote: unexpected error (${name}). Please report it.\n`);
      return 3;
    }
  };
}
