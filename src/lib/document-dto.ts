import { ApiError, safeJsonObject } from "@/lib/http";

export type PortalDocumentDto = {
  id: string;
  type: "handbook" | "resource";
  slug: string;
  title: string;
  description: string;
  content: string;
  sections: { id: string; heading: string; body: string }[];
  publishedContent: string | null;
  publishedSections: { id: string; heading: string; body: string }[] | null;
  category: string | null;
  tags: string[];
  authorId: string | null;
  status: string;
  hidden: boolean;
  position: number;
  version: number;
  hasDraft: boolean;
  publishedAt: string | null;
  lastReviewedAt: string | null;
  archivedAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
  collaborators: { id: string; staffId: string; role: string; addedBy: string | null; createdAt: string; acknowledgedAt: string | null }[];
  collaboratorDrafts: {
    id: string;
    staffId: string;
    payload: Record<string, unknown>;
    baseDocumentUpdatedAt: string;
    createdAt: string;
    updatedAt: string;
    conflicted: boolean;
  }[];
  relations: { id: string; documentId: string; relatedDocumentId: string; kind: string; note: string | null }[];
};

export function portalDocumentDto(
  row: Record<string, unknown>,
  collaboratorRows: Record<string, unknown>[] = [],
): PortalDocumentDto {
  const content = requiredText(row.content !== undefined ? row.content : row.body, "content", true);
  const description = requiredText(row.description !== undefined ? row.description : row.summary, "description", true);
  const sections = parseSections(row.sections ?? [], "sections");
  const type = documentType(row.type, row.category);
  const publishedContent = row.publishedContent !== undefined
    ? nullableText(row.publishedContent, "publishedContent")
    : row.status === "published" ? content : null;
  const publishedSections = row.publishedSections !== undefined
    ? row.publishedSections === null ? null : parseSections(row.publishedSections, "publishedSections")
    : row.status === "published" ? sections : null;
  const category = nullableText(row.category, "category");
  const tags = stringArray(row.tags ?? [], "tags");
  if (type === "resource" && (category === null || !["handbook", "templates", "guides", "policies"].includes(category))) {
    throw invalid("category");
  }
  const status = nonEmpty(row.status, "status");
  const version = finiteNumber(row.version, "version");
  const position = finiteNumber(row.position ?? row.orderIndex, "position");
  const hidden = row.hidden === undefined ? false : boolean(row.hidden, "hidden");
  const hasDraft = row.hasDraft === undefined ? status === "draft" : boolean(row.hasDraft, "hasDraft");
  return {
    id: nonEmpty(row.id, "id"),
    type,
    slug: nonEmpty(row.slug, "slug"),
    title: nonEmpty(row.title, "title"),
    description,
    content,
    sections,
    publishedContent,
    publishedSections,
    category,
    tags,
    authorId: nullableText(row.authorId, "authorId"),
    status,
    hidden,
    position,
    version,
    hasDraft,
    publishedAt: nullableIso(row.publishedAt, "publishedAt"),
    lastReviewedAt: nullableIso(row.lastReviewedAt, "lastReviewedAt"),
    archivedAt: nullableIso(row.archivedAt, "archivedAt"),
    createdBy: nullableText(row.createdBy, "createdBy"),
    updatedBy: nullableText(row.updatedBy, "updatedBy"),
    createdAt: iso(row.createdAt, "createdAt"),
    updatedAt: iso(row.updatedAt, "updatedAt"),
    collaborators: collaboratorRows.map(collaboratorDto),
    collaboratorDrafts: parseCollaboratorDrafts(row.collaboratorDrafts ?? [], iso(row.updatedAt, "updatedAt")),
    relations: parseRelations(row.relations ?? []),
  };
}

function documentType(value: unknown, category: unknown): "handbook" | "resource" {
  if (value === "handbook" || value === "resource") return value;
  if (value !== undefined && value !== null) throw invalid("type");
  if (category === "templates" || category === "guides" || category === "policies") return "resource";
  if (category === "handbook" || category === null || category === undefined) return "handbook";
  throw invalid("type");
}

