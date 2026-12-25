"use client";

import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { UploadBox } from "@minty/shared/ui";
import { pushAppScrollLock } from "@/lib/appScrollRoot";
import { getEntityIdSnapshot } from "@/lib/auth";
import { LeaveDialog } from "@/features/subscription/components/InterruptedDialogs";
import { useEntityCurrencyState } from "@/lib/entityCurrency";
import { hubSettingsUrl } from "@/lib/mintyUrls";
import { useClientValue } from "@/lib/useClientValue";
import {
  isAllowedAttachment,
  ATTACHMENT_ACCEPT,
  ATTACHMENT_FORMATS,
} from "@/lib/fileAttachmentPreview";
import {
  AttachmentFullScreenViewer,
  FilePreviewPane,
  fileIconInfo,
  fileToPreviewItem,
} from "@/lib/filePreview";
import { saveAttachmentBlobs } from "@/lib/paymentRequestAttachmentStore";
import { parseAccountField } from "@/lib/paymentRequestBillMap";
import { ThemedSelect, type ThemedSelectOption } from "@/components/ThemedSelect";
import { RequiredMark } from "@/components/RequiredMark";

import { BillContactPicker } from "@/components/BillContactPicker";
import { focusField } from "@/lib/focusField";
import {
  ApiError,
  dedupeEntityBillContactsForPicker,
  extractInvoice,
  fetchEntityBillAccounts,
  fetchEntityBillContacts,
  fetchInvoiceReaderStatus,
  fetchSuggestedBillReference,
  isDuplicateBillReferenceError,
  saveBillDraft,
  updateBill,
} from "@/lib/api";
import type { EntityBillContact } from "@/lib/api";
import { DateTextField } from "@/components/DateTextField";
import {
  DuplicateBillQuestion,
  useDuplicateBillQuestion,
} from "@/components/payment-request/DuplicateBillDialog";
import { todayLocalISODate } from "@/lib/dateDisplayFormat";
import {
  MAX_AMOUNT_INT_DIGITS,
  amountIntegerDigits,
  cleanAmountString,
  toAmountString,
} from "@minty/shared/money";
import { useAmountInput } from "@minty/shared/amountInput";
import { ConfirmDialog } from "@/components/payment-request/ConfirmDialog";
import {
  AiCaution,
  AI_SUGGESTED_CHECK,
  convertedShortText,
  documentWarningText,
  photoQuality,
  photoQualityText,
  type DocumentWarning,
  type PhotoFinding,
  exchangeFailedOf,
  exchangeFields,
  exchangeKept,
  exchangeOf,
  type EvidenceRefusal,
  type Exchange,
  AllowanceNote,
  canRead,
  confirmed,
  ReaderNote,
  ReadFailedLine,
  ReadFailedNotice,
  readFailureText,
  outlineOf,
  outlineRing,
  IN_FIELD_CONFIRM_PADDING,
  InFieldConfirm,
  ReadingCat,
  readingCatSize,
  SuggestedLine,
  useDocumentReader,
  type ReaderStatus,
  unconfirmed,
  unconfirmedWarning,
  usedNote,
  withoutSuggestions,
} from "@minty/shared/reader";
import {
  edited,
  FIELD_NAMES,
  INVOICE_LATCH,
  invoiceSpec,
  invoiceState,
  readContact,
  readIdOf,
  rememberReadId,
  showedAnything,
  rateMissingText,
  SEVERAL_INVOICES,
  USE_LABEL,
  withInvoiceSuggestions,
  type InvoiceField,
  type InvoiceState,
  type InvoiceSuggestions,
  type InvoiceValues,
  type NewContact,
} from "@/lib/invoiceReader";
import { useCompanyPages } from "@/lib/useCompanyPages";
import { announceAttachmentsChanged, uploadEachAttachment } from "@/lib/uploadAttachments";
import { useToast } from "@/components/Toast";
import {
  ACCOUNT_EMPTY,
  AMOUNT_EMPTY,
  AMOUNT_TOO_LONG,
  AMOUNT_ZERO,
  ATTACHMENT_MISSING,
  DUE_DATE_EMPTY,
  INVOICE_DATE_EMPTY,
  SUPPLIER_EMPTY,
  filesNotOpenable,
  filesTooBig,
} from "@/lib/formMessages";
import { FileRowRemoveButton } from "@/components/payment-request/FileRowRemoveButton";

export type PaymentRequestModalProps = {
  open: boolean;
  onClose: () => void;
  onSaveDraft?: () => void;
  onCancel?: () => void;
  onConfirm?: () => void;
};

type UploadedEntry = { id: string; file: File };

