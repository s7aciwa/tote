/**
 * The offline marker (T-14 review finding 1). Only adapters marked here may run for a
 * "scripted" model or under a budget cap of 0 USD. The reference script marks its own
 * adapter. This module is not exported from the package entry (src/index.ts, the only
 * entry in package.json "exports"), so a caller of the package API cannot mark a provider
 * adapter as offline, whatever label or factory it uses.
 */
const OFFLINE = new WeakSet<object>();

/** Marks an adapter as the offline reference script. Returns it unchanged. */
export function markOffline<T extends object>(adapter: T): T {
  OFFLINE.add(adapter);
  return adapter;
}

/** Whether markOffline marked this adapter object. */
export function isOffline(adapter: object): boolean {
  return OFFLINE.has(adapter);
}
