import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  meetingDeletionAudit,
  meetingDeletionRequests,
  meetings,
} from "@/db/schema";

import type {
  AuditLogInput,
  DeletionRequestRecord,
  MeetingAssetRedactionPatch,
  RetentionDeletionStore,
} from "./deletion-executor";
import type { RetentionCandidateMeeting } from "./policy-logic";

export function createDrizzleDeletionStore(): RetentionDeletionStore {
  return {
    async getDeletionRequest(id: string, userId: string) {
      const [row] = await db
        .select()
        .from(meetingDeletionRequests)
        .where(
          and(
            eq(meetingDeletionRequests.id, id),
            eq(meetingDeletionRequests.userId, userId)
          )
        );
      return (row as DeletionRequestRecord | undefined) ?? null;
    },

    async claimDeletionRequest(id: string, userId: string) {
      const [row] = await db
        .update(meetingDeletionRequests)
        .set({
          status: "in_progress",
          attemptCount: sql`${meetingDeletionRequests.attemptCount} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(meetingDeletionRequests.id, id),
            eq(meetingDeletionRequests.userId, userId),
            inArray(meetingDeletionRequests.status, [
              "pending",
              "partial_failure",
              "failed",
            ])
          )
        )
        .returning();

      return (row as DeletionRequestRecord | undefined) ?? null;
    },

    async updateDeletionRequest(id, userId, patch) {
      const [row] = await db
        .update(meetingDeletionRequests)
        .set({
          ...patch,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(meetingDeletionRequests.id, id),
            eq(meetingDeletionRequests.userId, userId)
          )
        )
        .returning();

      if (!row) {
        throw new Error(`Deletion request ${id} not found`);
      }

      return row as DeletionRequestRecord;
    },

    async cancelDeletionRequestRecord(id, userId, cancelledBy, cancelledAt) {
      const [row] = await db
        .update(meetingDeletionRequests)
        .set({
          status: "cancelled",
          cancelledAt,
          cancelledBy,
          updatedAt: cancelledAt,
        })
        .where(
          and(
            eq(meetingDeletionRequests.id, id),
            eq(meetingDeletionRequests.userId, userId),
            inArray(meetingDeletionRequests.status, [
              "pending",
              "partial_failure",
              "failed",
            ])
          )
        )
        .returning();

      return (row as DeletionRequestRecord | undefined) ?? null;
    },

    async createOrFindRetentionRequest(input) {
      const inserted = await db
        .insert(meetingDeletionRequests)
        .values({
          userId: input.userId,
          meetingId: input.meetingId,
          targetMeetingId: input.meetingId,
          targetMeetingName: input.meetingName,
          scope: input.scope,
          trigger: "retention_policy",
          status: "pending",
          idempotencyKey: input.idempotencyKey,
          stepStates: input.stepStates,
          reason: input.reason,
        })
        .onConflictDoNothing({
          target: meetingDeletionRequests.idempotencyKey,
        })
        .returning();

      if (inserted[0]) {
        return {
          created: true,
          request: inserted[0] as DeletionRequestRecord,
        };
      }

      const [existing] = await db
        .select()
        .from(meetingDeletionRequests)
        .where(eq(meetingDeletionRequests.idempotencyKey, input.idempotencyKey));

      if (!existing) {
        throw new Error("Unable to create or load retention deletion request");
      }

      return {
        created: false,
        request: existing as DeletionRequestRecord,
      };
    },

    async getMeetingForDeletion(meetingId: string, userId: string) {
      const [row] = await db
        .select({
          id: meetings.id,
          name: meetings.name,
          status: meetings.status,
          legalHold: meetings.legalHold,
          endedAt: meetings.endedAt,
          createdAt: meetings.createdAt,
          transcriptUrl: meetings.transcriptUrl,
          recordingUrl: meetings.recordingUrl,
          transcriptPurgedAt: meetings.transcriptPurgedAt,
          recordingPurgedAt: meetings.recordingPurgedAt,
          redactedAt: meetings.redactedAt,
        })
        .from(meetings)
        .where(and(eq(meetings.id, meetingId), eq(meetings.userId, userId)));

      return (row as RetentionCandidateMeeting | undefined) ?? null;
    },

    async listCandidateMeetingsForUser(userId: string) {
      const rows = await db
        .select({
          id: meetings.id,
          name: meetings.name,
          status: meetings.status,
          legalHold: meetings.legalHold,
          endedAt: meetings.endedAt,
          createdAt: meetings.createdAt,
          transcriptUrl: meetings.transcriptUrl,
          recordingUrl: meetings.recordingUrl,
          transcriptPurgedAt: meetings.transcriptPurgedAt,
          recordingPurgedAt: meetings.recordingPurgedAt,
          redactedAt: meetings.redactedAt,
        })
        .from(meetings)
        .where(
          and(
            eq(meetings.userId, userId),
            inArray(meetings.status, ["completed", "cancelled"])
          )
        )
        .orderBy(desc(meetings.createdAt));

      return rows as RetentionCandidateMeeting[];
    },

    async redactMeetingAssets(
      meetingId: string,
      userId: string,
      patch: MeetingAssetRedactionPatch
    ) {
      await db
        .update(meetings)
        .set({
          ...patch,
          updatedAt: new Date(),
        })
        .where(and(eq(meetings.id, meetingId), eq(meetings.userId, userId)));
    },

    async deleteMeetingRow(meetingId: string, userId: string) {
      await db
        .delete(meetings)
        .where(and(eq(meetings.id, meetingId), eq(meetings.userId, userId)));
    },

    async appendAuditLog(entry: AuditLogInput) {
      await db.insert(meetingDeletionAudit).values({
        userId: entry.userId,
        actorId: entry.actorId,
        meetingId: entry.meetingId ?? null,
        targetMeetingId: entry.targetMeetingId ?? null,
        targetMeetingName: entry.targetMeetingName ?? null,
        deletionRequestId: entry.deletionRequestId ?? null,
        exportRequestId: entry.exportRequestId ?? null,
        action: entry.action,
        status: entry.status,
        details: entry.details ?? null,
      });
    },
  };
}
