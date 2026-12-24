// The ONE app-specific file the copied sidebar needs (components/ui/sidebarHost.ts): where the
// menu's items lead from this app, and how it reaches Flask and minty-subscription-api.
//
// e2e/05_sidebar.spec.ts asserts the rendered links over a stubbed Flask; this pins the builders
// and the two fetch wrappers under them, including the one rule a browser test cannot see - that
// mintyFetch must NOT send X-Entity-Id, because Flask's CORS allowlist has only Authorization
// and Content-Type and the preflight fails with it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { draftKey } from "@minty/shared/drafts";

import { draftFiles } from "@/test/draftFiles";
import { moduleTokenClaims, tokenExpiringIn, unsignedToken } from "@/lib/__fixtures__/tokens";
import { ApiError } from "@/lib/api";
import { getAuth, setAuth } from "@/lib/auth";
import { _resetSessionExpiredForTests } from "@/lib/sessionExpired";
import { MINTY_MODULE_URL } from "@/lib/mintyUrls";
import { env } from "@/lib/env";
import {
  HOUSE_FALLBACK,
  billingApiFetch,
  currentOf,
  currentToken,
  entityId,
  links,
  logOut,
  mintyFetch,
  moduleAccess,
} from "@/components/ui/sidebarHost";

const TOKEN = unsignedToken();
const ENTITY_ID = "360812e1-9f3a-4c21-8e5b-1a2b3c4d5e6f";
const ENTITY_NAME = "Olive & Vine";
const USER_ID = moduleTokenClaims().user_id;

const fetchMock = vi.fn<typeof fetch>();

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("entityId", () => {
  it("is the company in the cookie, or empty", () => {
    expect(entityId()).toBe("");
    setAuth(TOKEN, ENTITY_ID, ENTITY_NAME);
    expect(entityId()).toBe(ENTITY_ID);
  });
});

describe("moduleAccess", () => {
  it("is both modules when there is no token - nav is never hidden by accident", () => {
    expect(moduleAccess()).toEqual({ pettyCash: true, billing: true });
  });

  it("honours an explicit false in the token", () => {
    setAuth(
      unsignedToken({ petty_cash_enabled: false, billing_enabled: true }),
      ENTITY_ID,
      ENTITY_NAME,
    );
    expect(moduleAccess()).toEqual({ pettyCash: false, billing: true });
  });
});

describe("links", () => {
  beforeEach(() => {
    setAuth(TOKEN, ENTITY_ID, ENTITY_NAME);
  });

  it("all point at the Petty Cash origin lib/env.ts resolved", () => {
    for (const href of [
      links.entities(),
      links.subscriptions(),
      links.pettyCashDashboard(),
      links.pettyCashReports(ENTITY_ID),
    ]) {
      expect(href.startsWith(env.ACCOUNTS_API_URL)).toBe(true);
    }
  });

  it("lead into Minty through /enter, so a lapsed Flask session is remade on the way", () => {
    expect(links.entities()).toContain(`/entity/${ENTITY_ID}/enter`);
    expect(new URL(links.entities()).searchParams.get("next")).toBe("/entity");
    expect(new URL(links.pettyCashReports(ENTITY_ID)).searchParams.get("next")).toBe(
      `/entity/${ENTITY_ID}/petty-cash/reports`,
    );
  });

  it("have no profile link - My Profile opens only in the sidebar (@minty/shared v0.12)", () => {
    expect("profile" in links).toBe(false);
  });

  it("send Subscriptions to minty-web through Flask's login-gated re-handoff", () => {
    const next = new URL(links.subscriptions()).searchParams.get("next")!;
    expect(next).toBe("/handoff/minty-web?next=%2Fsubscription");
  });

  it("send Subscriptions straight to the handoff when no company is in the cookie", () => {
    setAuth(TOKEN, "", "");
    expect(links.subscriptions()).toBe(
      `${env.ACCOUNTS_API_URL}/handoff/minty-web?next=%2Fsubscription`,
    );
  });

  it("keep Payment Requests inside this app; Settings is the hub's Payment Settings tab", () => {
    expect(links.bills()).toBe("/entity/360812e1/olive-and-vine/payment-request");
    // through accounts-api's company address, whose hand-off opens the hub's tab (2026-11-10)
    expect(links.settings()).toBe(
      `${env.ACCOUNTS_API_URL}/entity/${ENTITY_ID}/settings/payment-request`,
    );
  });

  it("fall back to / when the cookie names no company", () => {
    // The middleware then sends `/` wherever it should go.
    setAuth(TOKEN, "", "");
    expect(links.bills()).toBe("/");
    expect(links.settings()).toBe("/");
  });
});

