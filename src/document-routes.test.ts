import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  findMany: vi.fn(),
  findOne: vi.fn(),
  findOneAndUpdateGet: vi.fn(),
  updateOneGet: vi.fn(),
  updateById: vi.fn(),
  insertDoc: vi.fn(),
  upsertGet: vi.fn(),
  deleteOneDoc: vi.fn(),
  withTransaction: vi.fn(),
  edgeId: vi.fn((left: string, right: string) => `${left}::${right}`),
  isDupKeyError: vi.fn(() => false),
  requireActor: vi.fn(),
  canEditDocument: vi.fn(),
  canViewDocument: vi.fn(),
  audit: vi.fn(),
  assertStaffExists: vi.fn(),
  actor: {
    sessionId: "session-test",
    credential: "bearer",
    account: { id: "staff-owner", rank: "owner", status: "active", mustChangePassword: false },
    realAccount: { id: "staff-owner", rank: "owner", status: "active", mustChangePassword: false },
    rank: "owner",
    permissions: new Set<string>(),
    impersonating: false,
    impersonationMode: null,
    invalidImpersonation: false,
    session: {},
  },
}));

vi.mock("@/db", () => ({
  ...mocks,
}));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requireActor: mocks.requireActor };
});
vi.mock("@/lib/documents", () => ({
  canEditDocument: mocks.canEditDocument,
  canViewDocument: mocks.canViewDocument,
}));
vi.mock("@/lib/services", () => ({
  audit: mocks.audit,
  assertStaffExists: mocks.assertStaffExists,
}));

import { POST as createDocumentHandler, GET as listDocumentsHandler, PATCH as patchDocumentHandler } from "@/app/api/documents/route";
import { GET as listBookmarksHandler, POST as toggleBookmarkHandler } from "@/app/api/documents/bookmarks/route";
import {
  POST as addCollaboratorHandler,
  PATCH as resolveCollaboratorHandler,
  DELETE as removeCollaboratorHandler,
} from "@/app/api/documents/collaborators/route";
import { GET as listRevisionsHandler, POST as restoreRevisionHandler } from "@/app/api/documents/revisions/route";
import { PATCH as orderDocumentsHandler } from "@/app/api/documents/order/route";

const createDocument = (req: Request) => createDocumentHandler(req, undefined);
const listDocuments = (req: Request) => listDocumentsHandler(req, undefined);
const patchDocument = (req: Request) => patchDocumentHandler(req, undefined);
const listBookmarks = (req: Request) => listBookmarksHandler(req, undefined);
const toggleBookmark = (req: Request) => toggleBookmarkHandler(req, undefined);
const addCollaborator = (req: Request) => addCollaboratorHandler(req, undefined);
const resolveCollaborator = (req: Request) => resolveCollaboratorHandler(req, undefined);
const removeCollaborator = (req: Request) => removeCollaboratorHandler(req, undefined);
const listRevisions = (req: Request) => listRevisionsHandler(req, undefined);
const restoreRevision = (req: Request) => restoreRevisionHandler(req, undefined);
const orderDocuments = (req: Request) => orderDocumentsHandler(req, undefined);

const now = new Date("2026-10-01T12:00:00.000Z");

function documentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "doc-1",
    slug: "handbook",
    aliases: [],
    type: "handbook",
    title: "Handbook",
    summary: "Description",
    description: "Description",
    body: "Working text",
    content: "Working text",
    sections: [],
    publishedContent: null,
    publishedSections: null,
    category: "handbook",
    tags: [],
    status: "draft",
    hidden: false,
    version: 1,
    orderIndex: 0,
    position: 0,
    hasDraft: true,
    authorId: "staff-owner",
    publishedAt: null,
    lastReviewedAt: null,
    collaboratorDrafts: [],
    relations: [],
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: "staff-owner",
    updatedBy: "staff-owner",
    ...overrides,
  };
}

function revisionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "rev-1",
    documentId: "doc-1",
    version: 1,
    title: "Handbook",
    description: "Description",
    summary: "Description",
    content: "Working text",
    body: "Working text",
    sections: [],
    changeSummary: null,
    note: null,
    changedBy: "staff-owner",
    changedByName: null,
    kind: "published",
    restoredFromVersion: null,
    createdAt: now,
    createdBy: "staff-owner",
    ...overrides,
  };
}

function apiRow(row: Record<string, unknown>) {
  const { _id, ...fields } = row;
  return { ...fields, id: _id ?? row.id };
}

function request(url: string, method = "GET", body?: unknown): Request {
  return new Request(url, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

async function jsonResponse(response: Response) {
  return response.json() as Promise<Record<string, any>>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActor.mockResolvedValue(mocks.actor);
  mocks.canEditDocument.mockResolvedValue(true);
  mocks.canViewDocument.mockResolvedValue(true);
  mocks.assertStaffExists.mockResolvedValue(undefined);
  mocks.audit.mockResolvedValue(undefined);
  mocks.findById.mockResolvedValue(null);
  mocks.findMany.mockResolvedValue([]);
  mocks.findOne.mockResolvedValue(null);
  mocks.findOneAndUpdateGet.mockResolvedValue(null);
  mocks.updateOneGet.mockResolvedValue(null);
  mocks.updateById.mockResolvedValue(null);
  mocks.deleteOneDoc.mockResolvedValue(0);
  mocks.upsertGet.mockResolvedValue(null);
  mocks.insertDoc.mockImplementation(async (_name: string, row: Record<string, unknown>) => apiRow(row));
  mocks.withTransaction.mockImplementation(async (fn: (session?: undefined) => Promise<unknown>) => fn(undefined));
});

describe("document endpoint contract behavior", () => {
  it("creates only contract fields and wraps the DTO in {document}", async () => {
    mocks.findOne.mockResolvedValue(null);
    const invalid = await createDocument(request("https://api.example.test/api/documents", "POST", {
      type: "handbook", title: "Rules", authorId: "client-controlled",
    }));
    expect(invalid.status).toBe(400);

    const response = await createDocument(request("https://api.example.test/api/documents", "POST", {
      type: "handbook", title: "Rules", content: "Read this", sections: [{ heading: "Start", body: "Welcome" }],
    }));
    const body = await jsonResponse(response);
    expect(response.status).toBe(201);
    expect(Object.keys(body)).toEqual(["document"]);
    expect(body.document).toMatchObject({
      type: "handbook", title: "Rules", content: "Read this", status: "draft",
      authorId: "staff-owner", publishedContent: null, publishedSections: null,
    });
    expect(mocks.insertDoc).toHaveBeenCalledWith("documents", expect.objectContaining({
      type: "handbook", title: "Rules", authorId: "staff-owner", status: "draft",
    }));
  });

  it("lists all required document fields in the contract {documents} envelope", async () => {
    const doc = documentRow();
    mocks.findMany.mockImplementation(async (name: string) => name === "documents" ? [doc] : []);
    const response = await listDocuments(request("https://api.example.test/api/documents?type=handbook&scope=manage"));
    const body = await jsonResponse(response);
    expect(response.status).toBe(200);
    expect(Object.keys(body)).toEqual(["documents"]);
    expect(body.documents[0]).toMatchObject({
      id: doc.id, type: "handbook", title: "Handbook", description: "Description",
      content: "Working text", publishedContent: null, publishedSections: null,
      collaborators: [], collaboratorDrafts: [], relations: [],
    });
  });

  it("saves by baseDocumentUpdatedAt, marks metadata-only edits as drafts, and rejects stale timestamps", async () => {
    const doc = documentRow({
      status: "published", version: 7, content: "Live", body: "Live", publishedContent: "Live", publishedSections: [],
    });
    mocks.findById.mockResolvedValue(doc);
    mocks.findOneAndUpdateGet.mockImplementation(async (_name: string, _filter: unknown, patch: Record<string, unknown>) => ({ ...doc, ...patch }));

    const saved = await patchDocument(request("https://api.example.test/api/documents", "PATCH", {
      id: doc.id, action: "save", title: "New title", baseDocumentUpdatedAt: now.toISOString(),
    }));
    const body = await jsonResponse(saved);
    expect(saved.status).toBe(200);
    expect(Object.keys(body)).toEqual(["document"]);
    expect(body.document).toMatchObject({ title: "New title", version: 8, hasDraft: true });

    const stale = await patchDocument(request("https://api.example.test/api/documents", "PATCH", {
      id: doc.id, action: "save", title: "Overwritten", baseDocumentUpdatedAt: "2020-01-01T00:00:00.000Z",
    }));
    expect(stale.status).toBe(409);
    expect((await jsonResponse(stale)).code).toBe("conflict");
  });

  it("publishes an immutable revision in the same transaction and returns the contract envelope", async () => {
    const doc = documentRow({ version: 4, content: "Ready", body: "Ready", description: "Summary", summary: "Summary" });
    mocks.findById.mockResolvedValue(doc);
    mocks.findOneAndUpdateGet.mockImplementation(async (_name: string, _filter: unknown, patch: Record<string, unknown>) => ({ ...doc, ...patch }));

    const response = await patchDocument(request("https://api.example.test/api/documents", "PATCH", {
      id: doc.id, action: "publish", changeSummary: "Approved",
    }));
    const body = await jsonResponse(response);
    expect(response.status).toBe(200);
    expect(Object.keys(body)).toEqual(["document"]);
    expect(body.document).toMatchObject({ status: "published", content: "Ready", version: 5, hasDraft: false });
    expect(mocks.withTransaction).toHaveBeenCalledOnce();
    expect(mocks.insertDoc).toHaveBeenCalledWith("documentRevisions", expect.objectContaining({
      documentId: doc.id, version: 5, content: "Ready", changeSummary: "Approved", kind: "published",
    }), undefined);
  });

  it("returns an exact, server-derived bookmark list", async () => {
    const doc = documentRow({ status: "published", publishedAt: now });
    const bookmarks: Record<string, unknown>[] = [];
    mocks.findOne.mockResolvedValue(null);
    mocks.findById.mockResolvedValue(doc);
    mocks.canViewDocument.mockResolvedValue(true);
    mocks.insertDoc.mockImplementation(async (_name: string, row: Record<string, unknown>) => {
      bookmarks.push(apiRow(row));
      return apiRow(row);
    });
    mocks.findMany.mockImplementation(async (name: string) => name === "documentBookmarks" ? [...bookmarks] : []);

    const hostile = await toggleBookmark(request("https://api.example.test/api/documents/bookmarks", "POST", {
      documentId: doc.id, staffId: "staff-other",
    }));
    expect(hostile.status).toBe(400);

    const response = await toggleBookmark(request("https://api.example.test/api/documents/bookmarks", "POST", { documentId: doc.id }));
    const body = await jsonResponse(response);
    expect(response.status).toBe(200);
    expect(body).toEqual({ bookmarks: [doc.id] });
    expect(bookmarks[0]).toMatchObject({ documentId: doc.id, staffId: "staff-owner" });

    const listed = await listBookmarks(request("https://api.example.test/api/documents/bookmarks"));
    expect(await jsonResponse(listed)).toEqual({ bookmarks: [doc.id] });
  });

  it("adds collaborators with the contract request shape and returns the updated document", async () => {
    const doc = documentRow();
    const collaborator = {
      id: `${doc.id}::staff-editor`, documentId: doc.id, staffId: "staff-editor", role: "editor",
      createdBy: "staff-owner", createdAt: now, acknowledgedAt: null, status: "accepted",
    };
    mocks.findById.mockResolvedValue(doc);
    mocks.upsertGet.mockResolvedValue(collaborator);
    mocks.findMany.mockResolvedValue([collaborator]);

    const invalid = await addCollaborator(request("https://api.example.test/api/documents/collaborators", "POST", {
      documentId: doc.id, staffId: "staff-editor", role: "viewer",
    }));
    expect(invalid.status).toBe(400);

    const response = await addCollaborator(request("https://api.example.test/api/documents/collaborators", "POST", {
      documentId: doc.id, staffId: "staff-editor",
    }));
    const body = await jsonResponse(response);
    expect(response.status).toBe(200);
    expect(Object.keys(body)).toEqual(["document"]);
    expect(body.document.collaborators).toEqual([expect.objectContaining({
      staffId: "staff-editor", role: "editor", addedBy: "staff-owner",
    })]);
    expect(mocks.upsertGet).toHaveBeenCalledWith("documentCollaborators", {
      documentId: doc.id, staffId: "staff-editor",
    }, expect.objectContaining({ role: "editor", status: "accepted" }), expect.objectContaining({
      documentId: doc.id, staffId: "staff-editor", role: "editor",
    }));
  });

  it("acknowledges, accepts, and dismisses collaborator drafts using contract actions", async () => {
    const draft = {
      id: "draft-1", staffId: "staff-editor", payload: { title: "Proposed title" },
      baseDocumentUpdatedAt: now, createdAt: now, updatedAt: now, conflicted: false,
    };
    let current: Record<string, any> = documentRow({ collaboratorDrafts: [draft] });
    mocks.findById.mockImplementation(async () => current);
    mocks.findOneAndUpdateGet.mockImplementation(async (_name: string, _filter: unknown, update: Record<string, unknown>) => {
      current = { ...current, ...update };
      return current;
    });
    const collaborator = {
      id: `${current.id}::staff-owner`, documentId: current.id, staffId: "staff-owner", role: "editor",
      createdBy: "staff-owner", createdAt: now, acknowledgedAt: now,
    };
    mocks.updateOneGet.mockResolvedValue(collaborator);
    mocks.findMany.mockResolvedValue([collaborator]);
    const acknowledged = await resolveCollaborator(request("https://api.example.test/api/documents/collaborators", "PATCH", {
      action: "acknowledge", documentId: current.id,
    }));
    expect(acknowledged.status).toBe(200);
    expect(mocks.updateOneGet).toHaveBeenCalledWith("documentCollaborators", {
      documentId: current.id, staffId: "staff-owner", status: { $ne: "dismissed" },
    }, { acknowledgedAt: expect.any(Date) });

    mocks.findMany.mockResolvedValue([]);
    const accepted = await resolveCollaborator(request("https://api.example.test/api/documents/collaborators", "PATCH", {
      action: "accept", documentId: current.id, staffId: "staff-editor",
    }));
    expect(accepted.status).toBe(200);
    expect((await jsonResponse(accepted)).document).toMatchObject({
      title: "Proposed title", collaboratorDrafts: [], hasDraft: true,
    });

    current = documentRow({ collaboratorDrafts: [{ ...draft, id: "draft-2" }] });
    const dismissed = await resolveCollaborator(request("https://api.example.test/api/documents/collaborators", "PATCH", {
      action: "dismiss", documentId: current.id, staffId: "staff-editor",
    }));
    expect(dismissed.status).toBe(200);
    expect((await jsonResponse(dismissed)).document.collaboratorDrafts).toEqual([]);

    const conflictDraft = { ...draft, baseDocumentUpdatedAt: new Date("2026-09-30T12:00:00.000Z") };
    current = documentRow({ collaboratorDrafts: [conflictDraft] });
    const stale = await resolveCollaborator(request("https://api.example.test/api/documents/collaborators", "PATCH", {
      action: "accept", documentId: current.id, staffId: "staff-editor",
    }));
    expect(stale.status).toBe(409);
    expect(mocks.findOneAndUpdateGet).toHaveBeenLastCalledWith("documents", { _id: current.id, version: 1 }, expect.objectContaining({
      collaboratorDrafts: [expect.objectContaining({ staffId: "staff-editor", conflicted: true })],
    }));
  });

  it("removes collaborators from a DELETE JSON body rather than query parameters", async () => {
    const doc = documentRow();
    mocks.findById.mockResolvedValue(doc);
    mocks.deleteOneDoc.mockResolvedValue(1);
    mocks.findMany.mockResolvedValue([]);

    const queryOnly = await removeCollaborator(request(
      `https://api.example.test/api/documents/collaborators?documentId=${doc.id}&staffId=staff-editor`, "DELETE",
    ));
    expect(queryOnly.status).toBe(400);

    const response = await removeCollaborator(request("https://api.example.test/api/documents/collaborators", "DELETE", {
      documentId: doc.id, staffId: "staff-editor",
    }));
    expect(response.status).toBe(200);
    expect(Object.keys(await jsonResponse(response))).toEqual(["document"]);
    expect(mocks.deleteOneDoc).toHaveBeenCalledWith("documentCollaborators", { documentId: doc.id, staffId: "staff-editor" }, undefined);
  });

  it("compares revisions to current content with stable line-diff statistics", async () => {
    const doc = documentRow({ status: "published", content: "alpha\nnew", body: "alpha\nnew" });
    const revision = revisionRow({ content: "alpha\nold", body: "alpha\nold" });
    mocks.findById.mockResolvedValue(doc);
    mocks.findMany.mockResolvedValue([revision]);

    const response = await listRevisions(request(
      "https://api.example.test/api/documents/revisions?documentId=doc-1&compare=rev-1&to=current",
    ));
    const body = await jsonResponse(response);
    expect(response.status).toBe(200);
    expect(Object.keys(body)).toEqual(["revisions", "diff"]);
    expect(body.diff).toEqual({
      from: "rev-1", to: "current",
      lines: [
        { kind: "same", text: "alpha" },
        { kind: "removed", text: "old" },
        { kind: "added", text: "new" },
      ],
      stats: { added: 1, removed: 1 },
    });
  });

  it("restores by revisionId, advances the version, and records restore provenance", async () => {
    const original = documentRow({ version: 4, status: "published", content: "current", body: "current" });
    const target = revisionRow({ id: "rev-old", version: 2, content: "restored body", body: "restored body" });
    let current: Record<string, any> = original;
    mocks.findById.mockImplementation(async (name: string) => name === "documentRevisions" ? target : current);
    mocks.findOneAndUpdateGet.mockImplementation(async (_name: string, _filter: unknown, patch: Record<string, unknown>) => {
      current = { ...current, ...patch };
      return current;
    });

    const response = await restoreRevision(request("https://api.example.test/api/documents/revisions", "POST", {
      documentId: original.id, revisionId: target.id,
    }));
    const body = await jsonResponse(response);
    expect(response.status).toBe(200);
    expect(Object.keys(body)).toEqual(["document"]);
    expect(body.document).toMatchObject({ content: "restored body", version: 5, status: "published" });
    expect(mocks.insertDoc).toHaveBeenCalledWith("documentRevisions", expect.objectContaining({
      documentId: original.id, version: 5, kind: "restored", restoredFromVersion: 2,
    }), undefined);
  });

  it("requires type/order and emits only {documents} for reordering", async () => {
    const doc = documentRow();
    mocks.findMany.mockImplementation(async (name: string) => name === "documents" ? [doc] : []);
    mocks.updateById.mockResolvedValue(doc);

    const invalid = await orderDocuments(request("https://api.example.test/api/documents/order", "PATCH", { order: [doc.id] }));
    expect(invalid.status).toBe(400);
    const response = await orderDocuments(request("https://api.example.test/api/documents/order", "PATCH", {
      type: "handbook", order: [doc.id],
    }));
    expect(response.status).toBe(200);
    expect(await jsonResponse(response)).toEqual({ documents: [expect.objectContaining({ id: doc.id, type: "handbook" })] });
  });
});
