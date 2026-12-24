/**
 * Renewing the 30-minute token before it runs out (2026-12-24), as minty-petty-cash-web does.
 *
 * The token lapses 30 minutes after the hand-off whatever the person is doing, while the Minty
 * sign-in behind it lives on as long as they are active (60 idle minutes). Before this, the first
 * call after the lapse was refused and the page went back through the hand-off - a save refused
 * under the person's fingers, the form lost (Petty Cash, production, 2026-12-23 22:52 HKT). Now,
 * within the last `RENEW_BEFORE_SECONDS` of its life, the token is swapped for a fresh one at
 * accounts-api's `POST /api/handoff/renew` - before every call (lib/api.ts, the sidebar's hub
 * reads) and every `CHECK_EVERY_MS` while the page is open (`startTokenRenewal`, for someone
 * filling in a bill without a call).
 *
 * accounts-api renews only while the sign-in is open and never counts the renewal as activity, so
 * the app still signs out when Minty does (Phase 9's S1/S2). Any refusal or failure changes
 * nothing here: the call goes out as before and its own 401 decides (the hand-off, or "Your
 * session has expired"). One renewal at a time; nothing here ever throws.
 */

import { isTokenExpired, isTokenExpiringSoon } from "@minty/shared/auth";
import { tabSessionId, uuid } from "@minty/shared/tracker";

import { getAuth, setAuth, type AuthInfo } from "@/lib/auth";
import { env } from "@/lib/env";

/** How long before the token's `exp` it is renewed (the same as minty-petty-cash-web). */
export const RENEW_BEFORE_SECONDS = 6 * 60;
/** How often an open page checks whether its token is due. */
export const CHECK_EVERY_MS = 30_000;

let inFlight: Promise<void> | null = null;

/** Renew the cookie's token when it is due - else nothing. Resolves once the renewal is over. */
export function renewSoon(): Promise<void> {
  const auth = getAuth();
  if (
    !auth ||
    !isTokenExpiringSoon(auth.token, RENEW_BEFORE_SECONDS) ||
    isTokenExpired(auth.token)
  ) {
    return inFlight ?? Promise.resolve();
  }
  inFlight ??= renew(auth).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function renew(auth: AuthInfo): Promise<void> {
  try {
    const res = await fetch(`${env.ACCOUNTS_API_URL}/api/handoff/renew`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.token}`,
        "Content-Type": "application/json",
        "X-Request-ID": uuid(),
        "X-Minty-Session": tabSessionId(),
      },
      body: "{}",
    });
    if (!res.ok) {
      console.warn(`[session] token renewal refused (${res.status}); the next call decides`);
      return;
    }
    const body = (await res.json().catch(() => null)) as { token?: unknown } | null;
    if (typeof body?.token !== "string" || !body.token) {
      console.warn("[session] token renewal answered without a token; the next call decides");
      return;
    }
    // A landing (or another tab) may have swapped the token meanwhile: theirs is newer.
    if (getAuth()?.token !== auth.token) return;
    setAuth(body.token, auth.entityId, auth.entityName);
  } catch (failed) {
    console.warn("[session] token renewal failed; the next call decides", failed);
  }
}

/** Check every `CHECK_EVERY_MS`, and when the tab comes back into view. Returns the stop. */
export function startTokenRenewal(): () => void {
  const check = () => void renewSoon();
  const onVisible = () => {
    if (document.visibilityState === "visible") check();
  };
  const timer = setInterval(check, CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", onVisible);
  check();
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

/** Tests only: forget a renewal in flight. */
export function _resetRenewForTests(): void {
  inFlight = null;
}
