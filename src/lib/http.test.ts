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
    expect(dateValue({ a: "2026-01-01" }, "a")).toBeInstanceOf(Date);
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

  it("rejects malformed cursors", () => {
    expect(decodeCursor(null)).toBeNull();
    expect(decodeCursor("!!!not-base64!!!")).toBeNull();
    expect(decodeCursor(Buffer.from("no-separator").toString("base64url"))).toBeNull();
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
