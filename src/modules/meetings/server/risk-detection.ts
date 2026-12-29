import { createHash } from "node:crypto";

import { z } from "zod";

/**
 * Pure helpers for meeting risk & blocker detection and post-meeting alerts (issue #221).
 *
 * Free of database and network calls so extraction validation, transcript
 * evidence mapping, conservative severity rules, deduplication, owner resolution,
 * access control, alert evaluation, and provider-failure isolation can be unit
 * tested directly.
 */

export const RISK_CATEGORIES = [
  "blocker",
  "delivery_risk",
  "owner_gap",
  "repeated_concern",
] as const;

export const RISK_SEVERITIES = [
  "low",
  "medium",
  "high",
  "critical",
] as const;

export const RISK_STATUSES = ["open", "resolved", "dismissed"] as const;

export type RiskCategory = (typeof RISK_CATEGORIES)[number];
export type RiskSeverity = (typeof RISK_SEVERITIES)[number];
export type RiskStatus = (typeof RISK_STATUSES)[number];

export const SEVERITY_RANK: Record<RiskSeverity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export const CONSERVATIVE_CONFIDENCE_FLOOR = 0.35;
const CRITICAL_CONFIDENCE_THRESHOLD = 0.75;
const MAX_RISKS_PER_MEETING = 30;
const MIN_EVIDENCE_OVERLAP = 0.6;

export interface TranscriptSegment {
  speaker_id?: string;
  text: string;
  start_ts: number;
  stop_ts?: number;
}

export const extractedRiskSchema = z.object({
  category: z.enum(RISK_CATEGORIES),
  severity: z.enum(RISK_SEVERITIES),
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().min(1).max(1_000).nullish(),
  ownerName: z.string().trim().min(1).max(120).nullish(),
  sourceEvidence: z.string().trim().min(1).max(1_000),
  sourceTimestampMs: z.number().finite().nonnegative().nullish(),
  confidence: z.number().finite().min(0).max(1),
});

export type ExtractedRisk = z.infer<typeof extractedRiskSchema>;

export const riskExtractionSchema = z.object({
  risks: z.array(extractedRiskSchema).max(MAX_RISKS_PER_MEETING),
});

export interface RiskAlertPreferences {
  enabled: boolean;
  inAppEnabled: boolean;
  minSeverity: RiskSeverity;
  minConfidence: number;
  categories: RiskCategory[];
  digestOnly: boolean;
}

export const DEFAULT_RISK_ALERT_PREFERENCES: RiskAlertPreferences = {
  enabled: true,
  inAppEnabled: true,
  minSeverity: "high",
  minConfidence: 0.6,
  categories: [...RISK_CATEGORIES],
  digestOnly: false,
};

export const riskAlertPreferencesSchema = z.object({
  enabled: z.boolean(),
  inAppEnabled: z.boolean(),
  minSeverity: z.enum(RISK_SEVERITIES),
  minConfidence: z.number().finite().min(0).max(1),
  categories: z.array(z.enum(RISK_CATEGORIES)).min(1),
  digestOnly: z.boolean(),
});

/**
 * Parse and validate raw provider output. Accepts a JSON string (optionally
 * wrapped in a markdown code fence) or an already-parsed object.
 */
export function parseRiskExtraction(raw: unknown): ExtractedRisk[] {
  let value: unknown = raw;

  if (typeof raw === "string") {
    const unfenced = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "");
    value = JSON.parse(unfenced);
  }

  return riskExtractionSchema.parse(value).risks;
}

/** Collapse case, punctuation, and whitespace for stable text comparison. */
export function normalizeRiskText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildRiskDedupKey(
  category: RiskCategory,
  title: string
): string {
  return createHash("sha256")
    .update(`${category}:${normalizeRiskText(title)}`)
    .digest("hex");
}

const DISALLOWED_JUDGMENT_PATTERN =
  /\b(lazy|incompetent|useless|toxic|hostile|dishonest|unprofessional|bad attitude|underperforming|slacking|careless|clueless)\b/i;

/**
 * Reject personal sentiment or performance-judgment language that should never
 * be synthesized as an operational risk without explicit evidence.
 */
