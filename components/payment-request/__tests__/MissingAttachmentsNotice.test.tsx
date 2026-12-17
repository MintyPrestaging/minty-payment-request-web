// Some attachments didn't upload (the user, 2026-12-11): the notice names the requests whose files
// didn't arrive. Shown once per person per bill (2026-12-17): once shown, remembered in
// localStorage under the token's user_id and never shown again for that bill.
// (components/payment-request/MissingAttachmentsNotice.tsx, lib/missingAttachmentsSeen.ts,
// POST /bills/attachments-missing/)

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MissingAttachmentsNotice } from "@/components/payment-request/MissingAttachmentsNotice";
import { moduleTokenClaims, unsignedToken } from "@/lib/__fixtures__/tokens";
import { setAuth } from "@/lib/auth";
import { _resetMissingAttachmentsSeenForTests } from "@/lib/missingAttachmentsSeen";
import { announceAttachmentsChanged } from "@/lib/uploadAttachments";

const ENTITY_ID = "360812e1-9f3a-4c21-8e5b-1a2b3c4d5e6f";
const USER_ID = "070b40af-d5fc-4430-8e25-f11b3294d5f5";
const OTHER_USER_ID = "9d1c6a52-3b7e-4f08-a1d2-6e5f4c3b2a10";
const seenKey = (userId: string) => `minty:missing-attachments-seen:${userId}`;

function signInAs(userId: string) {
  setAuth(
    unsignedToken(moduleTokenClaims({ user_id: userId, role: "viewer", system_role: "normal" })),
    ENTITY_ID,
    "Olive & Vine",
  );
}
const nav = vi.hoisted(() => ({ pathname: "/entity/360812e1/olive-and-vine/payment-request" }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ ref: "360812e1", slug: "olive-and-vine" }),
  usePathname: () => nav.pathname,
}));

const fetchMock = vi.fn<typeof fetch>();
let missing: { id: string; reference: string }[] = [];

beforeEach(() => {
  missing = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    if (
      new URL(String(input)).pathname.endsWith("/bills/attachments-missing/") &&
      init?.method === "POST"
    ) {
      return new Response(JSON.stringify(missing), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  localStorage.clear();
  _resetMissingAttachmentsSeenForTests();
  nav.pathname = "/entity/360812e1/olive-and-vine/payment-request";
  signInAs(USER_ID);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const notice = () => screen.findByRole("alertdialog", { name: "Files didn't upload" });

describe("the missing-attachments notice", () => {
  it("names the request and links to its upload", async () => {
    missing = [{ id: "bill-a", reference: "MBIREB-222813101226" }];
    render(<MissingAttachmentsNotice />);

    const shown = await notice();
    expect(shown).toHaveTextContent(
      "Some attachments didn't upload for MBIREB-222813101226. Click here to upload them again.",
    );
    expect(
      within(shown).getByRole("link", { name: "Click here to upload them again." }),
    ).toHaveAttribute(
      "href",
      "/entity/360812e1/olive-and-vine/payment-request/MBIREB-222813101226?upload=1",
    );
  });

  it("lists several requests, each a link", async () => {
    missing = [
      { id: "bill-b", reference: "PR-0001" },
      { id: "bill-c", reference: "PR-0002" },
    ];
    render(<MissingAttachmentsNotice />);

    const shown = await notice();
    expect(within(shown).getByRole("link", { name: "PR-0001" })).toBeInTheDocument();
    expect(within(shown).getByRole("link", { name: "PR-0002" })).toBeInTheDocument();
  });

  it("shows nothing when every file arrived", async () => {
    render(<MissingAttachmentsNotice />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Close hides it, even on other pages", async () => {
    missing = [{ id: "bill-d", reference: "PR-0004" }];
    const { rerender } = render(<MissingAttachmentsNotice />);
    await userEvent.click(within(await notice()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    nav.pathname = "/entity/360812e1/olive-and-vine/payment-request/PR-0009";
    rerender(<MissingAttachmentsNotice />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("remembers a bill for this person as soon as it is shown", async () => {
    missing = [{ id: "bill-f", reference: "PR-0006" }];
    render(<MissingAttachmentsNotice />);

    await notice();
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(seenKey(USER_ID)) ?? "[]")).toEqual(["bill-f"]),
    );
  });

  it("never shows a bill again for this person, even after a reload", async () => {
    missing = [{ id: "bill-g", reference: "PR-0007" }];
    const first = render(<MissingAttachmentsNotice />);
    await notice();
    first.unmount();

    // A reload: the tab's memory is gone, only localStorage is left.
    _resetMissingAttachmentsSeenForTests();
    render(<MissingAttachmentsNotice />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("still shows the bill to another person in the same browser", async () => {
    missing = [{ id: "bill-h", reference: "PR-0008" }];
    const first = render(<MissingAttachmentsNotice />);
    await notice();
    first.unmount();

    signInAs(OTHER_USER_ID);
    render(<MissingAttachmentsNotice />);
    expect(await notice()).toHaveTextContent("PR-0008");
  });

  it("still shows a bill that newly has missing files, and only that one", async () => {
    missing = [{ id: "bill-i", reference: "PR-0010" }];
    const first = render(<MissingAttachmentsNotice />);
    await notice();
    first.unmount();

    missing = [
      { id: "bill-i", reference: "PR-0010" },
      { id: "bill-j", reference: "PR-0011" },
    ];
    render(<MissingAttachmentsNotice />);
    const shown = await notice();
    expect(shown).toHaveTextContent("PR-0011");
    expect(shown).not.toHaveTextContent("PR-0010");
  });

  it("keeps the last 500 bills only", async () => {
    const old = Array.from({ length: 500 }, (_, n) => `old-${n}`);
    localStorage.setItem(seenKey(USER_ID), JSON.stringify(old));
    missing = [{ id: "bill-k", reference: "PR-0012" }];
    render(<MissingAttachmentsNotice />);
    await notice();

    await waitFor(() => {
      const stored = JSON.parse(localStorage.getItem(seenKey(USER_ID)) ?? "[]") as string[];
      expect(stored).toHaveLength(500);
      expect(stored[0]).toBe("old-1");
      expect(stored.at(-1)).toBe("bill-k");
    });
  });

  it("still works, once per tab, when localStorage throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    missing = [{ id: "bill-l", reference: "PR-0013" }];
    const { unmount } = render(<MissingAttachmentsNotice />);
    expect(await notice()).toHaveTextContent("PR-0013");
    unmount();

    render(<MissingAttachmentsNotice />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks again after an upload, and shows a request that just went missing", async () => {
    render(<MissingAttachmentsNotice />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    missing = [{ id: "bill-e", reference: "PR-0005" }];
    act(() => announceAttachmentsChanged());

    expect(await notice()).toHaveTextContent("PR-0005");
  });
});
