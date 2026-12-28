import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  outboundWebhookEvents,
  webhookDeliveries,
  webhookSubscriptions,
  webhookSubscriptionSecrets,
} from "@/db/schema";
import { inngest } from "@/inngest/client";

import type {
  DeliveryContext,
  DeliveryUpdatePatch,
  MatchingSubscriptionRecord,
  StoredWebhookDelivery,
  StoredWebhookEvent,
  WebhookDeliveryStore,
} from "./delivery";

export const drizzleWebhookStore: WebhookDeliveryStore = {
  async insertEventIfNew(input): Promise<StoredWebhookEvent | null> {
    const [row] = await db
      .insert(outboundWebhookEvents)
      .values({
        id: input.id,
        userId: input.userId,
        eventType: input.eventType,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        idempotencyKey: input.idempotencyKey,
        payload: input.payload,
      })
      .onConflictDoNothing({
        target: [
          outboundWebhookEvents.userId,
          outboundWebhookEvents.idempotencyKey,
        ],
      })
      .returning();

    return row ?? null;
  },

  async findMatchingSubscriptions(
    userId,
    eventType
  ): Promise<MatchingSubscriptionRecord[]> {
    const rows = await db
      .select({
        id: webhookSubscriptions.id,
        activeSecretId: webhookSubscriptionSecrets.id,
        secretCreatedAt: webhookSubscriptionSecrets.createdAt,
      })
      .from(webhookSubscriptions)
      .innerJoin(
        webhookSubscriptionSecrets,
        and(
          eq(
            webhookSubscriptionSecrets.subscriptionId,
            webhookSubscriptions.id
          ),
          eq(webhookSubscriptionSecrets.isActive, true),
          isNull(webhookSubscriptionSecrets.revokedAt)
        )
      )
      .where(
        and(
          eq(webhookSubscriptions.userId, userId),
          isNull(webhookSubscriptions.deletedAt),
          eq(webhookSubscriptions.active, true),
          sql`${eventType} = ANY(${webhookSubscriptions.events})`
        )
      )
      .orderBy(desc(webhookSubscriptionSecrets.createdAt));

    const seen = new Set<string>();
    const result: MatchingSubscriptionRecord[] = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      result.push({
        id: row.id,
        activeSecretId: row.activeSecretId,
      });
    }
    return result;
  },

  async insertDeliveryIfNew(input): Promise<StoredWebhookDelivery | null> {
    const [row] = await db
      .insert(webhookDeliveries)
      .values({
        id: input.id,
        userId: input.userId,
        subscriptionId: input.subscriptionId,
        secretId: input.secretId,
        eventId: input.eventId,
        idempotencyKey: input.idempotencyKey,
        status: "pending",
        attemptCount: 0,
        maxAttempts: input.maxAttempts,
      })
      .onConflictDoNothing({
        target: [
          webhookDeliveries.subscriptionId,
          webhookDeliveries.eventId,
        ],
      })
      .returning();

    return row ?? null;
  },

  async loadDeliveryContext(deliveryId): Promise<DeliveryContext | null> {
    const [delivery] = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.id, deliveryId));

    if (!delivery) return null;

    const [[event], [subscription], secretRows] = await Promise.all([
      db
        .select()
        .from(outboundWebhookEvents)
        .where(eq(outboundWebhookEvents.id, delivery.eventId)),
      db
        .select()
        .from(webhookSubscriptions)
        .where(eq(webhookSubscriptions.id, delivery.subscriptionId)),
      delivery.secretId
        ? db
            .select()
            .from(webhookSubscriptionSecrets)
            .where(eq(webhookSubscriptionSecrets.id, delivery.secretId))
        : Promise.resolve([]),
    ]);

    return {
      delivery,
      event: event ?? null,
      subscription: subscription ?? null,
      secret: secretRows[0] ?? null,
    };
  },

  async claimDeliveryAttempt(
    deliveryId,
    expectedAttemptCount,
    nextAttemptCount,
    attemptedAt
  ): Promise<boolean> {
    const rows = await db
      .update(webhookDeliveries)
      .set({
        status: "delivering",
        attemptCount: nextAttemptCount,
        lastAttemptAt: attemptedAt,
        updatedAt: attemptedAt,
      })
      .where(
        and(
          eq(webhookDeliveries.id, deliveryId),
          eq(webhookDeliveries.attemptCount, expectedAttemptCount),
          inArray(webhookDeliveries.status, ["pending", "retrying"])
        )
      )
      .returning({ id: webhookDeliveries.id });

    return rows.length === 1;
  },

  async finishDeliveryAttempt(
    deliveryId,
    patch: DeliveryUpdatePatch
  ): Promise<void> {
    await db
      .update(webhookDeliveries)
      .set({
        status: patch.status,
        nextRetryAt: patch.nextRetryAt,
        deliveredAt: patch.deliveredAt,
        responseStatus: patch.responseStatus,
        responseBodyPreview: patch.responseBodyPreview,
        errorMessage: patch.errorMessage,
        requestDurationMs: patch.requestDurationMs,
        updatedAt: new Date(),
      })
      .where(
        patch.status === "cancelled"
          ? eq(webhookDeliveries.id, deliveryId)
          : and(
              eq(webhookDeliveries.id, deliveryId),
              ne(webhookDeliveries.status, "cancelled")
            )
      );
  },
};

export async function enqueueWebhookDeliveries(
  deliveries: Array<{ deliveryId: string; idempotencyKey: string }>
): Promise<void> {
  if (deliveries.length === 0) return;

  await inngest.send(
    deliveries.map((d) => ({
      id: `webhook-deliver:${d.idempotencyKey}`,
      name: "webhooks/deliver" as const,
      data: {
        deliveryId: d.deliveryId,
      },
    }))
  );
}