function collaboratorDto(row: Record<string, unknown>) {
  return {
    id: nonEmpty(row.id, "collaborator.id"),
    staffId: nonEmpty(row.staffId, "collaborator.staffId"),
    role: nonEmpty(row.role, "collaborator.role"),
    addedBy: nullableText(row.createdBy ?? row.addedBy, "collaborator.addedBy"),
    createdAt: iso(row.createdAt, "collaborator.createdAt"),
    acknowledgedAt: nullableIso(row.acknowledgedAt, "collaborator.acknowledgedAt"),
  };
}

function parseSections(value: unknown, field: string): { id: string; heading: string; body: string }[] {
  if (!Array.isArray(value)) throw invalid(field);
  return value.map((section) => {
    if (typeof section !== "object" || section === null || Array.isArray(section)) throw invalid(field);
    const record = section as Record<string, unknown>;
    return {
      id: nonEmpty(record.id, `${field}.id`),
      heading: requiredText(record.heading, `${field}.heading`, true),
      body: requiredText(record.body, `${field}.body`, true),
    };
  });
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) throw invalid(field);
  return value as string[];
}

function parseCollaboratorDrafts(value: unknown, documentUpdatedAt: string): PortalDocumentDto["collaboratorDrafts"] {
  if (!Array.isArray(value)) throw invalid("collaboratorDrafts");
  return value.map((draft) => {
    if (typeof draft !== "object" || draft === null || Array.isArray(draft)) throw invalid("collaboratorDrafts");
    const item = draft as Record<string, unknown>;
    const payload = safeObject(item.payload, "collaboratorDrafts.payload");
    return {
      id: nonEmpty(item.id, "collaboratorDrafts.id"),
      staffId: nonEmpty(item.staffId, "collaboratorDrafts.staffId"),
      payload,
      baseDocumentUpdatedAt: iso(item.baseDocumentUpdatedAt, "collaboratorDrafts.baseDocumentUpdatedAt"),
      createdAt: iso(item.createdAt, "collaboratorDrafts.createdAt"),
      updatedAt: iso(item.updatedAt, "collaboratorDrafts.updatedAt"),
      conflicted: boolean(item.conflicted, "collaboratorDrafts.conflicted") ||
        iso(item.baseDocumentUpdatedAt, "collaboratorDrafts.baseDocumentUpdatedAt") !== documentUpdatedAt,
    };
  });
}

function parseRelations(value: unknown): PortalDocumentDto["relations"] {
  if (!Array.isArray(value)) throw invalid("relations");
  return value.map((relation) => {
    if (typeof relation !== "object" || relation === null || Array.isArray(relation)) throw invalid("relations");
    const item = relation as Record<string, unknown>;
    return {
      id: nonEmpty(item.id, "relations.id"),
      documentId: nonEmpty(item.documentId, "relations.documentId"),
      relatedDocumentId: nonEmpty(item.relatedDocumentId, "relations.relatedDocumentId"),
      kind: nonEmpty(item.kind, "relations.kind"),
      note: nullableText(item.note, "relations.note"),
    };
  });
}

function safeObject(value: unknown, field: string): Record<string, unknown> {
  try {
    return safeJsonObject(value, field, { maxBytes: 20_000, maxDepth: 6, maxKeys: 200 });
  } catch {
    throw invalid(field);
  }
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw invalid(field);
  return value;
}

function requiredText(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) throw invalid(field);
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalid(field);
  return value;
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(field);
  return value;
}

function finiteNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalid(field);
  return value;
}

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw invalid(field);
  return date.toISOString();
}

function nullableIso(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return iso(value, field);
}

function invalid(field: string): ApiError {
  return new ApiError("bad_gateway", `The documents service returned an invalid ${field}.`);
}
