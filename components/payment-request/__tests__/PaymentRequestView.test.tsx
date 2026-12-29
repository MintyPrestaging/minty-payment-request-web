// The list screen (components/payment-request/PaymentRequestView.tsx).
//
// The list endpoint answers with a bare array and no count, so this screen WALKS it: a hundred
// rows at a time until a short page comes back, committing as it goes so the first page paints
// without waiting for the rest. That loop is what these tests are mostly about, because it has
// three stopping conditions and getting one wrong either truncates the list or spins forever.
//
// Queries are scoped to the table (see the note at the top of PaymentRequestTable.test.tsx:
// the table and the card list both render under jsdom).

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PublishWatchProvider } from "@/components/PublishWatch";
import { ToastProvider } from "@/components/Toast";
import { PaymentRequestView } from "@/components/payment-request/PaymentRequestView";
import { ALL_STATUSES, billList, billListItem } from "@/lib/__fixtures__/bills";
import { unsignedToken } from "@/lib/__fixtures__/tokens";
import { setAuth } from "@/lib/auth";

const ENTITY_ID = "360812e1-9f3a-4c21-8e5b-1a2b3c4d5e6f";
const ENTITY_NAME = "Olive & Vine";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({ ref: "360812e1", slug: "olive-and-vine" }),
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn() }),
}));

// pdf.js wants a canvas; the attachment preview reaches for it through this.
vi.mock("@minty/shared/pdfPreview", () => ({
  PdfJsCanvasPreview: () => <div>pdf preview</div>,
}));

const fetchMock = vi.fn<typeof fetch>();

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Answers by path. `pages` is consulted in order for each `/bills/?page=N` the loop asks for,
 * so a test states the WHOLE conversation rather than queueing responses blind.
 */
function serve({
  pages = [ALL_STATUSES],
  onBills,
  route,
}: {
  pages?: unknown[][];
  onBills?: (page: number) => void;
  /** Answers a path before the defaults; undefined falls through to them. */
  route?: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined;
} = {}) {
  const billsCalls: number[] = [];
  const bankSlipCalls: string[][] = [];
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const routed = route?.(path, init);
    if (routed) return routed;
    if (path.endsWith("/auth/entitlements")) return answer(200, { billing_enabled: true });
    if (path.endsWith("/auth/entity-currency")) return answer(200, { currency_code: "HKD" });
    if (path.endsWith("/auth/xero-status")) return answer(200, { connected: true });
    if (path.endsWith("/profile/me")) return answer(200, { member_entity_ids: [ENTITY_ID] });
    if (path.includes("/payments")) return answer(200, { paid_total: "0.00", payments: [] });
    if (path.endsWith("/bills/bank-slips/")) {
      const ids = (JSON.parse(String(init?.body ?? "{}")) as { ids: string[] }).ids;
      bankSlipCalls.push(ids);
      return answer(200, { bills: ids.map((id) => ({ bill_id: id, payments: [] })) });
    }
    if (path.endsWith("/bills/")) {
      const page = Number(url.searchParams.get("page") ?? "1");
      billsCalls.push(page);
      onBills?.(page);
      return answer(200, pages[page - 1] ?? []);
    }
    return answer(200, {});
  });
  return { billsCalls, bankSlipCalls };
}

const show = (easyView = false) =>
  render(
    <ToastProvider>
      <PublishWatchProvider>
        <PaymentRequestView easyView={easyView} />
      </PublishWatchProvider>
    </ToastProvider>,
  );

const table = () => within(screen.getByRole("table"));
const bodyRows = () => screen.getByRole("table").querySelectorAll("tbody tr");

/**
 * Wait for the list to have finished loading. NOT `bodyRows().length > 0`: the loading state
 * draws five skeleton rows, so that condition is already true before a single bill has arrived.
 */
