import {
  findMany,
  findOne,
  insertDoc,
  updateById,
  updateManyDocs,
  withTransaction,
  type TrainingModule,
  type TrainingModuleDoc,
  type TrainingTrackDoc,
} from "@/db";
import {
  ApiError,
  DOCUMENT_BODY_LIMIT,
  enumValue,
  intValue,
  json,
  newId,
  nullableStr,
  readJson,
  str,
} from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission, type Actor } from "@/lib/auth";
import { assertStaffExists, audit } from "@/lib/services";
import {
  moduleDto,
  parseMetadata,
  parseQuiz,
  parseRequirement,
  parseSections,
  parseStringArray,
  trackDto,
} from "@/lib/training-dto";
import { COMPLETION_RULES, MODULE_TYPES } from "@/db/collections";
import type { Filter } from "mongodb";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Modules of a track, ordered. */
async function modulesOfTrack(trackId: string, includeDrafts: boolean): Promise<TrainingModule[]> {
  const filter: Filter<TrainingModuleDoc> = { trackId, archivedAt: null };
  if (!includeDrafts) filter.status = "published";
  return findMany<TrainingModuleDoc>("trainingModules", filter, { sort: { order: 1, createdAt: 1, _id: 1 } });
}

/**
 * `GET /training/catalog` (frontendcontract §5):
 *   ?view=member    → `{tracks:[TrainingTrack]}` — published tracks only
 *   ?view=builder   → `{tracks:[TrainingTrack]}` — everything, incl. drafts
 *   ?moduleId=…     → `{module: {module, track} | null}`
 */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:training");
  const url = new URL(req.url);
  const view = url.searchParams.get("view") ?? "member";
  const moduleId = url.searchParams.get("moduleId");
  const builder = actor.permissions.has("manage:training_catalog");

  if (moduleId) {
    const moduleDoc = await findOne<TrainingModuleDoc>("trainingModules", { _id: moduleId, archivedAt: null });
    if (!moduleDoc || (!builder && moduleDoc.status !== "published")) return json(req, { module: null });
    if (!moduleDoc.trackId) return json(req, { module: null });
    const track = await findOne<TrainingTrackDoc>("trainingTracks", { _id: moduleDoc.trackId });
    if (!track || (!builder && track.status !== "published")) return json(req, { module: null });
    return json(req, { module: { module: moduleDto(moduleDoc), track: trackDto(track, []) } });
  }

  if (view === "builder") {
    requirePermission(actor, "manage:training_catalog");
    const tracks = await findMany<TrainingTrackDoc>("trainingTracks", {}, { sort: { order: 1, createdAt: 1, _id: 1 } });
    const modules = await findMany<TrainingModuleDoc>("trainingModules", {}, { sort: { order: 1, createdAt: 1, _id: 1 } });
    return json(req, {
      tracks: tracks.map((track) =>
        trackDto(track, modules.filter((module) => module.trackId === track.id)),
      ),
    });
  }

  const tracks = await findMany<TrainingTrackDoc>(
    "trainingTracks",
    { status: "published", archivedAt: null },
    { sort: { order: 1, createdAt: 1, _id: 1 } },
  );
  const modules = await findMany<TrainingModuleDoc>(
    "trainingModules",
    { status: "published", archivedAt: null },
    { sort: { order: 1, createdAt: 1, _id: 1 } },
  );
  return json(req, {
    tracks: tracks.map((track) =>
      trackDto(track, modules.filter((module) => module.trackId === track.id)),
    ),
  });
});

/**
 * `POST /training/catalog` — create (no `id`) or update (with `id`) a track or
 * module: `{entity:"track"|"module", …}` → `{track}` / `{module}`.
 */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:training_catalog");
  const body = await readJson(req, DOCUMENT_BODY_LIMIT);
  const entity = str(body, "entity", { required: true })!;
  if (entity === "track") return upsertTrack(req, actor, body);
  if (entity === "module") return upsertModule(req, actor, body);
  throw new ApiError("bad_request", '`entity` must be "track" or "module".');
});

/**
 * `PATCH /training/catalog` — independent partial edits, status changes and ordering:
 *   {entity:"track"|"module", id, status}   → `{track}` / `{module}`
 *   {entity:"track-order", ids:[…]}         → `{tracks:[…]}`
 *   {entity:"module-order", trackId, ids}   → `{modules:[…]}`
 */
