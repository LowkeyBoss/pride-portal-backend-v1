import { describe, expect, it } from "vitest";
import {
  ApiError,
  boolValue,
  clampLimit,
  dateValue,
  decodeCursor,
  encodeCursor,
  enumValue,
  escapeRegex,
  intValue,
  safeJsonObject,
  str,
  stringMap,
} from "@/lib/http";

describe("str", () => {
  it("requires values when requested", () => {
    expect(() => str({}, "a", { required: true })).toThrow(ApiError);
    expect(str({}, "a")).toBeUndefined();
  });

  it("trims and enforces bounds", () => {
    expect(str({ a: "  hi " }, "a")).toBe("hi");
    expect(() => str({ a: "x" }, "a", { min: 2 })).toThrow(ApiError);
    expect(() => str({ a: "xyz" }, "a", { max: 2 })).toThrow(ApiError);
    expect(() => str({ a: 42 }, "a")).toThrow(ApiError);
  });
});

describe("enumValue", () => {
  it("accepts only listed values", () => {
    expect(enumValue({ a: "x" }, "a", ["x", "y"] as const)).toBe("x");
    expect(() => enumValue({ a: "z" }, "a", ["x", "y"] as const)).toThrow(ApiError);
  });
});

describe("boolValue / intValue / dateValue", () => {
  it("validates primitives strictly", () => {
    expect(boolValue({ a: true }, "a")).toBe(true);
    expect(() => boolValue({ a: "true" }, "a")).toThrow(ApiError);
    expect(intValue({ a: 3.9 }, "a")).toBe(3);
    expect(() => intValue({ a: "3" }, "a")).toThrow(ApiError);
    expect(dateValue({ a: "2026-01-01T00:00:00Z" }, "a")).toBeInstanceOf(Date);
    expect(() => dateValue({ a: "2026-01-01" }, "a")).toThrow(ApiError);
    expect(() => dateValue({ a: "not-a-date" }, "a")).toThrow(ApiError);
  });
});

describe("stringMap", () => {
  it("rejects nested objects that could smuggle operators", () => {
    expect(stringMap({ a: { x: "1", n: 2 } }, "a")).toEqual({ x: "1", n: "2" });
    expect(() => stringMap({ a: { x: { $gt: 1 } } }, "a")).toThrow(ApiError);
    expect(() => stringMap({ a: [1] }, "a")).toThrow(ApiError);
  });
});

describe("safeJsonObject (opaque client-defined settings)", () => {
  it("accepts any bounded, operator-free shape the frontend may choose", () => {
    const value = {
      showApplicantName: true,
      contactVisibility: "managers",
      thresholds: [1, 2, 3],
      nested: { level: { deeper: { ok: null } } },
    };
    expect(safeJsonObject(value, "privacy")).toEqual(value);
    expect(safeJsonObject({}, "privacy")).toEqual({});
  });

  it("rejects non-objects", () => {
    for (const bad of [null, undefined, [], "x", 5, true]) {
      expect(() => safeJsonObject(bad, "privacy"), String(bad)).toThrow(ApiError);
    }
  });

  it("rejects MongoDB operator keys and dotted paths at ANY depth", () => {
    expect(() => safeJsonObject({ $set: { a: 1 } }, "privacy")).toThrow(/invalid key/);
    expect(() => safeJsonObject({ a: { $gt: 1 } }, "privacy")).toThrow(/invalid key/);
    expect(() => safeJsonObject({ "a.b": 1 }, "privacy")).toThrow(/invalid key/);
    expect(() => safeJsonObject({ list: [{ $where: "1" }] }, "privacy")).toThrow(/invalid key/);
    expect(() => safeJsonObject({ "": 1 }, "privacy")).toThrow(/invalid key/);
  });

  it("bounds depth, key count and total size", () => {
    expect(() => safeJsonObject({ a: { b: { c: { d: { e: 1 } } } } }, "privacy")).toThrow(/too deeply/);
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, i]));
    expect(() => safeJsonObject(many, "privacy")).toThrow(/too many keys/);
    expect(() => safeJsonObject({ big: "x".repeat(20_000) }, "privacy")).toThrow(/too large/);
    expect(() => safeJsonObject({ n: Number.POSITIVE_INFINITY }, "privacy")).toThrow(ApiError);
  });

  it("failures are 400s", () => {
    try {
      safeJsonObject({ $x: 1 }, "privacy");
      expect.unreachable();
    } catch (err) {
      expect((err as ApiError).status).toBe(400);
      expect((err as ApiError).code).toBe("bad_request");
    }
  });
});

