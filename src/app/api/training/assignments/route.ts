import {
  collection,
  deleteManyDocs,
  findMany,
  findOne,
  insertDoc,
  updateOneGet,
  type StaffAccountDoc,
  type StaffAccount,
  type TrainingAssignment,
  type TrainingAssignmentDoc,
  type TrainingModule,
  type TrainingModuleDoc,
  type TrainingProgressDoc,
  type TrainingTrackDoc,
} from "@/db";
import type { Filter } from "mongodb";
import type { AssignmentStatus } from "@/db/collections";
import { ApiError, optionalDay, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission, type Actor } from "@/lib/auth";
import { assertStaffExists, audit, notifyStaff, recordActivity } from "@/lib/services";
import {
  assignmentDto,
  assignmentEvent,
  isTrackApplicable,
  moduleDto,
  parseStringArray,
  progressDto,
  trackDto,
  type MemberModuleView,
} from "@/lib/training-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /training/assignments` (frontendcontract §5):
 *   (default)                    → `{assignments:[TrainingAssignment]}`
 *   ?view=log[&staffId&status]   → `{log:[…]}`  (composite rows)
 *   ?view=completions[&staffId]  → `{completions:[…]}` (composite rows)
 *   ?view=member&staffId=…       → `{overview: MemberTrainingOverview}`
 */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:training");
  const url = new URL(req.url);
  const view = url.searchParams.get("view") ?? "assignments";
  const staffId = url.searchParams.get("staffId");
  const status = url.searchParams.get("status");
  const trackId = url.searchParams.get("trackId");
  const statusFilter = (status ?? undefined) as AssignmentStatus | undefined;
  const canSeeAll = actor.permissions.has("view:training_all");

  if (view === "member") {
    const member = staffId ?? actor.account.id;
    if (member !== actor.account.id) requirePermission(actor, "view:training_all");
    return json(req, { overview: await memberOverview(member) });
  }

  if (staffId && staffId !== actor.account.id) requirePermission(actor, "view:training_all");
  const scope = staffId ?? (canSeeAll ? null : actor.account.id);

  if (view === "log" || view === "completions") {
    // Composite views are management views: seeing everyone's rows needs
    // view:training_all, otherwise the caller sees their own rows only.
    if (view === "log") {
      const filter: Filter<TrainingAssignmentDoc> = {};
      if (scope) filter.staffId = scope;
      if (statusFilter) filter.status = statusFilter;
      const rows = await findMany<TrainingAssignmentDoc>("trainingAssignments", filter, {
        sort: { assignedAt: -1 },
      });
      const names = await displayNames([...new Set(rows.map((row) => row.staffId))]);
      const trackRows = await findMany<TrainingTrackDoc>("trainingTracks", {});
      const trackTitle = new Map(trackRows.map((track) => [track.id, track.title]));
      return json(req, {
        log: rows.map((row) => ({
          id: row.id,
          staffId: row.staffId,
          staffName: names.get(row.staffId) ?? null,
          trackId: row.trackId,
          trackTitle: trackTitle.get(row.trackId) ?? null,
          moduleIds: row.moduleIds ?? [],
          assignedBy: row.assignedBy ?? null,
          assignedAt: iso(row.assignedAt),
          dueDate: row.dueDate,
          note: row.note ?? null,
          status: row.status,
          unassignedBy: row.unassignedBy ?? null,
          unassignedAt: isoOrNull(row.unassignedAt),
          unassignReason: row.unassignReason ?? null,
        })),
      });
    }

    const filter: Filter<TrainingProgressDoc> = { status: "completed" };
    if (scope) filter.staffId = scope;
    const rows = await findMany<TrainingProgressDoc>("trainingProgress", filter, {
      sort: { completedAt: -1 },
    });
    const [names, modules, tracks] = await Promise.all([
      displayNames([...new Set(rows.map((row) => row.staffId))]),
      findMany<TrainingModuleDoc>("trainingModules", {}),
      findMany<TrainingTrackDoc>("trainingTracks", {}),
    ]);
    const moduleById = new Map(modules.map((module) => [module.id, module]));
    const trackById = new Map(tracks.map((track) => [track.id, track]));
    return json(req, {
      completions: rows
        .filter((row) => moduleById.has(row.moduleId))
        .map((row) => {
          const mod = moduleById.get(row.moduleId)!;
          return {
            staffId: row.staffId,
            staffName: names.get(row.staffId) ?? null,
            moduleId: row.moduleId,
            moduleTitle: mod.title,
            trackId: mod.trackId,
            trackTitle: mod.trackId ? trackById.get(mod.trackId)?.title ?? null : null,
            score: row.score ?? null,
            completedAt: isoOrNull(row.completedAt),
          };
        }),
    });
  }

  const filter: Filter<TrainingAssignmentDoc> = {};
  if (scope) filter.staffId = scope;
  if (statusFilter) filter.status = statusFilter;
  if (trackId) filter.trackId = trackId;
  const rows = await findMany<TrainingAssignmentDoc>("trainingAssignments", filter, {
    sort: { assignedAt: -1 },
  });
  return json(req, { assignments: rows.map(assignmentDto) });
});

