/**
 * Feature gates for the private initialization console.
 *
 * This module is intentionally safe to import from a server component: it does
 * not connect to MongoDB, read a secret value into a response, or enable a
 * route by itself. Every route also repeats the gate before doing any work.
 */
import { authSecretConfigured } from "@/lib/env";

function read(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export type BootstrapFeatureState = {
  /** Read-only planning and MFA access are available. */
  planning: boolean;
  /** Schema initialization and Owner creation/resumption are available. Never implied by planning. */
  execution: boolean;
  /** Whether the deployment has the separate production approval bindings. */
  productionApproved: boolean;
};

export function bootstrapFeatureState(): BootstrapFeatureState {
  const production = process.env.NODE_ENV === "production";
  const productionApproved = !production || Boolean(
    read("BOOTSTRAP_ALLOW_PRODUCTION") === "true" &&
    read("APPROVED_ATLAS_HOST") &&
    read("APPROVED_ATLAS_DATABASE") &&
    read("APPROVED_BACKUP_REFERENCE"),
  );
  const base = productionApproved &&
    read("BOOTSTRAP_ENABLED") === "true" &&
    Boolean(read("BOOTSTRAP_APPROVAL_REFERENCE")) &&
    Boolean(read("BOOTSTRAP_MFA_SECRET")) &&
    authSecretConfigured();
  return {
    planning: base,
    // A separate switch is required for writes. The repository never sets it.
    execution: base && read("BOOTSTRAP_EXECUTION_ENABLED") === "true",
    productionApproved,
  };
}
