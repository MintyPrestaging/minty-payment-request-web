import {
  BANK_SLIP_BATCH,
  fetchBankSlips,
  listPaymentAttachments,
  type BankSlipPayment,
  type PaymentAttachment,
  type PaymentItem,
} from "./api";
import { currencyLabelForCode } from "./currencyDisplay";
import { isHeic } from "@minty/shared/heic";
import { formatMoney } from "@minty/shared/money";
import type {
  BankSlipDetails,
  BankSlipFileEntry,
} from "@/components/payment-request/BankSlipDetailsModal";
import { formatDateInTimeZoneForDisplay, formatIsoDateForDisplay } from "./dateDisplayFormat";

function formatApiDateTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const datePart = formatDateInTimeZoneForDisplay(d, "Asia/Hong_Kong");
    const timePart = d.toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Asia/Hong_Kong",
      timeZoneName: "short",
    });
    return datePart ? `${datePart}, ${timePart}` : iso;
  } catch {
    return iso;
  }
}

function formatBillDate(dateStr: string): string {
  if (!dateStr) return "";
  const head = dateStr.trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(head)) {
    return formatIsoDateForDisplay(head) || dateStr;
  }
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return formatIsoDateForDisplay(`${y}-${m}-${day}`) || dateStr;
}

function formatPaymentDisplayAmount(currencyCode: string | undefined, amount: string): string {
  const iso = currencyCode?.trim();
  const symbol = iso ? currencyLabelForCode(iso) : "";
  return formatMoney(amount, symbol) || amount.trim() || "—";
}

function directImagePreviewUrl(att: {
  download_url?: string;
  mime_type?: string;
  original_name: string;
}): string | undefined {
  const u = att.download_url?.trim();
  if (!u) return undefined;
  const mime = (att.mime_type || "").toLowerCase();
  const name = (att.original_name || "").trim();
  // An iPhone HEIC goes through the fetched preview, which knows its proxy path: where the
  // browser can't draw HEIC it asks the API for a JPEG made on the fly (the user, 2026-11-24).
  if (isHeic(mime, name)) return undefined;
  if (mime.startsWith("image/")) return u;
  if (/\.(jpe?g|png|gif|webp)$/i.test(name)) return u;
  return undefined;
}

function paymentToDetailsBase(
  row: {
    contactTitle: string;
    submittedDate: string;
    invoiceDate: string;
    paidDate: string;
    unpaidAmount: string;
    currencyCode?: string;
  },
  payment: Pick<PaymentItem, "created_by" | "created_at" | "amount" | "payment_date"> & {
    currency_code?: string;
  },
): Omit<BankSlipDetails, "files"> {
  return {
    createdBy: payment.created_by?.trim() ? payment.created_by : "—",
    createdAt: formatApiDateTime(payment.created_at),
    toName: row.contactTitle,
    amount: formatPaymentDisplayAmount(payment.currency_code || row.currencyCode, payment.amount),
    fromName: "—",
    when: payment.payment_date
      ? formatBillDate(payment.payment_date)
      : row.paidDate.trim() || row.invoiceDate,
  };
}

export type BankSlipEnrichment = {
  bankslipFileCount: number;
  bankSlipDetails?: BankSlipDetails;
  /** The lookup failed: the count is unknown, NOT zero, so the row must not offer an upload. */
  failed?: boolean;
};

export type BankSlipRowLabels = {
  contactTitle: string;
  submittedDate: string;
  invoiceDate: string;
  paidDate: string;
  unpaidAmount: string;
  currencyCode?: string;
};

/**
 * A bill's bank slips from its payments and their files, already read: the files of every payment
 * (each once), and the details of the newest payment. Nothing is fetched here.
 */
