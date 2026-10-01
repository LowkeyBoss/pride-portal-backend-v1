import { afterEach, describe, expect, it } from "vitest";
import { clearCookies, csrfCookie, sessionCookie } from "@/lib/auth";

const KEYS = ["NODE_ENV", "COOKIE_SAMESITE", "COOKIE_DOMAIN", "AUTH_SECRET"] as const;
const saved = new Map<string, string | undefined>();
function setEnv(vars: Record<string, string>) {
  for (const k of KEYS) if (!saved.has(k)) saved.set(k, process.env[k]);
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vars);
}
afterEach(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  saved.clear();
});

function attrs(cookie: string) {
  return cookie.split(";").map((p) => p.trim());
}

describe("session / CSRF cookie attributes", () => {
  it("cross-site production setup: HttpOnly session, JS-readable CSRF, both Secure + SameSite=None", () => {
    setEnv({ NODE_ENV: "production", COOKIE_SAMESITE: "none" });
    const session = attrs(sessionCookie("tok"));
    const csrf = attrs(csrfCookie("tok"));
    expect(session[0]).toBe("ph_session=tok");
    expect(session).toEqual(expect.arrayContaining(["Path=/", "SameSite=None", "HttpOnly", "Secure", "Max-Age=43200"]));
    expect(csrf[0]).toBe("ph_csrf=tok");
    expect(csrf).toEqual(expect.arrayContaining(["Path=/", "SameSite=None", "Secure", "Max-Age=43200"]));
    expect(csrf).not.toContain("HttpOnly"); // the frontend must be able to read the CSRF token
  });

  it("production without COOKIE_SAMESITE is Lax + Secure (same-site deployments only)", () => {
    setEnv({ NODE_ENV: "production" });
    const session = attrs(sessionCookie("tok"));
    expect(session).toEqual(expect.arrayContaining(["SameSite=Lax", "HttpOnly", "Secure"]));
  });

  it("SameSite=None always forces Secure (browsers reject None without it), even outside production", () => {
    setEnv({ NODE_ENV: "development", COOKIE_SAMESITE: "none" });
    expect(attrs(sessionCookie("tok"))).toEqual(expect.arrayContaining(["SameSite=None", "Secure"]));
  });

  it("local development stays usable over http (Lax, not Secure)", () => {
    setEnv({ NODE_ENV: "development" });
    const session = attrs(sessionCookie("tok"));
    expect(session).toContain("SameSite=Lax");
    expect(session).not.toContain("Secure");
  });

  it("accepts 'none' in any case or padding; anything else fails safe to Lax", () => {
    for (const typed of ["none", "None", "NONE", " none "]) {
      setEnv({ NODE_ENV: "production", COOKIE_SAMESITE: typed });
      expect(attrs(sessionCookie("tok")), typed).toContain("SameSite=None");
    }
    for (const typed of ["strict", "lax", "true", "no"]) {
      setEnv({ NODE_ENV: "production", COOKIE_SAMESITE: typed });
      expect(attrs(sessionCookie("tok")), typed).toContain("SameSite=Lax");
    }
  });

  it("scopes cookies to COOKIE_DOMAIN only when configured", () => {
    setEnv({ NODE_ENV: "production", COOKIE_DOMAIN: ".pridehaven.xyz" });
    expect(attrs(sessionCookie("tok"))).toContain("Domain=.pridehaven.xyz");
    setEnv({ NODE_ENV: "production" });
    expect(attrs(sessionCookie("tok")).some((a) => a.startsWith("Domain="))).toBe(false);
  });

  it("logout cookies expire immediately with the SAME attributes (so browsers actually remove them)", () => {
    setEnv({ NODE_ENV: "production", COOKIE_SAMESITE: "none", COOKIE_DOMAIN: ".pridehaven.xyz" });
    const [session, csrf] = clearCookies().map(attrs);
    for (const cookie of [session, csrf]) {
      expect(cookie).toEqual(expect.arrayContaining(["Max-Age=0", "Path=/", "SameSite=None", "Secure", "Domain=.pridehaven.xyz"]));
    }
    expect(session[0]).toBe("ph_session=");
    expect(session).toContain("HttpOnly");
    expect(csrf).not.toContain("HttpOnly");
  });

  it("renewal can shorten Max-Age but never exceed the 12h absolute lifetime", () => {
    setEnv({ NODE_ENV: "production" });
    expect(attrs(sessionCookie("tok", 90_000))).toContain("Max-Age=90");
    expect(attrs(sessionCookie("tok"))).toContain("Max-Age=43200");
  });
});
