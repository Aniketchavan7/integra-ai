import { nanoid } from "nanoid";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray } from "drizzle-orm";

import { db } from "@/db";
import {
  agents,
  meetingDecisionItems,
  meetingDeletionAudit,
  meetingDeletionRequests,
  meetingExportRequests,
  meetings,
  meetingTasks,
  retentionPolicies,
  user,
} from "@/db/schema";
import { inngest } from "@/inngest/client";
import {
  fetchTranscriptText,
  parseTranscript,
  TranscriptError,
} from "@/modules/meetings/server/fetch-transcript";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

import {
  deletionRequestIdSchema,
  exportRequestIdSchema,
  requestDeletionSchema,
  requestExportSchema,
  retentionPolicyUpsertSchema,
  setLegalHoldSchema,
} from "../schemas";
import type { RetentionPolicyConfig } from "../types";
import {
  cancelDeletionRequest,
  executeDeletionRequest,
  runRetentionSweepForPolicy,
  type DeletionRequestRecord,
} from "./deletion-executor";
import { createDrizzleDeletionStore } from "./drizzle-store";
import {
  cancelMeetingExportRequest,
  createAndExecuteMeetingExport,
  type ExportRequestRecord,
} from "./export-service";
import {
  canRetryDeletionStatus,
  createInitialStepStates,
  evaluateMeetingRetention,
  getDefaultRetentionPolicy,
} from "./policy-logic";
import { createStreamAssetDeleter } from "./stream-assets";

async function getUserPolicyRow(
  userId: string
): Promise<RetentionPolicyConfig> {
  const [policy] = await db
    .select()
    .from(retentionPolicies)
    .where(eq(retentionPolicies.userId, userId));

  return policy ?? getDefaultRetentionPolicy(userId);
}

