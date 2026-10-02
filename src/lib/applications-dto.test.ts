import { describe, expect, it } from "vitest";
import { applicationFormDto, applicationManagerSettingsDto, parseQuestions, parseSettings } from "@/lib/applications-dto";
import { applicationSubmissionDto } from "@/lib/application-submission-dto";

const now = new Date("2026-10-01T12:00:00.000Z");
const settings = { introMessage: "Welcome", confirmationMessage: "Thanks", allowMultipleSubmissions: false };
const questions = [{ id: "q1", prompt: "Why?", type: "long_text", required: true }];
const form = {
  id: "form-1",
  historyKey: "history-1",
  versionLabel: "v1",
  title: "Moderator application",
  description: "Apply here",
  questions,
  formSettings: settings,
  updatedAt: now,
};

describe("application manager DTOs", () => {
  it("serializes a form without exposing persistence-only fields", () => {
    expect(applicationFormDto({ ...form, slug: "internal", formStatus: "draft" })).toEqual({
      id: "form-1",
      historyKey: "history-1",
      versionLabel: "v1",
      title: "Moderator application",
      description: "Apply here",
      questions,
      settings,
      updatedAt: now.toISOString(),
    });
  });

  it("validates question type and the three required form settings", () => {
    expect(parseQuestions(questions)).toEqual(questions);
    expect(() => parseQuestions([{ type: "text" }])).toThrow(/questions.type/);
    expect(() => parseSettings({ introMessage: "", confirmationMessage: "", allowMultipleSubmissions: "false" })).toThrow(/settings/);
  });

  it("serializes singleton application settings with ISO dates and nullable fields", () => {
    expect(applicationManagerSettingsDto({
      open: false,
      closedMessage: "Closed",
      opensAt: null,
      activeFormId: null,
      updatedBy: null,
      updatedAt: now,
    })).toEqual({
      open: false,
      closedMessage: "Closed",
      opensAt: null,
      activeFormId: null,
      updatedBy: null,
      updatedAt: now.toISOString(),
    });
  });
});

describe("applicationSubmissionDto", () => {
  const snapshot = {
    id: "form-1",
    historyKey: "history-1",
    versionLabel: "v1",
    title: "Moderator application",
    description: "Apply here",
    questions,
    settings,
    source: "public",
    sourceMetadata: {},
  };

  it("returns all contract fields and normalizes legacy submitted status", () => {
    expect(applicationSubmissionDto({
      id: "submission-1",
      applicationId: "form-1",
      formId: "form-1",
      formVersion: "v1",
      formSnapshot: snapshot,
      source: "public",
      sourceMetadata: {},
      staffId: null,
      applicantStaffId: null,
      applicantName: "Alex",
      applicantEmail: "alex@example.test",
      answers: { q1: "Because" },
      status: "submitted",
      createdAt: now,
      updatedAt: now,
      submittedAt: now,
      updatedBy: null,
      isDemo: false,
    })).toEqual({
      id: "submission-1",
      formId: "form-1",
      formVersion: "v1",
      formSnapshot: snapshot,
      source: "public",
      sourceMetadata: {},
      applicantStaffId: null,
      applicantName: "Alex",
      applicantEmail: "alex@example.test",
      answers: { q1: "Because" },
      status: "new",
      isDemo: false,
      submittedAt: now.toISOString(),
      updatedAt: now.toISOString(),
      updatedBy: null,
    });
  });

  it("rejects legacy array snapshots rather than fabricating a form snapshot", () => {
    expect(() => applicationSubmissionDto({
      id: "legacy",
      applicationId: "app-1",
      formSnapshot: [{ key: "name", label: "Name", type: "text" }],
      status: "submitted",
      staffId: null,
      applicantName: "Alex",
      applicantContact: "alex@example.test",
      answers: {},
      createdAt: now,
      updatedAt: now,
    })).toThrow(/invalid formSnapshot/);
  });
});
