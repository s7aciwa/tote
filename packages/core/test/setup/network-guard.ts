// Network guard (ADR-001 decision 10, T-03 acceptance item). Any real network call in a
// test fails: global fetch throws, and so do TCP connects and DNS lookups, which covers
// node:http, node:https and undici as well.
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

/** Thrown by every guarded entry point. */
export class NetworkBlockedError extends Error {
  constructor(entry: string) {
    super(`Network access is blocked in tests (${entry}).`);
    this.name = "NetworkBlockedError";
  }
}

globalThis.fetch = () => Promise.reject(new NetworkBlockedError("fetch"));
net.Socket.prototype.connect = () => {
  throw new NetworkBlockedError("net.Socket.connect");
};
Reflect.set(dns, "lookup", () => {
  throw new NetworkBlockedError("dns.lookup");
});
Reflect.set(dns.promises, "lookup", () =>
  Promise.reject(new NetworkBlockedError("dns.promises.lookup")),
);
// Named ESM imports of builtins (import { lookup } from "node:dns/promises") see the patch.
syncBuiltinESMExports();
