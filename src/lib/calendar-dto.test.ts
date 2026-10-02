import { describe, expect, it } from "vitest";
import { calendarEventDto } from "@/lib/calendar-dto";

const row = {
  id: "event-1",
  title: "Team meeting",
  kind: "meeting",
  description: "Monthly check-in",
  startsAt: new Date("2026-10-02T18:00:00.000Z"),
  endsAt: null,
  allDay: false,
  location: "Online",
  relatedStaffId: "PH-0002",
  archivedAt: null,
  teamId: "team-that-is-not-part-of-this-contract",
};

describe("calendarEventDto", () => {
  it("maps persistence names to required contract names and omits backend-only fields", () => {
    const dto = calendarEventDto(row);
    expect(dto).toEqual({
      id: "event-1",
      title: "Team meeting",
      type: "meeting",
      start: "2026-10-02T18:00:00.000Z",
      end: null,
      allDay: false,
      description: "Monthly check-in",
      location: "Online",
      relatedStaffId: "PH-0002",
    });
    expect(dto).not.toHaveProperty("teamId");
    expect(dto).not.toHaveProperty("archivedAt");
  });

  it("includes archivedAt only in manager scope and supplies null for legacy absent staff relation", () => {
    expect(calendarEventDto({ ...row, relatedStaffId: undefined, archivedAt: null }, true)).toMatchObject({
      relatedStaffId: null,
      archivedAt: null,
    });
    expect(calendarEventDto({ ...row, archivedAt: null }, true)).toHaveProperty("archivedAt", null);
  });

  it("rejects rows missing contract-required fields", () => {
    expect(() => calendarEventDto({ ...row, allDay: "false" })).toThrow(/invalid allDay/);
    expect(() => calendarEventDto({ ...row, startsAt: "invalid" })).toThrow(/invalid start/);
  });
});