export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:training_catalog");
  const body = await readJson(req, DOCUMENT_BODY_LIMIT);
  const entity = str(body, "entity", { required: true })!;
  const now = new Date();

  if (entity === "track-order" || entity === "module-order") {
    const ids = parseStringArray(body.ids, "ids", 500);
    if (new Set(ids).size !== ids.length) throw new ApiError("bad_request", "`ids` must not repeat.");
    if (!ids.length) throw new ApiError("bad_request", "`ids` must not be empty.");

    if (entity === "module-order") {
      const trackId = str(body, "trackId", { required: true })!;
      const track = await findOne<TrainingTrackDoc>("trainingTracks", { _id: trackId });
      if (!track) throw new ApiError("not_found", "Track not found.");
      const current = await modulesOfTrack(trackId, true);
      if (ids.some(id => !current.some(row => row.id === id))) throw new ApiError("not_found", "Some modules could not be found.");
      const order = [...ids, ...current.map(row => row.id).filter(id => !ids.includes(id))];
      await withTransaction(async session => {
        for (const [index, id] of order.entries()) {
          const row = await updateById<TrainingModuleDoc>("trainingModules", id,
            { order: index, updatedAt: now, updatedBy: actor.realAccount.id }, session);
          if (!row) throw new ApiError("conflict", "Catalog changed during reorder.");
        }
      });
      const rows = await modulesOfTrack(trackId, true);
      await audit({ req, actor, action: "training_catalog.modules_reordered", severity: "low", metadata: { trackId, ids } });
      return json(req, { modules: rows.map(moduleDto) });
    }

    for (const [index, id] of ids.entries()) {
      const updated = await updateManyDocs<TrainingTrackDoc>(
        "trainingTracks",
        { _id: id },
        { order: index, updatedAt: now, updatedBy: actor.realAccount.id },
      );
      if (!updated) throw new ApiError("not_found", "Track not found.");
    }
    const rows = await findMany<TrainingTrackDoc>("trainingTracks", { _id: { $in: ids } });
    const modules = await findMany<TrainingModuleDoc>("trainingModules", { archivedAt: null });
    await audit({ req, actor, action: "training_catalog.tracks_reordered", severity: "low", metadata: { ids } });
    return json(req, {
      tracks: rows
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map((track) => trackDto(track, modules.filter((module) => module.trackId === track.id))),
    });
  }

  if (entity !== "track" && entity !== "module") {
    throw new ApiError("bad_request", '`entity` must be "track", "module", "track-order" or "module-order".');
  }
  str(body, "id", { required: true, min: 1 });
  const editable = new Set(["title", "description", "metadata", "order", "status", ...(entity === "module"
    ? ["type", "completionRule", "durationMinutes", "sections", "quiz", "passingScore", "instructions", "trackId"]
    : ["requirement", "eligibleStaffIds", "icon", "accent"])]);
  const keys = Object.keys(body).filter(k => k !== "entity" && k !== "id");
  if (!keys.length || keys.some(k => !editable.has(k))) throw new ApiError("bad_request", "Invalid catalog patch fields.");
  for (const k of ["title", "status", "type", "completionRule", "order", "durationMinutes", "icon", "accent", "trackId"]) {
    if (k in body && (body[k] == null || (typeof body[k] === "string" && !body[k].trim()))) throw new ApiError("bad_request", `Invalid ${k}.`);
  }
  if (body.order !== undefined && (typeof body.order !== "number" || !Number.isSafeInteger(body.order) || body.order < 0)) throw new ApiError("bad_request", "Invalid order.");
  return entity === "module" ? upsertModule(req, actor, body) : upsertTrack(req, actor, body);
});