export function containsDisallowedJudgment(
  title: string,
  description?: string | null
): boolean {
  return (
    DISALLOWED_JUDGMENT_PATTERN.test(title) ||
    (typeof description === "string" &&
      DISALLOWED_JUDGMENT_PATTERN.test(description))
  );
}

/**
 * Define severity conservatively:
 * - Owner gaps do not escalate to critical on their own.
 * - Critical severity requires high confidence (>= 0.75); otherwise cap at high.
 */
export function applyConservativeSeverity(
  severity: RiskSeverity,
  confidence: number,
  category: RiskCategory
): RiskSeverity {
  if (severity === "critical") {
    if (category === "owner_gap" || confidence < CRITICAL_CONFIDENCE_THRESHOLD) {
      return "high";
    }
  }
  return severity;
}

function tokenize(normalizedText: string): string[] {
  return normalizedText.split(" ").filter((token) => token.length >= 2);
}

function computeTokenOverlap(needleTokens: string[], haystackTokens: string[]): number {
  if (needleTokens.length === 0 || haystackTokens.length === 0) return 0;
  const haystackSet = new Set(haystackTokens);
  let matched = 0;
  for (const token of needleTokens) {
    if (haystackSet.has(token)) matched += 1;
  }
  return matched / needleTokens.length;
}

export interface EvidenceMatch {
  sourceEvidence: string;
  sourceTimestampMs: number;
}

/**
 * Verify that `sourceEvidence` is grounded in the actual transcript and map it
 * to the matching segment's `start_ts` timestamp. Returns `null` when no
 * transcript segment supports the quote so hallucinated findings are discarded.
 */
export function mapRiskEvidenceToTranscript(
  item: Pick<ExtractedRisk, "sourceEvidence" | "sourceTimestampMs">,
  transcript: TranscriptSegment[]
): EvidenceMatch | null {
  if (transcript.length === 0) return null;

  const normalizedQuote = normalizeRiskText(item.sourceEvidence);
  if (!normalizedQuote) return null;

  const quoteTokens = tokenize(normalizedQuote);
  if (quoteTokens.length === 0) return null;

  const normalizedSegments = transcript.map((segment) => ({
    segment,
    normalized: normalizeRiskText(segment.text),
    tokens: tokenize(normalizeRiskText(segment.text)),
  }));

  // 1. Prefer exact substring matches in a single segment; break ties using the
  //    closest timestamp when the model provided one.
  const exactMatches = normalizedSegments.filter(({ normalized }) =>
    normalized.includes(normalizedQuote)
  );

  if (exactMatches.length > 0) {
    const best = pickClosestSegment(exactMatches, item.sourceTimestampMs);
    const ts = sanitizeTimestampMs(best.segment.start_ts);
    if (ts === null) return null;
    return {
      sourceEvidence: item.sourceEvidence.trim(),
      sourceTimestampMs: ts,
    };
  }

  // 2. Fallback: check single segments and adjacent 2-segment windows for high
  //    token overlap (handles quotes spanning two turns or minor punctuation edits).
  let bestScore = 0;
  let bestSegment: TranscriptSegment | null = null;

  for (let i = 0; i < normalizedSegments.length; i += 1) {
    const singleScore = computeTokenOverlap(
      quoteTokens,
      normalizedSegments[i].tokens
    );
    if (singleScore > bestScore) {
      bestScore = singleScore;
      bestSegment = normalizedSegments[i].segment;
    }

    if (i + 1 < normalizedSegments.length) {
      const windowTokens = [
        ...normalizedSegments[i].tokens,
        ...normalizedSegments[i + 1].tokens,
      ];
      const windowScore = computeTokenOverlap(quoteTokens, windowTokens);
      if (windowScore > bestScore) {
        bestScore = windowScore;
        bestSegment = normalizedSegments[i].segment;
      }
    }
  }

  if (bestScore < MIN_EVIDENCE_OVERLAP || !bestSegment) {
    return null;
  }

  const ts = sanitizeTimestampMs(bestSegment.start_ts);
  if (ts === null) return null;

  return {
    sourceEvidence: item.sourceEvidence.trim(),
    sourceTimestampMs: ts,
  };
}

