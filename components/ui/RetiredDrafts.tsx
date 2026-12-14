"use client";

/**
 * Removes, once a page load, the auto-saved drafts this app's forms kept in the browser
 * (every person's, files included). Draws nothing. Payment Request keeps none since 2026-12-14
 * (the user: no auto-save in Payment Request - a draft is only what Save as Draft writes), but
 * copies kept before then would still come back for up to 7 days: storage only lets go of
 * them when read. Mirrors minty-web's `components/ui/RetiredDrafts.tsx`.
 */

import { useEffect } from "react";

import { clearDraftsForForm } from "@minty/shared/drafts";

export const RETIRED_DRAFT_FORMS = ["pr.add-payment", "pr.bill-edit", "pr.easy-view"] as const;

export function RetiredDrafts() {
  useEffect(() => {
    for (const form of RETIRED_DRAFT_FORMS) void clearDraftsForForm(form);
  }, []);
  return null;
}
