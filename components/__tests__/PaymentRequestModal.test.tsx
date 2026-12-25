// The Add Payment dialog (components/PaymentRequestModal.tsx).
//
// e2e/02_bill_lifecycle.spec.ts walks the happy path in a browser. What the unit layer adds is
// the refusals - every required field, one at a time - and the two ways out, Save as Draft and
// Confirm, which post to different endpoints and must not be confused.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PaymentRequestModal } from "@/components/PaymentRequestModal";
import { ToastProvider } from "@/components/Toast";
import { bill, billAttachment } from "@/lib/__fixtures__/bills";
import { SUPPLIERS } from "@/lib/__fixtures__/contacts";
import { entityBillAccounts } from "@/lib/__fixtures__/accounts";
import { moduleTokenClaims, unsignedToken } from "@/lib/__fixtures__/tokens";
import { setAuth } from "@/lib/auth";
import { ATTACHMENT_ACCEPT } from "@/lib/fileAttachmentPreview";
import { draftFiles, keptDrafts } from "@/test/draftFiles";

const ENTITY_ID = "360812e1-9f3a-4c21-8e5b-1a2b3c4d5e6f";
const ENTITY_NAME = "Olive & Vine";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ ref: "360812e1", slug: "olive-and-vine" }),
  useRouter: () => router,
}));

vi.mock("@minty/shared/pdfPreview", () => ({
  PdfJsCanvasPreview: () => <div>pdf preview</div>,
}));

const fetchMock = vi.fn<typeof fetch>();

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Posted = { path: string; body: unknown; method?: string };

function serve({
  draft,
  submit,
  currency,
  upload,
}: {
  /** `POST /bills/draft/`: Save as Draft, and Confirm's first step (2026-12-11). */
  draft?: () => Response;
  /** `PUT /bills/{id}` with `status: "submitted"`: Confirm's last step, after the uploads. */
  submit?: () => Response;
  currency?: () => Response;
  /** `POST /bills/{id}/attachments`; given the one file the call carries. */
  upload?: (file: File) => Response;
} = {}) {
  const posted: Posted[] = [];
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    if (path.endsWith("/auth/entity-currency")) {
      return (currency ?? (() => answer(200, { currency_code: "HKD" })))();
    }
    if (path.endsWith("/auth/entitlements")) return answer(200, { billing_enabled: true });
    if (path.endsWith("/profile/me")) return answer(200, { member_entity_ids: [ENTITY_ID] });
    if (path.endsWith("/entity-bill-contacts/")) return answer(200, SUPPLIERS);
    if (path.includes("/entity-bill-accounts/")) return answer(200, entityBillAccounts());
    if (path.endsWith("/bills/suggested-reference/")) return answer(200, { reference: "MBIOVI-1" });
    if (path.endsWith("/currencies/")) return answer(200, []);
    if (init?.method === "PUT" && /\/bills\/[^/]+$/.test(path)) {
      posted.push({ path, body: JSON.parse(String(init.body)), method: "PUT" });
      return (submit ?? (() => answer(200, bill({ status: "submitted" }))))();
    }
    if (init?.method === "POST") {
      // An upload's body is FormData, which only a string body could be parsed from.
      posted.push({
        path,
        body: typeof init.body === "string" ? JSON.parse(init.body) : (init.body ?? null),
      });
      if (/\/bills\/[^/]+\/attachments$/.test(path)) {
        const sent = init.body instanceof FormData ? (init.body.get("files") as File) : null;
        return (upload ?? (() => answer(201, [billAttachment()])))(sent as File);
      }
      if (path.endsWith("/bills/draft/")) return (draft ?? (() => answer(201, bill())))();
    }
    return answer(200, {});
  });
  return { posted };
}

const onClose = vi.fn();
const onConfirm = vi.fn();
const onSaveDraft = vi.fn();

const show = () =>
  render(
    <ToastProvider>
      <PaymentRequestModal open onClose={onClose} onConfirm={onConfirm} onSaveDraft={onSaveDraft} />
    </ToastProvider>,
  );

const dialog = () => screen.getAllByRole("dialog")[0];

const file = (name: string, type: string) => new File(["x"], name, { type });

/** Hand the input a file past its `accept` filter, the way a drag-drop does. */
const drop = (input: HTMLInputElement, f: File) => {
  Object.defineProperty(input, "files", { value: [f], configurable: true });
  fireEvent.change(input);
};

const filePicker = () => within(dialog()).getByLabelText("Choose files to attach");

/** The dashed box behind the (invisible, overlaid) file input. */
/** The shared upload box (the user's design, 2026-12-10). */
const dropZone = () => within(dialog()).getByRole("button", { name: "Upload an invoice" });

const attach = (f: File) =>
  userEvent.upload(within(dialog()).getByLabelText("Choose files to attach"), f);

/** The inline preview pane: found by the enlarge control it carries. */
const findPane = async () => {
  const button = await screen.findByRole("button", { name: `View full — ${"receipt.png"}` });
  return button.parentElement as HTMLElement;
};

