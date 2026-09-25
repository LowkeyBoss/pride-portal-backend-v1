import { describe, expect, it } from "vitest";
import { parseDiscordProfile, parseDiscordTokenResponse } from "@/lib/discord";

describe("parseDiscordTokenResponse", () => {
  it("accepts a well-formed token response", () => {
    expect(parseDiscordTokenResponse({ access_token: "tok123", token_type: "Bearer" })).toEqual({
      accessToken: "tok123",
    });
  });

  it("rejects missing, empty, or non-string access tokens", () => {
    expect(parseDiscordTokenResponse({})).toBeNull();
    expect(parseDiscordTokenResponse({ access_token: "" })).toBeNull();
    expect(parseDiscordTokenResponse({ access_token: 42 })).toBeNull();
    expect(parseDiscordTokenResponse(null)).toBeNull();
    expect(parseDiscordTokenResponse("access_token=abc")).toBeNull();
  });
});

describe("parseDiscordProfile", () => {
  it("accepts a genuine profile", () => {
    expect(
      parseDiscordProfile({ id: "123456789012345678", username: "pqueue", discriminator: "0" }),
    ).toEqual({ id: "123456789012345678", username: "pqueue" });
  });

  it("rejects missing or malformed snowflake ids", () => {
    expect(parseDiscordProfile({ username: "x" })).toBeNull();
    expect(parseDiscordProfile({ id: undefined, username: "x" })).toBeNull();
    expect(parseDiscordProfile({ id: 123456789012345678, username: "x" })).toBeNull();
    expect(parseDiscordProfile({ id: "not-a-snowflake", username: "x" })).toBeNull();
    expect(parseDiscordProfile({ id: "", username: "x" })).toBeNull();
  });

  it("rejects error-shaped payloads Discord may return with a 200", () => {
    expect(parseDiscordProfile({ message: "401: Unauthorized", code: 0 })).toBeNull();
    expect(parseDiscordProfile({ retry_after: 5, global: false })).toBeNull();
  });

  it("rejects missing or oversized usernames", () => {
    expect(parseDiscordProfile({ id: "123456789012345678" })).toBeNull();
    expect(parseDiscordProfile({ id: "123456789012345678", username: "  " })).toBeNull();
    expect(
      parseDiscordProfile({ id: "123456789012345678", username: "x".repeat(101) }),
    ).toBeNull();
  });
});
