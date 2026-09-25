/** Test-only helpers. Not imported by any route handler. */
import { randomBytes } from "crypto";

export function newIdSafe(prefix = "id"): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

export { insertDoc } from "@/db/mongo";
