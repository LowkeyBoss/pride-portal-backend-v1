import { parseInstant } from "@/lib/dates";
import {
  findById,
  insertDoc,
  updateById,
  type ApplicationDoc,
  type ApplicationManagerSettingsDoc,
} from "@/db";
import {
  ApiError,
  boolValue,
  json,
  newId,
  readJson,
  str,
} from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";
import {
  applicationFormDto,
  parseQuestions,
  parseSettings,
} from "@/lib/applications-dto";
import { APPLICATION_SETTINGS_ID, getApplicationManagerSettings, getApplicationManagerSnapshot } from "@/lib/application-store";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FORM_FIELDS = ["versionLabel", "title", "description", "questions", "settings", "updatedAt"] as const;

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:applications");
  return json(req, await getApplicationManagerSnapshot());
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:applications");
  const body = await readJson<Record<string, unknown>>(req, 256 * 1024);
  const action = str(body, "action", { required: true, max: 40 });

  if (action === "create-form") {
    assertOnlyFields(body, ["action", ...FORM_FIELDS]);
    const form = parseFormInput(body);
    const now = new Date();
    const historyKey = newId("apphist");
    const row = await insertForm(actor.realAccount.id, historyKey, form, now);
    await audit({ req, actor, action: "applications.form_created", severity: "moderate", entityId: row.id });
    return json(req, { ok: true, ...(await getApplicationManagerSnapshot()) }, 201);
  }

  if (action === "duplicate-form") {
    assertOnlyFields(body, ["action", "id", "versionLabel"]);
    const sourceId = str(body, "id", { required: true, max: 160 })!;
    const versionLabel = requiredText(body.versionLabel, "versionLabel", 80);
    const source = await findById<ApplicationDoc>("applications", sourceId);
    if (!source || !source.historyKey || !source.questions || !source.formSettings) {
      throw new ApiError("not_found", "Application form not found.");
    }
    applicationFormDto(source as unknown as Record<string, unknown>);
    const now = new Date();
    const row = await insertForm(actor.realAccount.id, source.historyKey, {
      versionLabel,
      title: source.title,
      description: source.description,
      questions: source.questions,
      settings: source.formSettings,
    }, now);
    await audit({ req, actor, action: "applications.form_duplicated", severity: "moderate", entityId: row.id });
    return json(req, { ok: true, ...(await getApplicationManagerSnapshot()) }, 201);
  }

  throw new ApiError("bad_request", "`action` must be create-form or duplicate-form.");
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:applications");
  const body = await readJson<Record<string, unknown>>(req, 256 * 1024);
  const action = str(body, "action", { required: true, max: 40 });
  let auditAction = "applications.updated";
  let entityId: string | undefined;

  if (action === "settings") {
    assertOnlyFields(body, ["action", "open", "closedMessage", "opensAt", "activeFormId"]);
    const current = await getApplicationManagerSettings();
    const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
    const open = boolValue(body, "open");
    if (open !== undefined) patch.open = open;
    if (body.closedMessage !== undefined) patch.closedMessage = boundedString(body.closedMessage, "closedMessage", 2000, true);
    if (body.opensAt !== undefined) patch.opensAt = nullableDate(body.opensAt, "opensAt");
    if (body.activeFormId !== undefined) {
      const activeFormId = nullableId(body.activeFormId, "activeFormId");
      if (activeFormId) await requirePublishedForm(activeFormId);
      patch.activeFormId = activeFormId;
    }
    const nextOpen = (patch.open as boolean | undefined) ?? current.open;
    const nextFormId = Object.prototype.hasOwnProperty.call(patch, "activeFormId")
      ? patch.activeFormId as string | null
      : current.activeFormId;
    if (nextOpen && !nextFormId) {
      throw new ApiError("precondition_required", "An active published form is required before applications can be opened.");
    }
    if (nextOpen && nextFormId) await requirePublishedForm(nextFormId);
    await updateById<ApplicationManagerSettingsDoc>("applicationManagerSettings", APPLICATION_SETTINGS_ID, patch);
    auditAction = "applications.settings_updated";
  } else if (action === "save-form") {
    assertOnlyFields(body, ["action", "id", ...FORM_FIELDS]);
    entityId = str(body, "id", { required: true, max: 160 })!;
    const existing = await findById<ApplicationDoc>("applications", entityId);
    if (!existing || !existing.historyKey || existing.formStatus === "archived") {
      throw new ApiError("not_found", "Editable application form not found.");
    }
    const form = parseFormInput(body);
    await updateById("applications", entityId, {
      versionLabel: form.versionLabel,
      title: form.title,
      description: form.description,
      questions: form.questions,
      formSettings: form.settings,
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    });
    auditAction = "applications.form_saved";
  } else if (action === "publish" || action === "archive" || action === "restore" || action === "activate") {
    assertOnlyFields(body, ["action", "id"]);
    entityId = str(body, "id", { required: true, max: 160 })!;
    const form = await findById<ApplicationDoc>("applications", entityId);
    if (!form || !form.historyKey) throw new ApiError("not_found", "Application form not found.");
    const now = new Date();

    if (form.archivedAt && action !== "restore") throw new ApiError("conflict", "Restore archived forms before modifying them.");
    if (action === "publish") {
      await updateById("applications", entityId, {
        formStatus: "published",
        publishedAt: form.publishedAt ?? now,
        archivedAt: null,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      });
    } else if (action === "archive") {
      await updateById("applications", entityId, {
        formStatus: "archived",
        archivedFromStatus: form.formStatus === "published" ? "published" : "draft",
        archivedAt: now,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      });
      const manager = await getApplicationManagerSettings();
      if (manager.activeFormId === entityId) {
        await updateById("applicationManagerSettings", APPLICATION_SETTINGS_ID, {
          activeFormId: null,
          open: false,
          updatedAt: now,
          updatedBy: actor.realAccount.id,
        });
      }
    } else if (action === "restore") {
      if (form.formStatus !== "archived") throw new ApiError("conflict", "Only archived forms can be restored.");
      await updateById("applications", entityId, {
        formStatus: form.archivedFromStatus ?? "draft",
        archivedFromStatus: null,
        archivedAt: null,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      });
    } else {
      if (form.formStatus !== "published" || form.archivedAt) {
        throw new ApiError("precondition_required", "Only a published, non-archived form can be activated.");
      }
      const manager = await getApplicationManagerSettings();
      await updateById("applicationManagerSettings", APPLICATION_SETTINGS_ID, {
        activeFormId: entityId,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      });
      if (manager.open && !entityId) {
        throw new ApiError("precondition_required", "An active form is required while applications are open.");
      }
    }
    auditAction = {
      publish: "applications.form_published",
      archive: "applications.form_archived",
      restore: "applications.form_restored",
      activate: "applications.form_activated",
    }[action];
  } else {
    throw new ApiError("bad_request", "Unsupported applications action.");
  }

  await audit({ req, actor, action: auditAction, severity: "moderate", ...(entityId ? { entityId } : {}) });
  return json(req, { ok: true, ...(await getApplicationManagerSnapshot()) });
});

