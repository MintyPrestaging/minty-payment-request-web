"use client";

/**
 * The ONE app-specific file the packaged sidebar (`@minty/shared/sidebar`) reads of this app.
 *
 * It was written on 2026-09-30 as the list of what a shared package would have to take as
 * injection, while this app still carried its own copy of minty-web's sidebar. On 2026-10-12 the
 * copies went and the package arrived, and this file became exactly what it predicted - the host.
 * It still answers:
 *
 * - who and where: the company in the cookie, its modules (the token's claims);
 * - where the menu's items lead from this app (Minty's `/enter` and `/handoff/minty-web`);
 * - how this app locks the page's scroll (`#app-scroll-root`, not `body`, below 1280 px);
 * - how it logs out (every app's Logout ends the session everywhere - the user's call);
 * - how it reaches Flask (`/api/me/profile`) and minty-subscription-api (`/api/me/subscriptions`)
 *   with the token it holds, and what a 401 means here (one refresh, then back to Minty).
 */

import { usePathname } from "next/navigation";

import {
  setSidebarHost,
  type SideMenuCurrent,
  type SidebarHost,
  type Viewer,
} from "@minty/shared/sidebar";
import { clearDraftsForUser } from "@minty/shared/drafts";
import { guardLeave } from "@minty/shared/leaveGuard";
import { goToTermsPanel, isTermsOwed, termsPanelUrl } from "@minty/shared/termsOwed";

import { ApiError, logoutSession } from "@/lib/api";
import { pushAppScrollLock } from "@/lib/appScrollRoot";
import { env } from "@/lib/env";
import { clearAuth, getAuth, redirectToLogin } from "@/lib/auth";
import { currentDraftScope } from "@/lib/draftScope";
import { getModuleClaims } from "@/lib/moduleClaims";
import {
  buildMintyEnterUrl,
  hubSettingsUrl,
  MINTY_MODULE_URL,
  postNavigate,
  sessionExpired,
} from "@/lib/mintyUrls";
import { renewSoon } from "@/lib/renew";
import { isSessionExpired } from "@/lib/sessionExpired";
import { cookieCompanyPages } from "@/lib/useCompanyPages";

/** minty-subscription-api - the Subscriptions Overview's read (`SUBSCRIPTION_API_URL`, lib/env.ts). */
const SUBSCRIPTION_API_URL = env.SUBSCRIPTION_API_URL;

/** minty-web's pages the menu leads to - reached through Flask's login-gated re-handoff. */
const MINTY_WEB_SUBSCRIPTIONS = "/subscription";

/** The home page's view choice (app/page.tsx) - this app's Logout always forgot it. */
const EASY_VIEW_STORAGE_KEY = "payment-request-easy-view";

/** Re-exported, not redeclared: the package owns the shape now (its src/host.ts). */
export type { ModuleAccess } from "@minty/shared/sidebar";
type ModuleAccess = { pettyCash: boolean; billing: boolean };

/**
 * Into minty-web through Flask's login-gated re-handoff - by way of `/enter` when a company is in
 * the cookie, so a Flask session that lapsed while this app's longer token lived is
 * re-established from that token on the way (as `buildMintyEnterUrl` does).
 */
function handoff(next: string): string {
  const path = `/handoff/minty-web?${new URLSearchParams({ next }).toString()}`;
  return getAuth()?.entityId ? buildMintyEnterUrl(path) : `${MINTY_MODULE_URL}${path}`;
}

/** The company in this app's cookie ("" when none). */
export function entityId(): string {
  return getAuth()?.entityId ?? "";
}

/** Its name, for the links that spell it. */
export function entityName(): string {
  return getAuth()?.entityName ?? "";
}

/** Which modules that company has - the token's claims, both on when unknown (never hide nav). */
export function moduleAccess(): ModuleAccess {
  const claims = getModuleClaims();
  return { pettyCash: claims.pettyCashEnabled, billing: claims.billingEnabled };
}

