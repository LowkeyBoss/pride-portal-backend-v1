import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapFeatureState } from "@/lib/bootstrap-feature";
import {
  assertBootstrapMutationRequest,
  assertBootstrapReadRequest,
  bootstrapAccessCookie,
  getBootstrapTarget,
} from "@/lib/bootstrap-target";

const ENV = process.env as Record<string, string | undefined>;
const KEYS = [
  "NODE_ENV",
  "CI",
  "AUTH_SECRET",
  "CORS_ORIGINS",
  "MONGODB_URI",
  "MONGODB_DB",
  "BOOTSTRAP_ENABLED",
  "BOOTSTRAP_EXECUTION_ENABLED",
  "BOOTSTRAP_APPROVAL_REFERENCE",
  "BOOTSTRAP_MFA_SECRET",
  "BOOTSTRAP_ALLOW_PRODUCTION",
  "BOOTSTRAP_ALLOW_LOCAL",
  "APPROVED_ATLAS_HOST",
  "APPROVED_ATLAS_DATABASE",
  "APPROVED_BACKUP_REFERENCE",
] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, ENV[key]]));

beforeEach(() => {
  for (const key of KEYS) delete ENV[key];
  ENV.NODE_ENV = "test";
  ENV.AUTH_SECRET = "bootstrap-target-test-secret-long-enough";
  ENV.CORS_ORIGINS = "https://api.example.test";
  ENV.MONGODB_URI = "mongodb://127.0.0.1:27017/pridehaven-test?directConnection=true";
  ENV.MONGODB_DB = "pridehaven-test";
  ENV.BOOTSTRAP_ENABLED = "true";
  ENV.BOOTSTRAP_APPROVAL_REFERENCE = "synthetic-test-approval";
  ENV.BOOTSTRAP_MFA_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
});

afterEach(() => {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete ENV[key];
    else ENV[key] = value;
  }
});

describe("bootstrap feature gates", () => {
  it("denies both planning and execution by default", () => {
    delete ENV.BOOTSTRAP_ENABLED;
    delete ENV.BOOTSTRAP_APPROVAL_REFERENCE;
    delete ENV.BOOTSTRAP_MFA_SECRET;
    expect(bootstrapFeatureState()).toMatchObject({ planning: false, execution: false });
  });

  it("requires a separate execution switch", () => {
    expect(bootstrapFeatureState()).toMatchObject({ planning: true, execution: false });
    ENV.BOOTSTRAP_EXECUTION_ENABLED = "true";
    expect(bootstrapFeatureState()).toMatchObject({ planning: true, execution: true });
  });
});

describe("bootstrap target and browser binding", () => {
  it("binds a loopback target without including the URI or credentials", () => {
    ENV.MONGODB_URI = "mongodb://user:password@127.0.0.1:27017/pridehaven-test";
    const target = getBootstrapTarget("execution");
    expect(target).toMatchObject({ local: true, database: "pridehaven-test" });
    expect(target.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(target.fingerprint).not.toContain("password");
    expect(target.fingerprint).not.toContain("user");
  });

  it("rejects a database mismatch and unsafe system databases", () => {
    ENV.MONGODB_URI = "mongodb://127.0.0.1:27017/other-test";
    expect(() => getBootstrapTarget("planning")).toThrow(/do not match/);
    ENV.MONGODB_URI = "mongodb://127.0.0.1:27017/admin";
    ENV.MONGODB_DB = "admin";
    expect(() => getBootstrapTarget("planning")).toThrow(/explicit application database/);
  });

  it("requires independent hosted-target bindings in production", () => {
    ENV.NODE_ENV = "production";
    ENV.MONGODB_URI = "mongodb+srv://user:password@cluster.example.mongodb.net/pridehaven";
    ENV.MONGODB_DB = "pridehaven";
    ENV.BOOTSTRAP_ALLOW_PRODUCTION = "true";
    ENV.APPROVED_ATLAS_HOST = "cluster.example.mongodb.net";
    ENV.APPROVED_ATLAS_DATABASE = "pridehaven";
    expect(() => getBootstrapTarget("planning")).toThrow(/not independently approved/);
    ENV.APPROVED_BACKUP_REFERENCE = "synthetic-backup-reference";
    expect(getBootstrapTarget("planning").hostname).toBe("cluster.example.mongodb.net");
  });

  it("allows only the fixed disposable CI browser execution target", () => {
    ENV.CI = "true";
    ENV.NODE_ENV = "development";
    ENV.MONGODB_URI = "mongodb://127.0.0.1:27017/?directConnection=true";
    ENV.MONGODB_DB = "pridehaven-bootstrap-browser-test";
    ENV.BOOTSTRAP_APPROVAL_REFERENCE = "disposable-ci-browser-test";
    ENV.BOOTSTRAP_EXECUTION_ENABLED = "true";
    expect(getBootstrapTarget("execution")).toMatchObject({
      local: true,
      database: "pridehaven-bootstrap-browser-test",
    });
  });

  it("refuses other CI development writes and credentialed browser targets", () => {
    ENV.CI = "true";
    ENV.NODE_ENV = "development";
    ENV.BOOTSTRAP_EXECUTION_ENABLED = "true";
    expect(() => getBootstrapTarget("execution")).toThrow(/CI/);

    ENV.MONGODB_URI = "mongodb://127.0.0.1:27017/?directConnection=true";
    ENV.MONGODB_DB = "pridehaven-bootstrap-browser-test";
    ENV.BOOTSTRAP_APPROVAL_REFERENCE = "disposable-ci-browser-test";
    expect(getBootstrapTarget("execution")).toBeDefined();
    ENV.MONGODB_URI = "mongodb://user:password@127.0.0.1:27017/?directConnection=true";
    expect(() => getBootstrapTarget("execution")).toThrow(/CI/);
  });

  it("issues a host-only private cookie with Secure in production", () => {
    const local = bootstrapAccessCookie("synthetic-token");
    expect(local).toContain("HttpOnly");
    expect(local).toContain("SameSite=Strict");
    expect(local).toContain("Path=/api/bootstrap");
    expect(local).not.toContain("Domain=");
    expect(local).not.toContain("Secure");
    ENV.NODE_ENV = "production";
    expect(bootstrapAccessCookie("synthetic-token")).toContain("Secure");
  });

  it("requires an allowed origin and a non-simple mutation header", () => {
    const request = (headers: Record<string, string>) => new Request(
      "https://api.example.test/api/bootstrap/execute",
      { method: "POST", headers },
    );
    expect(() => assertBootstrapMutationRequest(request({
      origin: "https://api.example.test",
      "x-requested-with": "XMLHttpRequest",
    }))).not.toThrow();
    expect(() => assertBootstrapMutationRequest(request({
      origin: "https://api.example.test",
    }))).toThrow(/origin/);
    expect(() => assertBootstrapMutationRequest(request({
      origin: "https://evil.example",
      "x-requested-with": "XMLHttpRequest",
    }))).toThrow(/origin/);
    expect(() => assertBootstrapReadRequest(request({ origin: "https://evil.example" }))).toThrow(/origin/);
  });
});