const loaded = () =>
  waitFor(() =>
    expect(screen.getByRole("table").querySelector("tbody")).toHaveAttribute("aria-busy", "false"),
  );

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  setAuth(unsignedToken({ role: "admin", system_role: "normal" }), ENTITY_ID, ENTITY_NAME);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("walking the list", () => {
  it("asks for a hundred rows at a time", async () => {
    serve();

    show();

    await loaded();
    const billsUrl = fetchMock.mock.calls
      .map(([u]) => new URL(String(u)))
      .find((u) => u.pathname.endsWith("/bills/"))!;
    expect(billsUrl.searchParams.get("page_size")).toBe("100");
  });

  it("stops at the page that comes back short", async () => {
    const { billsCalls } = serve({
      pages: [billList(100), billList(100, {}, 101), billList(3, {}, 201)],
    });

    show();

    await loaded();
    await waitFor(() => expect(billsCalls).toContain(3));
    expect(billsCalls).not.toContain(4);
  });

  it("stops rather than looping when the backend ignores the page and repeats itself", async () => {
    // A backend that returns the same hundred rows forever would otherwise be walked all the
    // way to the two-thousand-row cap.
    const same = billList(100);
    const { billsCalls } = serve({ pages: [same, same, same, same] });

    show();

    await loaded();
    expect(billsCalls).not.toContain(3);
  });

  // The currency only formats the rows' money, so its arrival redraws the rows already read
  // (TESTING 2026-12-29: the list was fetched again when it arrived - 2N requests a visit).
  it("walks the list once: the currency arriving only redraws the rows", async () => {
    const { billsCalls } = serve({
      pages: [[billListItem({ id: "b1", contact: "One Supplier", amount_due: "6000.00" })]],
    });

    show();

    await waitFor(() => expect(table().getByText("HKD 6,000.00")).toBeInTheDocument());
    expect(billsCalls).toEqual([1]);
  });
});

describe("the rows it shows", () => {
  it("are the company's payment requests, with their statuses in words", async () => {
    serve({ pages: [ALL_STATUSES] });

    show();

    await loaded();
    expect(table().getByText("Young Bros Transport")).toBeInTheDocument();
    // The API's `submitted` reads as "Payment Requested" on screen.
    expect(table().getByText("Payment Requested")).toBeInTheDocument();
    expect(table().getByText("Partially Paid")).toBeInTheDocument();
    expect(table().getByText("Paid")).toBeInTheDocument();
    expect(table().getByText("Draft")).toBeInTheDocument();
    expect(table().getByText("Returned")).toBeInTheDocument();
  });

  it("leave a voided request out until its status is asked for", async () => {
    serve({ pages: [ALL_STATUSES] });

    show();

    await loaded();
    expect(table().queryByText("Cancelled Order Inc")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Voided" }));

    await waitFor(() => expect(table().getByText("Cancelled Order Inc")).toBeInTheDocument());
  });

  it("show the amount due with the company's currency", async () => {
    serve({
      pages: [[billListItem({ id: "b1", contact: "One Supplier", amount_due: "6000.00" })]],
    });

    show();

    await waitFor(() => expect(table().getByText("HKD 6,000.00")).toBeInTheDocument());
  });

  it("say so plainly when the company has none", async () => {
    serve({ pages: [[]] });

    show();

    await waitFor(() =>
      expect(table().getByText("No payment requests match this status.")).toBeInTheDocument(),
    );
  });

  it("open the request that was clicked, at its own address", async () => {
    serve({ pages: [[billListItem({ id: "b1", contact: "One Supplier", reference: "PR-0009" })]] });
    show();
    await loaded();
    expect(bodyRows()).toHaveLength(1);

    await userEvent.click(table().getByText("One Supplier"));

    expect(push).toHaveBeenCalledWith("/entity/360812e1/olive-and-vine/payment-request/PR-0009");
  });
});

describe("a list that did not load", () => {
  it("says what went wrong in the API's own words, not 'Failed to fetch'", async () => {
    fetchMock.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/auth/entitlements")) return answer(200, { billing_enabled: true });
      if (path.endsWith("/auth/entity-currency")) return answer(200, { currency_code: "HKD" });
      if (path.endsWith("/bills/"))
        return answer(403, { detail: "You don't have access to that." });
      return answer(200, {});
    });

    show();

    expect(await screen.findByText("You don't have access to that.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("falls back to its own sentence when the failure is not the API's", async () => {
    fetchMock.mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/auth/entitlements")) return answer(200, { billing_enabled: true });
      if (path.endsWith("/auth/entity-currency")) return answer(200, { currency_code: "HKD" });
      if (path.endsWith("/bills/")) throw new TypeError("Failed to fetch");
      return answer(200, {});
    });

    show();

    expect(
      await screen.findByText("Your payments didn't come through. Mind trying again?"),
    ).toBeInTheDocument();
  });

  it("tries again when asked", async () => {
    let attempt = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (path.endsWith("/auth/entitlements")) return answer(200, { billing_enabled: true });
      if (path.endsWith("/auth/entity-currency")) return answer(200, { currency_code: "HKD" });
      if (path.includes("/payments")) return answer(200, { paid_total: "0.00", payments: [] });
      if (path.endsWith("/bills/")) {
        attempt += 1;
        if (attempt === 1) return answer(500, { detail: "boom" });
        return answer(200, [billListItem({ id: "b1", contact: "One Supplier" })]);
      }
      return answer(200, {});
    });
    show();
    await screen.findByRole("button", { name: "Retry" });

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(table().getByText("One Supplier")).toBeInTheDocument());
  });
});