async function insertForm(
  actorId: string,
  historyKey: string,
  form: ReturnType<typeof parseFormInput>,
  now: Date,
) {
  const id = newId("appform");
  return insertDoc<ApplicationDoc>("applications", {
    _id: id,
    slug: `form-${id}`,
    title: form.title,
    description: form.description,
    status: "closed",
    form: [],
    privacy: {},
    historyKey,
    versionLabel: form.versionLabel,
    questions: form.questions,
    formSettings: form.settings,
    formStatus: "draft",
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actorId,
    updatedBy: actorId,
  });
}

function parseFormInput(body: Record<string, unknown>) {
  const versionLabel = requiredText(body.versionLabel, "versionLabel", 80);
  const title = requiredText(body.title, "title", 200);
  const description = boundedString(body.description, "description", 5000, true);
  const questions = parseQuestions(body.questions);
  const settings = parseSettings(body.settings);
  if (body.updatedAt !== undefined) nullableDate(body.updatedAt, "updatedAt");
  return { versionLabel, title, description, questions, settings };
}

async function requirePublishedForm(id: string) {
  const row = await findById<ApplicationDoc>("applications", id);
  if (!row || !row.historyKey || row.formStatus !== "published" || row.archivedAt) {
    throw new ApiError("bad_request", "`activeFormId` must refer to a published, non-archived form.");
  }
  return row;
}

function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new ApiError("bad_request", `\`${field}\` must be a non-empty string of at most ${max} characters.`);
  }
  return value.trim();
}

function boundedString(value: unknown, field: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim())) {
    throw new ApiError("bad_request", `\`${field}\` must be a string of at most ${max} characters.`);
  }
  return value;
}

function nullableDate(value: unknown, field: string): Date | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new ApiError("bad_request", `\`${field}\` must be an ISO date string or null.`);
  const date = parseInstant(value);
  if (!date) throw new ApiError("bad_request", `\`${field}\` must be a valid date.`);
  return date;
}

function nullableId(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !value.trim() || value.length > 160) {
    throw new ApiError("bad_request", `\`${field}\` must be a non-empty string or null.`);
  }
  return value;
}

function assertOnlyFields(body: Record<string, unknown>, allowed: readonly string[]): void {
  const allow = new Set(allowed);
  const unknown = Object.keys(body).find((key) => !allow.has(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported applications field: ${unknown}.`);
}
