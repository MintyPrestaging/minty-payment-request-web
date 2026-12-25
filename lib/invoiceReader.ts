/**
 * The invoice reader in the new-bill form (owner, 2026-11-04): what `POST /bills/extract/` answers
 * and how its suggestions land in PaymentRequestModal's fields - pure functions over the form's
 * values, on `@minty/shared/reader` (the rules shared with Petty Cash's receipt reader).
 *
 * A suggestion fills a field only when it is EMPTY - or still at the form's own default that the
 * person has not touched (today's invoice date, the company's default account; re-picking the same
 * value counts as touching it). A field holding the person's value keeps it, and the invoice's
 * different reading is offered in a note ("Use the value from the invoice"). The low band only
 * ever offers. Nothing is saved until Confirm or Save as Draft. The supplier and the account are
 * chosen only from the company's own lists; a supplier name that matches none goes into the
 * supplier box as typed text, so the picker's own "+ Add ... as a new supplier" offers it -
 * creating it stays the person's press. The bill number is never read (it is Minty's reference).
 */

import { formatAmount, parseAmount } from "@minty/shared/money";
import {
  createReaderLatch,
  edited as sharedEdited,
  exchangeNote,
  fillable,
  outlined,
  readerState,
  severalDocuments,
  type Band,
  type ReaderSpec,
  type ReaderState,
  type Exchange,
  type ReadField,
} from "@minty/shared/reader";

import { formatIsoDateAsDdMmmYyyy as formatDisplayDate } from "@/lib/dateDisplayFormat";

export type InvoiceSuggestions = {
  supplier?: ReadField & {
    contact_id?: string;
    detected_name?: string;
    /** The supplier's name as the invoice prints it (the user, 2026-11-23). */
    read_name?: string;
    /** The detected name signed for this company: the save sends it and the API adds the supplier. */
    new_supplier_token?: string;
  };
  account?: ReadField & { code?: string; name?: string };
  amount?: ReadField;
  /** `inferred`: the invoice lists no items, so the description was inferred (outlined to check). */
  description?: ReadField & { inferred?: boolean };
  invoice_date?: ReadField;
  /** `fallback`: no due date or terms were printed, so it is the invoice date (outlined to check). */
  due_date?: ReadField & { fallback?: boolean };
  currency?: string;
  entity_currency?: string | null;
  /** The amount was converted from the invoice's currency (owner, 2026-11-19): how. */
  exchange?: Exchange;
  /** No rate for the invoice's currency: the amount came back empty. */
  exchange_failed?: { currency?: string };
};

/**
 * Several invoices in one file - the only refusal (the user, 2026-11-25): an OK-only question,
 * nothing filled, and the file stays. The description is not mandatory.
 */
export const SEVERAL_INVOICES = severalDocuments("invoice");

/** No rate for the invoice's currency (owner, 2026-11-19): the amount is the person's to type. */
export function rateMissingText(currency: string, code: string | null | undefined): string {
  return code
    ? `I couldn't get an exchange rate for ${currency}. Enter the amount in ${code}.`
    : `I couldn't get an exchange rate for ${currency}. Enter the amount yourself.`;
}

/** A supplier the invoice names and the company lacks: added by the API when the bill is saved. */
// each answer's read (`read_id`, with suggestions), by its suggestions object - the one the reader
// hands the form - so only a read whose suggestions the form took is sent back with the bill as
// `ai_read_id` (the user, 2026-12-23: what the AI answered is kept beside what is submitted)
const READ_IDS = new WeakMap<object, string>();

/** Note an extract answer's read against its suggestions; the answer is returned as it came. */
export function rememberReadId(answer: unknown): unknown {
  if (answer && typeof answer === "object") {
    const { suggestions, read_id } = answer as { suggestions?: unknown; read_id?: unknown };
    if (suggestions && typeof suggestions === "object" && typeof read_id === "string" && read_id)
      READ_IDS.set(suggestions, read_id);
  }
  return answer;
}