/**
 * `POST /training/assignments` (frontendcontract §5):
 *   {action:"assign",   staffId, trackId, moduleIds[], dueDate, note} → `{assignments:[…]}`
 *   {action:"unassign", assignmentId, reason}                        → `{ok:true}`
 */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  // Both branches of this envelope need the same permission, so it is checked
  // before the body is parsed: a caller who may not assign training never
  // learns the request schema from a 400.
  requirePermission(actor, "assign:training");
  const body = await readJson(req);
  const action = str(body, "action", { required: true })!;
  if (action === "assign") return assign(req, actor, body);
  if (action === "unassign") return unassign(req, actor, body);
  throw new ApiError("bad_request", '`action` must be "assign" or "unassign".');
});

async function assign(req: Request, actor: Actor, body: Record<string, unknown>) {
  requirePermission(actor, "assign:training");
  const staffId = str(body, "staffId", { required: true })!;
  const trackId = str(body, "trackId", { required: true })!;
  const moduleIds = parseStringArray(body.moduleIds, "moduleIds", 100);
  if (!moduleIds.length) throw new ApiError("bad_request", "`moduleIds` must contain at least one module.");
  await assertStaffExists(staffId);

  const track = await findOne<TrainingTrackDoc>("trainingTracks", { _id: trackId });
  if (!track) throw new ApiError("not_found", "Training track not found.");

  // Every module must be a real module of THIS track — assignments reference
  // catalog data, never free-form ids.
  const uniqueModuleIds = [...new Set(moduleIds)];
  const trackModules = await findMany<TrainingModuleDoc>("trainingModules", {
    _id: { $in: uniqueModuleIds },
    trackId,
  });
  if (trackModules.length !== uniqueModuleIds.length) {
    throw new ApiError("not_found", "Training module not found in this track.");
  }

  const now = new Date();
  const dueDate = optionalDay(body.dueDate, "dueDate");
  const note = str(body, "note", { max: 1000 }) ?? null;

  // One ACTIVE assignment per (staff, track): re-assigning updates the live
  // row and appends an event; after an unassign, a new row keeps history.
  const existing = await findOne<TrainingAssignmentDoc>("trainingAssignments", {
    staffId,
    trackId,
    status: { $ne: "unassigned" },
  });

  const event = assignmentEvent("assigned", actor.realAccount.id, note, now);
  let row: TrainingAssignment;
  if (existing) {
    const updated = await updateOneGet<TrainingAssignmentDoc>(
      "trainingAssignments",
      { _id: existing.id },
      {
        moduleIds: uniqueModuleIds,
        dueDate,
        note,
        assignedBy: actor.realAccount.id,
        assignedAt: now,
        status: "assigned",
        completedAt: null,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
        events: [...(existing.events ?? []), event],
      },
    );
    if (!updated) throw new ApiError("not_found", "Assignment not found.");
    row = updated;
  } else {
    row = await insertDoc<TrainingAssignmentDoc>("trainingAssignments", {
      _id: newId("tasg"),
      staffId,
      trackId,
      moduleIds: uniqueModuleIds,
      assignedBy: actor.realAccount.id,
      assignedAt: now,
      dueDate,
      note,
      status: "assigned",
      completedAt: null,
      unassignedBy: null,
      unassignedAt: null,
      unassignReason: null,
      events: [event],
      createdAt: now,
      updatedAt: now,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    });
  }

  // Materialize NOT_STARTED progress placeholders for the assigned modules —
  // real rows recording who assigned what and when. Existing rows (in any
  // state) are left untouched.
  const col = await collection<{ _id: string; staffId: string; moduleId: string; [key: string]: unknown }>("trainingProgress");
  for (const moduleId of uniqueModuleIds) {
    await col.updateOne(
      { staffId, moduleId },
      {
        $setOnInsert: {
          _id: newId("tprg"),
          staffId,
          moduleId,
          status: "not_started",
          score: null,
          startedAt: null,
          completedAt: null,
          assignedBy: actor.realAccount.id,
          dueDate,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        },
      },
      { upsert: true },
    );
  }

  await recordActivity({
    staffId,
    kind: "training_assigned",
    message: `${uniqueModuleIds.length} training module(s) assigned`,
    actorId: actor.realAccount.id,
  });
  await notifyStaff({
    staffId,
    actorId: actor.realAccount.id,
    kind: "training",
    title: `${uniqueModuleIds.length} training module(s) assigned to you`,
    body: dueDate ? `Due ${dueDate}` : "",
  });
  await audit({
    req,
    actor,
    action: "training.assigned",
    severity: "moderate",
    entityId: row.id,
    metadata: { staffId, trackId, moduleIds: uniqueModuleIds },
  });
  return json(req, { assignments: [assignmentDto(row)] }, 201);
}