describe("bank slips", () => {
  // TESTING 2026-12-29: one GET /bills/<id>/payments per row on screen, then one per payment for
  // its files - the likely source of 24 Dec's 153-184 payments reads a minute.
  it("are read for every row on screen in one request, not one per row", async () => {
    const { bankSlipCalls } = serve({ pages: [billList(3)] });

    show();

    await loaded();
    await waitFor(() => expect(bankSlipCalls).toHaveLength(1));
    expect([...bankSlipCalls[0]!].sort()).toEqual(["bill-list-1", "bill-list-2", "bill-list-3"]);
    const perBill = fetchMock.mock.calls
      .map(([u]) => new URL(String(u)).pathname)
      .filter((path) => path.includes("/payments"));
    expect(perBill).toEqual([]);
  });

  it("count a bill's files across its payments", async () => {
    serve({
      pages: [[billListItem({ id: "b1", contact: "One Supplier", status: "partially_paid" })]],
      route: (path) =>
        path.endsWith("/bills/bank-slips/")
          ? answer(200, {
              bills: [
                {
                  bill_id: "b1",
                  payments: [
                    payment("pay-2", [slip("att-2", "second.pdf"), slip("att-3", "third.pdf")]),
                    payment("pay-1", [slip("att-1", "first.pdf")]),
                  ],
                },
              ],
            })
          : undefined,
    });

    show();

    expect(
      await table().findByRole("button", { name: /View bank slip — 3 files uploaded/ }),
    ).toBeInTheDocument();
  });
});

function slip(id: string, name: string) {
  return {
    id,
    attachment_role: "bank_slip",
    sort_order: 0,
    note: "",
    created_at: "2026-10-12T02:00:00Z",
    attachment: {
      id: `f-${id}`,
      original_name: name,
      mime_type: "application/pdf",
      file_size: 10,
      file_extension: "pdf",
      storage_provider: "s3",
      created_at: "2026-10-12T02:00:00Z",
      download_url: "",
    },
  };
}

function payment(id: string, attachments: unknown[]) {
  return {
    id,
    bill_id: "b1",
    payment_date: "2026-10-12",
    payment_status: "completed",
    amount: "1.00",
    payment_method: "",
    reference_no: "",
    created_by: null,
    created_by_name: "",
    created_at: "2026-10-12T02:00:00Z",
    attachments,
  };
}

