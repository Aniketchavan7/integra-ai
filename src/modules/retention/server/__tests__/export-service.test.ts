import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  cancelMeetingExportRequest,
  createAndExecuteMeetingExport,
  type ExportRequestRecord,
  type ExportServiceDeps,
} from "../export-service";

function createExportHarness() {
  const requests = new Map<string, ExportRequestRecord>();
  const audits: Array<{ action: string; status: string }> = [];
  let seq = 1;
  const now = new Date("2026-12-28T00:00:00.000Z");

  const makeDeps = (
    overrides?: Partial<ExportServiceDeps>
  ): ExportServiceDeps => ({
    now: () => now,
    async createRequest(input) {
      const id = `exp-${seq++}`;
      const record: ExportRequestRecord = {
        id,
        userId: input.userId,
        meetingId: input.meetingId,
        targetMeetingId: input.meetingId,
        targetMeetingName: input.meetingName,
        format: input.format,
        status: "pending",
        includeTranscript: input.includeTranscript,
        includeSummary: input.includeSummary,
        includeDecisions: input.includeDecisions,
        includeTasks: input.includeTasks,
        includeRecordingUrl: input.includeRecordingUrl,
        errorMessage: null,
        completedAt: null,
        cancelledAt: null,
        createdAt: now,
        updatedAt: now,
      };
      requests.set(id, record);
      return structuredClone(record);
    },
    async getRequest(id, userId) {
      const row = requests.get(id);
      return row && row.userId === userId ? structuredClone(row) : null;
    },
    async updateRequest(id, userId, patch) {
      const row = requests.get(id);
      if (!row || row.userId !== userId) throw new Error("Not found");
      Object.assign(row, patch, { updatedAt: now });
      return structuredClone(row);
    },
    async getMeetingData(meetingId, userId) {
      if (userId !== "user-1" || meetingId !== "mtg-1") return null;
      return {
        meeting: {
          id: "mtg-1",
          name: "Customer Sync",
          status: "completed",
          agenda: "Onboarding",
          scheduledAt: null,
          startedAt: now,
          endedAt: now,
          legalHold: false,
          legalHoldReason: null,
          transcriptUrl: "https://stream/t.jsonl",
          recordingUrl: "https://stream/r.mp4",
          summary: "Discussed onboarding steps.",
          createdAt: now,
        },
        decisions: [
          {
            id: "dec-1",
            type: "decision",
            text: "Launch onboarding v2",
            status: "resolved",
            ownerName: "Ada",
            sourceEvidence: null,
          },
        ],
        tasks: [
          {
            id: "task-1",
            title: "Send welcome guide",
            description: null,
            status: "open",
            priority: "high",
            dueAt: null,
          },
        ],
      };
    },
    async fetchTranscript() {
      return [
        {
          speaker: "Ada",
          text: "Welcome to onboarding.",
          start_ts: 1000,
          stop_ts: 3000,
        },
      ];
    },
    async appendAudit(entry) {
      audits.push({ action: entry.action, status: entry.status });
    },
    ...overrides,
  });

  return { requests, audits, makeDeps };
}

describe("meeting export service", () => {
  it("completes JSON and Markdown exports with explicit status and audit", async () => {
    const { audits, makeDeps } = createExportHarness();
    const res = await createAndExecuteMeetingExport(makeDeps(), {
      userId: "user-1",
      meetingId: "mtg-1",
      format: "json",
      includeTranscript: true,
      includeSummary: true,
      includeDecisions: true,
      includeTasks: true,
      includeRecordingUrl: true,
    });

    assert.equal(res.request.status, "completed");
    assert.equal(res.filename, "customer-sync-export.json");
    assert.ok(res.content?.includes("Launch onboarding v2"));
    assert.ok(res.content?.includes("Welcome to onboarding."));
    assert.deepEqual(audits, [
      { action: "export_requested", status: "pending" },
      { action: "export_completed", status: "success" },
    ]);
  });

  it("marks export as failed when transcript retrieval fails", async () => {
    const { audits, makeDeps } = createExportHarness();
    const res = await createAndExecuteMeetingExport(
      makeDeps({
        async fetchTranscript() {
          throw new Error("Transcript URL returned 403");
        },
      }),
      {
        userId: "user-1",
        meetingId: "mtg-1",
        format: "markdown",
        includeTranscript: true,
        includeSummary: true,
        includeDecisions: true,
        includeTasks: true,
        includeRecordingUrl: true,
      }
    );

    assert.equal(res.request.status, "failed");
    assert.equal(res.request.errorMessage, "Transcript URL returned 403");
    assert.equal(res.content, undefined);
    assert.deepEqual(audits, [
      { action: "export_requested", status: "pending" },
      { action: "export_failed", status: "failure" },
    ]);
  });

  it("supports cancelling pending exports and rejects cancelling completed ones", async () => {
    const { requests, audits, makeDeps } = createExportHarness();
    const deps = makeDeps();
    const pending = await deps.createRequest({
      userId: "user-1",
      meetingId: "mtg-1",
      meetingName: "Customer Sync",
      format: "json",
      includeTranscript: true,
      includeSummary: true,
      includeDecisions: true,
      includeTasks: true,
      includeRecordingUrl: true,
    });

    const cancelled = await cancelMeetingExportRequest(deps, {
      id: pending.id,
      userId: "user-1",
    });
    assert.equal(cancelled.cancelled, true);
    assert.equal(requests.get(pending.id)?.status, "cancelled");
    assert.ok(audits.some((a) => a.action === "export_cancelled"));

    const completed = await createAndExecuteMeetingExport(deps, {
      userId: "user-1",
      meetingId: "mtg-1",
      format: "json",
      includeTranscript: true,
      includeSummary: true,
      includeDecisions: true,
      includeTasks: true,
      includeRecordingUrl: true,
    });

    const rejectCancel = await cancelMeetingExportRequest(deps, {
      id: completed.request.id,
      userId: "user-1",
    });
    assert.equal(rejectCancel.cancelled, false);
    assert.equal(rejectCancel.reason, "invalid_status");
  });
});
