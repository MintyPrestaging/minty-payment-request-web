"use client";

/**
 * Keeps the 30-minute token renewed while a page is open (lib/renew.ts, 2026-12-24): checks every
 * 30 seconds and when the tab comes back into view. Draws nothing. Drawn once, in app/layout.tsx.
 */

import { useEffect } from "react";

import { startTokenRenewal } from "@/lib/renew";

export function TokenRenewalHost() {
  useEffect(() => startTokenRenewal(), []);
  return null;
}
