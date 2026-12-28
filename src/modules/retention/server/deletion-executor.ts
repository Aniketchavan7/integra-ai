import type {
  DeletionRequestStatus,
  DeletionScope,
  DeletionStepName,
  DeletionStepStates,
  DeletionTrigger,
  RetentionPolicyConfig,
} from "../types";
import {
  buildRetentionIdempotencyKey,
  canCancelDeletionStatus,
  createInitialStepStates,
  deriveDeletionStatus,
  evaluateMeetingRetention,
  MAX_AUTO_RETRY_ATTEMPTS,
  type RetentionCandidateMeeting,
} from "./policy-logic";

export interface DeletionRequestRecord {
  id: string;
  userId: string;
  meetingId: string | null;
  targetMeetingId: string;
  targetMeetingName: string;
  scope: DeletionScope;
  trigger: DeletionTrigger;
  status: DeletionRequestStatus;
  idempotencyKey: string;
  stepStates: DeletionStepStates;
  attemptCount: number;
  lastError: string | null;
  reason: string | null;
  scheduledFor: Date | null;
  cancelledAt: Date | null;
  cancelledBy: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditLogInput {
  userId: string;
  actorId: string | null;
  meetingId?: string | null;
  targetMeetingId?: string | null;
  targetMeetingName?: string | null;
  deletionRequestId?: string | null;
  exportRequestId?: string | null;
  action: string;
  status: string;
  details?: Record<string, unknown>;
}

export interface MeetingAssetRedactionPatch {
  transcriptUrl?: null;
  recordingUrl?: null;
  summary?: null;
  transcriptPurgedAt?: Date;
  recordingPurgedAt?: Date;
  redactedAt?: Date;
}

export interface RetentionDeletionStore {
  getDeletionRequest(
    id: string,
    userId: string
  ): Promise<DeletionRequestRecord | null>;
  claimDeletionRequest(
    id: string,
    userId: string
  ): Promise<DeletionRequestRecord | null>;
  updateDeletionRequest(
    id: string,
    userId: string,
    patch: {
      status?: DeletionRequestStatus;
      stepStates?: DeletionStepStates;
      lastError?: string | null;
      completedAt?: Date | null;
    }
  ): Promise<DeletionRequestRecord>;
  cancelDeletionRequestRecord(
    id: string,
    userId: string,
    cancelledBy: string,
    cancelledAt: Date
  ): Promise<DeletionRequestRecord | null>;
  createOrFindRetentionRequest(input: {
    userId: string;
    meetingId: string;
    meetingName: string;
    scope: DeletionScope;
    idempotencyKey: string;
    stepStates: DeletionStepStates;
    reason: string;
  }): Promise<{ created: boolean; request: DeletionRequestRecord }>;
  getMeetingForDeletion(
    meetingId: string,
    userId: string
  ): Promise<RetentionCandidateMeeting | null>;
  listCandidateMeetingsForUser(
    userId: string
  ): Promise<RetentionCandidateMeeting[]>;
  redactMeetingAssets(
    meetingId: string,
    userId: string,
    patch: MeetingAssetRedactionPatch
  ): Promise<void>;
  deleteMeetingRow(meetingId: string, userId: string): Promise<void>;
  appendAuditLog(entry: AuditLogInput): Promise<void>;
}

export interface StreamAssetDeleter {
  deleteTranscriptions(meetingId: string): Promise<{ deletedCount: number }>;
  deleteRecordings(meetingId: string): Promise<{ deletedCount: number }>;
  deleteChatChannel(meetingId: string): Promise<{ deleted: boolean }>;
  deleteCall(meetingId: string): Promise<{ deleted: boolean }>;
}

export interface DeletionExecutorDeps {
  store: RetentionDeletionStore;
  provider: StreamAssetDeleter;
  now?: () => Date;
}

export interface ExecuteDeletionResult {
  claimed: boolean;
  request: DeletionRequestRecord | null;
}

export interface CancelDeletionResult {
  cancelled: boolean;
  reason?: "not_found" | "invalid_status";
  request: DeletionRequestRecord | null;
}

export interface RetentionSweepSummary {
  userId: string;
  evaluated: number;
  purged: number;
  partialFailures: number;
  failed: number;
  skippedLegalHold: number;
  skipped: number;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function cloneStepStates(states: DeletionStepStates): DeletionStepStates {
  return {
    stream_transcription: { ...states.stream_transcription },
    stream_recording: { ...states.stream_recording },
    stream_chat: { ...states.stream_chat },
    stream_call: { ...states.stream_call },
    database: { ...states.database },
  };
}

const PROVIDER_STEPS: Array<
  Exclude<DeletionStepName, "database">
> = ["stream_transcription", "stream_recording", "stream_chat", "stream_call"];

export async function executeDeletionRequest(
  deps: DeletionExecutorDeps,
  input: {
    requestId: string;
    userId: string;
    actorId?: string | null;
  }
): Promise<ExecuteDeletionResult> {
  const now = (deps.now ?? (() => new Date()))();
  const claimed = await deps.store.claimDeletionRequest(
    input.requestId,
    input.userId
  );

  if (!claimed) {
    const existing = await deps.store.getDeletionRequest(
      input.requestId,
      input.userId
    );
    return { claimed: false, request: existing };
  }

  const actorId = input.actorId === undefined ? input.userId : input.actorId;
  await deps.store.appendAuditLog({
    userId: input.userId,
    actorId,
    meetingId: claimed.meetingId,
    targetMeetingId: claimed.targetMeetingId,
    targetMeetingName: claimed.targetMeetingName,
    deletionRequestId: claimed.id,
    action: "deletion_started",
    status: "pending",
    details: {
      scope: claimed.scope,
      trigger: claimed.trigger,
      attemptCount: claimed.attemptCount,
    },
  });

  const meeting = await deps.store.getMeetingForDeletion(
    claimed.targetMeetingId,
    input.userId
  );

  if (meeting?.legalHold) {
    const blockedMessage =
      "Meeting is under legal hold and cannot be deleted until the hold is released.";
    const updated = await deps.store.updateDeletionRequest(
      claimed.id,
      input.userId,
      {
        status: "failed",
        lastError: blockedMessage,
      }
    );
    await deps.store.appendAuditLog({
      userId: input.userId,
      actorId,
      meetingId: claimed.meetingId,
      targetMeetingId: claimed.targetMeetingId,
      targetMeetingName: claimed.targetMeetingName,
      deletionRequestId: claimed.id,
      action: "deletion_blocked_legal_hold",
      status: "failure",
      details: {
        scope: claimed.scope,
        reason: blockedMessage,
      },
    });
    return { claimed: true, request: updated };
  }

  const stepStates = cloneStepStates(claimed.stepStates);
  const stepErrors: string[] = [];

  const runProviderStep = async (
    step: Exclude<DeletionStepName, "database">,
    fn: () => Promise<string>
  ) => {
    const current = stepStates[step];
    if (current.status === "completed" || current.status === "skipped") {
      return;
    }

    try {
      const details = await fn();
      stepStates[step] = {
        status: "completed",
        updatedAt: now.toISOString(),
        details,
      };
      await deps.store.appendAuditLog({
        userId: input.userId,
        actorId,
        meetingId: claimed.meetingId,
        targetMeetingId: claimed.targetMeetingId,
        targetMeetingName: claimed.targetMeetingName,
        deletionRequestId: claimed.id,
        action: "deletion_step_completed",
        status: "success",
        details: { step, details },
      });
    } catch (error) {
      const message = toErrorMessage(error);
      stepStates[step] = {
        status: "failed",
        error: message,
        updatedAt: now.toISOString(),
      };
      stepErrors.push(`${step}: ${message}`);
      await deps.store.appendAuditLog({
        userId: input.userId,
        actorId,
        meetingId: claimed.meetingId,
        targetMeetingId: claimed.targetMeetingId,
        targetMeetingName: claimed.targetMeetingName,
        deletionRequestId: claimed.id,
        action: "deletion_step_failed",
        status: "failure",
        details: { step, error: message },
      });
    }
  };

  await runProviderStep("stream_transcription", async () => {
    const res = await deps.provider.deleteTranscriptions(
      claimed.targetMeetingId
    );
    return `deleted ${res.deletedCount} transcription(s)`;
  });

  await runProviderStep("stream_recording", async () => {
    const res = await deps.provider.deleteRecordings(claimed.targetMeetingId);
    return `deleted ${res.deletedCount} recording(s)`;
  });

  await runProviderStep("stream_chat", async () => {
    const res = await deps.provider.deleteChatChannel(claimed.targetMeetingId);
    return res.deleted ? "deleted chat channel" : "chat channel already absent";
  });

  // Only delete the Stream Video call once transcription, recording, and chat
  // cleanup succeeded so retries can still enumerate session assets.
  const earlierProviderFailure =
    stepStates.stream_transcription.status === "failed" ||
    stepStates.stream_recording.status === "failed" ||
    stepStates.stream_chat.status === "failed";

  if (!earlierProviderFailure) {
    await runProviderStep("stream_call", async () => {
      const res = await deps.provider.deleteCall(claimed.targetMeetingId);
      return res.deleted ? "deleted Stream call" : "Stream call already absent";
    });
  }

  const anyProviderFailed = PROVIDER_STEPS.some(
    (step) => stepStates[step].status === "failed"
  );

  if (anyProviderFailed) {
    // For partial redactions, clear database URLs for assets that were already
    // deleted on Stream so the UI never references removed external URLs.
    if (meeting && claimed.scope !== "meeting") {
      const partialPatch: MeetingAssetRedactionPatch = {};
      if (stepStates.stream_transcription.status === "completed") {
        partialPatch.transcriptUrl = null;
        partialPatch.transcriptPurgedAt = now;
      }
      if (stepStates.stream_recording.status === "completed") {
        partialPatch.recordingUrl = null;
        partialPatch.recordingPurgedAt = now;
      }
      if (Object.keys(partialPatch).length > 0) {
        await deps.store.redactMeetingAssets(
          claimed.targetMeetingId,
          input.userId,
          partialPatch
        );
      }
    }

    const nextStatus = deriveDeletionStatus(stepStates, claimed.scope);
    const lastError = stepErrors.join("; ") || "Provider deletion failed";
    const updated = await deps.store.updateDeletionRequest(
      claimed.id,
      input.userId,
      {
        status: nextStatus,
        stepStates,
        lastError,
      }
    );

    await deps.store.appendAuditLog({
      userId: input.userId,
      actorId,
      meetingId: claimed.meetingId,
      targetMeetingId: claimed.targetMeetingId,
      targetMeetingName: claimed.targetMeetingName,
      deletionRequestId: claimed.id,
      action:
        nextStatus === "partial_failure"
          ? "deletion_partial_failure"
          : "deletion_failed",
      status: nextStatus,
      details: {
        scope: claimed.scope,
        error: lastError,
      },
    });

    return { claimed: true, request: updated };
  }

  if (stepStates.database.status !== "completed") {
    try {
      if (claimed.scope === "transcript") {
        if (meeting) {
          await deps.store.redactMeetingAssets(
            claimed.targetMeetingId,
            input.userId,
            {
              transcriptUrl: null,
              transcriptPurgedAt: now,
            }
          );
        }
      } else if (claimed.scope === "recording") {
        if (meeting) {
          await deps.store.redactMeetingAssets(
            claimed.targetMeetingId,
            input.userId,
            {
              recordingUrl: null,
              recordingPurgedAt: now,
            }
          );
        }
      } else if (claimed.scope === "assets") {
        if (meeting) {
          await deps.store.redactMeetingAssets(
            claimed.targetMeetingId,
            input.userId,
            {
              transcriptUrl: null,
              recordingUrl: null,
              summary: null,
              transcriptPurgedAt: now,
              recordingPurgedAt: now,
              redactedAt: now,
            }
          );
        }
      } else if (claimed.scope === "meeting") {
        await deps.store.deleteMeetingRow(
          claimed.targetMeetingId,
          input.userId
        );
      }

      stepStates.database = {
        status: "completed",
        updatedAt: now.toISOString(),
        details: `applied ${claimed.scope} database cleanup`,
      };
    } catch (error) {
      const message = toErrorMessage(error);
      stepStates.database = {
        status: "failed",
        error: message,
        updatedAt: now.toISOString(),
      };
      const nextStatus = deriveDeletionStatus(stepStates, claimed.scope);
      const updated = await deps.store.updateDeletionRequest(
        claimed.id,
        input.userId,
        {
          status: nextStatus,
          stepStates,
          lastError: `database: ${message}`,
        }
      );

      await deps.store.appendAuditLog({
        userId: input.userId,
        actorId,
        meetingId: claimed.meetingId,
        targetMeetingId: claimed.targetMeetingId,
        targetMeetingName: claimed.targetMeetingName,
        deletionRequestId: claimed.id,
        action:
          nextStatus === "partial_failure"
            ? "deletion_partial_failure"
            : "deletion_failed",
        status: nextStatus,
        details: {
          scope: claimed.scope,
          step: "database",
          error: message,
        },
      });

      return { claimed: true, request: updated };
    }
  }

  const completed = await deps.store.updateDeletionRequest(
    claimed.id,
    input.userId,
    {
      status: "completed",
      stepStates,
      lastError: null,
      completedAt: now,
    }
  );

  await deps.store.appendAuditLog({
    userId: input.userId,
    actorId,
    meetingId: claimed.scope === "meeting" ? null : claimed.meetingId,
    targetMeetingId: claimed.targetMeetingId,
    targetMeetingName: claimed.targetMeetingName,
    deletionRequestId: claimed.id,
    action: "deletion_completed",
    status: "success",
    details: {
      scope: claimed.scope,
      trigger: claimed.trigger,
      attemptCount: claimed.attemptCount,
    },
  });

  return { claimed: true, request: completed };
}

export async function cancelDeletionRequest(
  deps: Pick<DeletionExecutorDeps, "store" | "now">,
  input: {
    requestId: string;
    userId: string;
    actorId: string;
  }
): Promise<CancelDeletionResult> {
  const existing = await deps.store.getDeletionRequest(
    input.requestId,
    input.userId
  );

  if (!existing) {
    return { cancelled: false, reason: "not_found", request: null };
  }

  if (!canCancelDeletionStatus(existing.status)) {
    return { cancelled: false, reason: "invalid_status", request: existing };
  }

  const now = (deps.now ?? (() => new Date()))();
  const updated = await deps.store.cancelDeletionRequestRecord(
    input.requestId,
    input.userId,
    input.actorId,
    now
  );

  if (!updated) {
    const latest = await deps.store.getDeletionRequest(
      input.requestId,
      input.userId
    );
    return { cancelled: false, reason: "invalid_status", request: latest };
  }

  await deps.store.appendAuditLog({
    userId: input.userId,
    actorId: input.actorId,
    meetingId: updated.meetingId,
    targetMeetingId: updated.targetMeetingId,
    targetMeetingName: updated.targetMeetingName,
    deletionRequestId: updated.id,
    action: "deletion_cancelled",
    status: "cancelled",
    details: {
      previousStatus: existing.status,
      scope: updated.scope,
    },
  });

  return { cancelled: true, request: updated };
}

export async function runRetentionSweepForPolicy(
  deps: DeletionExecutorDeps,
  policy: RetentionPolicyConfig
): Promise<RetentionSweepSummary> {
  const now = (deps.now ?? (() => new Date()))();
  const summary: RetentionSweepSummary = {
    userId: policy.userId,
    evaluated: 0,
    purged: 0,
    partialFailures: 0,
    failed: 0,
    skippedLegalHold: 0,
    skipped: 0,
  };

  if (!policy.autoDeleteEnabled) {
    return summary;
  }

  const candidates = await deps.store.listCandidateMeetingsForUser(
    policy.userId
  );

  for (const meeting of candidates) {
    summary.evaluated += 1;
    const evaluation = evaluateMeetingRetention(meeting, policy, now);

    if (evaluation.action === "skip_legal_hold") {
      summary.skippedLegalHold += 1;
      await deps.store.appendAuditLog({
        userId: policy.userId,
        actorId: null,
        meetingId: meeting.id,
        targetMeetingId: meeting.id,
        targetMeetingName: meeting.name,
        action: "retention_sweep_skipped_legal_hold",
        status: "skipped",
        details: {
          reason: "legal_hold",
        },
      });
      continue;
    }

    if (evaluation.action !== "purge" || !evaluation.scope) {
      summary.skipped += 1;
      continue;
    }

    const idempotencyKey = buildRetentionIdempotencyKey(
      policy.userId,
      meeting.id,
      evaluation.scope
    );

    const { created, request } = await deps.store.createOrFindRetentionRequest(
      {
        userId: policy.userId,
        meetingId: meeting.id,
        meetingName: meeting.name,
        scope: evaluation.scope,
        idempotencyKey,
        stepStates: createInitialStepStates(evaluation.scope),
        reason: `Automatic retention policy (${policy.deletionMode})`,
      }
    );

    if (created) {
      await deps.store.appendAuditLog({
        userId: policy.userId,
        actorId: null,
        meetingId: meeting.id,
        targetMeetingId: meeting.id,
        targetMeetingName: meeting.name,
        deletionRequestId: request.id,
        action: "deletion_requested",
        status: "pending",
        details: {
          scope: evaluation.scope,
          trigger: "retention_policy",
          expiredAssets: evaluation.expiredAssets,
        },
      });
    }

    // Do not re-run completed, cancelled, or actively executing requests.
    if (
      request.status === "completed" ||
      request.status === "cancelled" ||
      request.status === "in_progress"
    ) {
      summary.skipped += 1;
      continue;
    }

    if (
      (request.status === "partial_failure" || request.status === "failed") &&
      request.attemptCount >= MAX_AUTO_RETRY_ATTEMPTS
    ) {
      summary.skipped += 1;
      continue;
    }

    const result = await executeDeletionRequest(deps, {
      requestId: request.id,
      userId: policy.userId,
      actorId: null,
    });

    if (!result.claimed || !result.request) {
      summary.skipped += 1;
    } else if (result.request.status === "completed") {
      summary.purged += 1;
    } else if (result.request.status === "partial_failure") {
      summary.partialFailures += 1;
    } else if (result.request.status === "failed") {
      summary.failed += 1;
    } else {
      summary.skipped += 1;
    }
  }

  return summary;
}