/** The read these suggestions came from, or null. */
export function readIdOf(suggestions: InvoiceSuggestions): string | null {
  return READ_IDS.get(suggestions) ?? null;
}

export type NewContact = { name: string; token: string };

/** The form's values the reader may fill (the modal keeps each in its own state). */
export type InvoiceValues = {
  /** Xero ContactID ("" while a name is only typed). */
  contact: string;
  contactInput: string;
  invoiceDate: string;
  dueDate: string;
  amount: string;
  description: string;
  /** "code - name", as the account select holds it. */
  accountCode: string;
  /** The read supplier the company lacks (the user, 2026-11-23), while the box holds its name. */
  newContact?: NewContact | null;
};

/** The read supplier the save will add, while no supplier is picked and the box holds its name. */
export function readContact(values: InvoiceValues): NewContact | null {
  const read = values.newContact;
  return !values.contact && read && values.contactInput.trim() === read.name ? read : null;
}

export type InvoiceField =
  "supplier" | "invoiceDate" | "dueDate" | "amount" | "description" | "account";

export type InvoiceState = ReaderState<InvoiceValues, InvoiceField>;

/** The form's own defaults: what Clear puts back, and what counts as empty until touched. */
export type InvoiceDefaults = { invoiceDate: string; accountCode: string };

export const INVOICE_LATCH = createReaderLatch("minty.prw.invoice-reader");

// The words (Part 10 §10.25, Part 11 §11.22-11.25, Part 15 §15.14: no "AI", no confidence numbers).
// While reading: the shared reading cat's (2026-11-26).
export const USE_LABEL = "Use the value from the invoice";

export const EMPTY_INVOICE: InvoiceValues = {
  contact: "",
  contactInput: "",
  invoiceDate: "",
  dueDate: "",
  amount: "",
  description: "",
  accountCode: "",
  newContact: null,
};

export function invoiceState(values: InvoiceValues = EMPTY_INVOICE): InvoiceState {
  return readerState<InvoiceValues, InvoiceField>(values);
}

const blank = (text: string) => text.trim() === "";
const sameAmount = (a: string, b: string) =>
  Math.abs((parseAmount(a) ?? 0) - (parseAmount(b) ?? 0)) < 0.005;

/** The rules' view of the form: Clear puts a default back; the amount grouped on blur is no change. */
export function invoiceSpec(defaults: InvoiceDefaults): ReaderSpec<InvoiceValues, InvoiceField> {
  const CLEARED: Record<InvoiceField, Partial<InvoiceValues>> = {
    supplier: { contact: "", contactInput: "", newContact: null },
    invoiceDate: { invoiceDate: defaults.invoiceDate },
    dueDate: { dueDate: "" },
    amount: { amount: "" },
    description: { description: "" },
    account: { accountCode: defaults.accountCode },
  };
  return {
    touchOnSame: true,
    cleared: (field) => CLEARED[field],
    same: (field, before, after) =>
      field === "amount" &&
      !blank(before.amount) &&
      !blank(after.amount) &&
      sameAmount(before.amount, after.amount),
  };
}

/** The person changed a field: it is theirs now. */
export const edited = (
  state: InvoiceState,
  field: InvoiceField,
  patch: Partial<InvoiceValues>,
  defaults: InvoiceDefaults,
) => sharedEdited(state, field, patch, invoiceSpec(defaults), "supplier");

const hedge = (band: Band) => (band === "low" ? "might read" : "reads");

export const FIELD_NAMES: Record<InvoiceField, string> = {
  supplier: "supplier",
  invoiceDate: "invoice date",
  dueDate: "due date",
  amount: "amount",
  description: "description",
  account: "account code",
};

/**
 * The form after an answer: each applied suggestion fills its field when the field is empty or at
 * an untouched default (and marks it); a reading that differs from what is there - or a low-band
 * one - becomes a note offering it; an unmatched supplier name goes in as typed text. Previous
 * suggestions are expected to be gone already (`withoutSuggestions`).
 */
