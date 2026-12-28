import { and, eq, inArray } from "drizzle-orm";
import { NonRetriableError } from "inngest";
import { createAgent, openai, TextMessage } from "@inngest/agent-kit";

import { SUMMARY_FAILURE_MESSAGE } from "@/modules/meetings/utils/summary-processing";
import { db } from "@/db";
import {
  agents,
  meetingDecisionItems,
  meetings,
  retentionPolicies,
  user,
} from "@/db/schema";
import { inngest } from "@/inngest/client";
import { toSummaryStepError } from "@/inngest/summary-step-error";
import {
  executeDeletionRequest,
  runRetentionSweepForPolicy,
} from "@/modules/retention/server/deletion-executor";
import { createDrizzleDeletionStore } from "@/modules/retention/server/drizzle-store";
import { createStreamAssetDeleter } from "@/modules/retention/server/stream-assets";

import {
  fetchTranscriptText,
  parseTranscript,
} from "@/modules/meetings/server/fetch-transcript";
import { buildMeetingAgentInstructions } from "@/modules/meetings/utils/build-meeting-agent-instructions";
import {
  extractAndStoreDecisionItems,
  filterNewDecisionItems,
  resolveDecisionOwner,
} from "@/modules/meetings/server/decision-items";

const SUMMARY_TRANSCRIPT_TIMEOUT_MS = 30_000;

const summarizerInstructions = `
        You are an expert summarizer. You write readable, concise, simple content. You are given a transcript of a meeting and you need to summarize it.

        Use the following markdown structure for every output:

        ### Overview
        Provide a detailed, engaging summary of the session's content. Focus on major features, user workflows, and any key takeaways. Write in a narrative style, using full sentences. Highlight unique or powerful aspects of the product, platform, or discussion.

        ### Notes
        Break down key content into thematic sections with timestamp ranges. Each section should summarize key points, actions, or demos in bullet format.

        Example:
        #### Section Name
        - Main point or demo shown here
        - Another key insight or interaction
        - Follow-up tool or explanation provided

        #### Next Section
        - Feature X automatically does Y
        - Mention of integration with Z
    `.trim();