// Takes the path since 2026-10-12, instead of reading window.location itself: the packaged
// sidebar feeds it from this app's router (sidebarHost.usePathname), so it is a pure function.
describe("currentOf", () => {
  it("marks Bills current on the bills pages (owner, 2026-11-18), and nothing elsewhere", () => {
    expect(currentOf("/entity/360812e1/olive-and-vine/payment-request")).toBe("bills");
    expect(currentOf("/entity/360812e1/olive-and-vine/payment-request/PR-0001")).toBe("bills");
    for (const path of [
      "/entity/360812e1/olive-and-vine/settings/payment-request",
      "/landing",
      "/",
      "",
    ]) {
      expect(currentOf(path)).toBeNull();
    }
  });

  it("never reports 'profile' - that page is minty-web's, so the menu's name always opens the view", () => {
    expect(currentOf("/profile")).toBeNull();
  });
});

describe("currentToken", () => {
  it("is the token the viewer cache keys on, or empty", () => {
    expect(currentToken()).toBe("");
    setAuth(TOKEN, ENTITY_ID, ENTITY_NAME);
    expect(currentToken()).toBe(TOKEN);
  });
});

describe("mintyFetch", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    setAuth(TOKEN, ENTITY_ID, ENTITY_NAME);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks Flask with the bearer and NO X-Entity-Id", () => {
    fetchMock.mockResolvedValueOnce(answer(200, { user: { name: "Olive Vine" } }));

    return mintyFetch("/api/me/profile").then((body) => {
      expect(body).toEqual({ user: { name: "Olive Vine" } });
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${env.ACCOUNTS_API_URL}/api/me/profile`);
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe(`Bearer ${TOKEN}`);
      expect(headers.has("X-Entity-Id")).toBe(false);
      expect(headers.get("Accept")).toBe("application/json");
    });
  });

  it("carries a company as ?entity=, and leaves it off when there is none", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, {}));
    await mintyFetch("/api/me/profile", { query: { entity: ENTITY_ID } });
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `${env.ACCOUNTS_API_URL}/api/me/profile?entity=${ENTITY_ID}`,
    );

    fetchMock.mockResolvedValueOnce(answer(200, {}));
    await mintyFetch("/api/me/profile", { query: { entity: undefined } });
    expect(String(fetchMock.mock.calls[1][0])).toBe(`${env.ACCOUNTS_API_URL}/api/me/profile`);
  });

  it("sends a PATCH as JSON", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, {}));

    await mintyFetch("/api/me/profile", { method: "PATCH", json: { first_name: "Olivia" } });

    const [, init] = fetchMock.mock.calls[0];
    expect(init?.method).toBe("PATCH");
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
    expect(init?.body).toBe('{"first_name":"Olivia"}');
  });

  it("renews a nearly-expired token first, and sends the fresh one (2026-12-24)", async () => {
    const soon = tokenExpiringIn(60);
    const fresh = tokenExpiringIn(1800);
    setAuth(soon, ENTITY_ID, ENTITY_NAME);
    fetchMock.mockResolvedValueOnce(answer(200, { token: fresh }));
    fetchMock.mockResolvedValueOnce(answer(200, {}));

    await mintyFetch("/api/me/profile");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${env.ACCOUNTS_API_URL}/api/handoff/renew`);
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get("Authorization")).toBe(
      `Bearer ${fresh}`,
    );
  });

  it("hands the person over again on a 401, on the same page, with no retry", async () => {
    vi.resetModules();
    const auth = await import("@/lib/auth");
    const host = await import("@/components/ui/sidebarHost");
    const visited: string[] = [];
    auth._resetRedirectForTests((url) => visited.push(url));
    auth.setAuth(TOKEN, ENTITY_ID, ENTITY_NAME);
    window.history.replaceState(null, "", "/entity/360812e1/olive-vine/payment-request");
    fetchMock.mockResolvedValueOnce(answer(401, {}));

    await expect(host.mintyFetch("/api/me/profile")).rejects.toMatchObject({ status: 401 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(visited).toEqual(["/entity/360812e1/olive-vine/payment-request"]);
    window.history.replaceState(null, "", "/");
  });

  it("rejects a 401 it cannot cure WITHOUT clearing the session, for a decoration read", async () => {
    // The header's initials must never move the page: a lapsed token is the page's own reads'
    // business.
    fetchMock.mockResolvedValueOnce(answer(401, {}));

    const err = (await mintyFetch("/api/me/profile", { onUnauthorized: "reject" }).catch(
      (e: unknown) => e,
    )) as ApiError;

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(getAuth()?.token).toBe(TOKEN);
  });

  it("prefers the backend's own sentence over the house fallback", async () => {
    fetchMock.mockResolvedValueOnce(answer(422, { error: "That email is already in use." }));

    const err = (await mintyFetch("/api/me/profile").catch((e: unknown) => e)) as ApiError;

    expect(err.message).toBe("That email is already in use.");
  });

  it("falls back to the house line when the backend said nothing useful", async () => {
    fetchMock.mockResolvedValueOnce(answer(500, { detail: "Internal Server Error" }));

    const err = (await mintyFetch("/api/me/profile").catch((e: unknown) => e)) as ApiError;

    expect(err.message).toBe(HOUSE_FALLBACK);
  });

  it("reads an empty body as null rather than failing to parse it", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 200 }));
    await expect(mintyFetch("/api/me/profile")).resolves.toBeNull();
  });

  it("hands back text when the body is not JSON", async () => {
    fetchMock.mockResolvedValueOnce(new Response("plain words", { status: 200 }));
    await expect(mintyFetch("/api/me/profile")).resolves.toBe("plain words");
  });
});