/** Where each item of the menu (and My Profile) leads FROM THIS APP. */
export const links = {
  /** Minty's `/entity` - which is minty-web's entity list wherever the hub is on. */
  entities: () => buildMintyEnterUrl("/entity"),
  subscriptions: () => handoff(MINTY_WEB_SUBSCRIPTIONS),
  pettyCashDashboard: () => buildMintyEnterUrl(),
  pettyCashReports: (id: string) => buildMintyEnterUrl(`/entity/${id}/petty-cash/reports`),
  /** The company's list - `/` (the middleware sends it there) when the cookie names none. */
  bills: () => cookieCompanyPages()?.list ?? "/",
  /**
   * THIS app's settings (the user's call, 2026-09-30: Settings opens the settings of the app it
   * is pressed in) - the hub's Payment Settings tab since 2026-11-10 (owner), through accounts-api.
   */
  settings: () => {
    const id = getAuth()?.entityId;
    return id ? hubSettingsUrl(id, "payment-request") : "/";
  },
};

/**
 * Which menu item is the page being shown: none. Every one is minty-web's page - Settings too, since
 * Payment Settings moved into the hub (2026-11-10) - so a person is never ON one here, and this app
 * never reports "profile" (which is why the menu's person block always switches the sidebar's view
 * rather than just closing).
 *
 * Takes the path rather than reading `window.location` itself, so it is a pure function the
 * packaged sidebar can feed from the app's router.
 */
/** The menu's Bills row highlights on the bills pages (owner, 2026-11-18). */
export function currentOf(pathname: string): SideMenuCurrent {
  return /^\/entity\/[^/]+\/[^/]+\/payment-request(\/|$)/.test(pathname) ? "bills" : null;
}

/** Hold the page still while the sidebar is open; the returned function lets it go. */
export function lockScroll(): () => void {
  return pushAppScrollLock();
}

/**
 * Log out - the menu's Logout and My Profile's Log Out: drop this app's sign-in presence and its
 * cookies, forget the view choice, then end the session at Minty (a form POST to its `/logout` -
 * a GET answers 405 - signs the person out and lands on its sign-in page), so no app is left signed in behind the one that said
 * goodbye. minty-web's `lib/logout.ts`, with this app's own steps first.
 *
 * While Payment Settings has unsaved ticks it asks first ("Leave without saving?",
 * `lib/leaveGuard.ts`): none of this runs until the person picks "Discard changes", and "Go Back"
 * leaves them on the page, still signed in - the promise then never settles.
 */
export function logOut(onLeaving?: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    guardLeave(() => {
      // Only now has the person committed to going, so only now may the drawer close.
      onLeaving?.();
      endSession().then(resolve, reject);
    });
  });
}

async function endSession(): Promise<void> {
  const drafts = currentDraftScope();
  await logoutSession();
  // An explicit sign-out takes this person's auto-saved drafts with it (owner's decisions doc L1,
  // 2026-11-20), within 500 ms. The bill forms keep none since 2026-12-14; this removes copies
  // kept before then.
  if (drafts) await clearDraftsForUser(drafts.userId);
  clearAuth();
  try {
    localStorage.removeItem(EASY_VIEW_STORAGE_KEY);
  } catch {
    /* private mode / unavailable */
  }
  postNavigate(`${MINTY_MODULE_URL}/logout`);
}

// --- the two backends the copies read ----------------------------------------------------------

/** Shown when a backend gave no sentence of its own - minty-web's `HOUSE_FALLBACK`. */
export const HOUSE_FALLBACK = "Something went wrong on my end. Mind trying again?";
const SESSION_ENDED = "Your session has ended. Signing you back in…";

export type HubRequest = {
  method?: "GET" | "PATCH" | "POST";
  json?: unknown;
  /** A multipart body (Talk to Minty's files); the browser writes its Content-Type and boundary. */
  form?: FormData;
  query?: Record<string, string | number | undefined>;
  signal?: AbortSignal;
  /**
   * What a 401 that one refresh did not cure means to the caller: `"reauth"` (the default) sends
   * the browser back to Minty for a fresh token, as every other read of this app does;
   * `"reject"` only rejects - for a read that is decoration (the header's initials), which must
   * never move the page.
   */
  onUnauthorized?: "reauth" | "reject";
};

function withQuery(path: string, query?: HubRequest["query"]): string {
  if (!query) return path;
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") qs.set(key, String(value));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function sentence(body: unknown): string | null {
  if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
    return (body as { error: string }).error;
  }
  return null;
}

