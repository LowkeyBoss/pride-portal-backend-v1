import { describe, expect, it } from "vitest";
import { documentRevisionDto } from "@/lib/document-revision-dto";

const createdAt = new Date("2026-10-01T12:00:00.000Z");

describe("documentRevisionDto", () => {
  it("maps legacy revision rows into the contract shape", () => {
    expect(documentRevisionDto({
      id: "rev-1", documentId: "doc-1", version: 2, title: "Rules", summary: "Intro", body: "Text",
      note: "Initial", createdBy: "PH-1", createdAt,
    })).toEqual({
      id: "rev-1", documentId: "doc-1", version: 2, title: "Rules", description: "Intro", content: "Text",
      sections: [], changeSummary: "Initial", changedBy: "PH-1", changedByName: null,
      kind: "published", restoredFromVersion: null, createdAt: createdAt.toISOString(),
    });
  });

  it("identifies restore revisions and source version", () => {
    expect(documentRevisionDto({
      id: "rev-2", documentId: "doc-1", version: 3, title: "Rules", description: "Intro", content: "Text",
      sections: [], note: "Restored from v1", createdBy: "PH-1", createdAt,
    })).toMatchObject({ kind: "restored", restoredFromVersion: 1, changeSummary: "Restored from v1" });
  });

  it("rejects malformed persisted revisions", () => {
    expect(() => documentRevisionDto({ id: "rev", documentId: "doc", version: "one" })).toThrow(/invalid version/);
  });
});
