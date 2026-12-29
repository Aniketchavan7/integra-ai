import { NextRequest, NextResponse } from "next/server";

import { db } from "@/db";
import { emailNotificationPreferences } from "@/db/schema";
import {
  type EmailNotificationScope,
  verifyUnsubscribeToken,
} from "@/lib/email";

function buildScopeUpdate(scope: EmailNotificationScope, now: Date) {
  switch (scope) {
    case "summary":
      return { meetingSummariesEnabled: false, updatedAt: now };
    case "risk":
      return { riskAlertsEnabled: false, updatedAt: now };
    case "reminder":
      return { upcomingRemindersEnabled: false, updatedAt: now };
    case "all":
    default:
      return { enabled: false, unsubscribedAt: now, updatedAt: now };
  }
}

function getScopeLabel(scope: EmailNotificationScope): string {
  switch (scope) {
    case "summary":
      return "completed meeting summary emails";
    case "risk":
      return "risk alert emails";
    case "reminder":
      return "upcoming meeting reminder emails";
    case "all":
    default:
      return "all email notifications";
  }
}

async function applyUnsubscribe(token: string | null) {
  if (!token) {
    return { ok: false as const, status: 400, message: "Missing unsubscribe token." };
  }

  const verified = verifyUnsubscribeToken(token);
  if (!verified) {
    return {
      ok: false as const,
      status: 400,
      message: "Invalid or expired unsubscribe link.",
    };
  }

  const now = new Date();
  const patch = buildScopeUpdate(verified.scope, now);

  await db
    .insert(emailNotificationPreferences)
    .values({
      userId: verified.userId,
      enabled: verified.scope === "all" ? false : false,
      meetingSummariesEnabled: verified.scope !== "summary",
      riskAlertsEnabled: verified.scope !== "risk",
      upcomingRemindersEnabled: verified.scope !== "reminder",
      unsubscribedAt: verified.scope === "all" ? now : null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: emailNotificationPreferences.userId,
      set: patch,
    });

  return {
    ok: true as const,
    status: 200,
    scope: verified.scope,
    label: getScopeLabel(verified.scope),
  };
}

export async function POST(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token");
  const result = await applyUnsubscribe(token);

  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  return NextResponse.json({
    unsubscribed: true,
    scope: result.scope,
  });
}

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token");
  const result = await applyUnsubscribe(token);

  const title = result.ok ? "Unsubscribed" : "Unable to unsubscribe";
  const body = result.ok
    ? `You have been unsubscribed from ${result.label}. You can manage your email notification preferences anytime in Integra.AI Settings.`
    : result.message;

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} · Integra.AI</title>
  </head>
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 64px auto; padding: 0 24px; color: #111827; line-height: 1.6;">
    <h1 style="font-size: 22px; margin-bottom: 12px;">${title}</h1>
    <p style="color: #4b5563;">${body}</p>
    <p style="margin-top: 24px;">
      <a href="/settings" style="color: #4f46e5; font-weight: 600; text-decoration: none;">Open notification settings →</a>
    </p>
  </body>
</html>`;

  return new NextResponse(html, {
    status: result.status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