/** No retry (Phase 9): a token in its last minutes is renewed first (lib/renew.ts, 2026-12-24); a
 * 401 - the token ran out, or the Minty sign-in behind it ended - hands the person over again on
 * the same page, unless the caller only decorates. */
async function bearerJson<T>(base: string, path: string, init: HubRequest): Promise<T> {
  const { method = "GET", json, form, query, signal, onUnauthorized = "reauth" } = init;
  await renewSoon();
  const token = getAuth()?.token;
  if (!token) {
    if (onUnauthorized === "reauth") redirectToLogin();
    throw new ApiError(401, SESSION_ENDED);
  }

  const headers = new Headers({
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
  });
  if (json !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetch(`${base}${withQuery(path, query)}`, {
    method,
    headers,
    body: form ?? (json === undefined ? undefined : JSON.stringify(json)),
    signal,
  });

  const body = await readBody(res);
  if (res.status === 401) {
    // The sign-in behind the token has ended (`reason: session_expired`, 2026-11-19): say so,
    // whatever the caller asked a 401 to mean. Any other 401: handed over again, or only refused.
    if (isSessionExpired(body)) sessionExpired();
    else if (onUnauthorized === "reauth") redirectToLogin();
    throw new ApiError(401, SESSION_ENDED);
  }
  // The person owes the Terms (the T&C rework, 2026-12-02): the hub's acceptance panel, once.
  if (isTermsOwed(res.status, body)) goToTermsPanel(termsPanelUrl(env.ACCOUNTS_API_URL));
  if (!res.ok) throw new ApiError(res.status, sentence(body) ?? HOUSE_FALLBACK);
  return body as T;
}

/**
 * Flask's hub surface - `/api/me/profile` (minty-web's `mintyFetch`). Never sends `X-Entity-Id`:
 * Flask allows only `Authorization` and `Content-Type`; a company travels as `?entity=`.
 */
export function mintyFetch<T = unknown>(path: string, init: HubRequest = {}): Promise<T> {
  return bearerJson<T>(MINTY_MODULE_URL.replace(/\/+$/, ""), path, init);
}

/** minty-subscription-api's person-scoped `/api/me/*` (minty-web's `apiFetch`, without a company). */
export function billingApiFetch<T = unknown>(path: string, init: HubRequest = {}): Promise<T> {
  return bearerJson<T>(SUBSCRIPTION_API_URL, path, init);
}

/** The token this app holds - what the viewer read is cached by. */
export function currentToken(): string {
  return getAuth()?.token ?? "";
}

// --- the host the packaged sidebar reads ---------------------------------------------------------

/**
 * Flask's hub surface, as decoration: a read that fails must never move the page, so a 401 only
 * rejects and the badge stays empty.
 */
async function loadViewer(): Promise<Viewer | null> {
  const body = await mintyFetch<{
    user?: {
      name?: unknown;
      initials?: unknown;
      email?: unknown;
      can_view_subscriptions?: unknown;
    };
  }>("/api/me/profile", { onUnauthorized: "reject" });
  const user = body?.user;
  if (typeof user?.name !== "string" || typeof user.initials !== "string") return null;
  // the email is the Talk to Minty chat's one-tap answer (@minty/shared v0.14)
  const email = typeof user.email === "string" && user.email ? user.email : undefined;
  // whether the menu offers Manage subscriptions: admins, accountants and subscribers
  // (accounts-api, @minty/shared v0.19; owner 2026-11-12)
  return {
    name: user.name,
    initials: user.initials,
    email,
    can_view_subscriptions: user.can_view_subscriptions === true,
  };
}

export const sidebarHost: SidebarHost = {
  app: "minty-payment-request-web",
  entityId,
  entityName,
  moduleAccess,
  links,
  /**
   * This app's router. Imported HERE and not in the package, so a test's
   * `vi.mock("next/navigation")` reaches it - a mock does not apply to a module inside
   * node_modules, and the real hook returns null outside an app-router tree.
   */
  usePathname: () => usePathname() ?? "",
  currentOf,
  lockScroll,
  logOut,
  currentToken,
  loadViewer,
};

setSidebarHost(sidebarHost);
