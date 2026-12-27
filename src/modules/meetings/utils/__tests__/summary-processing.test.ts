import assert from "node:assert/strict";
import { test } from "node:test";

import { canRetrySummary, SUMMARY_FAILURE_MESSAGE } from "../summary-processing";

const failed = {
  status: "cancelled",
  summary: SUMMARY_FAILURE_MESSAGE,
  transcriptUrl: "https://example.com/transcript",
} as const;

test("a failed summary with a transcript can be retried", () => {
  assert.equal(canRetrySummary(failed), true);
});

test("manual cancellation does not offer a summary retry", () => {
  assert.equal(canRetrySummary({ ...failed, summary: null }), false);
});

test("a failed summary needs a transcript to retry", () => {
  assert.equal(canRetrySummary({ ...failed, transcriptUrl: null }), false);
  assert.equal(canRetrySummary({ ...failed, transcriptUrl: "" }), false);
});

test("a meeting already processing cannot be retried", () => {
  assert.equal(canRetrySummary({ ...failed, status: "processing" }), false);
});
