import { parseInstant } from "@/lib/dates";
import type { CollectionName } from "./collections";

// Serialize driver filters and values identically: UTC ISO strings have a stable
// chronological sort order. Do not traverse BSON objects or rewrite user strings.
export function stored<T>(value: T): T {
  if (value instanceof Date) return value.toISOString() as T;
  if (Array.isArray(value)) return value.map(stored) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,stored(v)])) as T;
  }
  return value;
}

// Mongo TTL indexes require a BSON Date. The internal index key never leaves the DAL.
export function prepareRow(name: CollectionName, fields: Record<string, unknown>, insert: boolean) {
  const row = { ...fields };
  if (insert) row.createdAt ??= new Date();
  else delete row.createdAt;
  row.updatedAt ??= insert ? row.createdAt : new Date();
  const encoded = stored(row);
  const ttl = name === "staffSessions" ? row.absoluteExpiresAt : name === "rateLimitHits" ? row.expiresAt : null;
  if (ttl instanceof Date) encoded.purgeAt = ttl;
  return encoded;
}

/** Return the existing typed Date domain model. Never hydrate opaque answers, settings or notes. */
export function hydrate(row: Record<string, unknown>) {
  delete row.purgeAt;
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === "string" && /(?:At|Since|windowStart|^at)$/.test(key)) {
      const instant = parseInstant(value);
      if (instant) row[key] = instant;
    } else if ((key === "events" || key === "collaboratorDrafts") && Array.isArray(value)) {
      for (const entry of value) if (entry && typeof entry === "object") hydrate(entry);
    }
  }
  return row;
}