describe("escapeRegex", () => {
  it("neutralizes regex metacharacters", () => {
    const escaped = escapeRegex("a.*(b+c)[d]?^$|{e}\\f");
    expect(new RegExp(escaped).test("a.*(b+c)[d]?^$|{e}\\f")).toBe(true);
    expect(new RegExp(escaped).test("axxx")).toBe(false);
  });
});

describe("cursor pagination", () => {
  it("round-trips createdAt + id", () => {
    const d = new Date("2026-05-01T12:00:00.000Z");
    const decoded = decodeCursor(encodeCursor(d, "abc_123"));
    expect(decoded?.id).toBe("abc_123");
    expect(decoded?.createdAt.toISOString()).toBe(d.toISOString());
  });

  it("no cursor means the first page; a cursor this API did not issue is a 400", () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor("")).toBeNull();
    for (const bad of [
      "!!!not-base64!!!",
      Buffer.from("no-separator").toString("base64url"),
      Buffer.from("not-a-date|abc").toString("base64url"),
      Buffer.from("2026-05-01T12:00:00.000Z|").toString("base64url"),
    ]) {
      try {
        decodeCursor(bad);
        expect.unreachable(bad);
      } catch (err) {
        expect((err as ApiError).status, bad).toBe(400);
        expect((err as ApiError).code).toBe("bad_request");
      }
    }
  });
});

describe("clampLimit", () => {
  it("clamps to 1..100 with a default", () => {
    expect(clampLimit(null)).toBe(50);
    expect(clampLimit("abc")).toBe(50);
    expect(clampLimit("1000")).toBe(100);
    expect(clampLimit("0")).toBe(1);
    expect(clampLimit("25")).toBe(25);
  });
});

import { afterEach, vi } from "vitest";
import { assertBirthday, errorResponse, nullableStr, readJson } from "@/lib/http";
import { ApiError as ApiErr } from "@/lib/errors";
import { route } from "@/lib/route";

describe("readJson", () => {
  const post = (body: string) => new Request("https://api.example.test/x", { method: "POST", body });

  it("parses objects and treats an empty body as {}", async () => {
    expect(await readJson(post('{"a":1}'))).toEqual({ a: 1 });
    expect(await readJson(post(""))).toEqual({});
    expect(await readJson(post("   "))).toEqual({});
  });

  it("rejects malformed JSON with 400", async () => {
    await expect(readJson(post("{bad"))).rejects.toMatchObject({ status: 400, code: "bad_request" });
  });

  it("rejects valid-but-not-an-object JSON with 400 instead of crashing handlers (null, arrays, scalars)", async () => {
    for (const body of ["null", "[]", "[1,2]", '"text"', "42", "true"]) {
      await expect(readJson(post(body)), body).rejects.toMatchObject({ status: 400, code: "bad_request" });
    }
  });

  it("enforces the body size limit with 413", async () => {
    await expect(readJson(post(JSON.stringify({ a: "x".repeat(20_000) })))).rejects.toMatchObject({
      status: 413,
      code: "payload_too_large",
    });
  });
});

describe("nullableStr", () => {
  it("distinguishes absent (leave alone), null/empty (clear) and text", () => {
    expect(nullableStr({}, "bio", 10)).toBeUndefined();
    expect(nullableStr({ bio: null }, "bio", 10)).toBeNull();
    expect(nullableStr({ bio: "" }, "bio", 10)).toBeNull();
    expect(nullableStr({ bio: "   " }, "bio", 10)).toBeNull();
    expect(nullableStr({ bio: " hi " }, "bio", 10)).toBe("hi");
  });

  it("rejects wrong types and over-long text", () => {
    expect(() => nullableStr({ bio: 5 }, "bio", 10)).toThrow(ApiError);
    expect(() => nullableStr({ bio: { $ne: 1 } }, "bio", 10)).toThrow(ApiError);
    expect(() => nullableStr({ bio: "x".repeat(11) }, "bio", 10)).toThrow(ApiError);
  });
});