const findViewer = async () => {
  const close = await screen.findByRole("button", { name: "Close preview" });
  return close.closest('[role="dialog"]') as HTMLElement;
};
// the form's own Confirm, never a field's "Confirm the amount" (the owner, 2026-12-02)
const confirm = () => screen.getByRole("button", { name: /^Confirm(ing…)?$/ });
const saveDraft = () => screen.getByRole("button", { name: /Save as Draft/ });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  setAuth(unsignedToken({ role: "admin", system_role: "normal" }), ENTITY_ID, ENTITY_NAME);
  serve();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the dialog", () => {
  it("is modal and has a name", () => {
    show();

    expect(dialog()).toHaveAttribute("aria-modal", "true");
    expect(dialog()).toHaveAccessibleName();
  });

  it("offers both ways out: a draft, or a submitted request", () => {
    show();

    expect(saveDraft()).toBeInTheDocument();
    expect(confirm()).toBeInTheDocument();
  });

  it("closes without saving", async () => {
    show();

    await userEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(onClose).toHaveBeenCalled();
  });

  it("marks the fields it insists on", () => {
    show();

    const required = Array.from(dialog().querySelectorAll("label"))
      .filter((l) => l.textContent?.includes("*"))
      .map((l) => l.textContent?.replace(/\s*\*$/, "").trim());
    expect(required).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Due Date"),
        expect.stringContaining("Amount"),
      ]),
    );
  });

  it("suggests a Payment No. so one need not be typed", async () => {
    show();

    await waitFor(() =>
      expect(within(dialog()).getByLabelText(/Payment No\./)).toHaveValue("MBIOVI-1"),
    );
  });

  it("prompts for a Payment No. without showing another company's (2026-12-25)", () => {
    show();

    const field = within(dialog()).getByLabelText(/Payment No\./);
    expect(field).toHaveAttribute("placeholder", "Enter a payment number");
  });
});

describe("what it refuses", () => {
  it("submits nothing at all when the form is empty", async () => {
    const { posted } = serve();
    show();

    await userEvent.click(confirm());

    expect(posted).toHaveLength(0);
  });

  it("asks for an amount", async () => {
    const { posted } = serve();
    show();

    await userEvent.click(confirm());

    expect(
      await screen.findByText("The amount is still empty. Add the amount to continue.", {
        selector: "p",
      }),
    ).toBeInTheDocument();
    expect(posted).toHaveLength(0);
  });

  it("asks for a supplier", async () => {
    serve();
    show();

    await userEvent.click(confirm());

    expect(
      await screen.findByText("The supplier is still empty. Choose a supplier to continue.", {
        selector: "p",
      }),
    ).toBeInTheDocument();
  });

  it("asks for an account code", async () => {
    serve();
    show();

    await userEvent.click(confirm());

    expect(
      await screen.findByText("The account is still empty. Choose an account to continue.", {
        selector: "p",
      }),
    ).toBeInTheDocument();
  });

  it("asks for a due date", async () => {
    serve();
    show();

    await userEvent.click(confirm());

    expect(
      await screen.findByText("The due date is still empty. Add the due date to continue.", {
        selector: "p",
      }),
    ).toBeInTheDocument();
  });

  it("refuses an amount that is not one", async () => {
    serve();
    show();
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "0");

    await userEvent.click(confirm());

    expect(
      await screen.findByText("The amount is zero. Add an amount above 0 to continue.", {
        selector: "p",
      }),
    ).toBeInTheDocument();
  });
});

