// Loaded with `node --import ./e2e/preload.mjs` into the CLI and tote-mcp child processes
// of the e2e suite. It changes no production code. It routes every outside call to the
// fake server on 127.0.0.1 (e2e/fake-server.mjs) and refuses everything else:
// - node:dns/promises lookup answers one public documentation-free address, so core's
//   public-address check passes and no resolver is asked;
// - node:https request becomes a plain http request to 127.0.0.1:<port>, with the original
//   host in x-e2e-host (core pins TLS to the original host; the fake has no TLS);
// - globalThis.fetch sends openrouter.ai to the fake and refuses any other host.
// syncBuiltinESMExports makes the named ESM exports (import { request } from "node:https")
// see the patched functions.
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import process from "node:process";
import { URL } from "node:url";

const port = Number(process.env.TOTE_E2E_FAKE_PORT);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error("e2e preload: TOTE_E2E_FAKE_PORT is not set");
}

/** A public address for core's check. Never connected to: requests go to 127.0.0.1. */
const FAKE_PUBLIC = "93.184.216.34";

dns.promises.lookup = (_hostname, options) =>
  Promise.resolve(
    typeof options === "object" && options !== null && options.all === true
      ? [{ address: FAKE_PUBLIC, family: 4 }]
      : { address: FAKE_PUBLIC, family: 4 },
  );

https.request = (options, callback) => {
  const host = String(options.host ?? options.hostname ?? "");
  return http.request(
    {
      host: "127.0.0.1",
      port,
      method: options.method ?? "GET",
      path: options.path ?? "/",
      headers: { ...options.headers, "x-e2e-host": host },
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    },
    callback,
  );
};

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof globalThis.Request ? input.url : String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init);
  if (url.hostname !== "openrouter.ai") {
    return Promise.reject(new Error(`e2e preload refuses fetch to ${url.hostname}`));
  }
  const headers = new globalThis.Headers(init?.headers);
  headers.set("x-e2e-host", url.hostname);
  return realFetch(`http://127.0.0.1:${String(port)}/openrouter${url.pathname}`, {
    ...init,
    headers,
  });
};

syncBuiltinESMExports();