export const retentionRouter = createTRPCRouter({
  getPolicy: protectedProcedure.query(async ({ ctx }) => {
    return getUserPolicyRow(ctx.auth.user.id);
  }),

  upsertPolicy: protectedProcedure
    .input(retentionPolicyUpsertSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.auth.user.id;
      const now = new Date();
      const [existing] = await db
        .select({ id: retentionPolicies.id })
        .from(retentionPolicies)
        .where(eq(retentionPolicies.userId, userId));

      let saved: typeof retentionPolicies.$inferSelect;
      if (existing) {
        const [updated] = await db
          .update(retentionPolicies)
          .set({
            transcriptRetentionDays: input.transcriptRetentionDays,
            recordingRetentionDays: input.recordingRetentionDays,
            autoDeleteEnabled: input.autoDeleteEnabled,
            deletionMode: input.deletionMode,
            requireExportBeforeDelete: input.requireExportBeforeDelete,
            updatedAt: now,
          })
          .where(eq(retentionPolicies.userId, userId))
          .returning();
        saved = updated;
      } else {
        const [inserted] = await db
          .insert(retentionPolicies)
          .values({
            userId,
            transcriptRetentionDays: input.transcriptRetentionDays,
            recordingRetentionDays: input.recordingRetentionDays,
            autoDeleteEnabled: input.autoDeleteEnabled,
            deletionMode: input.deletionMode,
            requireExportBeforeDelete: input.requireExportBeforeDelete,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        saved = inserted;
      }

      await db.insert(meetingDeletionAudit).values({
        userId,
        actorId: userId,
        action: "policy_updated",
        status: "success",
        details: {
          transcriptRetentionDays: saved.transcriptRetentionDays,
          recordingRetentionDays: saved.recordingRetentionDays,
          autoDeleteEnabled: saved.autoDeleteEnabled,
          deletionMode: saved.deletionMode,
          requireExportBeforeDelete: saved.requireExportBeforeDelete,
        },
      });

      return saved;
    }),

  setLegalHold: protectedProcedure
    .input(setLegalHoldSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.auth.user.id;
      const now = new Date();
      const trimmedReason = input.reason?.trim() || null;

      const [updated] = await db
        .update(meetings)
        .set({
          legalHold: input.legalHold,
          legalHoldReason: input.legalHold ? trimmedReason : null,
          legalHoldSetAt: input.legalHold ? now : null,
          updatedAt: now,
        })
        .where(and(eq(meetings.id, input.meetingId), eq(meetings.userId, userId)))
        .returning();

      if (!updated) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Meeting not found",
        });
      }

      await db.insert(meetingDeletionAudit).values({
        userId,
        actorId: userId,
        meetingId: updated.id,
        targetMeetingId: updated.id,
        targetMeetingName: updated.name,
        action: input.legalHold
          ? "legal_hold_enabled"
          : "legal_hold_released",
        status: "success",
        details: {
          legalHold: updated.legalHold,
          hasReason: Boolean(updated.legalHoldReason),
        },
      });

      return updated;
    }),

  requestExport: protectedProcedure
    .input(requestExportSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.auth.user.id;

      const result = await createAndExecuteMeetingExport(
        {
          async createRequest(reqInput) {
            const [row] = await db
              .insert(meetingExportRequests)
              .values({
                userId: reqInput.userId,
                meetingId: reqInput.meetingId,
                targetMeetingId: reqInput.meetingId,
                targetMeetingName: reqInput.meetingName,
                format: reqInput.format,
                status: "pending",
                includeTranscript: reqInput.includeTranscript,
                includeSummary: reqInput.includeSummary,
                includeDecisions: reqInput.includeDecisions,
                includeTasks: reqInput.includeTasks,
                includeRecordingUrl: reqInput.includeRecordingUrl,
              })
              .returning();
            return row as ExportRequestRecord;
          },
          async getRequest(id, ownerId) {
            const [row] = await db
              .select()
              .from(meetingExportRequests)
              .where(
                and(
                  eq(meetingExportRequests.id, id),
                  eq(meetingExportRequests.userId, ownerId)
                )
              );
            return (row as ExportRequestRecord | undefined) ?? null;
          },
          async updateRequest(id, ownerId, patch) {
            const [row] = await db
              .update(meetingExportRequests)
              .set({
                ...patch,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(meetingExportRequests.id, id),
                  eq(meetingExportRequests.userId, ownerId)
                )
              )
              .returning();
            if (!row) {
              throw new TRPCError({
                code: "NOT_FOUND",
                message: "Export request not found",
              });
            }
            return row as ExportRequestRecord;
          },
          async getMeetingData(meetingId, ownerId) {
            const [meeting] = await db
              .select()
              .from(meetings)
              .where(
                and(eq(meetings.id, meetingId), eq(meetings.userId, ownerId))
              );

            if (!meeting) {
              return null;
            }

            const [decisions, tasks] = await Promise.all([
              db
                .select({
                  id: meetingDecisionItems.id,
                  type: meetingDecisionItems.type,
                  text: meetingDecisionItems.text,
                  status: meetingDecisionItems.status,
                  ownerName: meetingDecisionItems.ownerName,
                  sourceEvidence: meetingDecisionItems.sourceEvidence,
                })
                .from(meetingDecisionItems)
                .where(
                  and(
                    eq(meetingDecisionItems.meetingId, meetingId),
                    eq(meetingDecisionItems.userId, ownerId)
                  )
                ),
              db
                .select({
                  id: meetingTasks.id,
                  title: meetingTasks.title,
                  description: meetingTasks.description,
                  status: meetingTasks.status,
                  priority: meetingTasks.priority,
                  dueAt: meetingTasks.dueAt,
                })
                .from(meetingTasks)
                .where(
                  and(
                    eq(meetingTasks.meetingId, meetingId),
                    eq(meetingTasks.ownerId, ownerId)
                  )
                ),
            ]);

            return {
              meeting,
              decisions,
              tasks: tasks.map((task) => ({
                ...task,
                dueAt: task.dueAt?.toISOString() ?? null,
              })),
            };
          },
          async fetchTranscript(transcriptUrl) {
            try {
              const raw = await fetchTranscriptText(transcriptUrl, {
                timeoutMs: 10_000,
              });
              const items = parseTranscript(raw);
              const speakerIds = [
                ...new Set(items.map((item) => item.speaker_id).filter(Boolean)),
              ];
              const [users, agentSpeakers] = await Promise.all([
                speakerIds.length
                  ? db
                      .select({ id: user.id, name: user.name })
                      .from(user)
                      .where(inArray(user.id, speakerIds))
                  : [],
                speakerIds.length
                  ? db
                      .select({ id: agents.id, name: agents.name })
                      .from(agents)
                      .where(inArray(agents.id, speakerIds))
                  : [],
              ]);
              const speakerNames = new Map(
                [...users, ...agentSpeakers].map((s) => [s.id, s.name])
              );
              return items.map((item) => ({
                speaker: speakerNames.get(item.speaker_id) ?? "Unknown",
                text: item.text,
                start_ts: item.start_ts,
                stop_ts: item.stop_ts,
              }));
            } catch (error) {
              if (error instanceof TranscriptError && error.code === "EMPTY") {
                return [];
              }
              throw error;
            }
          },
          async appendAudit(entry) {
            await db.insert(meetingDeletionAudit).values({
              userId: entry.userId,
              actorId: entry.actorId,
              meetingId: entry.meetingId,
              targetMeetingId: entry.targetMeetingId,
              targetMeetingName: entry.targetMeetingName,
              exportRequestId: entry.exportRequestId,
              action: entry.action,
              status: entry.status,
              details: entry.details ?? null,
            });
          },
        },
        {
          userId,
          meetingId: input.meetingId,
          format: input.format,
          includeTranscript: input.includeTranscript,
          includeSummary: input.includeSummary,
          includeDecisions: input.includeDecisions,
          includeTasks: input.includeTasks,
          includeRecordingUrl: input.includeRecordingUrl,
        }
      ).catch((error) => {
        if (error instanceof Error && error.message === "Meeting not found") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Meeting not found",
          });
        }
        throw error;
      });

      return result;
    }),

  cancelExport: protectedProcedure
    .input(exportRequestIdSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.auth.user.id;
      const result = await cancelMeetingExportRequest(
        {
          async getRequest(id, ownerId) {
            const [row] = await db
              .select()
              .from(meetingExportRequests)
              .where(
                and(
                  eq(meetingExportRequests.id, id),
                  eq(meetingExportRequests.userId, ownerId)
                )
              );
            return (row as ExportRequestRecord | undefined) ?? null;
          },
          async updateRequest(id, ownerId, patch) {
            const [row] = await db
              .update(meetingExportRequests)
              .set({
                ...patch,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(meetingExportRequests.id, id),
                  eq(meetingExportRequests.userId, ownerId)
                )
              )
              .returning();
            if (!row) {
              throw new TRPCError({
                code: "NOT_FOUND",
                message: "Export request not found",
              });
            }
            return row as ExportRequestRecord;
          },
          async appendAudit(entry) {
            await db.insert(meetingDeletionAudit).values({
              userId: entry.userId,
              actorId: entry.actorId,
              meetingId: entry.meetingId,
              targetMeetingId: entry.targetMeetingId,
              targetMeetingName: entry.targetMeetingName,
              exportRequestId: entry.exportRequestId,
              action: entry.action,
              status: entry.status,
              details: entry.details ?? null,
            });
          },
        },
        { id: input.id, userId }
      );

      if (!result.cancelled) {
        if (result.reason === "not_found") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Export request not found",
          });
        }
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Export request cannot be cancelled in "${result.request?.status}" status`,
        });
      }

      return result.request;
    }),

  listExports: protectedProcedure
    .input(z.object({ meetingId: z.string().optional() }).default({}))
    .query(async ({ ctx, input }) => {
      return db
        .select()
        .from(meetingExportRequests)
        .where(
          and(
            eq(meetingExportRequests.userId, ctx.auth.user.id),
            input.meetingId
              ? eq(meetingExportRequests.targetMeetingId, input.meetingId)
              : undefined
          )
        )
        .orderBy(desc(meetingExportRequests.createdAt))
        .limit(50);
    }),

  requestDeletion: protectedProcedure
    .input(requestDeletionSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.auth.user.id;
      const [meeting] = await db
        .select()
        .from(meetings)
        .where(
          and(eq(meetings.id, input.meetingId), eq(meetings.userId, userId))
        );

      if (!meeting) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Meeting not found",
        });
      }

      if (meeting.legalHold) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Meeting is under legal hold and cannot be deleted until the hold is released.",
        });
      }

      const policy = await getUserPolicyRow(userId);
      if (
        policy.requireExportBeforeDelete &&
        (input.scope === "meeting" || input.scope === "assets")
      ) {
        const [completedExport] = await db
          .select({ id: meetingExportRequests.id })
          .from(meetingExportRequests)
          .where(
            and(
              eq(meetingExportRequests.userId, userId),
              eq(meetingExportRequests.targetMeetingId, meeting.id),
              eq(meetingExportRequests.status, "completed")
            )
          )
          .limit(1);

        if (!completedExport) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Retention policy requires a completed meeting export before deleting assets or the meeting.",
          });
        }
      }

      const [created] = await db
        .insert(meetingDeletionRequests)
        .values({
          userId,
          meetingId: meeting.id,
          targetMeetingId: meeting.id,
          targetMeetingName: meeting.name,
          scope: input.scope,
          trigger: "manual",
          status: "pending",
          idempotencyKey: `manual:${nanoid()}`,
          stepStates: createInitialStepStates(input.scope),
          reason: input.reason?.trim() || null,
          scheduledFor: input.scheduledFor ? new Date(input.scheduledFor) : null,
        })
        .returning();

      await db.insert(meetingDeletionAudit).values({
        userId,
        actorId: userId,
        meetingId: meeting.id,
        targetMeetingId: meeting.id,
        targetMeetingName: meeting.name,
        deletionRequestId: created.id,
        action: "deletion_requested",
        status: "pending",
        details: {
          scope: input.scope,
          trigger: "manual",
          executeImmediately: input.executeImmediately,
        },
      });

      if (!input.executeImmediately) {
        try {
          await inngest.send({
            id: `deletion-${created.id}`,
            name: "meetings/deletion.requested",
            data: {
              requestId: created.id,
              userId,
              scheduledFor: input.scheduledFor ?? null,
            },
          });
        } catch (error) {
          console.warn("Unable to dispatch queued deletion to Inngest", {
            requestId: created.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return created as DeletionRequestRecord;
      }

      const result = await executeDeletionRequest(
        {
          store: createDrizzleDeletionStore(),
          provider: createStreamAssetDeleter(),
        },
        {
          requestId: created.id,
          userId,
          actorId: userId,
        }
      );

      return (result.request ?? created) as DeletionRequestRecord;
    }),

  retryDeletion: protectedProcedure
    .input(deletionRequestIdSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.auth.user.id;
      const store = createDrizzleDeletionStore();
      const existing = await store.getDeletionRequest(input.id, userId);

      if (!existing) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Deletion request not found",
        });
      }

      if (!canRetryDeletionStatus(existing.status)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Deletion request cannot be retried in "${existing.status}" status`,
        });
      }

      await store.appendAuditLog({
        userId,
        actorId: userId,
        meetingId: existing.meetingId,
        targetMeetingId: existing.targetMeetingId,
        targetMeetingName: existing.targetMeetingName,
        deletionRequestId: existing.id,
        action: "deletion_retried",
        status: "pending",
        details: {
          previousStatus: existing.status,
          attemptCount: existing.attemptCount,
        },
      });

      const result = await executeDeletionRequest(
        {
          store,
          provider: createStreamAssetDeleter(),
        },
        {
          requestId: existing.id,
          userId,
          actorId: userId,
        }
      );

      return (result.request ?? existing) as DeletionRequestRecord;
    }),

  cancelDeletion: protectedProcedure
    .input(deletionRequestIdSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.auth.user.id;
      const result = await cancelDeletionRequest(
        {
          store: createDrizzleDeletionStore(),
        },
        {
          requestId: input.id,
          userId,
          actorId: userId,
        }
      );

      if (!result.cancelled) {
        if (result.reason === "not_found") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Deletion request not found",
          });
        }
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Deletion request cannot be cancelled in "${result.request?.status}" status`,
        });
      }

      return result.request;
    }),

  listDeletionRequests: protectedProcedure
    .input(z.object({ meetingId: z.string().optional() }).default({}))
    .query(async ({ ctx, input }) => {
      return db
        .select()
        .from(meetingDeletionRequests)
        .where(
          and(
            eq(meetingDeletionRequests.userId, ctx.auth.user.id),
            input.meetingId
              ? eq(meetingDeletionRequests.targetMeetingId, input.meetingId)
              : undefined
          )
        )
        .orderBy(desc(meetingDeletionRequests.createdAt))
        .limit(50);
    }),

  listAuditLogs: protectedProcedure
    .input(z.object({ meetingId: z.string().optional() }).default({}))
    .query(async ({ ctx, input }) => {
      return db
        .select()
        .from(meetingDeletionAudit)
        .where(
          and(
            eq(meetingDeletionAudit.userId, ctx.auth.user.id),
            input.meetingId
              ? eq(meetingDeletionAudit.targetMeetingId, input.meetingId)
              : undefined
          )
        )
        .orderBy(desc(meetingDeletionAudit.createdAt))
        .limit(100);
    }),

  previewRetentionSweep: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.auth.user.id;
    const policy = await getUserPolicyRow(userId);
    const store = createDrizzleDeletionStore();
    const candidates = await store.listCandidateMeetingsForUser(userId);
    const now = new Date();

    const items = candidates
      .map((meeting) => ({
        meetingId: meeting.id,
        meetingName: meeting.name,
        legalHold: meeting.legalHold,
        evaluation: evaluateMeetingRetention(meeting, policy, now),
      }))
      .filter(
        (item) =>
          item.evaluation.action === "purge" ||
          item.evaluation.action === "skip_legal_hold"
      );

    return {
      policy,
      eligibleCount: items.filter((i) => i.evaluation.action === "purge")
        .length,
      legalHoldCount: items.filter(
        (i) => i.evaluation.action === "skip_legal_hold"
      ).length,
      items,
    };
  }),

  runRetentionSweep: protectedProcedure.mutation(async ({ ctx }) => {
    const userId = ctx.auth.user.id;
    const policy = await getUserPolicyRow(userId);

    if (
      policy.transcriptRetentionDays === null &&
      policy.recordingRetentionDays === null
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "Configure at least one retention period (transcript or recording) before running a retention sweep.",
      });
    }

    return runRetentionSweepForPolicy(
      {
        store: createDrizzleDeletionStore(),
        provider: createStreamAssetDeleter(),
      },
      {
        ...policy,
        autoDeleteEnabled: true,
      }
    );
  }),
});