/** `DELETE /training/catalog` carries a JSON body: `{entity:"track", id}` → `{ok:true}`. */
export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:training_catalog");
  const body = await readJson(req);
  const entity = str(body, "entity", { required: true })!;
  const id = str(body, "id", { required: true })!;
  const now = new Date();

  if (entity === "module") {
    const row = await updateById<TrainingModuleDoc>("trainingModules", id, {
      status: "archived",
      archivedAt: now,
      updatedAt: now,
      updatedBy: actor.realAccount.id,
    });
    if (!row) throw new ApiError("not_found", "Module not found.");
    await audit({ req, actor, action: "training_catalog.module_deleted", severity: "moderate", entityId: id });
    return json(req, { ok: true });
  }
  if (entity !== "track") throw new ApiError("bad_request", '`entity` must be "track" or "module".');

  const row = await updateById<TrainingTrackDoc>("trainingTracks", id, {
    status: "archived",
    archivedAt: now,
    updatedAt: now,
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Track not found.");
  // Modules of a deleted track leave every reader view with it.
  await updateManyDocs<TrainingModuleDoc>("trainingModules", { trackId: id }, {
    status: "archived",
    archivedAt: now,
    updatedAt: now,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "training_catalog.track_deleted", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});

/* ------------------------------- upserts ------------------------------ */

async function upsertTrack(req: Request, actor: Actor, body: Record<string, unknown>) {
  const now = new Date();
  const id = str(body, "id");
  const requirement = id && body.requirement === undefined ? undefined : parseRequirement(body.requirement);
  const eligibleStaffIds = parseStringArray(body.eligibleStaffIds, "eligibleStaffIds", 200);
  if (eligibleStaffIds.length) await assertStaffExists(...eligibleStaffIds);
  const status = enumValue(body, "status", ["draft", "published", "archived"] as const);

  if (id) {
    const patch: Record<string, unknown> = {
      ...(body.requirement === undefined ? {} : { requirement }),
      ...(body.eligibleStaffIds === undefined ? {} : { eligibleStaffIds }),
      updatedAt: now,
      updatedBy: actor.realAccount.id,
    };
    const title = str(body, "title", { max: 160 });
    if (title !== undefined) patch.title = title;
    const icon = str(body, "icon", { max: 40 });
    if (icon !== undefined) patch.icon = icon;
    const accent = str(body, "accent", { max: 40 });
    if (accent !== undefined) patch.accent = accent;
    const description = nullableStr(body, "description", 4000);
    if (description !== undefined) patch.description = description ?? "";
    const order = intValue(body, "order");
    if (order !== undefined) patch.order = order;
    if (body.metadata !== undefined) patch.metadata = parseMetadata(body.metadata);
    // Status is applied only when the request provides it: a plain edit must
    // not silently unpublish (or re-publish) the track.
    if (status !== undefined) {
      patch.status = status;
      patch.archivedAt = status === "archived" ? now : null;
    }
    if (status) {
      const prior = await findOne<TrainingTrackDoc>("trainingTracks", { _id: id });
      if (status === "published" && !prior?.publishedAt) patch.publishedAt = now;
      if (status === "archived" && prior?.archivedAt) patch.archivedAt = prior.archivedAt;
    }
    const row = await updateById<TrainingTrackDoc>("trainingTracks", id, patch);
    if (!row) throw new ApiError("not_found", "Track not found.");
    await audit({ req, actor, action: "training_catalog.track_updated", severity: "low", entityId: id });
    return json(req, { track: trackDto(row, await modulesOfTrack(id, true)) });
  }

  const title = str(body, "title", { required: true, max: 160 })!;
  const trackStatus = status ?? "draft";
  const row = await insertDoc<TrainingTrackDoc>("trainingTracks", {
    _id: newId("trk"),
    title,
    icon: str(body, "icon", { max: 40 }) ?? "",
    accent: str(body, "accent", { max: 40 }) ?? "",
    description: str(body, "description", { max: 4000 }) ?? "",
    requirement: requirement!,
    eligibleStaffIds,
    status: trackStatus,
    ...(trackStatus === "published" ? { publishedAt: now } : {}),
    order: intValue(body, "order") ?? 0,
    metadata: parseMetadata(body.metadata),
    archivedAt: trackStatus === "archived" ? now : null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "training_catalog.track_created", severity: "moderate", entityId: row.id });
  return json(req, { track: trackDto(row, []) }, 201);
}

function moduleInputFields(body: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const type = enumValue(body, "type", MODULE_TYPES);
  if (type !== undefined) patch.type = type;
  const completionRule = enumValue(body, "completionRule", COMPLETION_RULES);
  if (completionRule !== undefined) patch.completionRule = completionRule;
  const durationMinutes = intValue(body, "durationMinutes");
  if (durationMinutes !== undefined) {
    if (durationMinutes < 0 || durationMinutes > 1440) {
      throw new ApiError("bad_request", "`durationMinutes` must be between 0 and 1440.");
    }
    patch.durationMinutes = durationMinutes;
  }
  if (body.sections !== undefined) patch.sections = parseSections(body.sections);
  if (body.quiz !== undefined) patch.quiz = parseQuiz(body.quiz);
  if (body.passingScore !== undefined) {
    if (body.passingScore === null) patch.passingScore = null;
    else {
      const passingScore = intValue(body, "passingScore");
      if (passingScore === undefined || passingScore < 0 || passingScore > 100) {
        throw new ApiError("bad_request", "`passingScore` must be a number between 0 and 100, or null.");
      }
      patch.passingScore = passingScore;
    }
  }
  if (body.metadata !== undefined) patch.metadata = parseMetadata(body.metadata);
  const order = intValue(body, "order");
  if (order !== undefined) patch.order = order;
  return patch;
}

async function assertTrackExists(trackId: string): Promise<void> {
  const track = await findOne<TrainingTrackDoc>("trainingTracks", { _id: trackId });
  if (!track) throw new ApiError("not_found", "Track not found.");
}

async function upsertModule(req: Request, actor: Actor, body: Record<string, unknown>) {
  const now = new Date();
  const id = str(body, "id");
  const status = enumValue(body, "status", ["draft", "published", "archived"] as const);

  if (id) {
    const patch = moduleInputFields(body);
    patch.updatedAt = now;
    patch.updatedBy = actor.realAccount.id;
    const title = str(body, "title", { max: 160 });
    if (title !== undefined) patch.title = title;
    const description = nullableStr(body, "description", 4000);
    if (description !== undefined) patch.description = description ?? "";
    const instructions = nullableStr(body, "instructions", 20000);
    if (instructions !== undefined) patch.instructions = instructions ?? "";
    // Status is applied only when the request provides it: a plain edit must
    // not silently unpublish (or re-publish) the module.
    if (status !== undefined) {
      patch.status = status;
      patch.archivedAt = status === "archived" ? now : null;
    }
    if (body.trackId !== undefined) {
      const trackId = str(body, "trackId", { required: true })!;
      await assertTrackExists(trackId);
      patch.trackId = trackId;
    }
    if (status) {
      const prior = await findOne<TrainingModuleDoc>("trainingModules", { _id: id });
      if (status === "published" && !prior?.publishedAt) patch.publishedAt = now;
      if (status === "archived" && prior?.archivedAt) patch.archivedAt = prior.archivedAt;
    }
    const row = await updateById<TrainingModuleDoc>("trainingModules", id, patch);
    if (!row) throw new ApiError("not_found", "Module not found.");
    await audit({ req, actor, action: "training_catalog.module_updated", severity: "low", entityId: id });
    return json(req, { module: moduleDto(row) });
  }

  const trackId = str(body, "trackId", { required: true })!;
  await assertTrackExists(trackId);
  const title = str(body, "title", { required: true, max: 160 })!;
  const siblings = await modulesOfTrack(trackId, true);
  const row = await insertDoc<TrainingModuleDoc>("trainingModules", {
    _id: newId("mod"),
    trackId,
    order: intValue(body, "order") ?? ((siblings.at(-1)?.order ?? -1) + 1),
    title,
    description: str(body, "description", { max: 4000 }) ?? "",
    instructions: str(body, "instructions", { max: 20000 }) ?? "",
    type: enumValue(body, "type", MODULE_TYPES) ?? "lesson",
    durationMinutes: intValue(body, "durationMinutes") ?? 15,
    sections: parseSections(body.sections),
    quiz: parseQuiz(body.quiz),
    passingScore: body.passingScore === undefined || body.passingScore === null
      ? null
      : intValue(body, "passingScore") ?? null,
    completionRule: enumValue(body, "completionRule", COMPLETION_RULES) ?? "read",
    status: status ?? "draft",
    ...(status === "published" ? { publishedAt: now } : {}),
    metadata: parseMetadata(body.metadata),
    archivedAt: status === "archived" ? now : null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "training_catalog.module_created", severity: "moderate", entityId: row.id });
  return json(req, { module: moduleDto(row) }, 201);
}
