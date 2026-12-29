import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildComplianceReport,
  createComplianceReportExport,
  formatComplianceExportError,
  redactComplianceData,
  redactComplianceText,
} from "../compliance-report";
import { exportComplianceReportSchema } from "../../schemas";
import { getDefaultRetentionPolicy } from "../policy-logic";

const NOW = new Date("2026-12-29T18:00:00.000Z");

describe("compliance report export (#334)", () => {
  it("scopes all report data strictly to userId and leaks zero cross-user data", () => {
    const policy = {
      ...getDefaultRetentionPolicy("user-1"),
      transcriptRetentionDays: 30,
      recordingRetentionDays: 90,
      autoDeleteEnabled: true,
      requireExportBeforeDelete: true,
      updatedAt: NOW,
    };

    const report = buildComplianceReport({
      userId: "user-1",
      policy,
      now: NOW,
      meetings: [
        {
          id: "mtg-u1-held",
          userId: "user-1",
          name: "User 1 Legal Hold Call",
          status: "completed",
          legalHold: true,
          legalHoldReason: "Pending contract review",
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
        },
        {
          id: "mtg-u2-held",
          userId: "user-2",
          name: "CONFIDENTIAL OTHER USER CALL",
          status: "completed",
          legalHold: true,
          legalHoldReason: "Other user litigation",
          createdAt: new Date("2026-12-02T10:00:00.000Z"),
        },
      ],
      deletionRequests: [
        {
          id: "del-u1",
          userId: "user-1",
          scope: "assets",
          trigger: "manual",
          status: "pending",
          createdAt: NOW,
        },
        {
          id: "del-u2",
          userId: "user-2",
          scope: "meeting",
          trigger: "manual",
          status: "completed",
          createdAt: NOW,
        },
      ],
      exportRequests: [
        {
          id: "exp-u1",
          userId: "user-1",
          format: "json",
          status: "completed",
          createdAt: NOW,
        },
        {
          id: "exp-u2",
          userId: "user-2",
          format: "markdown",
          status: "failed",
          createdAt: NOW,
        },
      ],
      auditLogs: [
        {
          id: "aud-u1",
          userId: "user-1",
          targetMeetingId: "mtg-u1-held",
          targetMeetingName: "User 1 Legal Hold Call",
          action: "legal_hold_enabled",
          status: "success",
          details: {
            legalHold: true,
            legalHoldReason: "Pending contract review",
          },
          createdAt: NOW,
        },
        {
          id: "aud-u2",
          userId: "user-2",
          targetMeetingId: "mtg-u2-held",
          targetMeetingName: "CONFIDENTIAL OTHER USER CALL",
          action: "legal_hold_enabled",
          status: "success",
          details: {
            legalHold: true,
            legalHoldReason: "Other user litigation",
          },
          createdAt: NOW,
        },
      ],
    });

    const serialized = JSON.stringify(report);
    assert.equal(report.scopeUserId, "user-1");
    assert.equal(report.counts.heldMeetings, 1);
    assert.equal(report.counts.deletions.total, 1);
    assert.equal(report.counts.exports.total, 1);
    assert.equal(report.counts.auditEventsTotal, 1);
    assert.ok(!serialized.includes("user-2"));
    assert.ok(!serialized.includes("CONFIDENTIAL OTHER USER CALL"));
    assert.ok(!serialized.includes("Other user litigation"));
  });

  it("handles an empty user report with zero holds, deletions, exports, and audits", () => {
    const exported = createComplianceReportExport(
      {
        userId: "user-empty",
        policy: getDefaultRetentionPolicy("user-empty"),
        meetings: [],
        deletionRequests: [],
        exportRequests: [],
        auditLogs: [],
        now: NOW,
      },
      "json"
    );

    assert.equal(exported.report.counts.heldMeetings, 0);
    assert.equal(exported.report.counts.deletions.total, 0);
    assert.equal(exported.report.counts.exports.total, 0);
    assert.equal(exported.report.counts.auditEventsTotal, 0);
    assert.deepEqual(exported.report.heldMeetings, []);
    assert.deepEqual(exported.report.holdReasonSnapshots, []);
    assert.deepEqual(exported.report.recentAuditEvents, []);
    assert.match(exported.report.verification.reportHash, /^sha256:[a-f0-9]{64}$/);
    assert.equal(exported.filename, "compliance-report-2026-12-29.json");
  });

  it("includes held meetings, snapshotted hold reasons, and accurate deletion/export counts", () => {
    const report = buildComplianceReport({
      userId: "user-1",
      policy: getDefaultRetentionPolicy("user-1"),
      now: NOW,
      meetings: [
        {
          id: "mtg-held-1",
          userId: "user-1",
          name: "Board Compliance Sync",
          status: "completed",
          legalHold: true,
          legalHoldReason: "SEC inquiry 2026-Q4",
          createdAt: new Date("2026-11-15T00:00:00.000Z"),
        },
        {
          id: "mtg-released",
          userId: "user-1",
          name: "Released Historical Call",
          status: "completed",
          legalHold: false,
          legalHoldReason: null,
          createdAt: new Date("2026-11-01T00:00:00.000Z"),
        },
      ],
      deletionRequests: [
        { id: "d1", userId: "user-1", scope: "assets", trigger: "manual", status: "pending", createdAt: NOW },
        { id: "d2", userId: "user-1", scope: "assets", trigger: "manual", status: "in_progress", createdAt: NOW },
        { id: "d3", userId: "user-1", scope: "meeting", trigger: "retention_policy", status: "completed", createdAt: NOW },
        { id: "d4", userId: "user-1", scope: "meeting", trigger: "manual", status: "completed", createdAt: NOW },
        { id: "d5", userId: "user-1", scope: "recording", trigger: "manual", status: "partial_failure", createdAt: NOW },
        { id: "d6", userId: "user-1", scope: "transcript", trigger: "manual", status: "failed", createdAt: NOW },
        { id: "d7", userId: "user-1", scope: "assets", trigger: "manual", status: "cancelled", createdAt: NOW },
      ],
      exportRequests: [
        { id: "e1", userId: "user-1", format: "json", status: "pending", createdAt: NOW },
        { id: "e2", userId: "user-1", format: "json", status: "processing", createdAt: NOW },
        { id: "e3", userId: "user-1", format: "markdown", status: "completed", createdAt: NOW },
        { id: "e4", userId: "user-1", format: "json", status: "completed", createdAt: NOW },
        { id: "e5", userId: "user-1", format: "json", status: "failed", createdAt: NOW },
        { id: "e6", userId: "user-1", format: "json", status: "cancelled", createdAt: NOW },
      ],
      auditLogs: [
        {
          id: "aud-release",
          userId: "user-1",
          targetMeetingId: "mtg-released",
          targetMeetingName: "Released Historical Call",
          action: "legal_hold_released",
          status: "success",
          details: {
            legalHold: false,
            legalHoldReason: "Original tax audit snapshot",
            releaseReason: "Tax audit closed",
          },
          createdAt: new Date("2026-12-20T00:00:00.000Z"),
        },
        {
          id: "aud-enable",
          userId: "user-1",
          targetMeetingId: "mtg-held-1",
          targetMeetingName: "Board Compliance Sync",
          action: "legal_hold_enabled",
          status: "success",
          details: {
            legalHold: true,
            legalHoldReason: "SEC inquiry 2026-Q4",
          },
          createdAt: new Date("2026-12-19T00:00:00.000Z"),
        },
      ],
    });

    assert.equal(report.heldMeetings.length, 1);
    assert.equal(report.heldMeetings[0].meetingId, "mtg-held-1");
    assert.equal(report.heldMeetings[0].legalHoldReason, "SEC inquiry 2026-Q4");
    assert.deepEqual(report.heldMeetings[0].snapshottedReasons, [
      "SEC inquiry 2026-Q4",
    ]);

    assert.equal(report.holdReasonSnapshots.length, 2);
    assert.equal(
      report.holdReasonSnapshots[0].snapshottedReason,
      "Original tax audit snapshot"
    );
    assert.equal(report.holdReasonSnapshots[0].releaseReason, "Tax audit closed");

    assert.deepEqual(report.counts.deletions, {
      total: 7,
      pending: 1,
      inProgress: 1,
      completed: 2,
      partialFailure: 1,
      failed: 1,
      cancelled: 1,
    });
    assert.deepEqual(report.counts.exports, {
      total: 6,
      pending: 1,
      processing: 1,
      completed: 2,
      failed: 1,
      cancelled: 1,
    });
  });

  it("includes verification hashes (preserving recorded hashes and computing deterministic hashes) without mutating source audit rows", () => {
    const sourceAudit = {
      id: "aud-1",
      userId: "user-1",
      targetMeetingId: "mtg-1",
      targetMeetingName: "Audit Check",
      action: "deletion_completed",
      status: "success",
      details: {
        verificationHash: "sha256:abcdef0123456789abcdef0123456789",
        nested: { token: "raw-secret-token" },
      },
      createdAt: NOW,
    };
    const sourceAudit2 = {
      id: "aud-2",
      userId: "user-1",
      targetMeetingId: "mtg-1",
      targetMeetingName: "Audit Check",
      action: "export_completed",
      status: "success",
      details: { format: "json" },
      createdAt: new Date("2026-12-28T00:00:00.000Z"),
    };

    const snapshotBefore = JSON.stringify([sourceAudit, sourceAudit2]);
    const report = buildComplianceReport({
      userId: "user-1",
      policy: getDefaultRetentionPolicy("user-1"),
      meetings: [],
      deletionRequests: [],
      exportRequests: [],
      auditLogs: [sourceAudit, sourceAudit2],
      now: NOW,
    });
    const snapshotAfter = JSON.stringify([sourceAudit, sourceAudit2]);

    assert.equal(snapshotAfter, snapshotBefore);
    assert.equal(report.recentAuditEvents.length, 2);
    assert.equal(report.recentAuditEvents[0].hashSource, "recorded");
    assert.equal(
      report.recentAuditEvents[0].verificationHash,
      "sha256:abcdef0123456789abcdef0123456789"
    );
    assert.equal(report.recentAuditEvents[1].hashSource, "computed");
    assert.match(
      report.recentAuditEvents[1].verificationHash,
      /^sha256:[a-f0-9]{64}$/
    );
    assert.equal(report.verification.auditEventHashes.length, 2);
  });

  it("redacts sensitive URLs, query tokens, bearer secrets, and deeply nested fields in both JSON and Markdown", () => {
    const rawAuditDetails = {
      transcriptUrl: "https://stream.example.com/t/123.jsonl?token=secret-jwt-123",
      errorMessage:
        "Fetch failed for https://cdn.stream.io/video.mp4?sig=topsecret&token=abc with Authorization: Bearer super-secret-bearer-xyz",
      nested: {
        recordingSignedUrl: "https://signed.example.com/rec.mp4?token=leak1",
        authToken: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signaturepart",
        deep: [
          {
            webhookSecret: "whsec_verysecretvalue12345",
            note: "Retried callback wss://socket.example.com/live?api_key=key999",
          },
          "sk_live_verysecretstripekey99",
        ],
      },
      safeCount: 3,
    };

    const markdownExport = createComplianceReportExport(
      {
        userId: "user-1",
        policy: getDefaultRetentionPolicy("user-1"),
        now: NOW,
        meetings: [
          {
            id: "mtg-secret",
            userId: "user-1",
            name: "Call https://internal.example.com/room?token=badtok",
            status: "completed",
            legalHold: true,
            legalHoldReason:
              "Preserve evidence from https://vault.example.com/doc?secret=shhh Bearer mysecrettok123",
            createdAt: NOW,
          },
        ],
        deletionRequests: [],
        exportRequests: [],
        auditLogs: [
          {
            id: "aud-leak",
            userId: "user-1",
            targetMeetingId: "mtg-secret",
            targetMeetingName: "Call https://internal.example.com/room?token=badtok",
            action: "legal_hold_enabled",
            status: "success",
            details: {
              legalHold: true,
              legalHoldReason:
                "Preserve https://vault.example.com/doc?token=snapsecret",
              ...rawAuditDetails,
            },
            createdAt: NOW,
          },
        ],
      },
      "markdown"
    );

    const jsonOutput = JSON.stringify(markdownExport.report);
    const mdOutput = markdownExport.content;

    for (const output of [jsonOutput, mdOutput]) {
      assert.ok(!output.includes("https://"));
      assert.ok(!output.includes("wss://"));
      assert.ok(!output.includes("secret-jwt-123"));
      assert.ok(!output.includes("topsecret"));
      assert.ok(!output.includes("super-secret-bearer-xyz"));
      assert.ok(!output.includes("leak1"));
      assert.ok(!output.includes("eyJhbGciOi"));
      assert.ok(!output.includes("whsec_verysecretvalue12345"));
      assert.ok(!output.includes("sk_live_verysecretstripekey99"));
      assert.ok(!output.includes("badtok"));
      assert.ok(!output.includes("snapsecret"));
      assert.ok(!output.includes("mysecrettok123"));
    }

    assert.equal(markdownExport.filename, "compliance-report-2026-12-29.md");
    assert.equal(markdownExport.mimeType, "text/markdown;charset=utf-8");
    assert.ok(mdOutput.includes("# Legal-Hold & Retention Compliance Report"));
    assert.ok(mdOutput.includes("## Verification") === false);
    assert.ok(mdOutput.includes("Report Verification Hash (SHA256)"));

    const redactedObj = redactComplianceData(rawAuditDetails) as Record<
      string,
      unknown
    >;
    assert.equal(redactedObj.transcriptUrl, "[REDACTED]");
    assert.equal(redactedObj.safeCount, 3);
    assert.equal(
      redactComplianceText("Bearer tok123 and sk-abcdefghijklm"),
      "Bearer [REDACTED_TOKEN] and [REDACTED_TOKEN]"
    );
  });

  it("rejects invalid compliance export formats and out-of-range audit limits", () => {
    assert.throws(() =>
      exportComplianceReportSchema.parse({ format: "pdf" })
    );
    assert.throws(() =>
      exportComplianceReportSchema.parse({ format: "json", auditLimit: 0 })
    );
    assert.throws(() =>
      exportComplianceReportSchema.parse({ format: "json", auditLimit: 251 })
    );
    assert.deepEqual(exportComplianceReportSchema.parse({}), {
      format: "json",
      auditLimit: 100,
    });
  });

  it("returns redacted, actionable error messages on export failure", () => {
    const errWithSecret = new Error(
      "Database query failed against https://db.internal/cluster?token=supersecret Bearer topsecret123"
    );
    const formatted = formatComplianceExportError(errWithSecret);
    assert.ok(!formatted.includes("https://"));
    assert.ok(!formatted.includes("supersecret"));
    assert.ok(!formatted.includes("topsecret123"));
    assert.ok(formatted.includes("Database query failed"));
    assert.equal(
      formatComplianceExportError("non-error"),
      "Failed to export compliance report."
    );
  });
});