const stagedEntry = (file: File): UploadedEntry => ({
  id:
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`,
  file,
});

/** The reason nothing is read once the company's AI allowance is used up. */
const ALLOWANCE_ID = "pr-ai-allowance";
/** What the upload box says Minty does with an invoice, while it can read (the user's design, 2026-12-10). */
const INVOICE_MINTY_TEXT =
  "Minty reads it and fills in the amount, supplier, dates and account code for you.";
const AI_CAUTION_ID = "pr-ai-caution";

/**
 * What the invoice reader can read: PDF, JPEG, PNG and an iPhone HEIC (the API sends the model a
 * JPEG of it; the user, 2026-11-24). The form takes HTML too, which is not read.
 */
const READABLE = /\.(pdf|jpe?g|png|hei[cf])$/i;
const isReadable = (file: File) =>
  /^(application\/pdf|image\/jpe?g|image\/png|image\/hei[cf])$/i.test(file.type) ||
  READABLE.test(file.name);

type ValidatedField =
  "billNo" | "amount" | "contact" | "accountCode" | "invoiceDate" | "dueDate" | "attachments";

/** The suggested fields in the form's order, and each one's input (the warning's Go back goes there). */
const SUGGESTED_ORDER: readonly InvoiceField[] = [
  "invoiceDate",
  "dueDate",
  "amount",
  "description",
  "supplier",
  "account",
];
const SUGGESTED_INPUT: Record<InvoiceField, string> = {
  invoiceDate: "pr-invoice-date",
  dueDate: "pr-due-date",
  amount: "pr-amount",
  description: "pr-description",
  supplier: "pr-contact",
  account: "pr-account",
};

const FIELD_ID: Record<ValidatedField, string> = {
  attachments: "pr-attachments",
  billNo: "pr-bill-no",
  invoiceDate: "pr-invoice-date",
  dueDate: "pr-due-date",
  amount: "pr-amount",
  contact: "pr-contact",
  accountCode: "pr-account",
};
/** The validated fields in the form's order: a refused Confirm focuses the first one wrong. */
const FIELD_ORDER = Object.keys(FIELD_ID) as ValidatedField[];

/** A reader field's validation key, so a field the reader fills is never left red. */
const ERROR_KEY: Record<InvoiceField, ValidatedField | null> = {
  supplier: "contact",
  invoiceDate: "invoiceDate",
  dueDate: "dueDate",
  amount: "amount",
  description: null,
  account: "accountCode",
};

/**
 * Live validation error for the amount field, or null when it's acceptable.
 * Tied to the current value so the message clears itself as soon as the amount
 * is valid again (12 or fewer digits before the decimal point).
 */
function amountLimitError(raw: string): string | null {
  if (amountIntegerDigits(cleanAmountString(raw)) > MAX_AMOUNT_INT_DIGITS) {
    return AMOUNT_TOO_LONG;
  }
  return null;
}

/** True when the field is empty (no digits entered). */
function isBlankAmount(raw: string): boolean {
  return cleanAmountString(raw) === "";
}

/** True when the amount has at least one non-zero digit (i.e. > 0). */
function isPositiveAmount(raw: string): boolean {
  const cleaned = cleanAmountString(raw);
  if (!cleaned || cleaned === ".") return false;
  return /[1-9]/.test(cleaned);
}

/** A reader field's own required-field message, if it has one (its red border wins over the outline). */
const ERROR_OF: Partial<Record<InvoiceField, ValidatedField>> = {
  supplier: "contact",
  account: "accountCode",
  amount: "amount",
  invoiceDate: "invoiceDate",
  dueDate: "dueDate",
};

function validatePaymentRequestForm(values: {
  amount: string;
  contact: string;
  accountCode: string;
  invoiceDate: string;
  dueDate: string;
  attachmentCount: number;
}): Partial<Record<ValidatedField, string>> {
  const e: Partial<Record<ValidatedField, string>> = {};
  if (isBlankAmount(values.amount)) {
    e.amount = AMOUNT_EMPTY;
  } else if (amountIntegerDigits(cleanAmountString(values.amount)) > MAX_AMOUNT_INT_DIGITS) {
    e.amount = AMOUNT_TOO_LONG;
  } else if (!isPositiveAmount(values.amount)) {
    e.amount = AMOUNT_ZERO;
  }
  if (!values.contact.trim()) {
    e.contact = SUPPLIER_EMPTY;
  }
  if (!values.accountCode.trim()) {
    e.accountCode = ACCOUNT_EMPTY;
  }
  if (!values.invoiceDate.trim()) {
    e.invoiceDate = INVOICE_DATE_EMPTY;
  }
  if (!values.dueDate.trim()) {
    e.dueDate = DUE_DATE_EMPTY;
  }
  if (values.attachmentCount < 1) {
    e.attachments = ATTACHMENT_MISSING;
  }
  return e;
}

function FieldLabel({
  htmlFor,
  children,
  required,
}: {
  htmlFor?: string;
  children: ReactNode;
  required?: boolean;
}) {
  return (
    <label
      htmlFor={htmlFor}
      className="mb-1.5 block text-[11px] font-semibold tracking-wide text-text-secondary sm:text-xs"
    >
      {children}
      {required ? <RequiredMark /> : null}
    </label>
  );
}

export function PaymentRequestModal({
  open,
  onClose,
  onSaveDraft,
  onCancel,
  onConfirm,
}: PaymentRequestModalProps) {
  const router = useRouter();
  const pages = useCompanyPages();
  const { showToast } = useToast();
  // The bill's currency is the company's; with none set (or unreadable) the form can't be sent.
  const currency = useEntityCurrencyState();
  const entityCurrency = currency.code;
  // DUP1: a save that looks like another bill asks first (Save anyway resends with the flag)
  const duplicates = useDuplicateBillQuestion<"draft" | "confirm">();
  const currencyBlocked = currency.status !== "ready";
  const entityId = useClientValue(getEntityIdSnapshot, "");
  const titleId = useId();
  const previewSubtitleId = useId();
  const attachmentsErrorId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [uploadedFiles, setUploadedFiles] = useState<UploadedEntry[]>([]);
  const [photoChecks, setPhotoChecks] = useState<ReadonlyMap<File, PhotoFinding | null>>(
    () => new Map(),
  );
  // each photo attached (picked or restored from a draft) is checked once
  const photosStarted = useRef(new WeakSet<File>());
  useEffect(() => {
    for (const { file } of uploadedFiles) {
      if (photosStarted.current.has(file)) continue;
      photosStarted.current.add(file);
      void photoQuality(file).then((finding) =>
        setPhotoChecks((prev) => new Map(prev).set(file, finding ?? null)),
      );
    }
  }, [uploadedFiles]);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const previewFile = previewFileId
    ? (uploadedFiles.find((x) => x.id === previewFileId)?.file ?? null)
    : null;
  const [billNo, setBillNo] = useState("");
  /** The person typed a Payment No. of their own (not the suggested one): a change to ask about. */
  const [billNoTouched, setBillNoTouched] = useState(false);
  /** "Leave without saving?" is open (the X, Escape or Cancel with input). */
  const [leaving, setLeaving] = useState(false);
  const requestCloseRef = useRef<() => void>(() => undefined);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  /** Xero ContactID (empty while user is typing a new name). */
  const [contact, setContact] = useState("");
  const [contactInput, setContactInput] = useState("");
  // the invoice's supplier the company lacks, added by the API when the bill is saved (2026-11-23)
  const [newContact, setNewContact] = useState<NewContact | null>(null);
  const [accountCode, setAccountCode] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  // The invoice reader (lib/invoiceReader.ts): its marks, notes and touched fields. The values stay
  // in their own states above; the reader's rules run on a snapshot of them.
  const [readerAux, setReaderAux] = useState<InvoiceState>(() => invoiceState());
  const [openedOn, setOpenedOn] = useState("");
  // The file whose read the form holds (its suggestions, or the read in flight).
  const [readFileId, setReadFileId] = useState<string | null>(null);
  // The user, 2026-11-26: the newest readable file attached is read at once (no "Read invoice"
  // button), when the API says the reader is on and the company's AI allowance (shared with Petty
  // Cash) is not used up; never the same file again (a failed read's message carries the tries)
  const [readerStatus, setReaderStatus] = useState<ReaderStatus | null>(null);
  // a file attached before the reader's status arrived: read when it does, if reading is allowed
  const pendingRead = useRef<{ id: string; file: File } | null>(null);
  // the status fetch (an effect's promise) starts that read through this - the latest render's
  // `startRead`, set below once the reader exists
  const startReadRef = useRef<(entry: { id: string; file: File }) => void>(() => undefined);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ValidatedField, string>>>({});
  /** Non-field server message (e.g. other 422 validation). */
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmSubmitting, setConfirmSubmitting] = useState(false);
  const [draftSubmitting, setDraftSubmitting] = useState(false);

  const [accountOptions, setAccountOptions] = useState<ThemedSelectOption[]>([]);

  const [contactsList, setContactsList] = useState<EntityBillContact[]>([]);
  const [contactsMap, setContactsMap] = useState<Map<string, EntityBillContact>>(new Map());

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    fetchEntityBillAccounts({ billDropdown: true })
      .then((accounts) => {
        if (cancelled) return;
        const opts: ThemedSelectOption[] = accounts
          .filter((a) => a.is_active)
          .map((a) => ({
            value: `${a.account_code} - ${a.account_name}`,
            label: `${a.account_code} - ${a.account_name}`,
          }));
        // No default account code (owner, 2026-11-18): the account starts empty.
        setAccountOptions(opts);
      })
      .catch(() => {});

    fetchEntityBillContacts()
      .then((contacts) => {
        if (cancelled) return;
        const deduped = dedupeEntityBillContactsForPicker(contacts);
        const map = new Map<string, EntityBillContact>();
        for (const c of deduped) {
          map.set(c.xero_contact_id, c);
        }
        setContactsMap(map);
        setContactsList(deduped);
      })
      .catch(() => {});

    fetchInvoiceReaderStatus()
      .then((status) => {
        if (cancelled) return;
        setReaderStatus(status);
        const waiting = pendingRead.current;
        pendingRead.current = null;
        if (waiting && canRead(status) && !INVOICE_LATCH.readerOff()) startReadRef.current(waiting);
      })
      // the status unknown: no button (the form works without the reader; the API logs its failure)
      .catch(() => {
        if (!cancelled) setReaderStatus(null);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const clearFieldError = (key: ValidatedField) => {
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const readerValues: InvoiceValues = {
    contact,
    contactInput,
    invoiceDate,
    dueDate,
    amount,
    description,
    accountCode,
    newContact,
  };
  const readContactNow = readContact(readerValues);
  const readerDefaults = { invoiceDate: openedOn, accountCode: "" };

  // The form's latest state, for the answer that arrives seconds after the read started.
  const latest = useRef({
    aux: readerAux,
    values: readerValues,
    defaults: readerDefaults,
    contactsMap,
    accountOptions,
    decimals: currency.decimals,
  });
  useEffect(() => {
    latest.current = {
      aux: readerAux,
      values: readerValues,
      defaults: readerDefaults,
      contactsMap,
      accountOptions,
      decimals: currency.decimals,
    };
  });

  /** The reader's next state: its values go into the fields, the rest into `readerAux`. */
  const applyReader = (next: InvoiceState) => {
    const v = next.values;
    setContact(v.contact);
    setContactInput(v.contactInput);
    setNewContact(v.newContact ?? null);
    setInvoiceDate(v.invoiceDate);
    setDueDate(v.dueDate);
    setAmount(v.amount);
    setDescription(v.description);
    setAccountCode(v.accountCode);
    setReaderAux(next);
    latest.current = { ...latest.current, aux: next, values: v };
    // A field holding a suggestion is never red.
    for (const field of Object.keys(next.marks) as InvoiceField[]) {
      const key = ERROR_KEY[field];
      if (key) clearFieldError(key);
    }
  };
  const readerNow = (): InvoiceState => ({ ...latest.current.aux, values: latest.current.values });

  // a read filled the form: the owner's caution stays under the fields until the bill is saved
  // (2026-11-19); dropping the read's suggestions (another or a removed file) takes it away
  const [aiFilled, setAiFilled] = useState(false);
  // an invoice in another currency (owner, 2026-11-19): the read's conversion and the figure it
  // gave - kept with the bill only while the amount still holds it - or the currency no rate was
  // found for
  const [exchange, setExchange] = useState<{ how: Exchange; converted: string } | null>(null);
  const [rateMissing, setRateMissing] = useState<string | null>(null);
  // the supplier's name as the last read invoice prints it, said beside the picked supplier
  // an invoice that isn't one record of a payment (owner, 2026-11-23): nothing filled, and the form
  // says why - a line under the upload, or an OK-only question for several invoices
  const [refused, setRefused] = useState<EvidenceRefusal | null>(null);
  // Confirm is refused while amber suggestions are not confirmed (a warning with "Confirm anyway"
  // from the owner, 2026-12-02; a block since the user, 2026-12-07): the fields it names
  const [unconfirmedAsk, setUnconfirmedAsk] = useState<InvoiceField[] | null>(null);
  // a wrong or poor invoice (the user, 2026-11-24) - warnings only, nothing is stopped: what the
  // read says it may be instead, and the free photo check (no AI) of every photo attached
  const [documentWarning, setDocumentWarning] = useState<DocumentWarning | null>(null);
  // the read the form was filled from, sent with the bill (the user, 2026-12-23: what the AI
  // answered is kept beside what is submitted); dropping the suggestions forgets it
  const [readId, setReadId] = useState<string | null>(null);
  const reader = useDocumentReader<InvoiceSuggestions>({
    field: "invoice",
    latch: INVOICE_LATCH,
    post: (form, signal) => extractInvoice(form, signal).then(rememberReadId),
    onSuggestions: (suggestions) => {
      const l = latest.current;
      const next = withInvoiceSuggestions(readerNow(), suggestions, {
        contacts: l.contactsMap,
        accountOptions: l.accountOptions.map((o) => o.value),
        decimals: l.decimals,
        defaults: l.defaults,
      });
      applyReader(next);
      setReadId(readIdOf(suggestions));
      const how = exchangeOf(suggestions);
      setExchange(
        how && suggestions.amount?.value ? { how, converted: suggestions.amount.value } : null,
      );
      const missing = exchangeFailedOf(suggestions);
      setRateMissing(missing);
      const showed = showedAnything(next) || missing !== null;
      if (showed) {
        setAiFilled(true);
        // owner, 2026-11-23: a required field the read left empty is red at once, with its
        // sentence - and no focus move (that is a refused Confirm's)
        const v = next.values;
        const empty = validatePaymentRequestForm({
          amount: v.amount,
          contact: v.contact || (readContact(v)?.name ?? ""),
          accountCode: v.accountCode,
          invoiceDate: v.invoiceDate,
          dueDate: v.dueDate,
          attachmentCount: 1,
        });
        setFieldErrors((prev) => ({ ...prev, ...empty }));
      }
      return showed;
    },
    onStatus: setReaderStatus,
    onRefused: setRefused,
    onWarning: setDocumentWarning,
  });
  const { cancel: cancelRead } = reader;
  /** Read `entry` now: the form holds its suggestions (the user, 2026-11-26: on attaching). */
  const startRead = (entry: { id: string; file: File }) => {
    setReadFileId(entry.id);
    void reader.read(entry.file);
  };
  useEffect(() => {
    startReadRef.current = startRead;
  });
  // Minty scanning (the user, 2026-12-07), drawn in the preview's place while it reads - at least
  // 3 s - with the drop zone hidden; "Minty is reading your invoice…" in a person's first day of
  // reading, "Reading…" after
  const scanning = reader.reading;
  const hasReadable = uploadedFiles.some((x) => isReadable(x.file));

  /** The person changed a reader field: it is theirs now (the field's own setter still runs). */
  const readerEdit = (field: InvoiceField, patch: Partial<InvoiceValues>) => {
    const next = edited(readerNow(), field, patch, latest.current.defaults);
    setReaderAux(next);
    latest.current = { ...latest.current, aux: next, values: next.values };
  };
  const dropSuggestions = () => {
    setRefused(null);
    setDocumentWarning(null);
    setAiFilled(false);
    setExchange(null);
    setReadId(null);
    setRateMissing(null);
    applyReader(withoutSuggestions(readerNow(), invoiceSpec(latest.current.defaults)));
  };
  const takeSuggestion = (field: InvoiceField) => applyReader(usedNote(readerNow(), field));
  const confirmSuggestion = (field: InvoiceField) => {
    applyReader(confirmed(readerNow(), field));
    // the button goes with the line: the keyboard goes to its field
    document.getElementById(SUGGESTED_INPUT[field])?.focus();
  };

  // the conversion holds while the amount is still the converted figure
  const converted =
    exchange && exchangeKept(amount ?? "", exchange.converted) ? exchange.how : null;

  // the user, 2026-12-10: Confirm sits inside the box - the account's just left of its arrow. (The
  // supplier is never orange, so it has none.)
  const confirmInField = (field: InvoiceField) =>
    (field === "invoiceDate" ||
      field === "dueDate" ||
      field === "amount" ||
      field === "description" ||
      field === "account") &&
    outlineOf(readerAux, field) === "check";
  const inFieldConfirm = (field: InvoiceField) =>
    confirmInField(field) ? (
      <InFieldConfirm
        onConfirm={() => confirmSuggestion(field)}
        confirmLabel={`Confirm the ${FIELD_NAMES[field]}`}
      />
    ) : null;
  const confirmPadding = (field: InvoiceField) =>
    confirmInField(field) ? IN_FIELD_CONFIRM_PADDING : "pr-3";

  /** Under a reader field: the suggested line with Clear, or the note offering the invoice's reading. */
  const readerExtras = (field: InvoiceField) => {
    const band = readerAux.marks[field];
    // the user, 2026-11-25: an inferred description and its account, a fallback due date - orange
    const check = outlineOf(readerAux, field) === "check";
    // every line, teal or orange, says the same (the user, 2026-12-10)
    const said = AI_SUGGESTED_CHECK;
    if (band)
      return (
        <SuggestedLine
          id={`pr-${field}-suggested`}
          tone={check ? "check" : "suggested"}
          text={
            field === "amount" && converted
              ? `${said} ${convertedShortText(converted, entityCurrency)}.`
              : said
          }
          // only on an amber line, where the read is unsure (the owner, 2026-12-02)
          onConfirm={check ? () => confirmSuggestion(field) : undefined}
          confirmLabel={`Confirm the ${FIELD_NAMES[field]}`}
          confirmInField={confirmInField(field)}
        />
      );
    const note = readerAux.notes[field];
    return note ? (
      <ReaderNote text={note.text} action={USE_LABEL} onAction={() => takeSuggestion(field)} />
    ) : null;
  };
  // the read's outline (the user, 2026-11-25): teal suggested, orange to check, red left empty -
  // the red is a warning only, and gives way to a required field's own red border and sentence
  const ring = (field: InvoiceField) => {
    const error = ERROR_OF[field];
    const outline = error && fieldErrors[error] ? "" : outlineRing(readerAux, field);
    return outline ? ` ${outline}` : "";
  };
  const describedBy = (field: InvoiceField) =>
    readerAux.marks[field] ? `pr-${field}-suggested` : undefined;

  // Commas as the person types, places padded on blur (@minty/shared/amountInput). The 12-digit
  // error shows only while it applies and clears the moment the amount is valid again.
  const amountInput = useAmountInput({
    value: amount ?? "",
    decimals: currency.decimals,
    onValue: (value) => {
      setAmount(value);
      readerEdit("amount", { amount: value });
      const err = amountLimitError(value);
      if (err) {
        setFieldErrors((prev) => ({ ...prev, amount: err }));
      } else {
        clearFieldError("amount");
      }
    },
  });

  useEffect(() => {
    if (!open) return;
    return pushAppScrollLock();
  }, [open]);

  useEffect(() => {
    if (!previewFile) {
      setPreviewObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(previewFile);
    setPreviewObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [previewFile]);

  useEffect(() => {
    if (previewFileId && !uploadedFiles.some((x) => x.id === previewFileId)) {
      setPreviewFileId(null);
    }
  }, [uploadedFiles, previewFileId]);

  useEffect(() => {
    if (!open) {
      setPreviewFileId(null);
      setViewerOpen(false);
      // The modal returns null when closed but stays mounted: a read in flight goes here.
      cancelRead();
    }
  }, [open, cancelRead]);

  // Two levels, not three: when the full-screen viewer is up it swallows Escape itself in the
  // capture phase (AttachmentFullScreenViewer), so this handler never sees the keystroke that
  // closes it. Do not add a `viewerOpen` branch here.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // the duplicate question is open: Escape is its Go back, and the form stays as typed
      if (duplicates.asking) return;
      // "Leave without saving?" is open: Escape is its Go Back (the question's own)
      if (leaving) return;
      if (previewFileId) {
        setPreviewFileId(null);
        return;
      }
      requestCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, previewFileId, duplicates.asking, leaving]);

  useEffect(() => {
    if (!open) return;
    setFieldErrors({});
    setFormError(null);
    setAmount("");
    setContact("");
    setContactInput("");
    setNewContact(null);
    setAccountCode("");
    const today = todayLocalISODate();
    setInvoiceDate(today);
    setOpenedOn(today);
    setDueDate("");
    setReaderAux(invoiceState());
    setReadFileId(null);
    pendingRead.current = null;
    setAiFilled(false);
    setRefused(null);
    setDocumentWarning(null);
    setExchange(null);
    setRateMissing(null);
    setBillNo("");
    setBillNoTouched(false);
    setDescription("");
    setUploadedFiles([]);
    setPreviewFileId(null);
    let cancelled = false;
    fetchSuggestedBillReference()
      .then((r) => {
        if (!cancelled) setBillNo(r.reference);
      })
      .catch(() => {
        if (!cancelled) setBillNo("");
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setConfirmSubmitting(false);
      setDraftSubmitting(false);
    }
  }, [open]);

  /** Files picked or dropped on the box: checked, then added (and the newest readable one read). */
  const addFiles = (list: File[]) => {
    if (!list.length) return;
    const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
    const oversized = Array.from(list).filter((file) => file.size > MAX_FILE_SIZE);
    if (oversized.length > 0) {
      setFieldErrors((prev) => ({
        ...prev,
        attachments: filesTooBig(oversized.map((f) => f.name)),
      }));
      return;
    }
    const disallowed = Array.from(list).filter((file) => !isAllowedAttachment(file));
    if (disallowed.length > 0) {
      setFieldErrors((prev) => ({
        ...prev,
        attachments: filesNotOpenable(disallowed.map((f) => f.name)),
      }));
      return;
    }
    // Staged and uploaded exactly as chosen: no shrinking, no conversion (owner, 2026-11-04).
    const added = Array.from(list).map(stagedEntry);

    setUploadedFiles((prev) => [...prev, ...added]);
    setPreviewFileId(added[added.length - 1]?.id ?? null);
    clearFieldError("attachments");
    // The newest readable file just added is read at once (the user, 2026-11-26; it replaced the
    // owner's 2026-11-18 "Read invoice" press); the previous read's suggestions go (what was typed
    // stays). Used up or switched off: attached, not read. Before the status arrives: read then.
    const newest = [...added].reverse().find((x) => isReadable(x.file));
    if (newest) {
      cancelRead();
      dropSuggestions();
      setReadFileId(null);
      pendingRead.current = null;
      if (readerStatus === null) pendingRead.current = newest;
      else if (canRead(readerStatus) && !INVOICE_LATCH.readerOff()) startRead(newest);
    }
  };

  const handleFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(e.target.files ?? []));
    e.target.value = "";
  };

  const removeFile = (entryId: string) => {
    setUploadedFiles((prev) => prev.filter((x) => x.id !== entryId));
    if (pendingRead.current?.id === entryId) pendingRead.current = null;
    if (entryId === readFileId) {
      cancelRead();
      dropSuggestions();
      setReadFileId(null);
    }
  };

  const refetchEntityBillContacts = async (ensureMerged?: EntityBillContact) => {
    const list = await fetchEntityBillContacts();
    const mergedId = (ensureMerged?.xero_contact_id || "").trim().toUpperCase();
    let merged =
      ensureMerged &&
      mergedId &&
      !list.some((c) => (c.xero_contact_id || "").trim().toUpperCase() === mergedId)
        ? [...list, ensureMerged]
        : list;
    merged = dedupeEntityBillContactsForPicker(
      [...merged].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
    );
    const map = new Map<string, EntityBillContact>();
    for (const c of merged) {
      map.set(c.xero_contact_id, c);
    }
    setContactsMap(map);
    setContactsList(merged);
  };

  // Anything typed or attached since the dialog opened (the suggested Payment No. and today's
  // invoice date are not changes): closing then asks "Leave without saving?".
  const hasInput =
    billNoTouched ||
    invoiceDate !== openedOn ||
    dueDate !== "" ||
    (amount ?? "") !== "" ||
    description.trim() !== "" ||
    contact !== "" ||
    contactInput.trim() !== "" ||
    accountCode !== "" ||
    uploadedFiles.length > 0;

  const handleSaveDraft = async () => {
    const confirmDuplicate = duplicates.confirmed();
    if (draftSubmitting || currencyBlocked) return;
    cancelRead();
    setFieldErrors({});
    setFormError(null);
    setDraftSubmitting(true);
    try {
      const amountStr = toAmountString(amount, currency.decimals);
      const { account_code: acctCode, account_name: acctName } = parseAccountField(accountCode);

      const selectedContact = contactsMap.get(contact);
      const contactName = selectedContact?.name ?? contact;
      const bill = await saveBillDraft({
        contact: (readContactNow?.name ?? contactName) || undefined,
        xero_contact_id: selectedContact?.xero_contact_id || undefined,
        new_contact_token: readContactNow?.token,
        ai_read_id: readId ?? undefined,
        description: description || undefined,
        amount: amountStr,
        currency_code: entityCurrency,
        exchange: converted ? exchangeFields(converted) : undefined,
        invoice_date: invoiceDate || undefined,
        due_date: dueDate || undefined,
        reference: billNo || undefined,
        confirm_duplicate: confirmDuplicate || undefined,
        xero_account_code: acctCode || undefined,
        line_items:
          acctCode || description || isPositiveAmount(amount)
            ? [
                {
                  description: description || undefined,
                  quantity: 1,
                  unit_amount: amountStr,
                  line_amount: amountStr,
                  account_code: acctCode || undefined,
                  account_name: acctName || undefined,
                },
              ]
            : undefined,
      });

      const notUploaded = await uploadEachAttachment(
        bill.id,
        uploadedFiles.map((x) => x.file),
      );

      try {
        await saveAttachmentBlobs(
          bill.id,
          uploadedFiles.map((x) => x.file),
        );
      } catch (e) {
        console.error("Could not store attachments for preview:", e);
      }

      onSaveDraft?.();
      onClose();
      if (notUploaded.length > 0) {
        // The draft exists; only the file is missing - open it. The server has it on record, so
        // MissingAttachmentsNotice asks to upload it again (the user, 2026-12-11).
        announceAttachmentsChanged();
        router.push(pages.request(bill.id, bill.reference));
      }
    } catch (err) {
      if (duplicates.ask(err, "draft")) return;
      console.error("Failed to save draft:", err);
      if (isDuplicateBillReferenceError(err)) {
        setFieldErrors({ billNo: err.message });
      } else if (err instanceof ApiError && err.status === 422) {
        setFormError(err.message);
      } else {
        setFormError(
          err instanceof ApiError
            ? err.message
            : "That draft didn't quite save. Mind trying again?",
        );
      }
    } finally {
      setDraftSubmitting(false);
    }
  };

  // Unsaved changes (the user, 2026-12-11): the X, Escape and Cancel close at once
  // when nothing was typed, and otherwise ask "Leave without saving?". Go Back stays; Discard
  // changes closes. Nothing is kept in the browser (the user, 2026-12-14: no auto-save in
  // Payment Request), so every Add Payment - after a close, a reload or a closed tab - is blank.
  const discardAndClose = () => {
    setLeaving(false);
    onCancel?.();
    onClose();
  };
  const requestClose = () => {
    if (hasInput) setLeaving(true);
    else discardAndClose();
  };
  requestCloseRef.current = requestClose;

  // `suggestionsConfirmed`: the refusal's Confirm all has just confirmed them (not yet rendered)
  const handleConfirm = async ({ suggestionsConfirmed = false } = {}) => {
    const confirmDuplicate = duplicates.confirmed();
    if (currencyBlocked) return;
    cancelRead();
    const next = validatePaymentRequestForm({
      amount,
      contact: contact || (readContactNow ? readContactNow.name : ""),
      accountCode,
      invoiceDate,
      dueDate,
      attachmentCount: uploadedFiles.length,
    });
    if (Object.keys(next).length > 0) {
      setFieldErrors(next);
      // Each problem says so under its field, and focus goes to the first (no summary at the
      // top: owner, 2026-12-04).
      const first = FIELD_ORDER.find((key) => next[key]);
      if (first) setTimeout(() => focusField(FIELD_ID[first]), 0);
      return;
    }
    setFieldErrors({});
    setFormError(null);
    if (confirmSubmitting) return;
    // amber suggestions not confirmed: refused, every time (the user, 2026-12-07); a draft never is
    const open = suggestionsConfirmed ? [] : unconfirmed(readerAux, SUGGESTED_ORDER);
    if (open.length > 0) {
      setUnconfirmedAsk(open);
      return;
    }
    setConfirmSubmitting(true);
    try {
      const amountStr = toAmountString(amount, currency.decimals) ?? "0";
      const { account_code: acctCode, account_name: acctName } = parseAccountField(accountCode);

      const selectedContact = contactsMap.get(contact);
      const contactName = selectedContact?.name ?? contact;
      // Saved as a draft, the files uploaded, and only then submitted (the user, 2026-12-11): an
      // upload that dies can no longer leave a "Payment Requested" without its invoice - the API
      // refuses that move without a file, and the person is left with the draft to finish.
      const bill = await saveBillDraft({
        contact: readContactNow?.name ?? contactName,
        xero_contact_id: selectedContact?.xero_contact_id || undefined,
        new_contact_token: readContactNow?.token,
        ai_read_id: readId ?? undefined,
        description,
        amount: amountStr,
        currency_code: entityCurrency,
        exchange: converted ? exchangeFields(converted) : undefined,
        invoice_date: invoiceDate || undefined,
        due_date: dueDate || undefined,
        reference: billNo,
        confirm_duplicate: confirmDuplicate || undefined,
        xero_account_code: acctCode || undefined,
        line_items: [
          {
            description,
            quantity: 1,
            unit_amount: amountStr,
            line_amount: amountStr,
            account_code: acctCode,
            account_name: acctName,
          },
        ],
      });

      const notUploaded = await uploadEachAttachment(
        bill.id,
        uploadedFiles.map((x) => x.file),
      );

      try {
        await saveAttachmentBlobs(
          bill.id,
          uploadedFiles.map((x) => x.file),
        );
      } catch (e) {
        console.error("Could not store attachments for preview:", e);
      }

      const keptAsDraft = (why: string) => {
        onSaveDraft?.();
        onClose();
        showToast(why, "warning");
        router.push(pages.request(bill.id, bill.reference));
      };
      if (notUploaded.length > 0) {
        // still a draft, and MissingAttachmentsNotice asks to upload it again (2026-12-11)
        announceAttachmentsChanged();
        onSaveDraft?.();
        onClose();
        router.push(pages.request(bill.id, bill.reference));
        return;
      }
      try {
        // the duplicate question was asked (or wasn't needed) on the draft save just now
        await updateBill(bill.id, { status: "submitted", confirm_duplicate: true });
      } catch (e) {
        console.error("Saved as a draft but not submitted:", e);
        keptAsDraft(
          e instanceof ApiError
            ? `Saved as a draft, but it wasn't submitted: ${e.message}`
            : "Saved as a draft, but it wasn't submitted. Open it and submit again.",
        );
        return;
      }
      onConfirm?.();
      onClose();
      router.push(pages.request(bill.id, bill.reference));
    } catch (err) {
      if (duplicates.ask(err, "confirm")) return;
      console.error("Failed to create bill:", err);
      if (isDuplicateBillReferenceError(err)) {
        setFieldErrors({ billNo: err.message });
      } else if (err instanceof ApiError && err.status === 422) {
        setFormError(err.message);
      } else {
        setFormError(
          err instanceof ApiError
            ? err.message
            : "That payment didn't quite go through. Mind trying again?",
        );
      }
    } finally {
      setConfirmSubmitting(false);
    }
  };

  if (!open) return null;

  // the refusal on Confirm while amber suggestions are not confirmed (the user, 2026-12-07; Go back /
  // Confirm all since 2026-12-09, Confirm all sends since 12-11)
  const askWords = unconfirmedAsk
    ? unconfirmedWarning(
        "invoice",
        unconfirmedAsk.map((f) => FIELD_NAMES[f]),
        "confirm the payment request",
      )
    : null;

  return createPortal(
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center overflow-clip overscroll-none p-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] sm:p-4 md:p-6"
      role="presentation"
    >
      {/* A click on the backdrop never closes it (the user, 2026-12-14); Escape and its buttons do. */}
      <div aria-hidden="true" className="absolute inset-0 bg-overlay-scrim backdrop-blur-[1px]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={previewFile ? previewSubtitleId : undefined}
        className="relative z-[1] flex max-h-[min(100dvh-1rem,880px)] w-full min-w-0 max-w-[520px] flex-col rounded-xl bg-surface-card shadow-xl ring-1 ring-border-subtle sm:max-h-[min(92dvh,880px)] sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle px-4 pb-3 pt-4 sm:gap-4 sm:px-6 sm:pb-4 sm:pt-6">
          <h2
            id={titleId}
            className="min-w-0 pr-2 text-lg font-bold leading-snug text-text-primary sm:text-xl md:text-2xl"
          >
            Add Payment Request
          </h2>
          <button
            type="button"
            onClick={requestClose}
            className="-mr-1 -mt-1 flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-state-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
            aria-label="Close"
          >
            <span className="material-symbols-outlined text-[22px] leading-none" aria-hidden>
              close
            </span>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-6 sm:py-6">
          <div className="flex flex-col gap-6">
            {/* nothing to preview, no preview box (the user, 2026-12-11): empty, it hides */}
            <div className="min-w-0 empty:hidden">
              {scanning ? (
                <ReadingCat
                  size={readingCatSize(readerStatus)}
                  document="invoice"
                  place="preview"
                  className="sm:min-h-[176px]"
                />
              ) : previewFile && previewObjectUrl ? (
                <FilePreviewPane
                  item={fileToPreviewItem(previewFile, previewObjectUrl)}
                  size={previewFile.size}
                  subtitleId={previewSubtitleId}
                  onViewFull={() => setViewerOpen(true)}
                />
              ) : previewFile && !previewObjectUrl ? (
                <div className="flex min-h-[156px] items-center justify-center rounded-lg border-2 border-dashed border-border-input bg-surface-sunk px-4 text-center text-sm text-text-muted sm:min-h-[176px]">
                  Loading preview…
                </div>
              ) : null}
            </div>

            {/* the title alone: 2026-12-07's "Read with Minty" button went (the user, 2026-12-10) -
                the box below says Beta, and what is attached there is read */}
            {/* the title, the files and the box in one block, 8px apart (as Petty Cash's receipt) */}
            <div className="flex flex-col gap-2">
              <div>
                <div className="flex min-w-0 items-baseline gap-3">
                  <p className="min-w-0 text-[11px] font-semibold uppercase tracking-wide text-text-secondary">
                    Uploaded files ({uploadedFiles.length})
                    <RequiredMark />
                  </p>
                  {uploadedFiles.length > 0 ? (
                    <span className="shrink-0 text-[10px] font-medium text-text-muted sm:text-[11px]">
                      Click the file to preview
                    </span>
                  ) : null}
                </div>
              </div>
              {/* no empty list: it would add a blank band above the box (2026-12-10) */}
              {uploadedFiles.length === 0 ? null : (
                <ul className="flex flex-col gap-2">
                  {uploadedFiles.map(({ id, file }) => {
                    const { icon, iconClass } = fileIconInfo(file.name);
                    const selected = previewFileId === id;
                    return (
                      <li
                        key={id}
                        className={
                          "relative flex items-center justify-start rounded-lg border bg-surface-card px-3 py-2.5 pr-11 sm:gap-2 sm:pr-3 " +
                          (selected
                            ? "border-border-selected ring-2 ring-border-selected/20"
                            : "border-border-input")
                        }
                      >
                        <button
                          type="button"
                          onClick={() => setPreviewFileId(id)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center justify-start gap-2 rounded-md text-left"
                          aria-pressed={selected}
                          aria-label={`Preview ${file.name}`}
                        >
                          <span
                            className={`material-symbols-outlined shrink-0 text-[22px] leading-none sm:text-[26px] ${iconClass}`}
                            aria-hidden
                          >
                            {icon}
                          </span>
                          <span className="min-w-0 break-words text-left text-sm leading-snug text-text-primary sm:flex-1 sm:truncate sm:leading-normal">
                            {file.name}
                          </span>
                        </button>
                        <FileRowRemoveButton
                          label={`Remove ${file.name}`}
                          onClick={() => removeFile(id)}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}

              {/* the drop zone is hidden while Minty scans (the user, 2026-12-07); its input stays in
                the page (outside the box), disabled, so no file is taken meanwhile. The shared upload
                box (the user's design, 2026-12-10) says what Minty does only while a file attached
                now would be read */}
              <input
                ref={fileInputRef}
                id="pr-attachments"
                type="file"
                className="hidden"
                multiple
                accept={ATTACHMENT_ACCEPT}
                onClick={(e) => e.stopPropagation()}
                onChange={handleFilesSelected}
                aria-label="Choose files to attach"
                aria-required="true"
                aria-invalid={fieldErrors.attachments ? true : undefined}
                aria-describedby={fieldErrors.attachments ? attachmentsErrorId : undefined}
                disabled={scanning}
              />
              {scanning ? null : (
                <UploadBox
                  title="Upload an invoice"
                  mintyText={
                    canRead(readerStatus) && !INVOICE_LATCH.readerOff() ? INVOICE_MINTY_TEXT : null
                  }
                  formats={ATTACHMENT_FORMATS}
                  invalid={Boolean(fieldErrors.attachments)}
                  onOpen={() => fileInputRef.current?.click()}
                  onDrop={addFiles}
                />
              )}
            </div>

            {fieldErrors.attachments ? (
              <p
                id={attachmentsErrorId}
                className="mt-2 text-xs text-status-danger-ink"
                role="alert"
              >
                {fieldErrors.attachments}
              </p>
            ) : null}

            {/* while reading, Minty scans in the preview's place above */}
            {reader.reading ? null : reader.failure ? (
              // why, with Try again while the invoice has tries left (the user, 2026-11-26)
              <ReadFailedNotice
                text={readFailureText(reader.failure, "invoice", reader.canRetry)}
                onRetry={
                  reader.canRetry
                    ? () => {
                        setRefused(null);
                        setDocumentWarning(null);
                        void reader.retry();
                      }
                    : undefined
                }
                onManual={() => {
                  reader.dismiss();
                  document.getElementById("pr-bill-no")?.focus();
                }}
              />
            ) : documentWarning ? (
              // the more specific word on a refused read too: "a bank payment confirmation"
              <ReadFailedLine text={documentWarningText(documentWarning, "invoice")} />
            ) : null}
            {uploadedFiles.map(({ id, file }) => {
              const finding = photoChecks.get(file);
              return finding ? (
                <ReadFailedLine key={id} text={photoQualityText(finding, file.name)} />
              ) : null;
            })}
            {/* used up: the reason (nothing while there is room; the user, 2026-11-26) */}
            {(hasReadable || readerStatus?.enabled) && !INVOICE_LATCH.readerOff() ? (
              <AllowanceNote id={ALLOWANCE_ID} status={readerStatus} />
            ) : null}
            <div role="status" aria-live="polite" className="sr-only">
              {readerAux.announcement}
            </div>

            {formError ? (
              <div
                className="mt-4 rounded-lg border border-status-warning-bg bg-status-warning-bg px-3 py-2 text-sm text-status-warning-ink"
                role="alert"
              >
                {formError}
              </div>
            ) : null}

            <div className="flex flex-col gap-5">
              <div>
                <FieldLabel htmlFor="pr-bill-no">Payment No.</FieldLabel>
                <input
                  id="pr-bill-no"
                  type="text"
                  value={billNo ?? ""}
                  onChange={(e) => {
                    const v = e.target.value;
                    clearFieldError("billNo");
                    setFormError(null);
                    if (v.trim() === "") {
                      setBillNo("");
                      setBillNoTouched(false);
                      void fetchSuggestedBillReference()
                        .then((r) => setBillNo(r.reference))
                        .catch(() => {});
                      return;
                    }
                    setBillNo(v);
                    setBillNoTouched(true);
                  }}
                  aria-invalid={!!fieldErrors.billNo}
                  aria-describedby={fieldErrors.billNo ? "pr-bill-no-error" : undefined}
                  className={
                    "box-border h-11 min-h-[44px] w-full rounded-2xl border bg-surface-card px-3 text-base text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 sm:min-h-11 sm:text-sm " +
                    (fieldErrors.billNo
                      ? "border-action-danger focus:border-action-danger focus:ring-action-danger/20"
                      : "border-border-input focus:border-border-focus focus:ring-border-focus/25")
                  }
                  placeholder="Enter a payment number"
                />
                {fieldErrors.billNo ? (
                  <p
                    id="pr-bill-no-error"
                    className="mt-1 text-xs text-status-danger-ink"
                    role="alert"
                  >
                    {fieldErrors.billNo}
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 sm:gap-4">
                <div>
                  <FieldLabel htmlFor="pr-invoice-date" required>
                    Invoice Date
                  </FieldLabel>
                  <DateTextField
                    id="pr-invoice-date"
                    required
                    value={invoiceDate ?? ""}
                    onChange={(iso) => {
                      setInvoiceDate(iso);
                      readerEdit("invoiceDate", { invoiceDate: iso });
                      clearFieldError("invoiceDate");
                    }}
                    invalid={!!fieldErrors.invoiceDate}
                    calendarAriaLabel="Open calendar for invoice date"
                    textInputClassName={
                      "relative z-[1] box-border h-11 min-h-[44px] w-full rounded-2xl border bg-surface-card py-0 pl-3 pr-3 text-base text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 sm:min-h-11 sm:text-sm " +
                      (fieldErrors.invoiceDate
                        ? "border-action-danger focus:border-action-danger focus:ring-action-danger/20"
                        : "border-border-input focus:border-border-focus focus:ring-border-focus/25") +
                      ring("invoiceDate")
                    }
                    calendarButtonClassName="hidden"
                  >
                    {inFieldConfirm("invoiceDate")}
                  </DateTextField>
                  {fieldErrors.invoiceDate ? (
                    <p className="mt-1 text-xs text-status-danger-ink" role="alert">
                      {fieldErrors.invoiceDate}
                    </p>
                  ) : null}
                  {readerExtras("invoiceDate")}
                </div>
                <div>
                  <FieldLabel htmlFor="pr-due-date" required>
                    Due Date
                  </FieldLabel>
                  <DateTextField
                    id="pr-due-date"
                    required
                    value={dueDate ?? ""}
                    onChange={(iso) => {
                      setDueDate(iso);
                      readerEdit("dueDate", { dueDate: iso });
                      clearFieldError("dueDate");
                    }}
                    invalid={!!fieldErrors.dueDate}
                    calendarAriaLabel="Open calendar for due date"
                    textInputClassName={
                      "relative z-[1] box-border h-11 min-h-[44px] w-full rounded-2xl border bg-surface-card py-0 pl-3 pr-3 text-base text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 sm:min-h-11 sm:text-sm " +
                      (fieldErrors.dueDate
                        ? "border-action-danger focus:border-action-danger focus:ring-action-danger/20"
                        : "border-border-input focus:border-border-focus focus:ring-border-focus/25") +
                      ring("dueDate")
                    }
                    calendarButtonClassName="hidden"
                  >
                    {inFieldConfirm("dueDate")}
                  </DateTextField>
                  {fieldErrors.dueDate ? (
                    <p className="mt-1 text-xs text-status-danger-ink" role="alert">
                      {fieldErrors.dueDate}
                    </p>
                  ) : null}
                  {readerExtras("dueDate")}
                </div>
              </div>

              <div>
                <FieldLabel htmlFor="pr-amount" required>
                  Amount
                </FieldLabel>
                <div className="flex min-w-0 flex-row gap-0">
                  <div
                    aria-label="Currency"
                    className={
                      "box-border flex h-11 min-h-[44px] w-24 shrink-0 items-center justify-center rounded-l-2xl rounded-r-none border border-r-0 bg-surface-card px-2 text-base text-text-primary sm:min-h-11 sm:px-3 sm:text-sm " +
                      (fieldErrors.amount ||
                      currency.status === "unset" ||
                      currency.status === "error"
                        ? "border-action-danger"
                        : "border-border-input")
                    }
                  >
                    {currency.status === "ready"
                      ? entityCurrency
                      : currency.status === "loading"
                        ? "…"
                        : "—"}
                  </div>
                  <div className="relative min-w-0 flex-1">
                    <input
                      id="pr-amount"
                      required
                      {...amountInput}
                      placeholder="0.00"
                      aria-invalid={!!fieldErrors.amount}
                      aria-describedby={describedBy("amount")}
                      className={
                        "box-border h-11 min-h-[44px] w-full min-w-0 rounded-l-none rounded-r-2xl border border-l-0 bg-surface-card pl-3 " +
                        confirmPadding("amount") +
                        " text-base text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 sm:min-h-11 sm:text-sm " +
                        (fieldErrors.amount
                          ? "border-action-danger focus:border-action-danger focus:ring-action-danger/20"
                          : "border-border-input focus:border-border-focus focus:ring-border-focus/25") +
                        ring("amount")
                      }
                    />
                    {inFieldConfirm("amount")}
                  </div>
                </div>
                {readerExtras("amount")}
                {rateMissing && !(amount ?? "").trim() ? (
                  <p role="status" className="mt-1 break-words text-sm text-text-secondary">
                    {rateMissingText(rateMissing, entityCurrency)}
                  </p>
                ) : null}
                {fieldErrors.amount ? (
                  <p className="mt-1 text-xs text-status-danger-ink" role="alert">
                    {fieldErrors.amount}
                  </p>
                ) : null}
                {currency.status === "unset" ? (
                  <p className="mt-1 text-xs text-status-danger-ink" role="alert">
                    Your entity has no currency set. Choose one in{" "}
                    <a
                      href={hubSettingsUrl(entityId, "general")}
                      className="font-medium underline underline-offset-2 hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                    >
                      Settings, under General
                    </a>
                    .
                  </p>
                ) : currency.status === "error" ? (
                  <p className="mt-1 text-xs text-status-danger-ink" role="alert">
                    We couldn&apos;t load your entity&apos;s currency.{" "}
                    <button
                      type="button"
                      onClick={currency.retry}
                      className="inline-flex min-h-[44px] cursor-pointer items-center font-medium underline underline-offset-2 hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
                    >
                      Try again
                    </button>
                  </p>
                ) : null}
              </div>

              <div>
                <FieldLabel htmlFor="pr-description">Description</FieldLabel>
                <div className="relative">
                  <input
                    id="pr-description"
                    type="text"
                    value={description ?? ""}
                    onChange={(e) => {
                      setDescription(e.target.value);
                      readerEdit("description", { description: e.target.value });
                    }}
                    placeholder="Description (optional)"
                    aria-describedby={describedBy("description")}
                    className={
                      "box-border h-11 min-h-[44px] w-full rounded-2xl border border-border-input bg-surface-card pl-3 " +
                      confirmPadding("description") +
                      " truncate text-base text-text-primary placeholder:text-text-secondary focus:border-border-focus focus:outline-none focus:ring-2 focus:ring-border-focus/25 sm:min-h-11 sm:text-sm" +
                      ring("description")
                    }
                  />
                  {inFieldConfirm("description")}
                </div>
                {readerExtras("description")}
              </div>

              <div>
                <FieldLabel htmlFor="pr-contact" required>
                  Supplier
                </FieldLabel>
                <BillContactPicker
                  id="pr-contact"
                  required
                  contacts={contactsList}
                  xeroContactId={contact}
                  contactName={contactInput}
                  onChange={({ xero_contact_id, contact: nm }) => {
                    // a pick, or typing over the read name, drops the read supplier
                    const keep = !xero_contact_id && newContact?.name === nm.trim();
                    setContact(xero_contact_id);
                    setContactInput(nm);
                    if (!keep) setNewContact(null);
                    readerEdit("supplier", {
                      contact: xero_contact_id,
                      contactInput: nm,
                      ...(keep ? {} : { newContact: null }),
                    });
                    clearFieldError("contact");
                  }}
                  refetchContacts={refetchEntityBillContacts}
                  error={!!fieldErrors.contact}
                  controlRoundedClassName={"rounded-2xl" + ring("supplier")}
                />
                {fieldErrors.contact ? (
                  <p className="mt-1 text-xs text-status-danger-ink" role="alert">
                    {fieldErrors.contact}
                  </p>
                ) : null}
                {readerExtras("supplier")}
              </div>

              <div>
                <FieldLabel htmlFor="pr-account" required>
                  Account Code
                </FieldLabel>
                <ThemedSelect
                  id="pr-account"
                  required
                  value={accountCode ?? ""}
                  onChange={(v) => {
                    setAccountCode(v);
                    readerEdit("account", { accountCode: v });
                    clearFieldError("accountCode");
                  }}
                  options={accountOptions}
                  placeholder="Select an account code"
                  error={!!fieldErrors.accountCode}
                  triggerClassName={"!rounded-2xl" + ring("account")}
                  plainChevron
                  searchable
                  trailing={inFieldConfirm("account")}
                />
                {fieldErrors.accountCode ? (
                  <p className="mt-1 text-xs text-status-danger-ink" role="alert">
                    {fieldErrors.accountCode}
                  </p>
                ) : null}
                {readerExtras("account")}
              </div>
            </div>
            {aiFilled ? <AiCaution id={AI_CAUTION_ID} /> : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-col gap-2 border-t border-border-subtle px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-5 sm:pb-5">
          <div className="order-1 flex w-full min-w-0 gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="box-border h-12 min-h-[48px] min-w-0 flex-1 cursor-pointer rounded-lg border border-border-input bg-surface-card px-3 text-sm font-semibold text-text-primary transition-colors hover:bg-state-hover"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirm()}
              disabled={confirmSubmitting || currencyBlocked}
              aria-describedby={aiFilled ? AI_CAUTION_ID : undefined}
              className="box-border h-12 min-h-[48px] min-w-0 flex-1 rounded-lg border border-transparent bg-action-primary px-4 text-sm font-bold text-action-on-primary shadow-sm transition-colors hover:bg-action-primary-hover active:bg-action-primary-pressed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
            >
              {confirmSubmitting ? "Confirming…" : "Confirm"}
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleSaveDraft()}
            disabled={draftSubmitting || currencyBlocked}
            aria-describedby={aiFilled ? AI_CAUTION_ID : undefined}
            className="order-2 box-border h-12 min-h-[48px] w-full rounded-lg border border-border-default bg-surface-card px-4 text-sm font-semibold text-text-secondary transition-colors hover:bg-state-hover enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
          >
            {draftSubmitting ? "Saving…" : "Save as Draft"}
          </button>
        </div>
      </div>
      {/* Guarded on the live object URL: removing the file being viewed revokes it, and this
          unmounts the viewer in the same commit rather than drawing a dead blob. */}
      {viewerOpen && previewFile && previewObjectUrl ? (
        <AttachmentFullScreenViewer
          item={fileToPreviewItem(previewFile, previewObjectUrl)}
          onClose={() => setViewerOpen(false)}
        />
      ) : null}
      {leaving ? (
        <LeaveDialog zIndex={440} onDiscard={discardAndClose} onStay={() => setLeaving(false)} />
      ) : null}
      <DuplicateBillQuestion
        question={duplicates.question}
        currencyCode={entityCurrency}
        saves={{ draft: () => void handleSaveDraft(), confirm: () => void handleConfirm() }}
      />
      <ConfirmDialog
        open={unconfirmedAsk !== null}
        zIndex={440}
        title={askWords?.title}
        backLabel="Go back"
        confirmLabel="Confirm all"
        confirmVariant="primary"
        onClose={() => {
          const first = unconfirmedAsk?.[0];
          setUnconfirmedAsk(null);
          if (first) document.getElementById(SUGGESTED_INPUT[first])?.focus();
        }}
        onConfirm={() => {
          // every field it names is confirmed and the request is sent in the same press (the user,
          // 2026-12-11; a second Confirm from 2026-12-09); confirming changes no value
          const fields = unconfirmedAsk ?? [];
          setUnconfirmedAsk(null);
          applyReader(fields.reduce((next, field) => confirmed(next, field), readerNow()));
          void handleConfirm({ suggestionsConfirmed: true });
        }}
      >
        {askWords?.text}
      </ConfirmDialog>
      <ConfirmDialog
        open={refused === "several_documents"}
        zIndex={440}
        title={SEVERAL_INVOICES.title}
        acknowledgeOnly
        onClose={() => setRefused(null)}
      >
        {SEVERAL_INVOICES.text}
      </ConfirmDialog>
    </div>,
    document.body,
  );
}
