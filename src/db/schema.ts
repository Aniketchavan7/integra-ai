import { nanoid } from "nanoid";
import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  boolean,
  pgEnum,
  real,
  integer,
<<<<<<< HEAD
  bigint,
=======
>>>>>>> 6f30b6c (feat: add authenticated outbound webhook subscriptions for meeting lifecycle events)
  jsonb,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified")
    .$defaultFn(() => false)
    .notNull(),
  image: text("image"),
  createdAt: timestamp("created_at")
    .$defaultFn(() => new Date())
    .notNull(),
  updatedAt: timestamp("updated_at")
    .$defaultFn(() => new Date())
    .notNull(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").$defaultFn(() => new Date()),
  updatedAt: timestamp("updated_at").$defaultFn(() => new Date()),
});

export const agents = pgTable("agents", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => nanoid()),
  name: text("name").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  instructions: text("instructions").notNull(),
  voice: text("voice").notNull().default("alloy"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const meetingStatus = pgEnum("meeting_status", [
  "upcoming",
  "active",
  "completed",
  "processing",
  "cancelled"
]);

export const meetings = pgTable("meetings", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => nanoid()),
  name: text("name").notNull(),
  agenda: text("agenda"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  agentId: text("agent_id")
    .references(() => agents.id, { onDelete: "set null" }),
  status: meetingStatus("status").notNull().default("upcoming"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  startedAt: timestamp("started_at"),
  endedAt: timestamp("ended_at"),
  transcriptUrl: text("transcript_url"),
  recordingUrl: text("recording_url"),
  summary: text("summary"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const decisionItemType = pgEnum("decision_item_type", [
  "decision",
  "question",
]);

export const decisionItemStatus = pgEnum("decision_item_status", [
  "suggested",
  "open",
  "resolved",
]);

// Structured post-meeting register (issue #212). One row per extracted
// decision or unresolved question. `userId` mirrors the meeting owner so
// every read and write can be scoped to the signed-in user without a join,
// and `dedupKey` makes reprocessing idempotent per meeting.
export const meetingDecisionItems = pgTable(
  "meeting_decision_items",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: decisionItemType("type").notNull(),
    text: text("text").notNull(),
    status: decisionItemStatus("status").notNull().default("suggested"),
    // Name exactly as suggested by extraction; kept even when it cannot be
    // linked to a workspace member yet.
    ownerName: text("owner_name"),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Short transcript quote supporting the item, plus extraction confidence.
    sourceEvidence: text("source_evidence"),
    confidence: real("confidence"),
    dedupKey: text("dedup_key").notNull(),
    resolvedAt: timestamp("resolved_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("meeting_decision_items_meeting_dedup_idx").on(
      table.meetingId,
      table.dedupKey
    ),
    index("meeting_decision_items_user_status_idx").on(
      table.userId,
      table.status
    ),
    index("meeting_decision_items_meeting_idx").on(table.meetingId),
    check(
      "meeting_decision_items_confidence_range",
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`
    ),
  ]
);

export const webhookEvents = pgTable("webhook_events", {
  eventId: text("event_id").primaryKey(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Tasks are personal resources until organization membership authorization is merged.
// An assignee is either the meeting owner or unset; no cross-user access is inferred.
export const meetingTaskStatus = pgEnum("meeting_task_status", [
  "draft", "open", "in_progress", "blocked", "completed",
]);
export const meetingTaskPriority = pgEnum("meeting_task_priority", [
  "low", "medium", "high",
]);
export const meetingSuggestionStatus = pgEnum("meeting_suggestion_status", [
  "pending", "accepted", "rejected",
]);

export const meetingTaskSuggestions = pgTable("meeting_task_suggestions", {
  id: text("id").primaryKey().$defaultFn(() => nanoid()),
  meetingId: text("meeting_id").notNull().references(() => meetings.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  sourceKey: text("source_key").notNull(),
  summaryHash: text("summary_hash").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  priority: meetingTaskPriority("priority").notNull().default("medium"),
  status: meetingSuggestionStatus("status").notNull().default("pending"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const meetingTasks = pgTable("meeting_tasks", {
  id: text("id").primaryKey().$defaultFn(() => nanoid()),
  meetingId: text("meeting_id").notNull().references(() => meetings.id, { onDelete: "cascade" }),
  ownerId: text("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  assigneeId: text("assignee_id").references(() => user.id, { onDelete: "set null" }),
  suggestionId: text("suggestion_id").references(() => meetingTaskSuggestions.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  description: text("description"),
  status: meetingTaskStatus("status").notNull().default("open"),
  priority: meetingTaskPriority("priority").notNull().default("medium"),
  dueAt: timestamp("due_at"),
  completedAt: timestamp("completed_at"),
  changedBy: text("changed_by").notNull().references(() => user.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const meetingTaskAudit = pgTable("meeting_task_audit", {
  id: text("id").primaryKey().$defaultFn(() => nanoid()),
  taskId: text("task_id").notNull().references(() => meetingTasks.id, { onDelete: "cascade" }),
  changedBy: text("changed_by").notNull().references(() => user.id),
  field: text("field").notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

<<<<<<< HEAD
export const meetingMediaAssetType = pgEnum("meeting_media_asset_type", [
  "recording",
  "transcript",
]);

export const meetingMediaAccessAction = pgEnum("meeting_media_access_action", [
  "issue_url",
  "download",
  "transcript_view",
]);

export const meetingMediaAccessOutcome = pgEnum(
  "meeting_media_access_outcome",
  ["allowed", "denied"]
);

// Per-meeting media access policy (issue #219). Scoped to `userId` while
// workspace membership is personal; `policyVersion` increments on every policy
// change or revocation so previously minted signed URLs cannot be reused.
export const meetingAccessPolicies = pgTable(
  "meeting_access_policies",
=======
// Outbound application webhook subscriptions (issue #222).
// Scoped to `userId` until organization workspace membership is merged.
export const webhookDeliveryStatus = pgEnum("webhook_delivery_status", [
  "pending",
  "delivering",
  "succeeded",
  "retrying",
  "failed",
  "cancelled",
]);

export const webhookSubscriptions = pgTable(
  "webhook_subscriptions",
>>>>>>> 6f30b6c (feat: add authenticated outbound webhook subscriptions for meeting lifecycle events)
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
<<<<<<< HEAD
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    allowRecording: boolean("allow_recording").notNull().default(true),
    allowTranscript: boolean("allow_transcript").notNull().default(true),
    ttlSeconds: integer("ttl_seconds").notNull().default(300),
    policyVersion: integer("policy_version").notNull().default(1),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("meeting_access_policies_meeting_idx").on(table.meetingId),
    index("meeting_access_policies_user_idx").on(table.userId),
    check(
      "meeting_access_policies_ttl_range",
      sql`${table.ttlSeconds} >= 60 AND ${table.ttlSeconds} <= 3600`
    ),
    check(
      "meeting_access_policies_version_positive",
      sql`${table.policyVersion} >= 1`
=======
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    url: text("url").notNull(),
    events: text("events").array().notNull(),
    includeTranscript: boolean("include_transcript").notNull().default(false),
    active: boolean("active").notNull().default(true),
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("webhook_subscriptions_user_active_idx").on(
      table.userId,
      table.deletedAt,
      table.active
    ),
  ]
);

export const webhookSubscriptionSecrets = pgTable(
  "webhook_subscription_secrets",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => webhookSubscriptions.id, { onDelete: "cascade" }),
    secretPrefix: text("secret_prefix").notNull(),
    secretEncrypted: text("secret_encrypted").notNull(),
    version: integer("version").notNull().default(1),
    isActive: boolean("is_active").notNull().default(true),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("webhook_subscription_secrets_sub_active_idx").on(
      table.subscriptionId,
      table.isActive
>>>>>>> 6f30b6c (feat: add authenticated outbound webhook subscriptions for meeting lifecycle events)
    ),
  ]
);

// Audit trail for recording/transcript access attempts (issue #219).
// `meetingId` uses SET NULL so audit entries survive meeting deletion, while
// `targetMeetingId` retains the requested meeting identifier. Signed URLs and
// raw tokens are never stored here.
export const meetingMediaAccessLogs = pgTable(
  "meeting_media_access_logs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    meetingId: text("meeting_id").references(() => meetings.id, {
      onDelete: "set null",
    }),
    targetMeetingId: text("target_meeting_id").notNull(),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    assetType: meetingMediaAssetType("asset_type").notNull(),
    action: meetingMediaAccessAction("action").notNull(),
    outcome: meetingMediaAccessOutcome("outcome").notNull(),
    denialReason: text("denial_reason"),
    policyVersion: integer("policy_version"),
    tokenId: text("token_id"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("meeting_media_access_logs_target_meeting_created_idx").on(
      table.targetMeetingId,
      table.createdAt
    ),
    index("meeting_media_access_logs_actor_created_idx").on(
      table.actorUserId,
      table.createdAt
    ),
  ]
);

export const riskCategory = pgEnum("risk_category", [
  "blocker",
  "delivery_risk",
  "owner_gap",
  "repeated_concern",
]);

export const riskSeverity = pgEnum("risk_severity", [
  "low",
  "medium",
  "high",
  "critical",
]);

export const riskStatus = pgEnum("risk_status", [
  "open",
  "resolved",
  "dismissed",
]);

export type RiskCategoryValue = (typeof riskCategory.enumValues)[number];
export type RiskSeverityValue = (typeof riskSeverity.enumValues)[number];
export type RiskStatusValue = (typeof riskStatus.enumValues)[number];

// Structured post-meeting risk & blocker register (issue #221).
// Scoped to `userId` (meeting owner) until organization workspaces merge.
export const meetingRisks = pgTable(
  "meeting_risks",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    category: riskCategory("category").notNull(),
    severity: riskSeverity("severity").notNull().default("medium"),
    status: riskStatus("status").notNull().default("open"),
    title: text("title").notNull(),
    description: text("description"),
    ownerName: text("owner_name"),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    sourceEvidence: text("source_evidence").notNull(),
    sourceTimestampMs: bigint("source_timestamp_ms", { mode: "number" }),
    confidence: real("confidence").notNull(),
    dedupKey: text("dedup_key").notNull(),
    resolvedAt: timestamp("resolved_at"),
    dismissedAt: timestamp("dismissed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("meeting_risks_meeting_dedup_idx").on(
      table.meetingId,
      table.dedupKey
    ),
    index("meeting_risks_user_status_idx").on(table.userId, table.status),
    index("meeting_risks_meeting_idx").on(table.meetingId),
    check(
      "meeting_risks_confidence_range",
      sql`${table.confidence} >= 0 AND ${table.confidence} <= 1`
    ),
    check(
      "meeting_risks_timestamp_non_negative",
      sql`${table.sourceTimestampMs} IS NULL OR ${table.sourceTimestampMs} >= 0`
    ),
  ]
);

export const riskAlertPreferences = pgTable(
  "risk_alert_preferences",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    inAppEnabled: boolean("in_app_enabled").notNull().default(true),
    minSeverity: riskSeverity("min_severity").notNull().default("high"),
    minConfidence: real("min_confidence").notNull().default(0.6),
    categories: jsonb("categories")
      .$type<RiskCategoryValue[]>()
      .notNull()
      .default(["blocker", "delivery_risk", "owner_gap", "repeated_concern"]),
    digestOnly: boolean("digest_only").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    check(
      "risk_alert_preferences_confidence_range",
      sql`${table.minConfidence} >= 0 AND ${table.minConfidence} <= 1`
    ),
  ]
);

export const meetingRiskAlerts = pgTable(
  "meeting_risk_alerts",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    meetingId: text("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    highestSeverity: riskSeverity("highest_severity").notNull(),
    riskCount: integer("risk_count").notNull(),
    summary: text("summary").notNull(),
    riskIds: jsonb("risk_ids").$type<string[]>().notNull().default([]),
    acknowledgedAt: timestamp("acknowledged_at"),
    dedupKey: text("dedup_key").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("meeting_risk_alerts_meeting_dedup_idx").on(
      table.meetingId,
      table.dedupKey
    ),
    index("meeting_risk_alerts_user_ack_idx").on(
      table.userId,
      table.acknowledgedAt
    ),
  ]
);

export const outboundWebhookEvents = pgTable(
  "outbound_webhook_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("outbound_webhook_events_user_idempotency_idx").on(
      table.userId,
      table.idempotencyKey
    ),
    index("outbound_webhook_events_user_created_idx").on(
      table.userId,
      table.createdAt
    ),
  ]
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => nanoid()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => webhookSubscriptions.id, { onDelete: "cascade" }),
    secretId: text("secret_id").references(() => webhookSubscriptionSecrets.id, {
      onDelete: "set null",
    }),
    eventId: text("event_id")
      .notNull()
      .references(() => outboundWebhookEvents.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    status: webhookDeliveryStatus("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    nextRetryAt: timestamp("next_retry_at"),
    lockedAt: timestamp("locked_at"),
    lastAttemptAt: timestamp("last_attempt_at"),
    deliveredAt: timestamp("delivered_at"),
    responseStatus: integer("response_status"),
    responseBodyPreview: text("response_body_preview"),
    errorMessage: text("error_message"),
    requestDurationMs: integer("request_duration_ms"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("webhook_deliveries_sub_event_idx").on(
      table.subscriptionId,
      table.eventId
    ),
    uniqueIndex("webhook_deliveries_idempotency_idx").on(table.idempotencyKey),
    index("webhook_deliveries_user_created_idx").on(
      table.userId,
      table.createdAt
    ),
    index("webhook_deliveries_status_retry_idx").on(
      table.status,
      table.nextRetryAt
    ),
    index("webhook_deliveries_status_locked_idx").on(
      table.status,
      table.lockedAt
    ),
  ]
);
