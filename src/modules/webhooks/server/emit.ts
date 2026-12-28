import { nanoid } from "nanoid";

import type { WebhookEventType } from "../schemas";
import { publishWebhookEvent } from "./delivery";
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
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export async function emitMeetingWebhookEvent(params: {
  eventType: Extract<WebhookEventType, `meeting.${string}`>;
  meeting: MeetingWebhookSubject;
  idempotencyKey?: string;
  failureReason?: string | null;
}): Promise<void> {
  const { eventType, meeting } = params;
  const idempotencyKey =
    params.idempotencyKey ?? `${eventType}:${meeting.id}:${nanoid()}`;

  try {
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
        data: {
          meetingId: meeting.id,
          name: meeting.name,
          status: meeting.status,
          agentId: meeting.agentId,
          scheduledAt: toIsoString(meeting.scheduledAt),
          startedAt: toIsoString(meeting.startedAt),
          endedAt: toIsoString(meeting.endedAt),
          hasSummary: Boolean(meeting.summary),
          summary: eventType === "meeting.completed" ? meeting.summary ?? null : null,
          hasRecording: Boolean(meeting.recordingUrl),
          recordingUrl:
            eventType === "meeting.recording_ready" ||
            eventType === "meeting.completed"
              ? meeting.recordingUrl ?? null
              : null,
          hasTranscript: Boolean(meeting.transcriptUrl),
          // Included here so `buildDeliveredPayload` can preserve it when `includeTranscript` is true
          // and redact it otherwise.
          transcriptUrl: meeting.transcriptUrl ?? null,
          failureReason: params.failureReason ?? null,
        },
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
    params.idempotencyKey ?? `${eventType}:${task.id}:${nanoid()}`;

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