describe("billingApiFetch", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    setAuth(TOKEN, ENTITY_ID, ENTITY_NAME);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks minty-subscription-api, not Flask and not the payment-request API", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { entities: [] }));

    await billingApiFetch("/api/me/subscriptions");

    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `${env.SUBSCRIPTION_API_URL}/api/me/subscriptions`,
    );
    expect(String(fetchMock.mock.calls[0][0])).not.toContain(env.PAYMENT_REQUEST_API_URL);
  });
});

// Logout: this app's own POST /api/v1/auth/logout (presence) first, then a top-level form POST to
// Minty's /logout - it answers a GET with 405, so never a `location` change.
describe("logOut", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    setAuth(TOKEN, ENTITY_ID, ENTITY_NAME);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("drops the presence, the cookies and the view choice, then POSTs to Minty's /logout", async () => {
    const order: string[] = [];
    fetchMock.mockImplementationOnce(async (url) => {
      order.push(`fetch ${String(url)}`);
      return answer(200, {});
    });
    const submit = vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (
      this: HTMLFormElement,
    ) {
      order.push(`${this.getAttribute("method")} ${this.getAttribute("action")}`);
    });
    localStorage.setItem("payment-request-easy-view", "easy");
    const leaving = vi.fn();

    await logOut(leaving);

    expect(leaving).toHaveBeenCalledTimes(1);
    expect(order).toEqual([
      `fetch ${env.PAYMENT_REQUEST_API_URL}/api/v1/auth/logout`,
      `POST ${MINTY_MODULE_URL}/logout`,
    ]);
    expect(fetchMock.mock.calls[0][1]?.method).toBe("POST");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(getAuth()).toBeNull();
    expect(localStorage.getItem("payment-request-easy-view")).toBeNull();
  });

  // Auto-saved drafts (owner's decisions doc L1, 2026-11-20): an explicit sign-out takes this
  // person's drafts with it - files too - while the cookies still name them; nobody else's.
  it("takes this person's auto-saved drafts with it, before the cookies go", async () => {
    fetchMock.mockResolvedValue(answer(200, {}));
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(() => {});
    const mine = draftKey(
      { userId: USER_ID, entityId: ENTITY_ID },
      "pr.bill-edit",
      "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    );
    const theirs = draftKey(
      { userId: "someone-else", entityId: ENTITY_ID },
      "pr.add-payment",
      "new",
    );
    localStorage.setItem(mine, "{}");
    localStorage.setItem(theirs, "{}");
    draftFiles.data.set(mine, [new File(["x"], "invoice.pdf")]);
    const signedInWhenCleared: boolean[] = [];
    const remove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === mine) signedInWhenCleared.push(getAuth() !== null);
      remove.call(this, key);
    });

    await logOut();

    expect(signedInWhenCleared).toEqual([true]);
    expect(localStorage.getItem(mine)).toBeNull();
    expect(draftFiles.data.has(mine)).toBe(false);
    expect(localStorage.getItem(theirs)).toBe("{}");
    expect(getAuth()).toBeNull();
  });

  it("keeps the drafts when the session ends by itself - they exist to survive that", async () => {
    _resetSessionExpiredForTests(() => {});
    const mine = draftKey({ userId: USER_ID, entityId: ENTITY_ID }, "pr.add-payment", "new");
    localStorage.setItem(mine, "{}");
    fetchMock.mockResolvedValueOnce(
      answer(401, { error: "Unauthorized", reason: "session_expired" }),
    );

    await mintyFetch("/api/me/profile", { onUnauthorized: "reject" }).catch(() => undefined);

    expect(getAuth()).toBeNull();
    expect(localStorage.getItem(mine)).toBe("{}");
    _resetSessionExpiredForTests();
  });
});