describe("saving a draft", () => {
  it("posts to the draft endpoint and never submits it", async () => {
    const { posted } = serve();
    show();
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");

    await userEvent.click(saveDraft());

    await waitFor(() => expect(posted.length).toBeGreaterThan(0));
    expect(posted[0].path).toContain("/bills/draft/");
    expect(posted.every((p) => p.method !== "PUT")).toBe(true);
  });

  it("does not insist on the fields a submitted request needs", async () => {
    // A draft is a work in progress: it may be saved without a supplier or an account code.
    const { posted } = serve();
    show();
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");

    await userEvent.click(saveDraft());

    await waitFor(() => expect(posted.length).toBeGreaterThan(0));
    expect(
      screen.queryByText("The supplier is still empty. Choose a supplier to continue.", {
        selector: "p",
      }),
    ).not.toBeInTheDocument();
  });

  it("shows the API's own sentence when the draft is refused", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      serve({ draft: () => answer(500, { detail: "boom" }) });
      show();
      await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");

      await userEvent.click(saveDraft());

      // An ApiError already carries readable copy (lib/api.ts), so it is shown as it stands.
      expect(
        await screen.findByText("Something went wrong on my end. Mind trying again?"),
      ).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("falls back to its own sentence when the failure is not the API's", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      serve({
        draft: () => {
          throw new TypeError("Failed to fetch");
        },
      });
      show();
      await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");

      await userEvent.click(saveDraft());

      expect(
        await screen.findByText("That draft didn't quite save. Mind trying again?"),
      ).toBeInTheDocument();
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("uploading the invoice after the request exists", () => {
  const SENT = bill({ id: "bill-sent", reference: "PR-0100", contact: "ABC Furniture" });
  const REQUEST_PAGE = "/entity/360812e1/olive-and-vine/payment-request/PR-0100";

  /** Everything Confirm insists on, and the files to attach. */
  async function fillForConfirm(...files: File[]) {
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");
    fireEvent.change(document.getElementById("pr-invoice-date")!, {
      target: { value: "2026-03-03" },
    });
    fireEvent.change(document.getElementById("pr-due-date")!, { target: { value: "2026-03-31" } });
    await userEvent.click(document.getElementById("pr-contact")!);
    await userEvent.click(await screen.findByRole("option", { name: "ABC Furniture" }));
    await userEvent.click(document.getElementById("pr-account")!);
    await userEvent.click(await screen.findByRole("option", { name: /^429 - / }));
    await userEvent.upload(filePicker(), files);
  }

  const uploads = (posted: Posted[]) => posted.filter((p) => p.path.endsWith("/attachments"));
  const warning = () => document.querySelector('[data-toast-type="warning"]');

  beforeEach(() => {
    router.push.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 2026-11-03 walk: a new request's line was saved with the account's code and no name.
  it("sends the account's name on the line as well as its code", async () => {
    const { posted } = serve({ draft: () => answer(201, SENT) });
    show();
    await fillForConfirm(file("invoice.pdf", "application/pdf"));

    await userEvent.click(confirm());

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REQUEST_PAGE));
    const sent = posted.find((p) => p.path.endsWith("/bills/draft/"));
    expect((sent?.body as { line_items: unknown[] }).line_items[0]).toMatchObject({
      account_code: "429",
      account_name: "General Expenses",
    });
  });

  it("posts the file to the new request's attachments and opens it, with no warning", async () => {
    const { posted } = serve({ draft: () => answer(201, SENT) });
    show();
    await fillForConfirm(file("invoice.pdf", "application/pdf"));

    await userEvent.click(confirm());

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REQUEST_PAGE));
    expect(uploads(posted).map((p) => p.path)).toEqual(["/api/v1/bills/bill-sent/attachments"]);
    expect(warning()).toBeNull();
  });

  it("saves a draft, uploads, then submits it - in that order", async () => {
    const { posted } = serve({ draft: () => answer(201, SENT) });
    show();
    await fillForConfirm(file("invoice.pdf", "application/pdf"));

    await userEvent.click(confirm());

    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    expect(posted.map((p) => `${p.method ?? "POST"} ${p.path}`)).toEqual([
      "POST /api/v1/bills/draft/",
      // the server notes the files first, so one that never arrives is known (2026-12-11)
      "POST /api/v1/bills/bill-sent/attachments/expected",
      "POST /api/v1/bills/bill-sent/attachments",
      "PUT /api/v1/bills/bill-sent",
    ]);
    expect(posted[1].body).toEqual({ names: ["invoice.pdf"] });
    // the duplicate question was answered (or not needed) on the first save
    expect(posted[3].body).toEqual({ status: "submitted", confirm_duplicate: true });
    expect(router.push).toHaveBeenCalledWith(REQUEST_PAGE);
  });

  /** The files the server was told to expect, call by call. */
  const expected = (posted: Posted[]) =>
    posted.filter((p) => p.path.endsWith("/attachments/expected")).map((p) => p.body);
  /** MissingAttachmentsNotice is asked again (lib/uploadAttachments). */
  const recheck = vi.fn();
  beforeEach(() => {
    recheck.mockClear();
    window.addEventListener("prw:attachments-changed", recheck);
    return () => window.removeEventListener("prw:attachments-changed", recheck);
  });

  it("keeps it a draft when the file didn't upload, and the notice asks to upload again", async () => {
    const { posted } = serve({
      draft: () => answer(201, SENT),
      upload: () => answer(500, { detail: "boom" }),
    });
    onConfirm.mockClear();
    onSaveDraft.mockClear();
    show();
    await fillForConfirm(file("invoice.pdf", "application/pdf"));

    await userEvent.click(confirm());

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REQUEST_PAGE));
    expect(posted.some((p) => p.method === "PUT")).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onSaveDraft).toHaveBeenCalled();
    expect(expected(posted)).toEqual([{ names: ["invoice.pdf"] }]);
    expect(recheck).toHaveBeenCalled();
    // MissingAttachmentsNotice says it, not a toast
    expect(warning()).toBeNull();
  });

  it("keeps it a draft when the submit is refused, with the server's reason", async () => {
    serve({
      draft: () => answer(201, SENT),
      submit: () =>
        answer(422, {
          detail: "Add the invoice attachment before you submit this payment request.",
        }),
    });
    onConfirm.mockClear();
    show();
    await fillForConfirm(file("invoice.pdf", "application/pdf"));

    await userEvent.click(confirm());

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REQUEST_PAGE));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(warning()?.textContent).toContain(
      "Saved as a draft, but it wasn't submitted: Add the invoice attachment before you submit this payment request.",
    );
  });

  it("does the same when the server refuses the file", async () => {
    const { posted } = serve({
      draft: () => answer(201, SENT),
      upload: () => answer(422, { detail: "Files need to be under 10MB." }),
    });
    show();
    await fillForConfirm(file("invoice.pdf", "application/pdf"));

    await userEvent.click(confirm());

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REQUEST_PAGE));
    expect(posted.some((p) => p.method === "PUT")).toBe(false);
    expect(recheck).toHaveBeenCalled();
  });

  it("expects every file, and still leaves it a draft when one of several failed", async () => {
    const { posted } = serve({
      draft: () => answer(201, SENT),
      upload: (f) =>
        f.name === "second.pdf" ? answer(500, { detail: "boom" }) : answer(201, [billAttachment()]),
    });
    show();
    await fillForConfirm(
      file("first.pdf", "application/pdf"),
      file("second.pdf", "application/pdf"),
    );

    await userEvent.click(confirm());

    await waitFor(() => expect(router.push).toHaveBeenCalledWith(REQUEST_PAGE));
    expect(uploads(posted)).toHaveLength(2);
    expect(posted.some((p) => p.method === "PUT")).toBe(false);
    expect(expected(posted)).toEqual([{ names: ["first.pdf", "second.pdf"] }]);
    expect(recheck).toHaveBeenCalled();
  });

  it("opens a saved draft whose file didn't upload, so it can be added again", async () => {
    const draft = bill({ id: "bill-draft", reference: "PR-0101", status: "draft" });
    const { posted } = serve({
      draft: () => answer(201, draft),
      upload: () => answer(500, { detail: "boom" }),
    });
    show();
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");
    await attach(file("invoice.pdf", "application/pdf"));

    await userEvent.click(saveDraft());

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        "/entity/360812e1/olive-and-vine/payment-request/PR-0101",
      ),
    );
    expect(onClose).toHaveBeenCalled();
    expect(expected(posted)).toEqual([{ names: ["invoice.pdf"] }]);
    expect(recheck).toHaveBeenCalled();
  });
});

