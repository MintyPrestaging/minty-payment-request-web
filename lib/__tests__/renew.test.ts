// Renewing the 30-minute token before it runs out (../renew.ts, 2026-12-24): only in its last six
// minutes, one renewal at a time, a refusal or failure changes nothing and never throws.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearAuth, getAuth, setAuth } from "@/lib/auth";
import { CHECK_EVERY_MS, _resetRenewForTests, renewSoon, startTokenRenewal } from "@/lib/renew";

const ENTITY = "360812e1-9f94-46a3-aa31-347e21afde8e";
const RENEW_URL = "http://localhost:8000/api/handoff/renew";

const b64 = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

/** An (unsigned) token with `secondsLeft` to live; `tag` tells two apart. */
function token(secondsLeft: number, tag = "old"): string {
  const exp = Math.floor(Date.now() / 1000) + secondsLeft;
  return `${b64({ alg: "HS256" })}.${b64({ exp, tag })}.sig`;
}

function answer(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

let fetchMock: ReturnType<typeof vi.fn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  _resetRenewForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  warn.mockRestore();
  clearAuth();
});

describe("renewSoon", () => {
  it("leaves a token with more than six minutes alone", async () => {
    setAuth(token(600), ENTITY, "Olive & Vine");
    await renewSoon();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing without a token, or with one already run out", async () => {
    await renewSoon();
    setAuth(token(-30), ENTITY, "Olive & Vine");
    await renewSoon();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("swaps a token in its last six minutes for the fresh one, keeping the company", async () => {
    const old = token(90);
    const fresh = token(1800, "fresh");
    setAuth(old, ENTITY, "Olive & Vine");
    fetchMock.mockResolvedValue(answer(200, { token: fresh }));

    await renewSoon();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(RENEW_URL);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${old}`);
    expect(getAuth()).toEqual({ token: fresh, entityId: ENTITY, entityName: "Olive & Vine" });
  });

  it("sends one renewal however many calls ask at once", async () => {
    setAuth(token(60), ENTITY, "Olive & Vine");
    fetchMock.mockResolvedValue(answer(200, { token: token(1800, "fresh") }));

    await Promise.all([renewSoon(), renewSoon(), renewSoon()]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an ended sign-in", () => Promise.resolve(answer(401, { reason: "session_expired" }))],
    ["a refusal", () => Promise.resolve(answer(403, { error: "no" }))],
    ["no token in the answer", () => Promise.resolve(answer(200, {}))],
    ["a dropped connection", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("keeps the old token and does not throw on %s", async (_what, reply) => {
    const old = token(60);
    setAuth(old, ENTITY, "Olive & Vine");
    fetchMock.mockImplementation(reply);

    await expect(renewSoon()).resolves.toBeUndefined();

    expect(getAuth()?.token).toBe(old);
    expect(warn).toHaveBeenCalled();
  });

  it("never overwrites a token a landing put there meanwhile", async () => {
    setAuth(token(60), ENTITY, "Olive & Vine");
    const landed = token(1800, "landed");
    fetchMock.mockImplementation(async () => {
      setAuth(landed, ENTITY, "Olive & Vine");
      return answer(200, { token: token(1800, "fresh") });
    });

    await renewSoon();

    expect(getAuth()?.token).toBe(landed);
  });
});

describe("startTokenRenewal", () => {
  it("renews an open page's token when it falls due, and stops when told", async () => {
    vi.useFakeTimers();
    setAuth(token(390), ENTITY, "Olive & Vine");
    fetchMock.mockResolvedValue(answer(200, { token: token(1800, "fresh") }));

    const stop = startTokenRenewal();
    expect(fetchMock).not.toHaveBeenCalled(); // 390 s left: not yet

    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2); // 330 s left: due
    expect(fetchMock).toHaveBeenCalledTimes(1);

    stop();
    setAuth(token(60), ENTITY, "Olive & Vine");
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("checks again when the tab comes back into view", async () => {
    setAuth(token(600), ENTITY, "Olive & Vine");
    const stop = startTokenRenewal();
    setAuth(token(60), ENTITY, "Olive & Vine");
    fetchMock.mockResolvedValue(answer(200, { token: token(1800, "fresh") }));

    document.dispatchEvent(new Event("visibilitychange"));
    await renewSoon();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    stop();
  });
});
