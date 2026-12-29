import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { db } from "@/db";

import * as schema from "@/db/schema";
import { getOAuthProviderConfiguration } from "@/lib/oauth-providers";

const oauthConfiguration = getOAuthProviderConfiguration(process.env);

for (const warning of oauthConfiguration.warnings) {
  console.warn(`[auth] ${warning}`);
}

export const auth = betterAuth({
  ...(oauthConfiguration.availableProviders.length > 0
    ? { socialProviders: oauthConfiguration.socialProviders }
    : {}),
  emailAndPassword: {
    enabled: true,
  },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      ...schema,
    },
  }),
});