describe("the company's currency", () => {
  // lib/entityCurrency.ts caches the code for the page's life, so each case takes fresh modules.
  async function showFresh() {
    vi.resetModules();
    const [{ PaymentRequestModal: Modal }, { ToastProvider: Toasts }, { setAuth: auth }] =
      await Promise.all([
        import("@/components/PaymentRequestModal"),
        import("@/components/Toast"),
        import("@/lib/auth"),
      ]);
    auth(unsignedToken({ role: "admin", system_role: "normal" }), ENTITY_ID, ENTITY_NAME);
    render(
      <Toasts>
        <Modal open onClose={onClose} onConfirm={onConfirm} onSaveDraft={onSaveDraft} />
      </Toasts>,
    );
  }

  it("stands beside the amount", async () => {
    serve();
    await showFresh();

    await waitFor(() =>
      expect(within(dialog()).getByLabelText("Currency")).toHaveTextContent("HKD"),
    );
    expect(saveDraft()).toBeEnabled();
  });

  it("says when the company has none, and sends nothing", async () => {
    const { posted } = serve({ currency: () => answer(200, { currency_code: "" }) });
    await showFresh();

    expect(await screen.findByText(/Your entity has no currency set/)).toBeInTheDocument();
    expect(within(dialog()).getByLabelText("Currency")).toHaveTextContent("—");
    // the currency is set on the hub's General tab (2026-11-10), through accounts-api
    expect(screen.getByRole("link", { name: "Settings, under General" })).toHaveAttribute(
      "href",
      expect.stringContaining(`/entity/${ENTITY_ID}/settings/general`),
    );
    expect(confirm()).toBeDisabled();
    expect(saveDraft()).toBeDisabled();
    expect(posted).toHaveLength(0);
  });

  it("takes no point for a 0-place currency (JPY), and posts whole yen", async () => {
    const { posted } = serve({
      currency: () => answer(200, { currency_code: "JPY", decimal_places: 0 }),
    });
    await showFresh();
    await waitFor(() =>
      expect(within(dialog()).getByLabelText("Currency")).toHaveTextContent("JPY"),
    );
    const amount = within(dialog()).getByPlaceholderText("0.00");

    await userEvent.type(amount, "12.5");
    expect(amount).toHaveValue("125");

    await userEvent.clear(amount);
    await userEvent.type(amount, "1234");
    await userEvent.click(saveDraft());

    await waitFor(() => expect(posted.length).toBeGreaterThan(0));
    expect(posted[0].body).toMatchObject({ amount: "1234" });
  });

  it("tells a failed read apart from none set, and tries again", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let calls = 0;
      serve({
        currency: () =>
          ++calls === 1 ? answer(500, { detail: "boom" }) : answer(200, { currency_code: "HKD" }),
      });
      await showFresh();

      expect(await screen.findByText(/couldn.t load your entity.s currency/)).toBeInTheDocument();
      expect(saveDraft()).toBeDisabled();

      await userEvent.click(screen.getByRole("button", { name: "Try again" }));

      await waitFor(() =>
        expect(within(dialog()).getByLabelText("Currency")).toHaveTextContent("HKD"),
      );
      expect(saveDraft()).toBeEnabled();
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("the amount field", () => {
  it("takes digits and refuses the rest", async () => {
    show();
    const amount = within(dialog()).getByPlaceholderText("0.00");

    await userEvent.type(amount, "12abc34");

    expect(amount).toHaveValue("1,234");
  });

  it("refuses a twelfth integer digit rather than truncating", async () => {
    show();
    const amount = within(dialog()).getByPlaceholderText("0.00");

    await userEvent.type(amount, "123456789012");

    expect(amount).toHaveValue("12,345,678,901");
  });

  it("puts the commas in as the person types", async () => {
    show();
    const amount = within(dialog()).getByPlaceholderText("0.00");

    await userEvent.type(amount, "1234567.8");

    expect(amount).toHaveValue("1,234,567.8");
  });

  it("still posts the amount as a plain decimal string", async () => {
    const { posted } = serve();
    show();
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "1234567.5");

    await userEvent.click(saveDraft());

    await waitFor(() => expect(posted.length).toBeGreaterThan(0));
    expect(posted[0].body).toMatchObject({ amount: "1234567.50" });
  });

  it("groups the amount once the field is left", async () => {
    show();
    const amount = within(dialog()).getByPlaceholderText("0.00");

    await userEvent.type(amount, "6000");
    await userEvent.tab();

    expect(amount).toHaveValue("6,000.00");
  });
});

describe("the attachments", () => {
  it("invites a file, and names the control for a reader", () => {
    show();

    expect(within(dialog()).getByText("Upload an invoice")).toBeInTheDocument();
    expect(within(dialog()).getByLabelText("Choose files to attach")).toBeInTheDocument();
  });

  // The user, 2026-12-11: no empty preview box until there is a file to show.
  it("draws no preview until a file is attached, then previews it", async () => {
    show();
    expect(within(dialog()).queryByText(/show it here/)).toBeNull();
    await attach(file("receipt.png", "image/png"));
    expect(await findPane()).toBeInTheDocument();
  });

  // The upload is mandatory, and it used to say so only after Confirm. The marker goes up
  // front; the red border waits for a failed Confirm, like every other field here.
  it("says it is mandatory before anything is attempted", () => {
    show();

    expect(within(dialog()).getByText(/Uploaded files/)).toHaveTextContent("*");
    expect(filePicker()).toHaveAttribute("aria-required", "true");
  });

  it("is not red until Confirm has been tried", async () => {
    show();

    expect(dropZone()).not.toHaveClass("border-action-danger");
    expect(filePicker()).not.toHaveAttribute("aria-invalid");

    await userEvent.click(confirm());

    await waitFor(() => expect(dropZone()).toHaveClass("border-action-danger"));
    expect(filePicker()).toHaveAttribute("aria-invalid", "true");
  });

  it("ties the refusal to the control it is about", async () => {
    show();

    await userEvent.click(confirm());

    const message = await screen.findByText(
      "The invoice is still missing. Attach at least one file to continue.",
      { selector: "p" },
    );
    expect(filePicker()).toHaveAttribute("aria-describedby", message.id);
    expect(message.id).toBeTruthy();
  });

  it("clears the red as soon as a file arrives", async () => {
    show();
    await userEvent.click(confirm());
    await waitFor(() => expect(dropZone()).toHaveClass("border-action-danger"));

    await attach(file("receipt.png", "image/png"));

    await waitFor(() => expect(dropZone()).not.toHaveClass("border-action-danger"));
    expect(filePicker()).not.toHaveAttribute("aria-invalid");
  });

  // the user, 2026-11-24: a phone's own chooser offers the camera (no capture attribute, which
  // would skip Files and PDFs), and an iPhone HEIC is taken as it is
  it("offers the phone's camera and files, and takes an iPhone HEIC", async () => {
    show();
    const input = within(dialog()).getByLabelText("Choose files to attach");

    expect(input.getAttribute("accept")).toBe(ATTACHMENT_ACCEPT);
    expect(input).not.toHaveAttribute("capture");

    await attach(file("IMG_1.HEIC", "image/heic"));

    expect(await screen.findByRole("button", { name: "Remove IMG_1.HEIC" })).toBeInTheDocument();
  });

  it("does not offer a spreadsheet in the picker at all", async () => {
    show();
    const input = within(dialog()).getByLabelText("Choose files to attach");

    expect(input.getAttribute("accept")).not.toContain("xls");
    expect(input.getAttribute("accept")).not.toContain("excel");
    expect(input.getAttribute("accept")).not.toContain("spreadsheet");

    // The picker filters it out, so it never even reaches the handler.
    await attach(file("books.xlsx", "application/vnd.ms-excel"));

    expect(screen.queryByText("books.xlsx")).toBeNull();
  });

  it("refuses a spreadsheet dropped past the picker, without naming Excel", async () => {
    show();
    const input = within(dialog()).getByLabelText("Choose files to attach") as HTMLInputElement;

    // Drag-drop bypasses `accept`, so this is the path the error copy is actually for.
    drop(input, file("books.xlsx", "application/vnd.ms-excel"));

    const refusal = await screen.findByText(
      /^I can't open .+\. Choose a PDF, JPEG, PNG, HEIC or HTML file\.$/,
    );
    expect(refusal).toHaveTextContent(
      "I can't open books.xlsx. Choose a PDF, JPEG, PNG, HEIC or HTML file.",
    );
    expect(refusal).not.toHaveTextContent("Excel");
    expect(screen.queryByText("books.xlsx")).toBeNull();
  });
});

// A staged file is PREVIEWED IN PLACE and enlarged over the dialog. It must never leave the
// app: an anchor here was the bug (the whole pane used to be a target="_blank" link), so the
// absence of one is the thing worth asserting.
describe("previewing a staged file", () => {
  it("shows the file inline with no link out of the app", async () => {
    show();

    await attach(file("receipt.png", "image/png"));

    const pane = await findPane();
    expect(within(pane).getByAltText("receipt.png")).toBeInTheDocument();
    expect(within(pane).queryAllByRole("link")).toHaveLength(0);
    expect(pane.querySelector('[target="_blank"]')).toBeNull();
  });

  it("enlarges to a full-screen preview over the dialog", async () => {
    show();
    await attach(file("receipt.png", "image/png"));

    await userEvent.click(await screen.findByRole("button", { name: "View full — receipt.png" }));

    const viewer = await findViewer();
    expect(viewer).toHaveAttribute("aria-modal", "true");
    expect(within(viewer).getByAltText("receipt.png")).toBeInTheDocument();
    expect(within(viewer).queryAllByRole("link")).toHaveLength(0);
  });

  it("unwinds one layer per Escape: the viewer first, then the dialog", async () => {
    show();
    await attach(file("receipt.png", "image/png"));
    await userEvent.click(await screen.findByRole("button", { name: "View full — receipt.png" }));
    await findViewer();

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("button", { name: "Close preview" })).toBeNull());
    expect(screen.getByText("Add Payment Request")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("says so, rather than offering a download, for a file it cannot draw", async () => {
    show();

    await attach(file("payload.bin", "application/octet-stream"));

    // Refused at the gate - the point is that no download link appears anywhere.
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(document.querySelector("a[download]")).toBeNull();
  });
});

// A refused Confirm says each problem under its field and moves focus to the first one. No summary
// at the top (owner, 2026-12-04: it repeated the lines under the fields). A required field's label
// also says "(required)" to a screen reader; Save as Draft is never blocked (2026-11-04).
describe("a refused Confirm", () => {
  it("two or more problems: each says so under its field, no summary, focus on the first", async () => {
    serve();
    show();

    await userEvent.click(confirm());

    for (const message of [
      "The invoice is still missing. Attach at least one file to continue.",
      "The due date is still empty. Add the due date to continue.",
      "The amount is still empty. Add the amount to continue.",
      "The supplier is still empty. Choose a supplier to continue.",
      "The account is still empty. Choose an account to continue.",
    ])
      expect(await within(dialog()).findByText(message, { selector: "p" })).toBeInTheDocument();
    expect(within(dialog()).queryByText(/details need a look/)).toBeNull();
    expect(within(dialog()).queryByRole("link")).toBeNull();
    await waitFor(() => expect(document.getElementById("pr-attachments")).toHaveFocus());
  });

  it("one problem: no summary, and focus goes to that field", async () => {
    serve();
    show();
    const due = document.getElementById("pr-due-date") as HTMLInputElement;
    fireEvent.change(due, { target: { value: "2026-12-01" } });
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "120");
    await userEvent.click(document.getElementById("pr-account")!);
    await userEvent.click(await screen.findByRole("option", { name: "429 - General Expenses" }));
    await attach(file("receipt.png", "image/png"));
    await userEvent.click(confirm());

    expect(
      await screen.findByText("The supplier is still empty. Choose a supplier to continue.", {
        selector: "p",
      }),
    ).toBeInTheDocument();
    expect(within(dialog()).queryByText(/details need a look/)).toBeNull();
    await waitFor(() => expect(document.getElementById("pr-contact")).toHaveFocus());
    // focused but closed: an open list would cover the lines below it
    expect(document.getElementById("pr-contact")).toHaveAttribute("aria-expanded", "false");
  });

  it("the supplier first: its list stays closed, so the account's line still shows", async () => {
    serve();
    show();
    const due = document.getElementById("pr-due-date") as HTMLInputElement;
    fireEvent.change(due, { target: { value: "2026-12-01" } });
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "120");
    await attach(file("receipt.png", "image/png"));
    await userEvent.click(confirm());

    await waitFor(() => expect(document.getElementById("pr-contact")).toHaveFocus());
    expect(document.getElementById("pr-contact")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(
      within(dialog()).getByText("The account is still empty. Choose an account to continue.", {
        selector: "p",
      }),
    ).toBeVisible();
    // a click still opens it
    await userEvent.click(document.getElementById("pr-contact")!);
    expect(document.getElementById("pr-contact")).toHaveAttribute("aria-expanded", "true");
  });

  it("a required field's label says so to a screen reader, and its control is aria-required", () => {
    serve();
    show();
    for (const [id, name] of [
      ["pr-invoice-date", "Invoice Date (required)"],
      ["pr-due-date", "Due Date (required)"],
      ["pr-amount", "Amount (required)"],
    ]) {
      const label = document.querySelector(`label[for="${id}"]`) as HTMLElement;
      expect(
        label.textContent
          ?.replace(/\s*\*\s*/, " ")
          .replace(/\s+/g, " ")
          .trim(),
      ).toBe(name);
      expect(within(label).getByText("(required)")).toHaveClass("sr-only");
    }
    expect(document.querySelector('label[for="pr-description"]')!.textContent).not.toMatch(
      /required/,
    );
  });

  it("Save as Draft is never blocked by missing fields", async () => {
    const { posted } = serve();
    show();

    await userEvent.click(saveDraft());

    await waitFor(() => expect(posted.some((p) => p.path.endsWith("/bills/draft/"))).toBe(true));
    expect(within(dialog()).queryByText(/details need a look/)).toBeNull();
  });
});

describe("the duplicate reminder before a save (owner's decisions doc DUP1, 2026-11-19)", () => {
  const SENTENCE =
    "This looks like a bill you already have: the same date, supplier and amount. Save it anyway?";
  const DUPLICATE = {
    detail: SENTENCE,
    duplicates: [
      {
        id: "b-2",
        reference: "PR-0002",
        contact: "ABC Furniture",
        amount: "6000.00",
        invoice_date: "2026-03-03",
      },
    ],
  };
  /** The first save is the duplicate 409; every later one saves. */
  const firstAsks = () => {
    let n = 0;
    return () => (n++ === 0 ? answer(409, DUPLICATE) : answer(201, bill({ id: "bill-new" })));
  };
  const saves = (posted: Posted[], end: string) => posted.filter((p) => p.path.endsWith(end));
  const question = () => screen.findByRole("alertdialog", { name: "Save it anyway?" });

  async function fillForConfirm() {
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");
    fireEvent.change(document.getElementById("pr-invoice-date")!, {
      target: { value: "2026-03-03" },
    });
    fireEvent.change(document.getElementById("pr-due-date")!, { target: { value: "2026-03-31" } });
    await userEvent.click(document.getElementById("pr-contact")!);
    await userEvent.click(await screen.findByRole("option", { name: "ABC Furniture" }));
    await userEvent.click(document.getElementById("pr-account")!);
    await userEvent.click(await screen.findByRole("option", { name: /^429 - / }));
    await userEvent.upload(filePicker(), file("invoice.pdf", "application/pdf"));
  }

  beforeEach(() => {
    router.push.mockClear();
    onConfirm.mockClear();
    onSaveDraft.mockClear();
    onClose.mockClear();
  });

  it("Confirm asks with the API's sentence and the matching bill, and sends nothing more", async () => {
    const { posted } = serve({ draft: firstAsks() });
    show();
    await fillForConfirm();

    await userEvent.click(confirm());

    const asked = await question();
    expect(asked).toHaveTextContent(SENTENCE);
    expect(asked).toHaveTextContent("PR-0002 · ABC Furniture · HKD 6,000.00 · 03 Mar 2026");
    expect(saves(posted, "/bills/draft/")).toHaveLength(1);
    expect(saves(posted, "/attachments")).toHaveLength(0);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Save anyway sends the same body with confirm_duplicate, then carries on as a normal save", async () => {
    const { posted } = serve({ draft: firstAsks() });
    show();
    await fillForConfirm();
    await userEvent.click(confirm());

    await userEvent.click(within(await question()).getByRole("button", { name: "Save anyway" }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    const [first, second] = saves(posted, "/bills/draft/");
    expect(second.body).toEqual({ ...(first.body as object), confirm_duplicate: true });
    expect(first.body).not.toHaveProperty("confirm_duplicate");
    expect(saves(posted, "/attachments")).toHaveLength(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("Go back sends nothing, and the dialog keeps everything typed", async () => {
    const { posted } = serve({ draft: firstAsks() });
    show();
    await fillForConfirm();
    await userEvent.click(confirm());

    await userEvent.click(within(await question()).getByRole("button", { name: "Go back" }));

    expect(screen.queryByRole("alertdialog", { name: "Save it anyway?" })).toBeNull();
    expect(saves(posted, "/bills/draft/")).toHaveLength(1);
    expect(within(dialog()).getByPlaceholderText("0.00")).toHaveValue("6,000.00");
    expect(onClose).not.toHaveBeenCalled();
    expect(confirm()).toBeEnabled();
  });

  it("Escape on the question is its Go back: the form stays open", async () => {
    serve({ draft: firstAsks() });
    show();
    await fillForConfirm();
    await userEvent.click(confirm());
    await question();

    await userEvent.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("alertdialog", { name: "Save it anyway?" })).toBeNull(),
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Save as Draft asks too, and Save anyway saves the draft with confirm_duplicate", async () => {
    const { posted } = serve({ draft: firstAsks() });
    show();
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");
    await userEvent.click(saveDraft());

    await userEvent.click(within(await question()).getByRole("button", { name: "Save anyway" }));

    await waitFor(() => expect(onSaveDraft).toHaveBeenCalled());
    const drafts = saves(posted, "/bills/draft/");
    expect(drafts).toHaveLength(2);
    expect(drafts[1].body).toMatchObject({ confirm_duplicate: true });
  });

  it("another 409 (no duplicates) shows its sentence as before, with no question", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    serve({ draft: () => answer(409, { detail: "Someone else changed that first." }) });
    show();
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "6000");
    await userEvent.click(saveDraft());

    expect(await screen.findByText("Someone else changed that first.")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog", { name: "Save it anyway?" })).toBeNull();
    vi.restoreAllMocks();
  });
});

// No auto-save in Payment Request (the user, 2026-12-14): nothing typed is kept in this browser.
// A draft is only what Save as Draft writes; after a close, a reload, a closed tab or an expired
// session the next Add Payment is blank. Every deliberate close with input still asks "Leave
// without saving?" (the user, 2026-12-11), since what was typed is then gone.
describe("nothing kept in the browser", () => {
  /** Nothing about a draft is drawn: no notice, no Restore or Discard. */
  const noNotice = () => {
    expect(screen.queryByText(/unsaved changes/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
  };

  /** The page's own button, with the dialog it opens: open/closed the way the list drives it. */
  function Harness() {
    const [open, setOpen] = useState(true);
    return (
      <ToastProvider>
        <button type="button" onClick={() => setOpen(true)}>
          Add Payment
        </button>
        <PaymentRequestModal
          open={open}
          onClose={() => setOpen(false)}
          onConfirm={onConfirm}
          onSaveDraft={onSaveDraft}
        />
      </ToastProvider>
    );
  }

  const suggested = () =>
    waitFor(() => expect(within(dialog()).getByLabelText(/Payment No\./)).toHaveValue("MBIOVI-1"));
  const description = () => within(dialog()).getByPlaceholderText("Description (optional)");
  const reopen = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Add Payment" }));
    await suggested();
  };
  const leaveQuestion = () => screen.queryByRole("dialog", { name: "Leave without saving?" });

  beforeEach(() => {
    // a token naming the person and the company, as Minty mints it (what a kept copy was keyed by)
    setAuth(unsignedToken(moduleTokenClaims()), ENTITY_ID, ENTITY_NAME);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps nothing in the browser while typing, and writes nothing to the API", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { posted } = serve();
    render(<Harness />);
    await suggested();

    fireEvent.change(description(), { target: { value: "Printer paper" } });
    fireEvent.change(within(dialog()).getByPlaceholderText("0.00"), { target: { value: "4321" } });
    await userEvent.upload(filePicker(), file("invoice.pdf", "application/pdf"));
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });

    expect(keptDrafts()).toEqual([]);
    expect(draftFiles.data.size).toBe(0);
    expect(posted).toEqual([]);
  });

  it("after a reload with the dialog open, Add Payment is blank", async () => {
    render(<Harness />);
    await suggested();
    await userEvent.type(description(), "Printer paper");
    await userEvent.type(within(dialog()).getByPlaceholderText("0.00"), "4321");
    fireEvent.change(within(dialog()).getByLabelText(/Payment No\./), {
      target: { value: "INV-77" },
    });
    await userEvent.upload(filePicker(), file("invoice.pdf", "application/pdf"));
    await new Promise((r) => setTimeout(r, 2500));
    cleanup();

    render(<Harness />);
    await suggested();

    expect(description()).toHaveValue("");
    expect(within(dialog()).getByPlaceholderText("0.00")).toHaveValue("");
    expect(within(dialog()).queryByRole("button", { name: "Preview invoice.pdf" })).toBeNull();
    noNotice();
    expect(keptDrafts()).toEqual([]);
  }, 10_000);

  it("a form nobody touched closes at once, asking nothing", async () => {
    render(<Harness />);
    await suggested();

    await userEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(leaveQuestion()).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Save as Draft is the draft: the next Add Payment starts blank", async () => {
    render(<Harness />);
    await suggested();
    await userEvent.type(description(), "Printer paper");

    await userEvent.click(saveDraft());

    await waitFor(() => expect(onSaveDraft).toHaveBeenCalled());
    await reopen();
    expect(description()).toHaveValue("");
    noNotice();
    expect(keptDrafts()).toEqual([]);
  });

  // Unsaved changes (the user, 2026-12-11): the X, Escape and Cancel ask "Leave
  // without saving?" while anything is typed. Go Back stays; Discard changes closes, and the next
  // Add Payment is a new payment.
  const ways: [string, () => Promise<unknown>][] = [
    ["the X", async () => userEvent.click(screen.getByRole("button", { name: "Close" }))],
    ["Escape", async () => userEvent.keyboard("{Escape}")],
    ["Cancel", async () => userEvent.click(screen.getByRole("button", { name: "Cancel" }))],
  ];
  for (const [way, leave] of ways) {
    it(`${way} with something typed asks first; Go Back keeps it, Discard changes closes`, async () => {
      render(<Harness />);
      await suggested();
      await userEvent.type(description(), "Printer paper");

      await leave();
      const question = leaveQuestion();
      expect(question).not.toBeNull();
      expect(within(question!).getByText("You have unsaved changes.")).toBeInTheDocument();
      await userEvent.click(within(question!).getByRole("button", { name: "Go Back" }));

      expect(leaveQuestion()).toBeNull();
      expect(description()).toHaveValue("Printer paper");

      await leave();
      await userEvent.click(
        within(leaveQuestion()!).getByRole("button", { name: "Discard changes" }),
      );

      expect(screen.queryByRole("dialog")).toBeNull();
      await reopen();
      expect(description()).toHaveValue("");
      noNotice();
      expect(keptDrafts()).toEqual([]);
    });
  }

  it("a click outside the dialog neither closes it nor asks", async () => {
    // The user, 2026-12-14: only its own buttons and Escape close it.
    render(<Harness />);
    await suggested();
    await userEvent.type(description(), "Printer paper");
    expect(screen.queryByRole("button", { name: "Close dialog" })).toBeNull();
    const backdrop = dialog().parentElement!.firstElementChild!;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(leaveQuestion()).toBeNull();
    expect(description()).toHaveValue("Printer paper");
  });

  it("a Payment No. of the person's own counts as a change to ask about", async () => {
    render(<Harness />);
    await suggested();
    fireEvent.change(within(dialog()).getByLabelText(/Payment No\./), {
      target: { value: "INV-77" },
    });

    await userEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(leaveQuestion()).not.toBeNull();
  });
});
