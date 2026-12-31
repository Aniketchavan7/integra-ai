import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { agents, meetings } from "@/db/schema";
import { streamVideo } from "@/lib/stream-video";
import { generateAvatarUri } from "@/lib/avatar";
import { emitMeetingWebhookEvent } from "@/modules/webhooks/server/emit";

export interface ProvisionMeetingInput {
  id: string; userId: string; agentId: string; name: string; agenda?: string | null;
  scheduledAt?: Date | null; seriesId?: string | null; occurrenceKey?: string | null; originalOccurrenceKey?: string | null;
}

/** Retires only the Stream call whose deterministic ID belongs to a meeting row. */
export async function retireMeetingCall(meetingId: string) {
  await streamVideo.video.call("default", meetingId).delete();
}

export async function provisionMeeting(input: ProvisionMeetingInput) {
  const result = await db.transaction(async (tx) => {
    const [agent] = await tx.select({ id: agents.id, name: agents.name }).from(agents).where(and(eq(agents.id, input.agentId), eq(agents.userId, input.userId)));
    if (!agent) throw new Error("Agent not found");
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.id}))`);
    const [meeting] = await tx.insert(meetings).values({ id: input.id, name: input.name, agenda: input.agenda ?? null, userId: input.userId, agentId: input.agentId, scheduledAt: input.scheduledAt ?? null, seriesId: input.seriesId ?? null, occurrenceKey: input.occurrenceKey ?? null, originalOccurrenceKey: input.originalOccurrenceKey ?? input.occurrenceKey ?? null, provisioningStatus: "provisioning" }).onConflictDoNothing({ target: meetings.id }).returning();
    let current = meeting ?? (await tx.select().from(meetings).where(eq(meetings.id, input.id)))[0];
    if (!current) throw new Error("Meeting provisioning did not persist");
    if (!current.streamProvisioned) {
      try {
        const call = streamVideo.video.call("default", current.id);
        await call.create({ data: { created_by_id: current.userId, custom: { meetingId: current.id, meetingName: current.name }, settings_override: { transcription: { language: "en", mode: "auto-on", closed_caption_mode: "auto-on" }, recording: { mode: "auto-on", quality: "1080p" } } } });
        await streamVideo.upsertUsers([{ id: agent.id, name: agent.name, role: "user", image: generateAvatarUri({ seed: agent.name, variant: "botttsNeutral" }) }]);
        [current] = await tx.update(meetings).set({ streamProvisioned: true, provisioningStatus: "provisioning", updatedAt: new Date() }).where(eq(meetings.id, current.id)).returning();
      } catch (error) {
        await tx.update(meetings).set({ provisioningStatus: "failed", updatedAt: new Date() }).where(eq(meetings.id, current.id));
        throw error;
      }
    }
    return current;
  });
  if (!result.webhookProvisioned) {
    try {
      await emitMeetingWebhookEvent({ eventType: "meeting.created", meeting: result, idempotencyKey: `meeting.created:${result.id}` });
      await db.update(meetings).set({ webhookProvisioned: true, provisioningStatus: "ready", updatedAt: new Date() }).where(eq(meetings.id, result.id));
    } catch (error) {
      await db.update(meetings).set({ provisioningStatus: "failed", updatedAt: new Date() }).where(eq(meetings.id, result.id));
      throw error;
    }
  }
  return result;
}
