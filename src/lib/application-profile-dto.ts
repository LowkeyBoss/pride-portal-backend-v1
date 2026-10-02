import { ApiError } from "@/lib/http";
import { applicationSubmissionDto } from "@/lib/application-submission-dto";

export type ApplicationProfileHistoryDto = {
  submissionId: string;
  formId: string;
  formTitle: string;
  formVersion: string | null;
  formSource: string;
  formSourceMetadata: Record<string, unknown>;
  source: string;
  sourceMetadata: Record<string, unknown>;
  submittedAt: string;
  responseCount: number;
  status: string;
  isDemo: boolean;
  answers: { questionId: string; prompt: string; type: string; answer: unknown }[];
};

export function applicationProfileHistoryDto(row: Record<string, unknown>): ApplicationProfileHistoryDto {
  const submission = applicationSubmissionDto(row);
  const answerItems = submission.formSnapshot.questions.map((question) => {
    if (typeof question.id !== "string" || typeof question.prompt !== "string" || typeof question.type !== "string") {
      throw new ApiError("bad_gateway", "The applications service returned invalid profile question data.");
    }
    return {
      questionId: question.id,
      prompt: question.prompt,
      type: question.type,
      answer: Object.prototype.hasOwnProperty.call(submission.answers, question.id)
        ? submission.answers[question.id]
        : null,
    };
  });
  return {
    submissionId: submission.id,
    formId: submission.formId,
    formTitle: submission.formSnapshot.title,
    formVersion: submission.formVersion,
    formSource: submission.formSnapshot.source,
    formSourceMetadata: submission.formSnapshot.sourceMetadata,
    source: submission.source,
    sourceMetadata: submission.sourceMetadata,
    submittedAt: submission.submittedAt,
    responseCount: Object.keys(submission.answers).length,
    status: submission.status,
    isDemo: submission.isDemo,
    answers: answerItems,
  };
}
