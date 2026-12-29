export type ComplianceReportFormat = "json" | "markdown";

const SIGNED_URL_PATTERN = /https?:\/\/[^\s"'<>]+/gi;
const QUERY_SECRET_PATTERN =
  /([?&](?:token|sig|signature|secret|key|api_key|apikey|access_token|refresh_token|auth|password|passwd|code)=)[^&\s"'<>]+/gi;
const BEARER_PATTERN = /\b(Bearer)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PREFIXED_SECRET_PATTERN =
  /\b(?:(?:whsec|xoxb|xoxp|xoxa|xoxr|ghp|gho|ghu|ghs|ghr|glpat|sk_live|pk_live|rk_live|sk_test|pk_test|rk_test)_[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,})\b/g;
const WS_URL_PATTERN = /wss?:\/\/[^\s"'<>]+/gi;

/**
 * Redact signed URLs, plain HTTP/HTTPS/WS URLs, bearer tokens, JWTs, query
 * secrets, and known prefixed API/webhook secrets from free-text strings.
 * Safe for both browser and Node.js runtimes.
 */
export function redactComplianceText(text: string): string {
  return text
    .replace(QUERY_SECRET_PATTERN, "$1[REDACTED]")
    .replace(SIGNED_URL_PATTERN, "[REDACTED_URL]")
    .replace(WS_URL_PATTERN, "[REDACTED_URL]")
    .replace(BEARER_PATTERN, "$1 [REDACTED_TOKEN]")
    .replace(JWT_PATTERN, "[REDACTED_TOKEN]")
    .replace(PREFIXED_SECRET_PATTERN, "[REDACTED_TOKEN]");
}

export function formatComplianceExportError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return redactComplianceText(error.message);
  }
  return "Failed to export compliance report.";
}
