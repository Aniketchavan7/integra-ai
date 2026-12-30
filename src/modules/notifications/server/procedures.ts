import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { emailNotificationPreferences } from "@/db/schema";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

export const DEFAULT_EMAIL_NOTIFICATION_PREFERENCES = {
  enabled: false,
  meetingSummariesEnabled: true,
  riskAlertsEnabled: true,
  upcomingRemindersEnabled: true,
  digestOnly: false,
  unsubscribedAt: null as Date | null,
};

export const emailPreferencesUpdateSchema = z.object({
  enabled: z.boolean(),
  meetingSummariesEnabled: z.boolean(),
  riskAlertsEnabled: z.boolean(),
  upcomingRemindersEnabled: z.boolean(),
  digestOnly: z.boolean(),
});

export async function getEmailNotificationPreferencesForUser(userId: string) {
  const [row] = await db
    .select()
    .from(emailNotificationPreferences)
    .where(eq(emailNotificationPreferences.userId, userId));

  if (!row) {
    return {
      ...DEFAULT_EMAIL_NOTIFICATION_PREFERENCES,
    };
  }

  return {
    enabled: row.enabled,
    meetingSummariesEnabled: row.meetingSummariesEnabled,
    riskAlertsEnabled: row.riskAlertsEnabled,
    upcomingRemindersEnabled: row.upcomingRemindersEnabled,
    digestOnly: row.digestOnly,
    unsubscribedAt: row.unsubscribedAt,
  };
}

export const notificationsRouter = createTRPCRouter({
  getEmailPreferences: protectedProcedure.query(async ({ ctx }) => {
    return getEmailNotificationPreferencesForUser(ctx.auth.user.id);
  }),

  updateEmailPreferences: protectedProcedure
    .input(emailPreferencesUpdateSchema)
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      const [updated] = await db
        .insert(emailNotificationPreferences)
        .values({
          userId: ctx.auth.user.id,
          enabled: input.enabled,
          meetingSummariesEnabled: input.meetingSummariesEnabled,
          riskAlertsEnabled: input.riskAlertsEnabled,
          upcomingRemindersEnabled: input.upcomingRemindersEnabled,
          digestOnly: input.digestOnly,
          unsubscribedAt: input.enabled ? null : now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: emailNotificationPreferences.userId,
          set: {
            enabled: input.enabled,
            meetingSummariesEnabled: input.meetingSummariesEnabled,
            riskAlertsEnabled: input.riskAlertsEnabled,
            upcomingRemindersEnabled: input.upcomingRemindersEnabled,
            digestOnly: input.digestOnly,
            unsubscribedAt: input.enabled ? null : now,
            updatedAt: now,
          },
        })
        .returning({
          enabled: emailNotificationPreferences.enabled,
          meetingSummariesEnabled:
            emailNotificationPreferences.meetingSummariesEnabled,
          riskAlertsEnabled: emailNotificationPreferences.riskAlertsEnabled,
          upcomingRemindersEnabled:
            emailNotificationPreferences.upcomingRemindersEnabled,
          digestOnly: emailNotificationPreferences.digestOnly,
          unsubscribedAt: emailNotificationPreferences.unsubscribedAt,
        });

      return updated;
    }),
});
