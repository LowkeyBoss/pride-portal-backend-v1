import { describe, expect, it } from "vitest";
import { applicationProfileHistoryDto } from "@/lib/application-profile-dto";

const at = new Date("2026-10-01T12:00:00.000Z");

describe("applicationProfileHistoryDto", () => {
  it("constructs profile answers from the immutable form snapshot and persisted answers", () => {
    expect(applicationProfileHistoryDto({
      id: "sub-1",
      applicationId: "form-1",
      formId: "form-1",
      formVersion: "v2",
      formSnapshot: {
        id: "form-1",
        historyKey: "history-1",
        versionLabel: "v2",
        title: "Application",
        description: "Description",
        questions: [
          { id: "q1", prompt: "Why?", type: "long_text" },
          { id: "q2", prompt: "Have you moderated before?", type: "yes_no" },
        ],
        settings: { introMessage: "", confirmationMessage: "", allowMultipleSubmissions: false },
        source: "public",
        sourceMetadata: {},
      },
      source: "public",
      sourceMetadata: {},
      applicantStaffId: "PH-0001",
      staffId: "PH-0001",
      applicantName: "Alex",
      applicantEmail: "alex@example.test",
      answers: { q1: "I can help", q2: false },
      status: "accepted",
      isDemo: false,
      submittedAt: at,
      createdAt: at,
      updatedAt: at,
      updatedBy: "PH-0002",
    })).toEqual({
      submissionId: "sub-1",
      formId: "form-1",
      formTitle: "Application",
      formVersion: "v2",
      formSource: "public",
      formSourceMetadata: {},
      source: "public",
      sourceMetadata: {},
      submittedAt: at.toISOString(),
      responseCount: 2,
      status: "accepted",
      isDemo: false,
      answers: [
        { questionId: "q1", prompt: "Why?", type: "long_text", answer: "I can help" },
        { questionId: "q2", prompt: "Have you moderated before?", type: "yes_no", answer: false },
      ],
    });
  });

  it("rejects questions that cannot satisfy the profile-history DTO", () => {
    expect(() => applicationProfileHistoryDto({
      id: "sub-1",
      formId: "form-1",
      formSnapshot: {
        id: "form-1", historyKey: "h", versionLabel: "v1", title: "A", description: "",
        questions: [{ type: "long_text" }],
        settings: { introMessage: "", confirmationMessage: "", allowMultipleSubmissions: true },
        source: "public", sourceMetadata: {},
      },
      source: "public", sourceMetadata: {}, staffId: "PH-1", applicantName: "A", applicantEmail: "a@example.test",
      answers: {}, status: "new", createdAt: at, updatedAt: at,
    })).toThrow(/invalid questions.id/);
  });
});