export const meetingsProcessing = inngest.createFunction(
  {
    id: "meetings/processing",
    onFailure: async ({ event, error }) => {
      console.error("Meeting summary generation failed", {
        meetingId: event.data.event.data.meetingId,
        error: error instanceof Error ? error.message : String(error),
      });

      await db
        .update(meetings)
        .set({ status: "cancelled", summary: SUMMARY_FAILURE_MESSAGE })
        .where(
          and(
            eq(meetings.id, event.data.event.data.meetingId),
            eq(meetings.status, "processing")
          )
        );
    },
  },
  { event: "meetings/processing" },
  async ({ event, step }) => {
    const response = await step.run("fetch-transcript", async () => {
      try {
        return await fetchTranscriptText(event.data.transcriptUrl, {
          timeoutMs: SUMMARY_TRANSCRIPT_TIMEOUT_MS,
        });
      } catch (error) {
        throw toSummaryStepError(error);
      }
    });

    const transcript = await step.run("parse-transcript", async () => {
      try {
        return parseTranscript(response);
      } catch (error) {
        throw toSummaryStepError(error);
      }
    });

    const transcriptWithSpeakers = await step.run("add-speakers", async () => {
      const speakerIds = [
        ...new Set(transcript.map((item) => item.speaker_id)),
      ];

      const userSpeakers = await db
        .select()
        .from(user)
        .where(inArray(user.id, speakerIds))
        .then((users) =>
          users.map((user) => ({
            ...user,
          }))
        );

      const agentSpeakers = await db
        .select()
        .from(agents)
        .where(inArray(agents.id, speakerIds))
        .then((agents) =>
          agents.map((agent) => ({
            ...agent,
          }))
        );

      const speakers = [...userSpeakers, ...agentSpeakers];

      return transcript.map((item) => {
        const speaker = speakers.find(
          (speaker) => speaker.id === item.speaker_id
        );

        if (!speaker) {
          return {
            ...item,
            user: {
              name: "Unknown",
            },
          };
        }

        return {
          ...item,
          user: {
            name: speaker.name,
          },
        };
      });
    });

    const meetingContext = await step.run("load-meeting-context", async () => {
      const [meeting] = await db
        .select({
          name: meetings.name,
          agenda: meetings.agenda,
          userId: meetings.userId,
        })
        .from(meetings)
        .where(eq(meetings.id, event.data.meetingId));

      return meeting ?? null;
    });

    const summarizer = createAgent({
      name: "summarizer",
      system: buildMeetingAgentInstructions(
        summarizerInstructions,
        meetingContext?.name ?? "",
        meetingContext?.agenda
      ),
      model: openai({ model: "gpt-4o", apiKey: process.env.OPENAI_API_KEY }),
    });

    const { output } = await summarizer.run(
      "Summarize the following transcript: " +
        JSON.stringify(transcriptWithSpeakers)
    );

    const summaryText = (output[0] as TextMessage).content as string;
    await step.run("save-summary", async () => {
      await db
        .update(meetings)
        .set({
          summary: summaryText,
          status: "completed",
        })
        .where(
          and(
            eq(meetings.id, event.data.meetingId),
            eq(meetings.status, "processing")
          )
        );
    });

    // Decision register extraction runs only after the markdown summary is
    // saved, and every failure inside it is contained, so an AI or storage
    // error can never block or undo the summary (issue #212).
    await step.run("extract-decision-items", async () => {
      if (!meetingContext) return { stored: 0, failed: false };

      const extractor = createAgent({
        name: "decision-extractor",
        system: decisionExtractorInstructions,
        model: openai({ model: "gpt-4o", apiKey: process.env.OPENAI_API_KEY }),
      });

      return extractAndStoreDecisionItems({
        extract: async () => {
          const { output: extractionOutput } = await extractor.run(
            "Extract decisions and unresolved questions from the following transcript: " +
              JSON.stringify(transcriptWithSpeakers)
          );
          return (extractionOutput[0] as TextMessage).content as string;
        },
        store: async (items) => {
          // Owners are only linked to people already tied to this meeting:
          // the meeting owner and speakers who are workspace members. Names
          // are never matched against the whole user table.
          const speakerIds = [
            ...new Set(transcript.map((item) => item.speaker_id)),
          ];
          const ownerCandidates = await db
            .select({ id: user.id, name: user.name, email: user.email })
            .from(user)
            .where(
              inArray(user.id, [...speakerIds, meetingContext.userId])
            );

          const existing = await db
            .select({ dedupKey: meetingDecisionItems.dedupKey })
            .from(meetingDecisionItems)
            .where(eq(meetingDecisionItems.meetingId, event.data.meetingId));

          const freshItems = filterNewDecisionItems(
            items,
            existing.map((row) => row.dedupKey)
          );
          if (freshItems.length === 0) return 0;

          const inserted = await db
            .insert(meetingDecisionItems)
            .values(
              freshItems.map((item) => ({
                meetingId: event.data.meetingId,
                userId: meetingContext.userId,
                type: item.type,
                text: item.text,
                ownerName: item.ownerName ?? null,
                ownerUserId:
                  resolveDecisionOwner(item.ownerName, ownerCandidates)
                    ?.id ?? null,
                sourceEvidence: item.sourceEvidence ?? null,
                confidence: item.confidence ?? null,
                dedupKey: item.dedupKey,
              }))
            )
            .onConflictDoNothing({
              target: [
                meetingDecisionItems.meetingId,
                meetingDecisionItems.dedupKey,
              ],
            })
            .returning({ id: meetingDecisionItems.id });

          return inserted.length;
        },
        onError: (error) => {
          console.error("Meeting decision extraction failed", {
            meetingId: event.data.meetingId,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      });
    });
  }
);

const decisionExtractorInstructions = `
        You extract a structured decision register from a meeting transcript.

        Return only a JSON object, with no markdown fences or commentary, in exactly this shape:
        {"items":[{"type":"decision","text":"...","ownerName":"...","sourceEvidence":"...","confidence":0.9}]}

        Rules:
        - "type" is "decision" for something the group agreed or committed to, and "question" for an unresolved question that still needs an answer.
        - "text" is one short, self-contained sentence.
        - "ownerName" is the name of the person explicitly assigned or volunteering, exactly as named in the transcript, or null when nobody was assigned. Never invent a name and never include email addresses or other contact details.
        - "sourceEvidence" is a short quote from the transcript that supports the item.
        - "confidence" is a number between 0 and 1 reflecting how clearly the transcript supports the item.
        - Do not repeat the same decision or question twice.
        - Return {"items":[]} when the transcript contains no decisions or unresolved questions.
    `.trim();

export const meetingsDeletionProcessor = inngest.createFunction(
  {
    id: "meetings/deletion",
    retries: 3,
  },
  { event: "meetings/deletion.requested" },
  async ({ event, step }) => {
    const { requestId, userId, scheduledFor } = event.data as {
      requestId: string;
      userId: string;
      scheduledFor?: string | null;
    };

    if (scheduledFor) {
      const targetTime = new Date(scheduledFor);
      if (Number.isFinite(targetTime.getTime()) && targetTime.getTime() > Date.now()) {
        await step.sleepUntil("wait-until-scheduled", targetTime);
      }
    }

    return step.run("execute-deletion", async () => {
      const store = createDrizzleDeletionStore();
      const existing = await store.getDeletionRequest(requestId, userId);

      if (
        !existing ||
        existing.status === "cancelled" ||
        existing.status === "completed"
      ) {
        return {
          status: existing?.status ?? "not_found",
          skipped: true,
        };
      }

      const result = await executeDeletionRequest(
        {
          store,
          provider: createStreamAssetDeleter(),
        },
        {
          requestId,
          userId,
          actorId: null,
        }
      );

      if (result.request?.status === "failed") {
        if (result.request.lastError?.toLowerCase().includes("legal hold")) {
          throw new NonRetriableError(result.request.lastError);
        }
        throw new Error(
          result.request.lastError ?? "Meeting deletion failed"
        );
      }

      if (result.request?.status === "partial_failure") {
        throw new Error(
          result.request.lastError ??
            "Meeting deletion encountered a partial provider failure"
        );
      }

      return {
        status: result.request?.status ?? "unknown",
        claimed: result.claimed,
      };
    });
  }
);

export const meetingsRetentionSweep = inngest.createFunction(
  {
    id: "meetings/retention-sweep",
    retries: 1,
  },
  { cron: "0 2 * * *" },
  async ({ step }) => {
    const activePolicies = await step.run("load-active-policies", async () => {
      return db
        .select()
        .from(retentionPolicies)
        .where(eq(retentionPolicies.autoDeleteEnabled, true));
    });

    const summaries = [];
    for (const policy of activePolicies) {
      const summary = await step.run(
        `sweep-user-${policy.userId}`,
        async () => {
          return runRetentionSweepForPolicy(
            {
              store: createDrizzleDeletionStore(),
              provider: createStreamAssetDeleter(),
            },
            policy
          );
        }
      );
      summaries.push(summary);
    }

    return {
      policiesEvaluated: activePolicies.length,
      summaries,
    };
  }
);
