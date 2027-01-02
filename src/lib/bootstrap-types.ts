/** Shared, non-secret types for the disabled-by-default bootstrap workflow. */

export const BOOTSTRAP_RUNS_COLLECTION = "bootstrapRuns";
export const BOOTSTRAP_INITIALIZATIONS_COLLECTION = "bootstrapInitializations";
export const BOOTSTRAP_RATE_LIMITS_COLLECTION = "bootstrapMfaAttempts";
export const BOOTSTRAP_INTERNAL_COLLECTIONS = [
  BOOTSTRAP_RUNS_COLLECTION,
  BOOTSTRAP_INITIALIZATIONS_COLLECTION,
  BOOTSTRAP_RATE_LIMITS_COLLECTION,
] as const;

export type BootstrapTarget = {
  /** Database name only; never a connection string or credential. */
  database: string;
  hostname: string;
  /** Host including a local port, when present. Used only for fingerprinting. */
  host: string;
  protocol: "mongodb:" | "mongodb+srv:";
  local: boolean;
  /** Stable target binding stored inside durable run records. */
  fingerprint: string;
};

export type BootstrapRunStatus = "prepared" | "running" | "completed" | "failed";

/** The only run fields that may cross the HTTP boundary. */
export type BootstrapRunSummary = {
  id: string;
  status: BootstrapRunStatus;
  username: string;
  /** Original reviewed plan digest; null identifies an unsafe legacy run. */
  planDigest: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  expiresAt: string;
};

/** Safe initialization-run metadata; credentials and leases never leave the server. */
export type BootstrapInitializationRunSummary = {
  id: string;
  status: BootstrapRunStatus;
  originalPlanDigest: string | null;
  verifiedSchemaDigest: string | null;
  verifiedPlanDigest: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  expiresAt: string;
};