function pickClosestSegment<T extends { segment: TranscriptSegment }>(
  matches: T[],
  hintTimestampMs: number | null | undefined
): T {
  if (
    typeof hintTimestampMs !== "number" ||
    !Number.isFinite(hintTimestampMs) ||
    matches.length === 1
  ) {
    return matches[0];
  }

  return matches.reduce((best, current) => {
    const bestDiff = Math.abs(best.segment.start_ts - hintTimestampMs);
    const currentDiff = Math.abs(current.segment.start_ts - hintTimestampMs);
    return currentDiff < bestDiff ? current : best;
  });
}

function sanitizeTimestampMs(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value);
}

export interface PreparedRisk extends ExtractedRisk {
  sourceTimestampMs: number;
  dedupKey: string;
}

/**
 * Filter extracted risks down to evidence-backed, non-judgmental items with
 * conservative severity, and deduplicate within the batch keeping the highest
 * confidence copy for each dedup key.
 */
export function prepareAndDedupeRisks(
  items: ExtractedRisk[],
  transcript: TranscriptSegment[]
): PreparedRisk[] {
  const byKey = new Map<string, PreparedRisk>();

  for (const item of items) {
    if (item.confidence < CONSERVATIVE_CONFIDENCE_FLOOR) continue;
    if (containsDisallowedJudgment(item.title, item.description)) continue;

    const evidence = mapRiskEvidenceToTranscript(item, transcript);
    if (!evidence) continue;

    const conservativeSeverity = applyConservativeSeverity(
      item.severity,
      item.confidence,
      item.category
    );
    const dedupKey = buildRiskDedupKey(item.category, item.title);
    const existing = byKey.get(dedupKey);

    if (!existing || item.confidence > existing.confidence) {
      byKey.set(dedupKey, {
        ...item,
        severity: conservativeSeverity,
        sourceEvidence: evidence.sourceEvidence,
        sourceTimestampMs: evidence.sourceTimestampMs,
        dedupKey,
      });
    }
  }

  return [...byKey.values()];
}

/**
 * Drop risks that already exist for the meeting, so reprocessing never creates
 * duplicate records or resets resolved/dismissed findings.
 */
export function filterNewRisks(
  risks: PreparedRisk[],
  existingDedupKeys: Iterable<string>
): PreparedRisk[] {
  const existing = new Set(existingDedupKeys);
  return risks.filter((risk) => !existing.has(risk.dedupKey));
}

export interface OwnerCandidate {
  id: string;
  name: string;
  email: string;
}

/**
 * Link a suggested owner name only when it unambiguously matches a person
 * participating in or owning the meeting.
 */
export function resolveRiskOwner(
  ownerName: string | null | undefined,
  candidates: OwnerCandidate[]
): OwnerCandidate | null {
  const needle = ownerName?.trim().toLowerCase();
  if (!needle) return null;

  const matches = candidates.filter(
    (candidate) =>
      candidate.name.trim().toLowerCase() === needle ||
      candidate.email.trim().toLowerCase() === needle
  );

  return matches.length === 1 ? matches[0] : null;
}

/**
 * Enforce workspace/user scoping on risk records and alert preferences.
 */
export function hasRiskAccess(
  resourceUserId: string | null | undefined,
  actorUserId: string | null | undefined
): boolean {
  return Boolean(
    resourceUserId && actorUserId && resourceUserId === actorUserId
  );
}

export interface RiskEdit {
  category?: RiskCategory;
  severity?: RiskSeverity;
  status?: RiskStatus;
  title?: string;
  description?: string | null;
  ownerName?: string | null;
  ownerUserId?: string | null;
}

export interface RiskUpdateFields {
  category: RiskCategory;
  severity: RiskSeverity;
  status: RiskStatus;
  title: string;
  description: string | null;
  ownerName: string | null;
  ownerUserId: string | null;
  dedupKey: string;
  resolvedAt: Date | null;
  dismissedAt: Date | null;
  updatedAt: Date;
}

/**
 * Compute consistent update fields for editing, resolving, dismissing, or
 * reopening a meeting risk.
 */
