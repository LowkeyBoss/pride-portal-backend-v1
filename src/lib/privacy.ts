import { createHmac } from "node:crypto";
import { authSecret } from "@/lib/env";
import { clientIp } from "@/lib/http";

/** Stable pseudonymous identifier for rate limiting; never persist the raw IP. */
export function privateClientIpKey(req: Request): string {
  const ip = clientIp(req);
  if (!ip) return "unknown";
  return createHmac("sha256", authSecret()).update(ip).digest("hex");
}

/** Stable pseudonymous identifier for account-scoped deduplication. */
export function privateValueKey(value: string): string {
  return createHmac("sha256", authSecret()).update(value).digest("hex");
}
