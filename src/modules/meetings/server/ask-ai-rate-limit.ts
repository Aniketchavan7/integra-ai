import { sql } from "drizzle-orm";
import type { db } from "@/db";
import { askAiRateLimits as limits } from "@/db/schema";

export const ASK_AI_HOURLY_LIMIT = 20;

function askAiDecision(requests: number | undefined) {
  if (requests === undefined) return "skip";
  return requests <= ASK_AI_HOURLY_LIMIT ? "allow" : "notify";
}

// Reserve before loading the transcript or paying for a completion. PostgreSQL
// serializes conflicting updates to this pair, even across server instances.
export async function reserveAskAiReply(
  database: Pick<typeof db, "insert">,
  meetingId: string,
  userId: string,
  eventId: string
) {
  const expired = sql`${limits.windowStart} + interval '1 hour' <= now()`;
  const [row] = await database
    .insert(limits)
    .values({ meetingId, userId })
    .onConflictDoUpdate({
      target: [limits.meetingId, limits.userId],
      set: {
        windowStart: sql`case when ${expired} then now() else ${limits.windowStart} end`,
        requests: sql`case when ${expired} then 1
          when ${limits.noticeEventId} is not null then ${limits.requests}
          else ${limits.requests} + 1 end`,
        noticeEventId: sql`case when ${expired} then null
          when ${limits.requests} >= ${ASK_AI_HOURLY_LIMIT} then ${eventId}
          else null end`,
      },
      // Only the first blocked delivery can send the notice. Let that same
      // webhook retry if Stream failed, using the existing reply effect guard.
      setWhere: sql`${expired} or ${limits.noticeEventId} is null or ${limits.noticeEventId} = ${eventId}`,
    })
    .returning({ requests: limits.requests });

  return askAiDecision(row?.requests);
}
