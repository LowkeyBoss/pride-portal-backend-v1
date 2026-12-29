/** Shared civil calendar rules. Calendar values are never parsed by Date.parse. */
export const DATE_FORMATS = ["MM-DD-YYYY", "DD-MM-YYYY", "YYYY-MM-DD"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const DEFAULT_DATE_FORMAT: DateFormat = "MM-DD-YYYY";
export function isDateFormat(value: unknown): value is DateFormat {
  return DATE_FORMATS.some((format) => format === value);
}

/** Convert only from a declared format. No locale guessing, pivot years or rollover. */
export function canonicalDate(value: unknown, format: DateFormat = DEFAULT_DATE_FORMAT): string | null {
  if (typeof value !== "string" || !isDateFormat(format) || value.length !== 10) return null;
  const match = (format === "YYYY-MM-DD" ? /^(\d{4})-(\d\d)-(\d\d)$/ : /^(\d\d)-(\d\d)-(\d{4})$/).exec(value);
  if (!match) return null;
  const [, a, b, c] = match;
  const [mm, dd, yyyy] = format === "YYYY-MM-DD" ? [b,c,a] : format === "DD-MM-YYYY" ? [b,a,c] : [a,b,c];
  const y = Number(yyyy), m = Number(mm), d = Number(dd);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  if (!y || !m || m > 12 || !d || d > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m-1]) return null;
  return `${mm}-${dd}-${yyyy}`;
}

export function displayDate(value: string, format: DateFormat = DEFAULT_DATE_FORMAT): string {
  if (!canonicalDate(value)) return "";
  const [mm, dd, yyyy] = value.split("-");
  return format === "YYYY-MM-DD" ? `${yyyy}-${mm}-${dd}` : format === "DD-MM-YYYY" ? `${dd}-${mm}-${yyyy}` : value;
}
/** Chronological keys are for comparison and native input controls, not persistence. */
export function dayKey(value: string): string { return displayDate(value, "YYYY-MM-DD"); }
export function utcDay(instant: Date): string {
  return canonicalDate(instant.toISOString().slice(0, 10), "YYYY-MM-DD")!;
}
export function parseInstant(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) return null;
  if (!canonicalDate(value.slice(0,10), "YYYY-MM-DD")) return null;
  const result = new Date(value);
  return Number.isFinite(result.getTime()) ? result : null;
}
export function temporalKey(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : dayKey(value) || parseInstant(value)?.toISOString() || "";
}
