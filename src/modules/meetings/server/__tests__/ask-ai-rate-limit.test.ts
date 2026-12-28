import assert from "node:assert/strict";
import test from "node:test";
import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { ASK_AI_HOURLY_LIMIT, reserveAskAiReply } from "../ask-ai-rate-limit";

// Exercise the real Drizzle statement without connecting to a live Neon database.
function database(query: (sql: string, params: unknown[]) => Promise<unknown>) {
  const client = neon("postgresql://test:test@example.invalid/test");
  return drizzle(Object.assign(client, { query }));
}

test("allow through the limit, notify on the next request, then skip until reset", async () => {
  const counts = [1, ASK_AI_HOURLY_LIMIT, ASK_AI_HOURLY_LIMIT + 1, undefined, 1];
  const db = database(async () => {
    const count = counts.shift();
    return { rows: count === undefined ? [] : [[count]] };
  });
  for (const [i, expected] of ["allow", "allow", "notify", "skip", "allow"].entries()) {
    assert.equal(await reserveAskAiReply(db, "meeting", "user", String(i)), expected);
  }
  assert.equal(counts.length, 0);
});

test("each reservation binds the meeting, sender and notice delivery in one upsert", async () => {
  const pairs = [["m1", "u1"], ["m1", "u2"], ["m2", "u1"]];
  const calls: unknown[][] = [];
  const db = database(async (statement, params) => {
    assert.match(statement, /on conflict\s*\("meeting_id",\s*"user_id"\) do update/i);
    assert.match(statement, /interval '1 hour'/i);
    calls.push(params);
    return { rows: [[1]] };
  });
  for (const [meeting, sender] of pairs) {
    await reserveAskAiReply(db, meeting, sender, "delivery");
  }
  assert.deepEqual(calls.map((params) => params.slice(0, 2)), pairs);
  assert.ok(calls.every((params) => params.includes("delivery")));
});

test("a database failure never grants a slot", async () => {
  const db = database(async () => { throw new Error("unavailable"); });
  await assert.rejects(reserveAskAiReply(db, "meeting", "user", "event"), /unavailable/);
});
