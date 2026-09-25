/**
 * Discord OAuth response validation. Edge-safe: pure logic, no Node.js imports.
 *
 * The token exchange and `/users/@me` responses are trusted third-party input:
 * Discord can return a 200 with a non-standard body (gateway error payloads,
 * shape drift between API versions, etc.). Validating before use keeps
 * malformed values out of database queries and audit records.
 */

/** Discord snowflake ids are 17–20 digit strings today; accept a safe range. */
const SNOWFLAKE = /^\d{5,30}$/;

export type DiscordProfile = {
  id: string;
  username: string;
};

/** Parsed shape of Discord's `POST /oauth2/token` response. */
export function parseDiscordTokenResponse(raw: unknown): { accessToken: string } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { access_token } = raw as Record<string, unknown>;
  if (typeof access_token !== "string" || !access_token) return null;
  return { accessToken: access_token };
}

/**
 * Validate a raw `GET /users/@me` payload. Returns null unless the profile is
 * genuinely usable for account linking: a real snowflake id and a non-empty
 * username. Never trust a bare type cast here — an unvalidated `id` flows
 * directly into `findMany({ discordId: id })` and login-event records.
 */
export function parseDiscordProfile(raw: unknown): DiscordProfile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { id, username } = raw as Record<string, unknown>;
  if (typeof id !== "string" || !SNOWFLAKE.test(id)) return null;
  if (typeof username !== "string" || !username.trim() || username.length > 100) return null;
  return { id, username };
}