export function buildRiskUpdate(
  current: {
    category: RiskCategory;
    severity: RiskSeverity;
    status: RiskStatus;
    title: string;
    description: string | null;
    ownerName: string | null;
    ownerUserId: string | null;
    resolvedAt: Date | null;
    dismissedAt: Date | null;
  },
  edit: RiskEdit,
  now: Date = new Date()
): RiskUpdateFields {
  const category = edit.category ?? current.category;
  const severity = edit.severity ?? current.severity;
  const status = edit.status ?? current.status;
  const title = (edit.title ?? current.title).trim();

  const resolvedAt =
    status === "resolved" ? (current.resolvedAt ?? now) : null;
  const dismissedAt =
    status === "dismissed" ? (current.dismissedAt ?? now) : null;

  return {
    category,
    severity,
    status,
    title,
    description:
      edit.description === undefined
        ? current.description
        : edit.description?.trim() || null,
    ownerName:
      edit.ownerName === undefined
        ? current.ownerName
        : edit.ownerName?.trim() || null,
    ownerUserId:
      edit.ownerUserId === undefined ? current.ownerUserId : edit.ownerUserId,
    dedupKey: buildRiskDedupKey(category, title),
    resolvedAt,
    dismissedAt,
    updatedAt: now,
  };
}

export interface AlertCandidateRisk {
  id: string;
  category: RiskCategory;
  severity: RiskSeverity;
  title: string;
  confidence: number;
  status?: RiskStatus;
}

export interface PostMeetingRiskAlertPayload {
  highestSeverity: RiskSeverity;
  riskCount: number;
  summary: string;
  riskIds: string[];
  dedupKey: string;
}

/**
 * Evaluate newly stored risks against the user's post-meeting alert
 * preferences. Returns null when alerts are disabled or no finding clears
 * the severity, confidence, and category filters.
 */
export function evaluatePostMeetingRiskAlert(
  risks: AlertCandidateRisk[],
  preferences: RiskAlertPreferences,
  meetingName: string
): PostMeetingRiskAlertPayload | null {
  if (!preferences.enabled || !preferences.inAppEnabled) {
    return null;
  }

  const allowedCategories = new Set(preferences.categories);
  const minRank = SEVERITY_RANK[preferences.minSeverity];

  const matching = risks.filter(
    (risk) =>
      (risk.status ?? "open") === "open" &&
      SEVERITY_RANK[risk.severity] >= minRank &&
      risk.confidence >= preferences.minConfidence &&
      allowedCategories.has(risk.category)
  );

  if (matching.length === 0) {
    return null;
  }

  const sorted = [...matching].sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
  );
  const highestSeverity = sorted[0].severity;
  const riskIds = sorted.map((risk) => risk.id).sort();
  const dedupKey = createHash("sha256")
    .update(riskIds.join(","))
    .digest("hex");

  const safeMeetingName = meetingName.trim() || "Meeting";
  const summary =
    sorted.length === 1
      ? `${highestSeverity.toUpperCase()} risk in ${safeMeetingName}: ${sorted[0].title}`
      : `${sorted.length} ${highestSeverity}-priority risks detected in ${safeMeetingName} (top: ${sorted[0].title})`;

  return {
    highestSeverity,
    riskCount: sorted.length,
    summary,
    riskIds,
    dedupKey,
  };
}

export interface RiskExtractionOutcome {
  stored: number;
  alertCreated: boolean;
  failed: boolean;
}

/**
 * Run risk extraction, transcript evidence verification, storage, and
 * post-meeting alert creation with full failure isolation: provider, parsing,
 * or persistence errors are logged via `onError` and never propagate to abort
 * or overwrite the standard meeting summary.
 */
export async function extractAndStoreRisks(options: {
  transcript: TranscriptSegment[];
  extract: () => Promise<unknown>;
  store: (risks: PreparedRisk[]) => Promise<{
    storedCount: number;
    alertCreated: boolean;
  }>;
  onError?: (error: unknown) => void;
}): Promise<RiskExtractionOutcome> {
  try {
    if (options.transcript.length === 0) {
      return { stored: 0, alertCreated: false, failed: false };
    }
    const raw = await options.extract();
    const parsed = parseRiskExtraction(raw);
    const prepared = prepareAndDedupeRisks(parsed, options.transcript);
    if (prepared.length === 0) {
      return { stored: 0, alertCreated: false, failed: false };
    }
    const result = await options.store(prepared);
    return {
      stored: result.storedCount,
      alertCreated: result.alertCreated,
      failed: false,
    };
  } catch (error) {
    options.onError?.(error);
    return { stored: 0, alertCreated: false, failed: true };
  }
}
