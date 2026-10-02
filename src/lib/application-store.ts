import { findById, findMany, upsertGet, type ApplicationDoc, type ApplicationManagerSettingsDoc } from "@/db";
import {
  applicationFormDto,
  applicationManagerSettingsDto,
  type ApplicationFormDto,
} from "@/lib/applications-dto";

export const APPLICATION_SETTINGS_ID = "application_manager";

export async function getApplicationManagerSettings() {
  const now = new Date();
  return upsertGet<ApplicationManagerSettingsDoc>(
    "applicationManagerSettings",
    { _id: APPLICATION_SETTINGS_ID },
    {},
    {
      _id: APPLICATION_SETTINGS_ID,
      open: false,
      closedMessage: "",
      opensAt: null,
      activeFormId: null,
      updatedBy: null,
      updatedAt: now,
    },
  );
}

export async function getApplicationForms(): Promise<ApplicationFormDto[]> {
  const rows = await findMany<ApplicationDoc>(
    "applications",
    { historyKey: { $exists: true } },
    { sort: { createdAt: -1, _id: -1 } },
  );
  return rows.map((row) => applicationFormDto(row as unknown as Record<string, unknown>));
}

export async function getApplicationManagerSnapshot() {
  const settings = await getApplicationManagerSettings();
  return {
    settings: applicationManagerSettingsDto(settings as unknown as Record<string, unknown>),
    forms: await getApplicationForms(),
    // frontendcontract names ApplicationStatusEvent and requires ids, but does
    // not define event fields or when events are created; do not invent rows.
    statusHistory: [] as { id: string }[],
  };
}

export async function getActiveApplicationForm(formId: string | null) {
  if (!formId) return null;
  const row = await findById<ApplicationDoc>("applications", formId);
  if (!row || row.historyKey === undefined || row.formStatus !== "published" || row.archivedAt) return null;
  return applicationFormDto(row as unknown as Record<string, unknown>);
}