describe("assertBirthday", () => {
  it("accepts real MM-DD-YYYY dates (including Feb 29)", () => {
    for (const ok of ["01-01-2000", "02-29-2000", "12-31-1998", "06-30-1999"]) expect(assertBirthday(ok)).toBe(ok);
  });

  it("rejects impossible or malformed dates", () => {
    for (const bad of ["00-10-2000", "13-01-2000", "02-29-1900", "04-31-2001", "02-29", "00-10", "13-01", "02-30", "04-31", "1-1", "01/01", "2001-01-01", "ab-cd", ""]) {
      expect(() => assertBirthday(bad), bad).toThrow(ApiError);
    }
  });
});

describe("error responses", () => {
  const savedEnv = { ...process.env };
  afterEach(() => {
    process.env.CORS_ORIGINS = savedEnv.CORS_ORIGINS;
    if (savedEnv.CORS_ORIGINS === undefined) delete process.env.CORS_ORIGINS;
    vi.restoreAllMocks();
  });

  it("maps every error code to its HTTP status", () => {
    const expected: Record<string, number> = {
      bad_request: 400,
      unauthorized: 401,
      forbidden: 403,
      password_change_required: 403,
      not_found: 404,
      conflict: 409,
      payload_too_large: 413,
      locked: 423,
      rate_limited: 429,
      internal_error: 500,
      not_implemented: 501,
      service_unavailable: 503,
    };
    for (const [code, status] of Object.entries(expected)) {
      expect(new ApiErr(code as never, "m").status, code).toBe(status);
    }
  });

  it("rate-limit errors carry Retry-After and details for the frontend", async () => {
    const res = errorResponse(
      new Request("https://api.example.test/x"),
      new ApiErr("rate_limited", "Too many requests.", { retryAfterSeconds: 42 }),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("42");
    expect(await res.json()).toEqual({
      error: "Too many requests.",
      code: "rate_limited",
      details: { retryAfterSeconds: 42 },
    });
  });

  it("a MongoDB duplicate-key race is a 409 conflict, not a 500, and leaks nothing", async () => {
    process.env.CORS_ORIGINS = "https://app.example.test";
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const handler = route(async () => {
      throw Object.assign(
        new Error('E11000 duplicate key error collection: pridehaven.documents index: slug_1 dup key: { slug: "x" }'),
        { code: 11000 },
      );
    });
    const res = await handler(
      new Request("https://api.example.test/api/documents", {
        method: "POST",
        headers: { origin: "https://app.example.test" },
      }),
      undefined,
    );
    expect(res.status).toBe(409);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.test");
    const text = await res.text();
    expect(JSON.parse(text).code).toBe("conflict");
    expect(text).not.toMatch(/E11000|index|collection|pridehaven|slug_1/);
  });

  it("unexpected exceptions become an opaque 500 with CORS headers and NO internals", async () => {
    process.env.CORS_ORIGINS = "https://app.example.test";
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const handler = route(async () => {
      throw new Error("connect ECONNREFUSED mongodb+srv://user:secret@cluster.example/db");
    });
    const res = await handler(
      new Request("https://api.example.test/api/x", { headers: { origin: "https://app.example.test" } }),
      undefined,
    );
    expect(res.status).toBe(500);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example.test");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    const text = await res.text();
    const body = JSON.parse(text) as { error: string; code: string; requestId: string };
    expect(body.code).toBe("internal_error");
    expect(body.error).toBe("An unexpected error occurred.");
    expect(body.requestId).toBeTruthy();
    expect(text).not.toMatch(/ECONNREFUSED|secret|mongodb|cluster|\bat\s+\S+\s+\(/);
  });
});