export function bankSlipDetailsFromFiles(
  billId: string,
  payments: readonly (BankSlipPayment | PaymentItem)[],
  filesOf: (paymentId: string) => readonly PaymentAttachment[],
  row: BankSlipRowLabels,
): { count: number; bankSlipDetails: BankSlipDetails | null } {
  const forBill = payments.filter((p) => p.bill_id === billId);
  if (forBill.length === 0) return { count: 0, bankSlipDetails: null };

  const files: BankSlipFileEntry[] = [];
  const seenAttachmentLinkIds = new Set<string>();
  for (const p of forBill) {
    for (const a of filesOf(p.id)) {
      if (seenAttachmentLinkIds.has(a.id)) continue;
      seenAttachmentLinkIds.add(a.id);
      const uploadedAt = a.created_at?.trim() || a.attachment.created_at?.trim();
      const nestedId = a.attachment.id?.trim();
      const size = a.attachment.file_size;
      const fileSizeBytes =
        typeof size === "number" && Number.isFinite(size) && size >= 0
          ? Math.round(size)
          : undefined;
      const imagePreviewUrl = directImagePreviewUrl(a.attachment);
      files.push({
        id: a.id,
        name: a.attachment.original_name,
        ...(fileSizeBytes != null ? { fileSizeBytes } : {}),
        ...(imagePreviewUrl ? { previewUrl: imagePreviewUrl } : {}),
        fetchSource: {
          billId,
          paymentId: p.id,
          attachmentId: a.id,
          ...(nestedId ? { fileAttachmentId: nestedId } : {}),
        },
        ...(uploadedAt ? { details: { createdAt: formatApiDateTime(uploadedAt) } } : {}),
      });
    }
  }

  if (files.length === 0) return { count: 0, bankSlipDetails: null };

  const bankSlipDetails: BankSlipDetails = {
    ...paymentToDetailsBase(row, forBill[0]!),
    files,
  };
  return { count: files.length, bankSlipDetails };
}

/**
 * Uses an existing payment list (e.g. from `GET /bills/{id}/payments`) and loads
 * `GET /bills/{id}/payments/{paymentId}/attachments` per payment - the payment modal's own read
 * of one bill. The list reads every row's at once (`fetchBankSlipEnrichments`).
 */
export async function buildBankSlipDetailsFromPaymentList(
  billId: string,
  payments: PaymentItem[],
  row: BankSlipRowLabels,
): Promise<{ count: number; bankSlipDetails: BankSlipDetails | null }> {
  const filesById = new Map<string, PaymentAttachment[]>();
  for (const p of payments.filter((x) => x.bill_id === billId)) {
    filesById.set(p.id, await listPaymentAttachments(billId, p.id));
  }
  return bankSlipDetailsFromFiles(billId, payments, (id) => filesById.get(id) ?? [], row);
}

/**
 * The Bank Slip column of the rows on screen: their counts and the details modal's files, in one
 * `POST /bills/bank-slips/` per hundred rows (TESTING 2026-12-29: it was one payments read per
 * row, then one per payment). A read that fails marks its rows `failed` - unknown, not zero, so
 * none offers an upload; a row the answer leaves out (no longer this company's) has none.
 */
export async function fetchBankSlipEnrichments(
  rows: readonly ({ id: string } & BankSlipRowLabels)[],
): Promise<Map<string, BankSlipEnrichment>> {
  const out = new Map<string, BankSlipEnrichment>();
  for (let i = 0; i < rows.length; i += BANK_SLIP_BATCH) {
    const batch = rows.slice(i, i + BANK_SLIP_BATCH);
    try {
      const { bills } = await fetchBankSlips(batch.map((r) => r.id));
      const byBill = new Map(bills.map((b) => [b.bill_id, b.payments]));
      for (const r of batch) {
        const payments = byBill.get(r.id) ?? [];
        const files = new Map(payments.map((p) => [p.id, p.attachments ?? []]));
        const built = bankSlipDetailsFromFiles(r.id, payments, (id) => files.get(id) ?? [], r);
        out.set(
          r.id,
          built.count === 0
            ? { bankslipFileCount: 0 }
            : { bankslipFileCount: built.count, bankSlipDetails: built.bankSlipDetails! },
        );
      }
    } catch (err) {
      console.error(`Could not load the bank slips of ${batch.length} payment request(s):`, err);
      for (const r of batch) out.set(r.id, { bankslipFileCount: 0, failed: true });
    }
  }
  return out;
}
