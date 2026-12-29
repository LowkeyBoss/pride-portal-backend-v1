import { calendarDay } from "@/lib/http";
import { isDupKeyError,findOne, insertDoc, type ApplicationSubmissionDoc } from "@/db";
import {
  ApiError,
  newId,
  publicCorsHeaders,
  publicPreflight,
  readJson,
  safeJsonObject,
} from "@/lib/http";
import { isAllowedOrigin, isPublicOpen } from "@/lib/cors";
import { route } from "@/lib/route";
import { audit, enforceRateLimit } from "@/lib/services";
import { getActiveApplicationForm, getApplicationManagerSettings } from "@/lib/application-store";
import { applicationManagerSettingsDto } from "@/lib/applications-dto";
import { privateClientIpKey, privateValueKey } from "@/lib/privacy";

export async function OPTIONS(req: Request) {
  return publicPreflight(req);
}
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function assertOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return;
  if (!isAllowedOrigin(origin) && !isPublicOpen()) {
    throw new ApiError("forbidden", "Origin is not allowed.");
  }
}

export const GET = route(async (req: Request) => {
  assertOrigin(req);
  const settings = applicationManagerSettingsDto(await getApplicationManagerSettings() as unknown as Record<string, unknown>);
  const form = await getActiveApplicationForm(settings.activeFormId);
  const scheduledOpen = settings.opensAt === null || new Date(settings.opensAt).getTime() <= Date.now();
  return Response.json({
    open: settings.open && scheduledOpen && form !== null,
    closedMessage: settings.closedMessage,
    opensAt: settings.opensAt,
    form: settings.open && scheduledOpen && form ? {
      id:form.id,historyKey:form.historyKey,versionLabel:form.versionLabel,title:form.title,description:form.description,
      questions:form.questions,settings:form.settings,
    } : null,
  }, {
    headers: { ...publicCorsHeaders(req), "Cache-Control": "no-store", Vary: "Origin" },
  });
});

export const POST = route(async (req: Request) => {
  assertOrigin(req);
  const body = await readJson<Record<string, unknown>>(req);
  const unknown = Object.keys(body).find((key) => !["applicantName", "applicantEmail", "answers", "companyWebsite"].includes(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported application submission field: ${unknown}.`);

  await enforceRateLimit(`public_app:ip:${privateClientIpKey(req)}`, 5, 60 * 60 * 1000);
  const manager = applicationManagerSettingsDto(await getApplicationManagerSettings() as unknown as Record<string, unknown>);
  const form = await getActiveApplicationForm(manager.activeFormId);
  const scheduledOpen = manager.opensAt === null || new Date(manager.opensAt).getTime() <= Date.now();
  if (!manager.open || !scheduledOpen || !form) {
    throw new ApiError("not_found", "Applications are not currently accepting submissions.");
  }
  await enforceRateLimit(`public_app:form:${privateValueKey(form.id)}`, 120, 60 * 60 * 1000);

  const companyWebsite = body.companyWebsite;
  if (companyWebsite !== undefined && typeof companyWebsite !== "string") {
    throw new ApiError("bad_request", "`companyWebsite` must be a string.");
  }
  const answers = safeJsonObject(body.answers, "answers", { maxBytes: 40_000, maxDepth: 6, maxKeys: 300 });
  const email = requiredText(body.applicantEmail, "applicantEmail", 320);
  const applicantName = requiredText(body.applicantName, "applicantName", 120);
  const confirmation = form.settings.confirmationMessage;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError("bad_request", "Invalid applicant email.");
  for (const question of form.questions) {
    const answer = answers[String(question.id)];
    const empty = answer == null || (typeof answer === "string" && !answer.trim()) || (Array.isArray(answer) && !answer.length);
    if (empty && question.required === true) throw new ApiError("bad_request", "A required answer is missing.");
    if (!empty && question.type === "date") calendarDay(answer, "application answer");
  }

  // Fresh, duplicate and honeypot requests receive the identical envelope:
  // a public caller cannot ask whether an identifiable person applied.
  const accepted = () => Response.json({ ok: true, message: confirmation }, {
    status: 201, headers: { ...publicCorsHeaders(req), "Cache-Control": "no-store", Vary: "Origin" },
  });
  if (typeof companyWebsite === "string" && companyWebsite.trim()) return accepted();

  if (!form.settings.allowMultipleSubmissions) {
    const duplicate = await findOne<ApplicationSubmissionDoc>("applicationSubmissions", {
      formId: form.id,
      applicantEmail: email,
    });
    if (duplicate) return accepted();
  }

  const now = new Date();
  const submissionId = form.settings.allowMultipleSubmissions
    ? newId("sub")
    : `sub_${privateValueKey(`${form.id}\0${email}`)}`;
  const formSnapshot = {
    id: form.id,
    historyKey: form.historyKey,
    versionLabel: form.versionLabel,
    title: form.title,
    description: form.description,
    questions: form.questions,
    settings: form.settings,
    source: "public",
    sourceMetadata: {},
  };
  try {
    await insertDoc<ApplicationSubmissionDoc>("applicationSubmissions", {
    _id: submissionId,
    applicationId: form.id,
    formId: form.id,
    formVersion: form.versionLabel,
    staffId: null,
    applicantStaffId: null,
    applicantName,
    applicantContact: email,
    applicantEmail: email,
    answers,
    formSnapshot,
    source: "public",
    sourceMetadata: {},
    status: "new",
    isDemo: false,
    reviewNote: null,
    reviewedBy: null,
    reviewedAt: null,
    updatedBy: null,
    submittedAt: now,
    ip: null,
    createdAt: now,
    updatedAt: now,
  });

  } catch (err) {
    if (!form.settings.allowMultipleSubmissions && isDupKeyError(err)) return accepted();
    throw err;
  }
  // Do not pass the public Request to audit(): the submission does not need a
  // raw IP address stored in the audit log.
  await audit({
    actorId: null,
    action: "applications.public_submission",
    severity: "low",
    entityType: "application_submission",
    entityId: submissionId,
    metadata: { applicationId: form.id },
  });
  return accepted();
});

function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new ApiError("bad_request", `\`${field}\` must be a non-empty string of at most ${max} characters.`);
  }
  return value.trim();
}
