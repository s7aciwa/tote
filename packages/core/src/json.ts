/** Helpers for reading untyped JSON (`unknown`) without `any`. Internal to core. */

/** A JSON object seen as a read-only record of unknown values. */
export type JsonRecord = Readonly<Record<string, unknown>>;

/** True for a non-null, non-array object. */
export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The property as a string, or undefined when absent or not a string. */
export function getString(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

/** The property as an array, or undefined when absent or not an array. */
export function getArray(record: JsonRecord, key: string): readonly unknown[] | undefined {
  const value = record[key];
  if (!Array.isArray(value)) return undefined;
  const items: unknown[] = value;
  return items;
}

/** The property as a record, or undefined when absent or not an object. */
export function getRecord(record: JsonRecord, key: string): JsonRecord | undefined {
  const value = record[key];
  return isRecord(value) ? value : undefined;
}
