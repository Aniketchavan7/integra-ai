import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import {
  meetingsDeletionProcessor,
  meetingsProcessing,
  meetingsRetentionSweep,
  meetingsRetentionUserSweep,
} from "@/inngest/functions";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    meetingsProcessing,
    meetingsDeletionProcessor,
    meetingsRetentionSweep,
    meetingsRetentionUserSweep,
  ],
});