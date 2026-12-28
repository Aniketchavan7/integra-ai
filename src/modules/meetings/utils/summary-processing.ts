import type { MeetingGetOne } from "../types";

export const SUMMARY_FAILURE_MESSAGE = "Summary generation failed. Please retry.";

export function canRetrySummary(
  meeting: Pick<MeetingGetOne, "status" | "summary"> & {
    transcriptUrl?: string | null;
    hasTranscript?: boolean;
  }
) {
  return (
    meeting.status === "cancelled" &&
    meeting.summary === SUMMARY_FAILURE_MESSAGE &&
    Boolean(meeting.hasTranscript ?? meeting.transcriptUrl)
  );
}
