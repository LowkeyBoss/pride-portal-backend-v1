import { describe, expect, it } from "vitest";
import { portalDocumentDto } from "@/lib/document-dto";

const now = new Date("2026-10-01T12:00:00.000Z");
const row = {
  id: "doc-1",
  type: "resource",
  slug: "guide",
  title: "A guide",
  description: "Short summary",
  content: "Draft body",
  sections: [{ id: "s1", heading: "Start", body: "Section body" }],
  publishedContent: null,
  publishedSections: null,
  category: "guides",
  tags: ["onboarding"],
  authorId: "PH-0001",
  status: "draft",
  hidden: false,
  position: 3,
  orderIndex: 3,
  version: 2,
  hasDraft: true,
  publishedAt: null,
  lastReviewedAt: null,
  archivedAt: null,
  createdBy: "PH-0001",
  updatedBy: "PH-0001",
  createdAt: now,
  updatedAt: now,
  collaboratorDrafts: [],
  relations: [],
};

describe("portalDocumentDto", () => {
  it("preserves explicit nullable reader fields and emits every required DTO field", () => {
    expect(portalDocumentDto(row)).toEqual({
      id: "doc-1",
      type: "resource",
      slug: "guide",
      title: "A guide",
      description: "Short summary",
      content: "Draft body",
      sections: [{ id: "s1", heading: "Start", body: "Section body" }],
      publishedContent: null,
      publishedSections: null,
      category: "guides",
      tags: ["onboarding"],
      authorId: "PH-0001",
      status: "draft",
      hidden: false,
      position: 3,
      version: 2,
      hasDraft: true,
      publishedAt: null,
      lastReviewedAt: null,
      archivedAt: null,
      createdBy: "PH-0001",
      updatedBy: "PH-0001",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      collaborators: [],
      collaboratorDrafts: [],
      relations: [],
    });
  });

  it("maps legacy handbook records while omitting backend-only content names", () => {
    const dto = portalDocumentDto({
      id: "doc-2", slug: "handbook", title: "Rules", summary: "Rules", body: "Text",
      category: "handbook", status: "published", version: 1, orderIndex: 0, authorId: null,
      publishedAt: now, archivedAt: null, createdAt: now, updatedAt: now, createdBy: null, updatedBy: null,
    });
    expect(dto).toMatchObject({
      type: "handbook",
      description: "Rules",
      content: "Text",
      sections: [],
      publishedContent: "Text",
      publishedSections: [],
      tags: [],
      hidden: false,
      hasDraft: false,
    });
    expect(dto).not.toHaveProperty("body");
    expect(dto).not.toHaveProperty("summary");
  });

  it("flags collaborator drafts based on a newer document timestamp", () => {
    const staleDraft = {
      id: "draft-1", staffId: "PH-0002", payload: { title: "Proposal" },
      baseDocumentUpdatedAt: new Date("2026-10-01T11:00:00.000Z"),
      createdAt: now, updatedAt: now, conflicted: false,
    };
    expect(portalDocumentDto({ ...row, collaboratorDrafts: [staleDraft] }).collaboratorDrafts[0].conflicted).toBe(true);
  });

  it("rejects invalid resource categories, tags, and non-array sections", () => {
    expect(() => portalDocumentDto({ ...row, category: "misc" })).toThrow(/invalid category/);
    expect(() => portalDocumentDto({ ...row, tags: "tag" })).toThrow(/invalid tags/);
    expect(() => portalDocumentDto({ ...row, sections: {} })).toThrow(/invalid sections/);
  });
});
