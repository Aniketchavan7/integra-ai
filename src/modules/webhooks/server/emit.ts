import { eq } from "drizzle-orm";

import { db } from "@/db";
import { meetingAccessPolicies } from "@/db/schema";
import {
  resolveEffectiveMediaPolicy,
  type MeetingMediaPolicy,
} from "@/modules/meetings/server/media-access";

import type { WebhookEventType } from "../schemas";
import { publishWebhookEvent } from "./delivery";
import { toPublicMeetingFailureReason } from "./payload";
import {
  drizzleWebhookStore,
  enqueueWebhookDeliveries,
} from "./production-store";

export interface MeetingWebhookSubject {
  id: string;
  userId: string;
  name: string;
  status: string;
  agentId: string | null;
  scheduledAt?: Date | string | null;
  startedAt?: Date | string | null;
  endedAt?: Date | string | null;
  updatedAt?: Date | string | null;
  transcriptUrl?: string | null;
  recordingUrl?: string | null;
  summary?: string | null;
}

export interface TaskWebhookSubject {
  id: string;
  meetingId: string;
  ownerId: string;
  title: string;
  description?: string | null;
  status: string;
  priority: string;
  assigneeId?: string | null;
  dueAt?: Date | string | null;
  completedAt?: Date | string | null;
  updatedAt?: Date | string | null;
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function buildMeetingWebhookIdempotencyKey(params: {
  eventType: Extract<WebhookEventType, `meeting.${string}`>;
  meeting: Pick<MeetingWebhookSubject, "id" | "status" | "updatedAt">;
  qualifier?: string | null;
}): string {
  const qualifier = params.qualifier?.trim();
  if (qualifier) {
    return `${params.eventType}:${params.meeting.id}:${qualifier}`;
  }

  switch (params.eventType) {
    case "meeting.created":
    case "meeting.cancelled":
    case "meeting.deleted":
      return `${params.eventType}:${params.meeting.id}`;
    case "meeting.updated":
    case "meeting.processing": {
      const versionStamp = toIsoString(params.meeting.updatedAt) ?? "v1";
      return `${params.eventType}:${params.meeting.id}:${params.meeting.status}:${versionStamp}`;
    }
    default: {
      const versionStamp = toIsoString(params.meeting.updatedAt) ?? "v1";
      return `${params.eventType}:${params.meeting.id}:${versionStamp}`;
    }
  }
}

export function buildTaskWebhookIdempotencyKey(params: {
  eventType: Extract<WebhookEventType, `task.${string}`>;
  task: Pick<TaskWebhookSubject, "id" | "status" | "completedAt" | "updatedAt">;
  qualifier?: string | null;
}): string {
  const qualifier = params.qualifier?.trim();
  if (qualifier) {
    return `${params.eventType}:${params.task.id}:${qualifier}`;
  }

  switch (params.eventType) {
    case "task.created":
    case "task.deleted":
      return `${params.eventType}:${params.task.id}`;
    case "task.completed": {
      const completedStamp =
        toIsoString(params.task.completedAt) ??
        toIsoString(params.task.updatedAt) ??
        "completed";
      return `${params.eventType}:${params.task.id}:${completedStamp}`;
    }
    case "task.updated": {
      const updatedStamp = toIsoString(params.task.updatedAt) ?? "updated";
      return `${params.eventType}:${params.task.id}:${params.task.status}:${updatedStamp}`;
    }
  }
}

async function loadMeetingMediaPolicy(
  meetingId: string
): Promise<MeetingMediaPolicy> {
  const [policyRow] = await db
    .select({
      allowRecording: meetingAccessPolicies.allowRecording,
      allowTranscript: meetingAccessPolicies.allowTranscript,
      ttlSeconds: meetingAccessPolicies.ttlSeconds,
      policyVersion: meetingAccessPolicies.policyVersion,
      revokedAt: meetingAccessPolicies.revokedAt,
    })
    .from(meetingAccessPolicies)
    .where(eq(meetingAccessPolicies.meetingId, meetingId));

  return resolveEffectiveMediaPolicy(policyRow ?? null);
}

export function applyMediaPolicyToMeetingWebhookData(params: {
  eventType: Extract<WebhookEventType, `meeting.${string}`>;
  meeting: MeetingWebhookSubject;
  policy: MeetingMediaPolicy;
  failureReason?: unknown;
}): Record<string, unknown> {
  const { eventType, meeting, policy } = params;
  const mediaRevoked = policy.revokedAt !== null;
  const recordingAllowed = !mediaRevoked && policy.allowRecording;
  const transcriptAllowed = !mediaRevoked && policy.allowTranscript;

  const hasRecording = Boolean(meeting.recordingUrl);
  const rawRecordingUrl =
    eventType === "meeting.recording_ready" || eventType === "meeting.completed"
      ? (meeting.recordingUrl ?? null)
      : null;

  const hasTranscript = Boolean(meeting.transcriptUrl);
  const rawTranscriptUrl = meeting.transcriptUrl ?? null;

  return {
    meetingId: meeting.id,
    name: meeting.name,
    status: meeting.status,
    agentId: meeting.agentId,
    scheduledAt: toIsoString(meeting.scheduledAt),
    startedAt: toIsoString(meeting.startedAt),
    endedAt: toIsoString(meeting.endedAt),
    hasSummary: Boolean(meeting.summary),
    summary: eventType === "meeting.completed" ? (meeting.summary ?? null) : null,
    hasRecording,
    recordingUrl: recordingAllowed ? rawRecordingUrl : null,
    recordingRedacted: hasRecording && !recordingAllowed,
    hasTranscript,
    // Included only when meeting media policy allows transcripts; `buildDeliveredPayload`
    // additionally redacts unless the subscription sets `includeTranscript: true`.
    transcriptUrl: transcriptAllowed ? rawTranscriptUrl : null,
    transcriptRedacted: hasTranscript && !transcriptAllowed,
    failureReason:
      eventType === "meeting.failed"
        ? toPublicMeetingFailureReason(params.failureReason)
        : null,
  };
}

export async function emitMeetingWebhookEvent(params: {
  eventType: Extract<WebhookEventType, `meeting.${string}`>;
  meeting: MeetingWebhookSubject;
  idempotencyKey?: string;
  failureReason?: unknown;
  mediaPolicy?: MeetingMediaPolicy;
}): Promise<void> {
  const { eventType, meeting } = params;
  const idempotencyKey =
    params.idempotencyKey ??
    buildMeetingWebhookIdempotencyKey({ eventType, meeting });

  try {
    const policy =
      params.mediaPolicy ?? (await loadMeetingMediaPolicy(meeting.id));
    const data = applyMediaPolicyToMeetingWebhookData({
      eventType,
      meeting,
      policy,
      failureReason: params.failureReason,
    });

    await publishWebhookEvent(
      {
        store: drizzleWebhookStore,
        enqueueDeliveries: enqueueWebhookDeliveries,
        onEnqueueError: (error) => {
          console.error("Failed to enqueue outbound meeting webhook deliveries", {
            eventType,
            meetingId: meeting.id,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      },
      {
        userId: meeting.userId,
        eventType,
        resourceType: "meeting",
        resourceId: meeting.id,
        idempotencyKey,
        data,
      }
    );
  } catch (error) {
    console.error("Failed to publish outbound meeting webhook event", {
      eventType,
      meetingId: meeting.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function emitTaskWebhookEvent(params: {
  eventType: Extract<WebhookEventType, `task.${string}`>;
  task: TaskWebhookSubject;
  idempotencyKey?: string;
}): Promise<void> {
  const { eventType, task } = params;
  const idempotencyKey =
    params.idempotencyKey ??
    buildTaskWebhookIdempotencyKey({ eventType, task });

  try {
    await publishWebhookEvent(
      {
        store: drizzleWebhookStore,
        enqueueDeliveries: enqueueWebhookDeliveries,
        onEnqueueError: (error) => {
          console.error("Failed to enqueue outbound task webhook deliveries", {
            eventType,
            taskId: task.id,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      },
      {
        userId: task.ownerId,
        eventType,
        resourceType: "task",
        resourceId: task.id,
        idempotencyKey,
        data: {
          taskId: task.id,
          meetingId: task.meetingId,
          title: task.title,
          description: task.description ?? null,
          status: task.status,
          priority: task.priority,
          assigneeId: task.assigneeId ?? null,
          dueAt: toIsoString(task.dueAt),
          completedAt: toIsoString(task.completedAt),
        },
      }
    );
  } catch (error) {
    console.error("Failed to publish outbound task webhook event", {
      eventType,
      taskId: task.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
