import { describe, expect, it } from "vitest";
import { notificationDto, NOTIFICATION_TYPES } from "@/lib/notification-dto";

const createdAt = new Date("2026-10-01T12:00:00.000Z");
const base = {
  id: "notification-1",
  staffId: "PH-0001",
  kind: "evaluation",
  title: "Evaluation ready",
  body: "A new evaluation is ready.",
  href: "/dashboard/evaluations",
  readAt: null,
  createdAt,
};

describe("notificationDto", () => {
  it("maps persisted notification rows into the strict frontend DTO", () => {
    expect(notificationDto(base)).toEqual({
      id: "notification-1",
      userId: "PH-0001",
      type: "evaluation",
      title: "Evaluation ready",
      body: "A new evaluation is ready.",
      href: "/dashboard/evaluations",
      read: false,
      createdAt: "2026-10-01T12:00:00.000Z",
    });
    expect(NOTIFICATION_TYPES).toContain("evaluation_reminder");
  });

  it("marks a notification read when readAt is persisted", () => {
    expect(notificationDto({ ...base, readAt: createdAt }).read).toBe(true);
  });

  it("rejects any item that fails the contract instead of returning a partial list", () => {
    const invalidRows = [
      { ...base, id: " " },
      { ...base, kind: "unknown" },
      { ...base, href: "//evil.example" },
      { ...base, href: "/\\evil" },
      { ...base, readAt: "2026-10-01" },
      { ...base, createdAt: new Date("invalid") },
    ];
    for (const row of invalidRows) {
      expect(() => notificationDto(row)).toThrowError(/invalid/);
    }
  });
});