async function unassign(req: Request, actor: Actor, body: Record<string, unknown>) {
  requirePermission(actor, "assign:training");
  const assignmentId = str(body, "assignmentId", { required: true })!;
  const reason = str(body, "reason", { max: 1000 }) ?? null;

  const existing = await findOne<TrainingAssignmentDoc>("trainingAssignments", { _id: assignmentId });
  if (!existing) throw new ApiError("not_found", "Assignment not found.");
  if (existing.status === "unassigned") {
    throw new ApiError("conflict", "This assignment is already unassigned.");
  }

  const now = new Date();
  const event = assignmentEvent("unassigned", actor.realAccount.id, reason, now);
  const row = await updateOneGet<TrainingAssignmentDoc>(
    "trainingAssignments",
    { _id: assignmentId },
    {
      status: "unassigned",
      unassignedBy: actor.realAccount.id,
      unassignedAt: now,
      unassignReason: reason,
      updatedAt: now,
      updatedBy: actor.realAccount.id,
      events: [...(existing.events ?? []), event],
    },
  );
  if (!row) throw new ApiError("not_found", "Assignment not found.");

  // Untouched placeholders (never started) were only there because of the
  // assignment — they go with it. Started/completed rows are history: kept.
  await deleteManyDocs("trainingProgress", {
    staffId: existing.staffId,
    moduleId: { $in: existing.moduleIds ?? [] },
    status: "not_started",
  });

  await notifyStaff({
    staffId: existing.staffId,
    actorId: actor.realAccount.id,
    kind: "training",
    title: "A training assignment was removed",
    body: reason ?? "",
  });
  await audit({
    req,
    actor,
    action: "training.unassigned",
    severity: "moderate",
    entityId: assignmentId,
    metadata: { staffId: existing.staffId, trackId: existing.trackId, reason },
  });
  return json(req, { ok: true });
}

/* ------------------------------- overview ----------------------------- */

async function memberOverview(memberId: string) {
  const member = await findOne<StaffAccountDoc>("staffAccounts", { _id: memberId });
  if (!member) throw new ApiError("not_found", "Staff account not found.");

  const [tracks, modules, progressRows, assignmentRows] = await Promise.all([
    findMany<TrainingTrackDoc>("trainingTracks", { archivedAt: null }),
    findMany<TrainingModuleDoc>("trainingModules", { archivedAt: null }),
    findMany<TrainingProgressDoc>("trainingProgress", { staffId: memberId }),
    findMany<TrainingAssignmentDoc>("trainingAssignments", { staffId: memberId, status: { $ne: "unassigned" } }),
  ]);

  const moduleById = new Map(modules.map((m) => [m.id, m]));
  const trackById = new Map(tracks.map((track) => [track.id, track]));
  const progressByModule = new Map(progressRows.map((row) => [row.moduleId, row]));

  const applicableTracks = tracks.filter((track) => isTrackApplicable(track, memberId, member.rank));
  const applicableModules = modules.filter(
    (m) => m.status === "published" && m.trackId !== null && applicableTracks.some((track) => track.id === m.trackId),
  );

  const view = (m: TrainingModule): MemberModuleView => {
    const row = progressByModule.get(m.id);
    return {
      moduleId: m.id,
      title: m.title,
      trackId: m.trackId ?? "",
      trackTitle: m.trackId ? trackById.get(m.trackId)?.title ?? "" : "",
      status: row?.status ?? "not_started",
      score: row?.score ?? null,
      startedAt: isoOrNull(row?.startedAt),
      completedAt: isoOrNull(row?.completedAt),
      dueDate: row?.dueDate ?? null,
    };
  };

  const completed = applicableModules.filter((module) => progressByModule.get(module.id)?.status === "completed").map(view);
  const required = applicableModules.filter((module) => progressByModule.get(module.id)?.status !== "completed").map(view);

  const assignedModuleIds = new Set(
    assignmentRows.flatMap((assignment) => assignment.moduleIds ?? []),
  );
  const assigned = [...assignedModuleIds]
    .map((id) => moduleById.get(id))
    .filter((module): module is TrainingModule =>
      Boolean(module) && module!.status === "published" && progressByModule.get(module!.id)?.status !== "completed",
    )
    .map(view);

  const locked = modules
    .filter((m) => {
      if (m.status !== "published" || m.trackId === null) return false;
      const track = trackById.get(m.trackId);
      if (!track || track.status !== "published") return false;
      return !isTrackApplicable(track, memberId, member.rank);
    })
    .map(view);

  const requiredTotal = applicableModules.length;
  const completedTotal = completed.length;
  // Percentage of the member's required training that is complete. A member
  // with no required modules has nothing outstanding (vacuously 100%).
  const progressPercent = requiredTotal ? Math.round((completedTotal / requiredTotal) * 100) : 100;

  return {
    completed,
    required,
    assigned,
    locked,
    progress: progressPercent,
  };
}

async function displayNames(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await findMany<StaffAccountDoc>("staffAccounts", { _id: { $in: ids } }, { projection: { displayName: 1 } });
  return new Map(rows.map((row) => [row.id, row.displayName]));
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