export function withInvoiceSuggestions(
  state: InvoiceState,
  s: InvoiceSuggestions,
  {
    contacts,
    accountOptions,
    decimals,
    defaults,
  }: {
    contacts: Map<string, { xero_contact_id: string; name: string }>;
    /** The account select's values ("code - name"). */
    accountOptions: string[];
    decimals: number;
    defaults: InvoiceDefaults;
  },
): InvoiceState {
  const values = { ...state.values };
  const marks = { ...state.marks };
  const notes = { ...state.notes };
  const filled: InvoiceField[] = [];
  const noted: InvoiceField[] = [];
  const currency = (s.entity_currency ?? "").trim();
  // another currency: the API converts it (owner, 2026-11-19; `exchange`). An answer in another
  // currency WITHOUT a conversion (an older API) is only offered, as before.
  const foreign = !!s.currency && !!currency && s.currency !== currency && !s.exchange;

  const offer = (
    field: InvoiceField,
    read: ReadField,
    patch: Partial<InvoiceValues>,
    shown: string,
    current: string,
    isBlank: boolean,
    atDefault: boolean,
    canFill = true,
  ) => {
    if (canFill && read.applied && fillable(state, field, isBlank, atDefault)) {
      Object.assign(values, patch);
      marks[field] = read.band;
      delete notes[field];
      filled.push(field);
    } else if (
      isBlank ||
      atDefault ||
      current.trim().toLowerCase() !== shown.trim().toLowerCase()
    ) {
      notes[field] = {
        text: isBlank
          ? `The invoice ${hedge(read.band)} ${shown}.`
          : `The invoice ${hedge(read.band)} ${shown}, not ${current}.`,
        fill: patch,
        band: read.band,
      };
      noted.push(field);
    }
  };

  // The dates (shown as the form shows them).
  for (const [field, key, read] of [
    ["invoiceDate", "invoiceDate", s.invoice_date],
    ["dueDate", "dueDate", s.due_date],
  ] as const) {
    if (!read?.value) continue;
    const current = values[key];
    const atDefault = field === "invoiceDate" && current === defaults.invoiceDate;
    if (current === read.value) continue;
    offer(
      field,
      read,
      { [key]: read.value },
      formatDisplayDate(read.value),
      current ? formatDisplayDate(current) : "",
      blank(current),
      atDefault,
    );
  }

  // The amount, in the company currency's places (converted when the invoice's was another).
  const amount = s.amount;
  const read = amount?.value ? amount.value.replace(/[^\d.-]/g, "") : "";
  const readValue = parseAmount(read) ?? 0;
  if (amount && readValue > 0 && !sameAmount(values.amount, read)) {
    const shown = formatAmount(read, decimals);
    offer(
      "amount",
      amount,
      { amount: shown },
      foreign ? `${s.currency} ${shown} (this bill is in ${currency})` : shown,
      values.amount,
      blank(values.amount),
      false,
      !foreign,
    );
  }

  // The description: filled only, never argued with (as for receipts). A converted amount this read
  // filled adds its amount and rate after it, both currencies named (owner, 2026-11-24): "Office
  // chairs (PHP 10,000.00 @ 1 HKD = 7.43 PHP)" - or the conversion alone when nothing was read.
  const description = s.description;
  const said = description?.applied && description.value ? description.value : "";
  const conversion =
    s.exchange && currency && filled.includes("amount") ? exchangeNote(s.exchange, currency) : "";
  const text = [said, conversion].filter(Boolean).join(" ");
  if (text && blank(values.description)) {
    values.description = text;
    marks.description = said ? description!.band : "medium";
    filled.push("description");
  }

  // The supplier: by its id from the company's list only; an unknown name as typed text.
  const supplier = s.supplier;
  const supplierBlank = blank(values.contact) && blank(values.contactInput);
  const known = supplier?.contact_id ? contacts.get(supplier.contact_id) : undefined;
  let detectedName: string | null = null;
  if (supplier && known) {
    const current = values.contactInput || contacts.get(values.contact)?.name || "";
    if (values.contact !== known.xero_contact_id)
      offer(
        "supplier",
        supplier,
        { contact: known.xero_contact_id, contactInput: known.name, newContact: null },
        `"${known.name}"`,
        `"${current}"`,
        supplierBlank,
        false,
      );
  } else if (supplier?.detected_name?.trim() && supplierBlank) {
    detectedName = supplier.detected_name.trim();
    values.contactInput = detectedName;
    // with the API's signed token it is a new supplier, added when the bill is saved (the user,
    // 2026-11-23) - filled and marked like any suggestion; nothing is created here
    const token = supplier.new_supplier_token ?? "";
    if (token) {
      values.newContact = { name: detectedName, token };
      marks.supplier = "medium";
      delete notes.supplier;
      filled.push("supplier");
    }
  }

  // The account: by its code from the select's own options only.
  const account = s.account;
  const option = account?.code
    ? accountOptions.find((o) => o.split(" - ")[0] === account.code)
    : undefined;
  if (account && option && values.accountCode !== option)
    offer(
      "account",
      account,
      { accountCode: option },
      `"${option}"`,
      `"${values.accountCode}"`,
      blank(values.accountCode),
      values.accountCode === defaults.accountCode,
    );

  // One announcement, not several: a live region written twice quickly may be read once.
  const parts: string[] = [];
  if (filled.length)
    parts.push(
      `Minty read the invoice and filled ${filled.length} ${filled.length === 1 ? "field" : "fields"}: ${filled.map((f) => FIELD_NAMES[f]).join(", ")}. Check them before you submit.`,
    );
  if (noted.length)
    parts.push(
      `The invoice reads differently for: ${noted.map((f) => FIELD_NAMES[f]).join(", ")}. Nothing has been changed.`,
    );
  if (detectedName) {
    // a name that ends its own sentence ("Harbour Fresh Seafood Co.") takes no second full stop
    const named = /[.!?]$/.test(detectedName) ? detectedName : `${detectedName}.`;
    parts.push(
      values.newContact
        ? `The invoice names a supplier that is not in your list: ${named} It is added as a new supplier when you save this payment.`
        : `The invoice names a supplier that is not in your list: ${named} You can add it as a new supplier.`,
    );
  }
  if (s.exchange && filled.includes("amount"))
    parts.push(
      `The amount was converted from ${s.exchange.original_currency} ${s.exchange.original_amount}.`,
    );
  if (s.exchange_failed?.currency)
    parts.push(rateMissingText(s.exchange_failed.currency, currency));

  // The outlines (the user, 2026-11-25): red where the read left a field empty (a warning only -
  // nothing is blocked by it), orange on an inferred description and its account and on a due date
  // that fell back to the invoice date. A supplier not on the list is teal like any suggestion (the
  // user, 2026-12-10): it is created on save, so there is nothing to warn about.
  const empty = (
    [
      ["supplier", blank(values.contact) && blank(values.contactInput)],
      ["invoiceDate", blank(values.invoiceDate)],
      ["dueDate", blank(values.dueDate)],
      ["amount", blank(values.amount)],
      ["description", blank(values.description)],
      ["account", blank(values.accountCode)],
    ] as const
  )
    .filter(([, isBlank]) => isBlank)
    .map(([field]) => field);
  const check: InvoiceField[] = [];
  if (s.description?.inferred) check.push("description", "account");
  if (s.due_date?.fallback && filled.includes("dueDate")) check.push("dueDate");

  return outlined(
    { ...state, values, marks, notes, detectedName, announcement: parts.join(" ") },
    { empty, check },
  );
}

/** Whether an answer showed the person anything (a filled field, a note, an offered supplier). */
export const showedAnything = (state: InvoiceState) =>
  Object.keys(state.marks).length > 0 ||
  Object.keys(state.notes).length > 0 ||
  state.detectedName !== null;