describe("bank slip counts that did not load", () => {
  it("say so instead of offering an upload, and load again when asked", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let paymentsUp = false;
      fetchMock.mockImplementation(async (input) => {
        const url = new URL(String(input));
        const path = url.pathname;
        if (path.endsWith("/auth/entitlements")) return answer(200, { billing_enabled: true });
        if (path.endsWith("/auth/entity-currency")) return answer(200, { currency_code: "HKD" });
        if (path.endsWith("/bills/bank-slips/")) {
          if (!paymentsUp) return answer(500, { detail: "boom" });
          return answer(200, {
            bills: [{ bill_id: "b1", payments: [payment("pay-1", [slip("att-1", "slip.pdf")])] }],
          });
        }
        if (path.endsWith("/bills/")) {
          return answer(200, [
            billListItem({ id: "b1", contact: "One Supplier", status: "submitted" }),
          ]);
        }
        return answer(200, {});
      });
      show();

      const retry = await table().findByRole("button", {
        name: "Bank slips didn't load for One Supplier — try again",
      });
      expect(table().queryByRole("button", { name: "Upload" })).not.toBeInTheDocument();
      expect(consoleError).toHaveBeenCalled();

      paymentsUp = true;
      await userEvent.click(retry);

      expect(
        await table().findByRole("button", { name: /View bank slip — 1 file uploaded/ }),
      ).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("the status filter", () => {
  it("asks the server for a single status rather than filtering in the browser", async () => {
    serve({ pages: [ALL_STATUSES] });
    show();
    await loaded();
    fetchMock.mockClear();

    await userEvent.click(screen.getByRole("tab", { name: "Draft" }));

    await waitFor(() => {
      const asked = fetchMock.mock.calls
        .map(([u]) => new URL(String(u)))
        .filter((u) => u.pathname.endsWith("/bills/"));
      expect(asked.some((u) => u.searchParams.get("status") === "draft")).toBe(true);
    });
  });
});

describe("a system superuser looking at a company they are not in", () => {
  it("is told the access is read-only", async () => {
    setAuth(
      unsignedToken({ role: "admin", system_role: "superadmin", is_view_only: true }),
      ENTITY_ID,
      ENTITY_NAME,
    );
    serve();

    show();

    expect(
      await screen.findByText("Read-only access — you are not a member of this entity."),
    ).toBeInTheDocument();
  });
});

describe("bulk Publish", () => {
  const KEE = billListItem({
    id: "b-kee",
    reference: "PR-0101",
    status: "submitted",
    contact: "Kee Wah",
  });
  const SAM = billListItem({
    id: "b-sam",
    reference: "PR-0102",
    status: "submitted",
    contact: "Sam's Fish",
  });
  const LEE = billListItem({
    id: "b-lee",
    reference: "PR-0103",
    status: "submitted",
    contact: "Lee Garden",
  });
  /** The bills a bulk publish sent (`POST /bills/publish/`, 2026-12-24), or null for any other call. */
  function bulkIds(path: string, init?: RequestInit): string[] | null {
    if (!/\/bills\/publish\/$/.test(path) || init?.method !== "POST") return null;
    return (JSON.parse(String(init.body)) as { bill_ids: string[] }).bill_ids;
  }
  /** The bulk 202 (in the background since 2026-12-24): every bill queued unless refused at the door. */
  function bulkAnswer(
    ids: string[],
    failed: { id: string; detail: string; status: number; code?: string; contact?: unknown }[] = [],
  ) {
    const refused = new Set(failed.map((f) => f.id));
    return answer(202, { queued: ids.filter((id) => !refused.has(id)), failed });
  }
  /** The list as the server's job left it: published, or refused with its reason. */
  const done = (row: ReturnType<typeof billListItem>, reason?: string) =>
    reason
      ? { ...row, publishing: false, publish_refused_reason: reason }
      : { ...row, published: "published", publishing: false, publish_refused_reason: null };

  async function publishThree() {
    await loaded();
    for (const name of ["Kee Wah", "Sam's Fish", "Lee Garden"]) {
      await userEvent.click(table().getByRole("checkbox", { name: `Select row ${name}` }));
    }
    await userEvent.click(screen.getByRole("button", { name: "Bulk actions, 3 selected" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Publish" }));
  }

  it("hands every bill over in one request, says the page can be left, then how they ended", async () => {
    const sent: string[][] = [];
    const noCode = "Lee Garden has no account code yet. Add one to publish it.";
    const pages: unknown[][] = [[KEE, SAM, LEE]];
    serve({
      pages,
      route: (path, init) => {
        const ids = bulkIds(path, init);
        if (!ids) return undefined;
        sent.push(ids);
        pages[0] = [done(KEE), done(SAM), done(LEE, noCode)];
        return bulkAnswer(ids);
      },
    });
    show();
    await publishThree();

    expect(await screen.findByText("2 payment requests published.")).toBeInTheDocument();
    // done: the bar is gone
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(
      await screen.findByText(
        // each refused bill named from its row (TESTING, 2026-12-24); the line break reads as a space
        `1 payment request wasn't published. Lee Garden (PR-0103): ${noCode}`,
      ),
    ).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    expect([...sent[0]].sort()).toEqual(["b-kee", "b-lee", "b-sam"]);
    // no overlay: the person can leave
    expect(screen.queryByRole("dialog")).toBeNull();
    // the refused one stays ticked, ready to try again
    expect(table().getByRole("checkbox", { name: "Select row Lee Garden" })).toBeChecked();
    expect(table().getByRole("checkbox", { name: "Select row Kee Wah" })).not.toBeChecked();
  });

  it("drops a refused bill's tick once a search hides it, so a later press can't send it again", async () => {
    const noCode = "Lee Garden has no account code yet. Add one to publish it.";
    const pages: unknown[][] = [[KEE, SAM, LEE]];
    serve({
      pages,
      route: (path, init) => {
        const ids = bulkIds(path, init);
        if (!ids) return undefined;
        pages[0] = [done(KEE), done(SAM), done(LEE, noCode)];
        return bulkAnswer(ids);
      },
    });
    show();
    await publishThree();
    await screen.findByText("2 payment requests published.");
    expect(table().getByRole("checkbox", { name: "Select row Lee Garden" })).toBeChecked();

    const search = screen.getByRole("searchbox");
    await userEvent.type(search, "Kee");
    await waitFor(() => expect(table().queryByText("Lee Garden")).toBeNull());
    await userEvent.clear(search);

    await waitFor(() =>
      expect(table().getByRole("checkbox", { name: "Select row Lee Garden" })).not.toBeChecked(),
    );
  });

  it("reads the list again while bills are publishing, until they are done", async () => {
    const pages: unknown[][] = [[KEE, SAM, LEE]];
    let reads = 0;
    serve({
      pages,
      onBills: () => {
        reads += 1;
      },
      route: (path, init) => {
        const ids = bulkIds(path, init);
        if (!ids) return undefined;
        pages[0] = [KEE, SAM, LEE].map((r) => ({ ...r, publishing: true }));
        return bulkAnswer(ids);
      },
    });
    show();
    await publishThree();
    // a progress toast with a bar; nothing covers the page
    const bar = await screen.findByRole("progressbar", { name: "Publishing to Xero" });
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "3");
    expect(screen.getByText("0 of 3 done")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByText("Publishing to Xero…").length).toBeGreaterThan(0);
    // × tucks it into a pill that opens it again
    await userEvent.click(screen.getByRole("button", { name: "Tuck away" }));
    expect(screen.queryByRole("progressbar")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Publishing to Xero, 0 of 3 done. Show progress" }),
    );
    expect(screen.getByRole("progressbar", { name: "Publishing to Xero" })).toBeInTheDocument();
    const readsWhilePublishing = reads;
    pages[0] = [done(KEE), done(SAM), done(LEE)];

    expect(
      await screen.findByText("3 payment requests published.", undefined, { timeout: 8000 }),
    ).toBeInTheDocument();
    expect(reads).toBeGreaterThan(readsWhilePublishing);
    expect(screen.queryByRole("progressbar")).toBeNull();
    const settledReads = reads;
    await new Promise((r) => setTimeout(r, 5500));
    expect(reads).toBe(settledReads); // nothing publishing: the polling stops
  }, 20000);

  it("a supplier archived in Xero is named in the one summary toast, with no dialog", async () => {
    // the user, 2026-12-11: the bill is refused (409 contact_archived); the others still publish
    const archived =
      "Kee Wah is archived in Xero, so this wasn't published. Restore it in Xero, or pick another contact, then publish again.";
    const pages: unknown[][] = [[KEE, SAM, LEE]];
    serve({
      pages,
      route: (path, init) => {
        const ids = bulkIds(path, init);
        if (!ids) return undefined;
        pages[0] = [done(KEE, archived), done(SAM), done(LEE)];
        return bulkAnswer(ids);
      },
    });
    show();
    await publishThree();

    expect(
      await screen.findByText(`1 payment request wasn't published. Kee Wah (PR-0101): ${archived}`),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("names a bill refused at the door at once, and sends nothing twice", async () => {
    const draft = "This payment request is a draft. Submit it before publishing.";
    let release: (r: Response) => void = () => undefined;
    const sent: string[][] = [];
    const pages: unknown[][] = [[KEE, SAM, LEE]];
    serve({
      pages,
      route: (path, init) => {
        const ids = bulkIds(path, init);
        if (!ids) return undefined;
        sent.push(ids);
        pages[0] = [{ ...KEE, publishing: true }, SAM, { ...LEE, publishing: true }];
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      },
    });
    show();
    await publishThree();

    // a second Bulk Publish while the first is on its way sends nothing more
    await userEvent.click(screen.getByRole("button", { name: "Bulk actions, 3 selected" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Publish" }));
    expect(sent).toHaveLength(1);

    release(bulkAnswer(sent[0], [{ id: "b-sam", detail: draft, status: 409 }]));
    expect(
      await screen.findByText(`1 payment request wasn't published. Sam's Fish (PR-0102): ${draft}`),
    ).toBeInTheDocument();
    expect(await screen.findByRole("progressbar", { name: "Publishing to Xero" })).toHaveAttribute(
      "aria-valuemax",
      "2",
    );
    expect(sent).toHaveLength(1);
  });

  it("a row's Publish covers the page, with no count, until the answer is back", async () => {
    let release: (r: Response) => void = () => undefined;
    serve({
      pages: [[KEE, SAM]],
      route: (path, init) => {
        if (bulkIds(path, init)) throw new Error("a row's Publish goes to the bill's own address");
        if (path.endsWith("/bills/b-kee/publish/") && init?.method === "POST")
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        return undefined;
      },
    });
    show();
    await loaded();
    await userEvent.click(table().getByRole("button", { name: "More options for Kee Wah" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Publish" }));

    const overlay = await screen.findByRole("dialog", { name: "Publishing to Xero..." });
    expect(within(overlay).queryByText(/ of \d+ published/)).toBeNull();
    expect(within(overlay).getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");

    release(answer(200, { ...done(KEE), restored_contacts: [{ id: "mc-kee", name: "Kee Wah" }] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Restored Kee Wah to publish.")).toBeInTheDocument();
  });

  it("a row's Publish says the API's sentence when it is refused", async () => {
    const clash =
      "Kee Wah is archived and another contact has its name. Merge them in Settings, then publish.";
    serve({
      pages: [[KEE, SAM]],
      route: (path, init) =>
        path.endsWith("/bills/b-kee/publish/") && init?.method === "POST"
          ? answer(409, { detail: clash })
          : undefined,
    });
    show();
    await loaded();
    await userEvent.click(table().getByRole("button", { name: "More options for Kee Wah" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Publish" }));

    expect(await screen.findByText(clash)).toBeInTheDocument();
  });

  it("a row's Republish says Republishing", async () => {
    const PUBLISHED = { ...KEE, published: "published" };
    let release: (r: Response) => void = () => undefined;
    serve({
      pages: [[PUBLISHED]],
      route: (path, init) => {
        if (/\/publish\/$/.test(path) && init?.method === "POST")
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        return undefined;
      },
    });
    show();
    await loaded();
    await userEvent.click(table().getByRole("button", { name: "More options for Kee Wah" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Republish" }));

    expect(
      await screen.findByRole("dialog", { name: "Republishing to Xero..." }),
    ).toBeInTheDocument();
    release(answer(200, PUBLISHED));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
