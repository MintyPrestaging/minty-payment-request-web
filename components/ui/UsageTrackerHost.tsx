"use client";

/**
 * Page and error tracking for Payment Request (`@minty/shared/usageTracker`, the user,
 * 2026-12-22): a `page_view` with its load time and a `page_leave` per route, named by its
 * TEMPLATE; errors from the shared pieces, the toasts and the crash screen. The cookie token says
 * who and which company - verified by accounts-api, never trusted. Drawn once, in app/layout.tsx.
 */

import { UsageTracker } from "@minty/shared/usageTracker";

import { getAuth } from "@/lib/auth";
import { env } from "@/lib/env";

export function UsageTrackerHost() {
  return (
    <UsageTracker
      app="payment_request"
      accountsApiUrl={env.ACCOUNTS_API_URL}
      appVersion={env.APP_VERSION}
      getToken={() => getAuth()?.token}
      getEntityId={() => getAuth()?.entityId}
      // `.../payment-request/new` is the new-request form, not a request (`[id]` = "new").
      screenFor={(template, params) =>
        params.id === "new" ? template.replace("/[id]", "/new") : template
      }
    />
  );
}
