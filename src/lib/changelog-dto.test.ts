import { describe, expect, it } from "vitest";
import { changelogDto } from "@/lib/changelog-dto";

const createdAt = new Date("2026-10-01T12:00:00.000Z");

describe("changelogDto", () => {
  it("maps legacy persisted release rows into the frontend changelog contract", () => {
    expect(changelogDto({
      id: "change-1",
      version: "1.2.0",
      title: "Portal update",
      body: "Small improvements.",
      releasedAt: createdAt,
      archivedAt: null,
      createdAt,
      updatedAt: createdAt,
    })).toEqual({
      id: "change-1",
      title: "Portal update",
      category: null,
      description: "Small improvements.",
      recordedAt: createdAt.toISOString(),
      precision: null,
      version: "1.2.0",
      build: null,
      author: null,
      source: null,
      status: "published",
      createdAt: createdAt.toISOString(),
      updatedAt: createdAt.toISOString(),
    });
  });

  it("preserves explicit null dates, metadata and archive state", () => {
    expect(changelogDto({
      id: "change-2",
      title: "Draft",
      description: "",
      recordedAt: null,
      releasedAt: createdAt,
      status: "archived",
      archivedAt: createdAt,
      category: "security",
      precision: "date",
      sections: [{ category: "fixed", items: ["A bug fix"] }],
      createdAt: null,
      updatedAt: null,
    })).toMatchObject({
      recordedAt: null,
      description: "",
      status: "archived",
      category: "security",
      precision: "date",
      sections: [{ category: "fixed", items: ["A bug fix"] }],
      createdAt: null,
      updatedAt: null,
    });
  });

  it("rejects malformed persisted entities rather than emitting a partial DTO", () => {
    expect(() => changelogDto({ id: "x", title: "", description: "" })).toThrow(/invalid title/);
    expect(() => changelogDto({ id: "x", title: "Title", description: "", status: "pending" })).toThrow(/invalid status/);
    expect(() => changelogDto({
      id: "x", title: "Title", description: "", sections: [{ category: "unknown", items: [] }],
    })).toThrow(/invalid sections/);
  });
});
