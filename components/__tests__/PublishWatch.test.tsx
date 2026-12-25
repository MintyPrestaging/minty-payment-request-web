// A bulk publish watched on every page (components/PublishWatch.tsx, 2026-12-25): away from the
// list, the provider reads the list itself and still shows the bar and says how the bills ended.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PublishWatchProvider, usePublishWatch } from "@/components/PublishWatch";
import { ToastProvider } from "@/components/Toast";
import { billListItem } from "@/lib/__fixtures__/bills";
import { unsignedToken } from "@/lib/__fixtures__/tokens";
import { setAuth } from "@/lib/auth";

const ENTITY_ID = "360812e1-9f3a-4c21-8e5b-1a2b3c4d5e6f";
const KEY = `minty_pr_publish_watch:${ENTITY_ID}`;
const KEE = billListItem({ id: "b-kee", reference: "PR-0101", contact: "Kee Wah" });
const LEE = billListItem({ id: "b-lee", reference: "PR-0103", contact: "Lee Garden" });

const fetchMock = vi.fn<typeof fetch>();
const answer = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/** The list the server's job leaves: `rows()` is read at each call. */
function serveList(rows: () => unknown[]) {
  const calls: string[] = [];
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/bills/")) {
      calls.push(url.search);
      return answer(Number(url.searchParams.get("page") ?? "1") === 1 ? rows() : []);
    }
    return answer({});
  });
  return calls;
}

/** A page that is not the list: a button that starts watching, as the list's Bulk Publish does. */
function ElsewhereStarts({ ids }: { ids: string[] }) {
  const { watch } = usePublishWatch();
  return (
    <button type="button" onClick={() => watch(ids)}>
      Start
    </button>
  );
}

const show = (ids: string[] = []) =>
  render(
    <ToastProvider>
      <PublishWatchProvider>
        <ElsewhereStarts ids={ids} />
      </PublishWatchProvider>
    </ToastProvider>,
  );

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  setAuth(unsignedToken({ role: "admin", system_role: "normal" }), ENTITY_ID, "Olive & Vine");
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("a bulk publish away from the list", () => {
  it("shows the bar, reads the list itself, then says how the bills ended", async () => {
    let done = false;
    const noCode = "Lee Garden has no account code yet. Add one to publish it.";
    serveList(() =>
      done
        ? [
            { ...KEE, published: "published", publishing: false },
            { ...LEE, publishing: false, publish_refused_reason: noCode },
          ]
        : [
            { ...KEE, publishing: true },
            { ...LEE, publishing: true },
          ],
    );
    show(["b-kee", "b-lee"]);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));

    const bar = await screen.findByRole("progressbar", { name: "Publishing to Xero" });
    expect(bar).toHaveAttribute("aria-valuemax", "2");
    expect(bar).toHaveAttribute("aria-valuenow", "0");

    done = true;
    expect(
      await screen.findByText("1 payment request published.", undefined, { timeout: 8000 }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`1 payment request wasn't published. Lee Garden (PR-0103): ${noCode}`),
    ).toBeInTheDocument();
    // the bar goes with the run (the toasts may land one render before it)
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
  }, 15000);

  it("keeps the watched bills for this company, so a reload goes on watching", async () => {
    serveList(() => [{ ...KEE, publishing: true }]);
    show(["b-kee"]);
    await userEvent.click(screen.getByRole("button", { name: "Start" }));

    expect(JSON.parse(window.sessionStorage.getItem(KEY) ?? "null")).toEqual(["b-kee"]);
  });

  it("picks up a watch kept from before the reload", async () => {
    window.sessionStorage.setItem(KEY, JSON.stringify(["b-kee"]));
    serveList(() => [{ ...KEE, publishing: true }]);
    show();

    expect(await screen.findByRole("progressbar", { name: "Publishing to Xero" })).toHaveAttribute(
      "aria-valuemax",
      "1",
    );
  });

  it("reads nothing while nothing is watched", async () => {
    const calls = serveList(() => [KEE]);
    show();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toHaveLength(0);
  });
});
