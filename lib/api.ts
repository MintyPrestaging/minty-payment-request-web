import type { ReaderStatus } from "@minty/shared/reader";
import { goToTermsPanel, isTermsOwed, termsPanelUrl } from "@minty/shared/termsOwed";
import { noteFailure, tabSessionId, uuid } from "@minty/shared/tracker";

import { env } from "./env";
import { type AuthInfo, getAuth, isTokenExpired, isTokenFresh, redirectToLogin } from "./auth";
import { API_BASE } from "./apiBase";
import { sessionExpired } from "./mintyUrls";
import { announceModuleOff, isModuleOff, reasonOf } from "./moduleOff";
import { renewSoon } from "./renew";
import { isSessionExpired } from "./sessionExpired";

//  ── Error ────────────────────────────────────────────────────────────

export class ApiError extends Error {
  /**
   * The server's own text, before it was made fit to show. `message` is what a
   * user reads; `detail` is what the shape-detectors below match on, because
   * Xero's rejection payloads are exactly the machine-shaped text `message` is
   * now scrubbed of.
   */
  public detail?: string;
  /** The `X-Request-ID` the refused call was sent with (ui_event, 2026-12-22). */
  public requestId: string | null = null;
  /** Seconds the API asks to wait before trying again (`Retry-After`, a busy Xero's 503; 2026-12-24). */
  public retryAfter: number | null = null;
  /** The shared error format's `fields`: one sentence per refused field, for inline messages. */
  public fields: Record<string, string> | null;

  constructor(
    public status: number,
    message: string,
    detail?: string,
    /** The whole parsed answer, for a refusal that carries more than its sentence (DUP1's `duplicates`). */
    public body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
    this.detail = detail ?? message;
    this.fields = fieldsOf(body);
  }
}

/**
 * The server's words in a refusal: the shared error format's `error` (`minty_shared.django.errors`,
 * `{error, fields?, ...extra}`; 2026-12-25), else the older `detail`, else `message` - so the app
 * reads the API before and after it moves to the shared format.
 */
export function serverWords(body: unknown): unknown {
  if (!body || typeof body !== "object") return undefined;
  const b = body as { error?: unknown; detail?: unknown; message?: unknown };
  return b.error ?? b.detail ?? b.message;
}

/** The sentence a refusal's body carries, or `fallback` when it carries none. */
function sentenceOf(body: unknown, fallback: string): string {
  const words = serverWords(body);
  return typeof words === "string" ? words : fallback;
}

/** `fields` of the shared error format, string sentences only; null when there are none. */
function fieldsOf(body: unknown): Record<string, string> | null {
  const raw = body && typeof body === "object" ? (body as { fields?: unknown }).fields : undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
  ) as Record<string, string>;
  return Object.keys(out).length > 0 ? out : null;
}

/** 422 from billing API when `reference` duplicates another bill in the entity. */
export function isDuplicateBillReferenceError(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    err.status === 422 &&
    /invoice number already exists/i.test(err.detail ?? err.message)
  );
}

/**
 * Xero refused the request itself rather than the bill's contents — an expired,
 * revoked, or otherwise unusable OAuth connection. The billing API forwards
 * Xero's raw rejection payload as `detail`, so match on what that payload says
 * rather than on the wrapper wording.
 */
export function isXeroAuthError(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    /authenticationunsuccessful|"?status"?\s*:\s*403|\bforbidden\b|token(?:\s+has)?\s+expired|unauthori[sz]ed/i.test(
      err.detail ?? err.message,
    )
  );
}

/** Copy for a Xero connection that needs re-authorising, in the app's voice. */
export const XERO_RECONNECT_MESSAGE =
  "The Xero connection needs reconnecting. An admin can do that in Settings, then I'll publish this.";

/**
 * Friendly copy for statuses where the server's own wording is unhelpful or
 * absent. Raw `statusText` ("Bad Gateway", "Internal Server Error") used to
 * reach users verbatim; these stand in instead.
 *
 * 422 is deliberately absent — its body carries the field-level validation
 * detail callers surface inline (see `isDuplicateBillReferenceError`), so its
 * message must pass through untouched.
 */
const STATUS_FALLBACK_MESSAGES: Record<number, string> = {
  403: "You don't have access to that.",
  404: "I couldn't find that.",
  408: "That took too long to come back. Mind trying again?",
  409: "Someone else changed that first. Refresh and try again.",
  429: "That's a lot of requests at once. Give it a moment and try again.",
  500: "Something went wrong on my end. Mind trying again?",
  502: "I couldn't reach the server just now. Mind trying again?",
  503: "The server is busy right now. Mind trying again in a moment?",
  504: "The server took too long to answer. Mind trying again?",
};

/**
 * True when `detail` is a bare HTTP reason phrase rather than real copy — i.e.
 * `res.statusText` fell through as the fallback and should not reach a user.
 *
 * Exported for `lib/__tests__/apiErrors.test.ts`, which checks the four helpers below
 * against `docs/ERROR_COPY.md` clause by clause. Nothing else imports them.
 */
export function isRawStatusText(message: string, statusText: string): boolean {
  return message === statusText || message === "";
}

/**
 * Shapes that mean the text is machinery rather than a sentence: a serialised
 * body, markup, a stack, or a bare identifier like `invalid_state`. Any of
 * these reaching a toast reads as a leak however short they are.
 */
export function readsAsProse(message: string): boolean {
  const text = message.trim();
  if (!text || text.length > 300) return false;
  if (/[{}[\]<>]/.test(text)) return false;
  if (/traceback|exception|__|null,/i.test(text)) return false;
  // A bare machine code (`invalid_state`) is not a sentence. Borrowed from the old
  // payer-portal client (deleted 2026-10-01), which guarded against these from the start.
  if (/^[a-z0-9_.:-]+$/.test(text)) return false;
  return /\s/.test(text);
}

/**
 * Flatten whatever the server put in `detail` into one readable sentence.
 *
 * django-ninja answers a schema failure with `detail: [{type, loc, msg}, ...]`.
 * Stringifying that put `{"type":"missing","loc":["body","email"]}` in front of
 * payers, so pydantic entries are reduced to their `msg` and anything still
 * object-shaped is dropped rather than rendered as `[object Object]`.
 */
export function normalizeApiErrorDetail(detail: unknown, fallback: string): string {
  if (detail == null || detail === "") return fallback;
  if (typeof detail === "string") return detail;

  if (Array.isArray(detail)) {
    const parts = detail
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object") {
          const msg = (entry as { msg?: unknown }).msg;
          if (typeof msg === "string") return msg;
        }
        return "";
      })
      .filter((part) => part.trim() !== "");
    return parts.length ? parts.join("; ") : fallback;
  }

  if (typeof detail === "object") {
    // A field-error map: {"email": ["This field is required."]}. Keep the
    // sentences, discard the field keys — `String(detail)` used to render the
    // whole thing as "[object Object]".
    const parts = Object.values(detail as Record<string, unknown>)
      .flatMap((value) => (Array.isArray(value) ? value : [value]))
      .filter((value): value is string => typeof value === "string")
      .filter((value) => value.trim() !== "");
    return parts.length ? parts.join("; ") : fallback;
  }

  return fallback;
}

/**
 * Resolve the user-facing message for a failed response: the server's own
 * `detail`/`message` when it says something useful, otherwise friendly copy
 * for the status. Falls back to a generic line so no HTTP reason phrase leaks.
 */
export function resolveApiErrorMessage(
  status: number,
  detail: unknown,
  statusText: string,
): string {
  const raw = normalizeApiErrorDetail(detail, statusText).trim();
  if (raw && !isRawStatusText(raw, statusText) && readsAsProse(raw)) return raw;
  return STATUS_FALLBACK_MESSAGES[status] ?? "Something went wrong on my end. Mind trying again?";
}

/**
 * Require an authenticated session: hands the person over again and throws `ApiError(401)`
 * when there is no token. A token in its last minutes is renewed first while the Minty sign-in is
 * open (lib/renew.ts, 2026-12-24); otherwise it is sent as it is, and the API's 401 hands the
 * person over again (Phase 9). Returns the validated `AuthInfo` so callers don't re-read it.
 */
async function requireAuthenticatedSession(): Promise<AuthInfo> {
  await renewSoon();
  const auth = getAuth();
  if (!auth?.token) {
    redirectToLogin();
    throw new ApiError(401, "You're signed out. Taking you back to sign in.");
  }
  return auth;
}

// ── Core fetch wrapper ───────────────────────────────────────────────

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await apiResponse(path, options);
  if (res.status === 204) return undefined as T;
  return res.json();
}

/** The authenticated request behind `apiFetch`: the answer when it is ok, else an `ApiError`. */
async function apiResponse(path: string, options: RequestInit = {}): Promise<Response> {
  const auth = await requireAuthenticatedSession();

  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${auth.token}`);
  headers.set("X-Entity-Id", auth.entityId);
  // The call's id and this tab's, on the API's error row (ui_event, 2026-12-22); a refusal
  // carries the id, and the error toast it causes names the call (`noteFailure`).
  const requestId = uuid();
  headers.set("X-Request-ID", requestId);
  headers.set("X-Minty-Session", tabSessionId());

  if (!headers.has("Content-Type") && !(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}`, { ...options, headers });
  } catch (dropped) {
    noteFailure(dropped);
    throw dropped;
  }

  if (!res.ok) {
    if (res.status === 401) {
      const denied = await res.json().catch(() => null);
      // The Minty sign-in behind the token has ended (`reason: session_expired`, 2026-11-19):
      // "Your session has expired", then the sign-in page with the way back to this page.
      if (isSessionExpired(denied)) {
        sessionExpired();
        throw new ApiError(401, "Your session expired. Taking you back to sign in.");
      }
      // A 401 is not automatically an expired session, and treating it as one was worse
      // than a wrong message: `redirectToLogin` sends the user back through the handoff,
      // which re-mints the SAME token and lands them on the same screen, failing the same
      // way. An endless loop, reported as "our session timed out".
      //
      // So: an expired token, or one handed over more than a minute ago - the Minty
      // sign-in behind it may have ended (signed out, or 60 minutes without activity;
      // Phase 9) - hands the person over again, ONCE: the fresh token that comes back is
      // under a minute old, so if the server still declines it, the refusal is reported
      // and the page stays where it is. No loop.
      if (isTokenExpired() || !isTokenFresh()) {
        redirectToLogin();
        throw new ApiError(401, "Your session expired. Taking you back to sign in.");
      }
      const deniedRaw = serverWords(denied);
      const deniedMsg = normalizeApiErrorDetail(deniedRaw, "").trim();
      throw new ApiError(
        401,
        deniedMsg && readsAsProse(deniedMsg)
          ? deniedMsg
          : "You don't have access to that. If you've just been added to an entity, try picking it again from the entity list.",
        typeof deniedRaw === "string" ? deniedRaw : JSON.stringify(deniedRaw ?? ""),
      );
    }
    const body = await res.json().catch(() => ({ detail: res.statusText }));
    // The person owes the Terms (the T&C rework, 2026-12-02): the hub's acceptance panel, once.
    if (isTermsOwed(res.status, body)) goToTermsPanel(termsPanelUrl(env.ACCOUNTS_API_URL));
    // Payment Request is off - its free trial ended mid-session, say (2026-12-04): the dialog says
    // so, with the way to Module & Subscription, in place of an error toast per action.
    if (isModuleOff(res.status, body)) announceModuleOff(reasonOf(body));
    const rawDetail = serverWords(body);
    const msg = resolveApiErrorMessage(res.status, rawDetail, res.statusText);
    // `detail` keeps the server's own words for the shape-detectors above;
    // `msg` is the scrubbed copy the user actually reads.
    const refused = new ApiError(
      res.status,
      msg,
      typeof rawDetail === "string" ? rawDetail : JSON.stringify(rawDetail ?? ""),
      body,
    );
    refused.requestId = requestId;
    refused.retryAfter = secondsOf(res.headers.get("Retry-After"));
    noteFailure(refused);
    throw refused;
  }

  return res;
}

/** `Retry-After` in seconds; a date or nonsense reads as none. */
function secondsOf(header: string | null): number | null {
  if (!header || !/^\d+$/.test(header.trim())) return null;
  return Number(header.trim());
}

function resolveBackendFileUrl(url: string): string {
  const base = API_BASE.replace(/\/$/, "");
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  if (url.startsWith("/api/v1")) return `${base}${url}`;
  if (url.startsWith("/")) return `${base}/api/v1${url}`;
  return `${base}/api/v1/${url}`;
}

function getApiOrigin(): string {
  try {
    return new URL(API_BASE.replace(/\/$/, "")).origin;
  } catch {
    return "";
  }
}

function isCrossOriginStoragePreviewUrl(absolute: string): boolean {
  if (!absolute.startsWith("http://") && !absolute.startsWith("https://")) return false;
  const api = getApiOrigin();
  if (!api) return true;
  try {
    return new URL(absolute).origin !== api;
  } catch {
    return false;
  }
}

function extractFileUrlFromAttachmentJson(data: Record<string, unknown>): string | undefined {
  const nested = data.attachment as Record<string, unknown> | undefined;
  const from = (o: Record<string, unknown>): string | undefined => {
    const pick = (v: unknown): string | undefined => {
      if (typeof v !== "string") return undefined;
      const s = v.trim();
      return s.length > 0 ? s : undefined;
    };
    return (
      pick(o.download_url) ??
      pick(o.file_url) ??
      pick(o.url) ??
      pick(o.signed_url) ??
      pick(o.presigned_url) ??
      pick(o.public_url)
    );
  };
  return from(data) ?? (nested ? from(nested) : undefined);
}

function parseAttachmentFileSizeBytes(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return Math.round(raw);
  if (typeof raw === "string" && raw.trim()) {
    const n = Number.parseFloat(raw.trim());
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return undefined;
}

async function fetchAttachmentDownloadJson(path: string): Promise<{
  url: string;
  mime_type?: string;
  file_size?: number;
} | null> {
  const auth = await requireAuthenticatedSession();

  const headers = new Headers();
  headers.set("Authorization", `Bearer ${auth.token}`);
  headers.set("X-Entity-Id", auth.entityId);
  headers.set("Accept", "application/json");

  const res = await fetch(`${API_BASE}/api/v1${path}`, { headers });

  if (!res.ok) {
    if (res.status === 401) {
      if (isSessionExpired(await res.json().catch(() => null))) sessionExpired();
      else redirectToLogin();
      throw new ApiError(401, "Your session expired. Taking you back to sign in.");
    }
    const refused = await res.json().catch(() => null);
    if (isModuleOff(res.status, refused)) announceModuleOff(reasonOf(refused));
    return null;
  }

  const data = (await res.json()) as Record<string, unknown>;
  const url = extractFileUrlFromAttachmentJson(data);
  if (!url) return null;

  const mimeRaw = data.mime_type;
  const mime_type = typeof mimeRaw === "string" && mimeRaw.trim() ? mimeRaw.trim() : undefined;

  const nestedAtt = data.attachment as Record<string, unknown> | undefined;
  const file_size =
    parseAttachmentFileSizeBytes(data.file_size) ??
    (nestedAtt ? parseAttachmentFileSizeBytes(nestedAtt.file_size) : undefined);

  return { url, mime_type, file_size };
}

async function fetchBytesFromResolvedFileUrl(absolute: string): Promise<Blob | null> {
  const auth = getAuth();
  const apiOrigin = getApiOrigin();
  let targetOrigin: string;
  try {
    targetOrigin = new URL(absolute).origin;
  } catch {
    return null;
  }

  const authHeaders = (): Headers => {
    const h = new Headers();
    h.set("Accept", "*/*");
    if (auth?.token) {
      h.set("Authorization", `Bearer ${auth.token}`);
      h.set("X-Entity-Id", auth.entityId);
    }
    return h;
  };

  if (targetOrigin === apiOrigin && apiOrigin !== "") {
    const res = await fetch(absolute, { headers: authHeaders() });
    if (!res.ok) return null;
    const b = await res.blob();
    return b.size > 0 ? b : null;
  }

  /** Third-party storage: no Authorization (avoids CORS preflight / breaks presigned URLs). */
  const res = await fetch(absolute, { credentials: "omit" });
  if (!res.ok) return null;
  const b = await res.blob();
  return b.size > 0 ? b : null;
}

function buildPaymentAttachmentDownloadPaths(
  billId: string,
  paymentId: string,
  paymentAttachmentId: string,
  storageAttachmentId?: string,
): string[] {
  const payBase = `/bills/${billId}/payments/${paymentId}/attachments`;
  const billAttBase = `/bills/${billId}/attachments`;
  const nested = storageAttachmentId?.trim();
  const ordered: string[] = [];
  if (nested && nested !== paymentAttachmentId) {
    ordered.push(`${payBase}/${nested}/download`);
    ordered.push(`${billAttBase}/${nested}/download`);
  }
  ordered.push(`${payBase}/${paymentAttachmentId}/download`);
  ordered.push(`${billAttBase}/${paymentAttachmentId}/download`);
  const seen = new Set<string>();
  return ordered.filter((p) => (seen.has(p) ? false : !!seen.add(p)));
}

type PaymentAttachmentPreview =
  | { kind: "embed"; url: string; mime_type?: string; file_size?: number }
  | { kind: "blob"; blob: Blob; file_size?: number };

export async function fetchPaymentAttachmentPreview(
  billId: string,
  paymentId: string,
  paymentAttachmentId: string,
  storageAttachmentId?: string,
): Promise<PaymentAttachmentPreview> {
  let lastError: unknown;

  const downloadPaths = buildPaymentAttachmentDownloadPaths(
    billId,
    paymentId,
    paymentAttachmentId,
    storageAttachmentId,
  );

  for (const path of downloadPaths) {
    try {
      const meta = await fetchAttachmentDownloadJson(path);
      if (!meta) continue;
      const absolute = resolveBackendFileUrl(meta.url);
      if (isCrossOriginStoragePreviewUrl(absolute)) {
        return {
          kind: "embed",
          url: absolute,
          mime_type: meta.mime_type,
          file_size: meta.file_size,
        };
      }
      const bytes = await fetchBytesFromResolvedFileUrl(absolute);
      if (!bytes || bytes.size === 0) {
        lastError = new ApiError(404, "That attachment came back empty. Mind trying again?");
        continue;
      }
      const t = (bytes.type || "").toLowerCase();
      const file_size = meta.file_size ?? bytes.size;
      if (meta.mime_type && (!t || t === "application/octet-stream")) {
        return {
          kind: "blob",
          blob: new Blob([await bytes.arrayBuffer()], { type: meta.mime_type }),
          file_size,
        };
      }
      return { kind: "blob", blob: bytes, file_size };
    } catch (e) {
      lastError = e;
      if (e instanceof ApiError && e.status === 401) throw e;
      continue;
    }
  }

  if (lastError instanceof Error) throw lastError;
  throw new ApiError(404, "I couldn't open that attachment. Mind trying again?");
}

// ── Types ────────────────────────────────────────────────────────────

export type BillListItem = {
  id: string;
  entity_id: string;
  contact: string;
  status: string;
  amount: string;
  amount_due: string;
  description: string;
  due_date: string | null;
  invoice_date: string | null;
  reference: string;
  currency_code: string;
  xero_account_code: string;
  published: string;
  created_at: string;
  uploaded_by: string | null;
  paid_at: string | null;
  /** Bulk publish in the background (2026-12-24): queued and not done yet */
  publishing?: boolean;
  /** why the background publish didn't publish it (only while not published) */
  publish_refused_reason?: string | null;
  /** an invoice in the company's current Xero organisation (2026-12-25): Republish, not Publish */
  in_xero?: boolean;
};

export type BillDetail = BillListItem & {
  xero_contact_id: string;
  /** Its supplier is archived in Xero (the Xero copy reads ARCHIVED): change it before publish (the
   * user, 2026-12-29). An older API omits it. */
  contact_archived_in_xero?: boolean;
  updated_at: string;
  attachments: BillAttachment[];
  line_items: LineItem[];
  /** A published bill's files Xero still lacks (2026-12-24); 0 otherwise. */
  xero_files_missing?: number;
};

export type LineItem = {
  id: string;
  description: string;
  quantity: string;
  unit_amount: string;
  line_amount: string;
  account_code: string;
  account_name: string;
  tax_type: string;
  sort_order: number;
  note: string;
  created_at: string;
  updated_at: string;
};

export type Attachment = {
  id: string;
  original_name: string;
  mime_type: string;
  file_size: number;
  file_extension: string;
  storage_provider: string;
  created_at: string;
  /** Presigned S3 download URL (15-min TTL). Always use this for preview. */
  download_url: string;
};

export type BillAttachment = {
  id: string;
  attachment: Attachment;
  attachment_role: string;
  sort_order: number;
  note: string;
  created_at: string;
};

/** Payment attachment row (bank slip, etc.) — same shape as bill attachment in API responses. */
export type PaymentAttachment = BillAttachment;

export type BillCreatePayload = {
  contact?: string;
  xero_contact_id?: string;
  /** The invoice reader's signed supplier name: the API adds that supplier on save (2026-11-23). */
  new_contact_token?: string;
  /** The invoice reader's read the form was filled from: the API keeps what the AI answered beside
   * what is submitted (the user, 2026-12-23). */
  ai_read_id?: string;
  description?: string;
  // Always an exact decimal string ("1234.50"), on create and edit alike, to preserve
  // precision end-to-end (owner, 2026-10-26).
  amount?: string;
  due_date?: string | null;
  invoice_date?: string | null;
  reference?: string;
  currency_code?: string;
  xero_account_code?: string;
  line_items?: {
    description?: string;
    quantity?: number;
    unit_amount?: string;
    line_amount?: string;
    account_code?: string;
    account_name?: string;
  }[];
  /** DUP1: save even though another bill has the same date, supplier and amount (`duplicateBillsOf`). */
  confirm_duplicate?: boolean;
  /**
   * How an AI-read amount in another currency was converted (owner, 2026-11-19): the six details
   * by the bill's column names (`exchangeFields`), sent only while the amount is still the
   * converted one. Absent: the bill keeps none.
   */
  exchange?: Record<string, string>;
};

export type EntityBillAccount = {
  id: string;
  entity_id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  is_active: boolean;
  sort_order: number;
};

export type CurrencyInfo = {
  id: string;
  currency_code: string;
  currency_name: string;
  symbol: string;
  decimal_places: number;
  is_active: boolean;
};

/** ISO code and decimal places of the entity's selected currency (entities.currency_id ->
 * currency_info); currency_code is "" when the entity has none, and decimals then 2. */
export async function fetchEntityCurrency(): Promise<{ currency_code: string; decimals: number }> {
  const data = await apiFetch<{ currency_code: string; decimal_places?: number | null }>(
    "/auth/entity-currency",
  );
  const places = data.decimal_places;
  return {
    currency_code: data.currency_code,
    decimals: typeof places === "number" && Number.isInteger(places) && places >= 0 ? places : 2,
  };
}

// ── Bills ────────────────────────────────────────────────────────────

export function fetchBills(params?: {
  status?: string;
  contact?: string;
  /** Matches contact or bill description (case-insensitive). */
  search?: string;
  sort_by?: string;
  page?: number;
  page_size?: number;
  amount_min?: number;
  amount_max?: number;
  date_field?: string;
  date_from?: string;
  date_to?: string;
}): Promise<BillListItem[]> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.contact) qs.set("contact", params.contact);
  if (params?.search) qs.set("search", params.search);
  if (params?.sort_by) qs.set("sort_by", params.sort_by);
  if (params?.page) qs.set("page", String(params.page));
  if (params?.page_size) qs.set("page_size", String(params.page_size));
  if (params?.amount_min != null) qs.set("amount_min", String(params.amount_min));
  if (params?.amount_max != null) qs.set("amount_max", String(params.amount_max));
  if (params?.date_field) qs.set("date_field", params.date_field);
  if (params?.date_from) qs.set("date_from", params.date_from);
  if (params?.date_to) qs.set("date_to", params.date_to);
  const q = qs.toString();
  return apiFetch<BillListItem[]>(`/bills/${q ? `?${q}` : ""}`);
}

/**
 * The bills CSV (`POST /bills/export.csv`, 2026-11-13): the bills the list shows - the ticked
 * ones, else every bill its filters leave - one line per bill. A refusal is an `ApiError` carrying
 * the API's sentence.
 */
export async function downloadBillsCsv(body: { ids: string[] }): Promise<Blob> {
  const res = await apiResponse("/bills/export.csv", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return res.blob();
}

export function fetchBill(billId: string): Promise<BillDetail> {
  return apiFetch<BillDetail>(`/bills/${billId}`);
}

/** The company's payment request with this Payment No. (case-insensitive; a live one before a void one). */
export function fetchBillByReference(reference: string): Promise<BillDetail> {
  return apiFetch<BillDetail>(`/bills/by-reference/${encodeURIComponent(reference)}`);
}

/** Suggested bill number from backend (MBI + 3 letters of the company name + HK time/date). */
export function fetchSuggestedBillReference(): Promise<{ reference: string }> {
  return apiFetch<{ reference: string }>("/bills/suggested-reference/");
}

export function createBill(payload: BillCreatePayload): Promise<BillDetail> {
  return apiFetch<BillDetail>("/bills/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function saveBillDraft(payload: Partial<BillCreatePayload>): Promise<BillDetail> {
  return apiFetch<BillDetail>("/bills/draft/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateBill(
  billId: string,
  payload: Partial<BillCreatePayload> & { status?: string },
): Promise<BillDetail> {
  return apiFetch<BillDetail>(`/bills/${billId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function deleteBill(billId: string): Promise<{ message: string }> {
  return apiFetch<{ message: string }>(`/bills/${billId}`, {
    method: "DELETE",
  });
}

/**
 * Return / un-return / void a payment request.
 *
 * status values:
 *   "payment_requested" → bill is currently submitted (Payment Requested) → transitions to Returned
 *   "returned"          → bill is currently Returned → transitions back to submitted (Payment Requested)
 *   "void"              → bill is currently Returned → transitions to Voided
 */
export function returnBill(
  billId: string,
  status: "payment_requested" | "returned" | "void",
): Promise<BillDetail> {
  return apiFetch<BillDetail>(`/bills/${billId}/return/`, {
    method: "POST",
    body: JSON.stringify({ status }),
  });
}

/** Publish a bill to Xero (single bill). The answer is the bill, plus the supplier the publish restored first.
 * `recreate`: the bill page's Republish after a 409 `xero_deleted` - the bill deleted or voided in
 * Xero is made again (2026-12-24). */
export function publishBill(
  billId: string,
  { recreate = false }: { recreate?: boolean } = {},
): Promise<PublishedBill> {
  return apiFetch<PublishedBill>(`/bills/${billId}/publish/`, {
    method: "POST",
    ...(recreate ? { body: JSON.stringify({ recreate: true }) } : {}),
  });
}

/** One bill a bulk publish did not publish: the API's sentence and the status a publish of that bill
 * alone would have answered; `busy` - Xero was busy, send it again after a wait; `code`/`contact` -
 * its supplier is archived in Xero (`contact_archived`). */
export type PublishRefusal = {
  id: string;
  detail: string;
  status: number;
  busy?: boolean;
  code?: string | null;
  contact?: RestoredContact | null;
};

/** `POST /bills/publish/`'s answer (bulk publish in the background, 2026-12-24): the bills queued for
 * the server's job, and those refused at the door (not found, a draft, already publishing). */
export type PublishQueuedAnswer = {
  queued: string[];
  failed: PublishRefusal[];
};

/** Queue many bills for the server to publish; it answers at once and the person can leave the page. */
export function publishBills(billIds: readonly string[]): Promise<PublishQueuedAnswer> {
  return apiFetch<PublishQueuedAnswer>(`/bills/publish/`, {
    method: "POST",
    body: JSON.stringify({ bill_ids: billIds }),
  });
}

/** A bulk publish's refusal as the error a publish of that bill alone would have thrown, so one
 * reading (`isXeroAuthError`, `contactArchivedOf`) serves both. */
export function refusalAsError(refusal: PublishRefusal): ApiError {
  return new ApiError(
    refusal.status,
    resolveApiErrorMessage(refusal.status, refusal.detail, ""),
    refusal.detail,
    refusal,
  );
}

/**
 * "Upload again": sends a published bill's files Xero still lacks, adopting any Xero already has
 * under the bill's file name; never sends the invoice again (2026-12-24). Answers the bill.
 */
export function uploadMissingXeroFiles(billId: string): Promise<BillDetail> {
  return apiFetch<BillDetail>(`/bills/${billId}/xero/attachments/`, { method: "POST" });
}

// ── Attachments ──────────────────────────────────────────────────────

export async function uploadBillAttachments(
  billId: string,
  files: File[],
): Promise<BillAttachment[]> {
  const form = new FormData();

  for (const file of files) {
    form.append("files", file);
  }

  return apiFetch<BillAttachment[]>(`/bills/${billId}/attachments`, {
    method: "POST",
    body: form,
  });
}

/**
 * The files a save is about to upload (`POST /bills/{id}/attachments/expected`, the user,
 * 2026-12-11): the server notes each in the bill's history, so a file that never arrives - an
 * upload failed, or the browser closed first - is known. Re-sending a missing file adds nothing.
 */
export async function expectBillAttachments(billId: string, names: string[]): Promise<void> {
  await apiFetch<void>(`/bills/${billId}/attachments/expected`, {
    method: "POST",
    body: JSON.stringify({ names }),
  });
}

/** A payment request whose attachments didn't all upload, for `MissingAttachmentsNotice`. */
export type MissingAttachmentsBill = { id: string; reference: string };

/**
 * The company's payment requests missing attachments (`POST /bills/attachments-missing/`; a POST
 * because the server also moves such a request back to Draft when it may).
 */
export function fetchMissingAttachments(): Promise<MissingAttachmentsBill[]> {
  return apiFetch<MissingAttachmentsBill[]>("/bills/attachments-missing/", { method: "POST" });
}

/**
 * The invoice reader (`POST /bills/extract/`): the model's suggestions for the new-bill form, as
 * `{suggestions, reason, reader}` (lib/invoiceReader.ts; `reader` = the company's AI reads after
 * it). Multipart field `invoice`; written: the read's record and, with suggestions, what the AI
 * answered (`read_id`, sent back with the bill as `ai_read_id`).
 */
export function extractInvoice(form: FormData, signal: AbortSignal): Promise<unknown> {
  return apiFetch<unknown>("/bills/extract/", { method: "POST", body: form, signal });
}

/**
 * Whether the invoice reader is switched on (`GET /bills/extract/status/`, `BILL_AI_ENABLED`) and
 * the company's AI reads left, shared with Petty Cash: the form offers "Read invoice" only then - an
 * invoice is read only on that press (owner, 2026-11-18). An older API sends `{enabled}` alone.
 */
export function fetchInvoiceReaderStatus(): Promise<ReaderStatus> {
  return apiFetch<ReaderStatus>("/bills/extract/status/");
}

export function deleteBillAttachment(billId: string, attachmentId: string): Promise<void> {
  return apiFetch<void>(`/bills/${billId}/attachments/${attachmentId}`, {
    method: "DELETE",
  });
}

// ── Payments ─────────────────────────────────────────────────────

export type PaymentItem = {
  id: string;
  bill_id: string;
  /** Invoice-style ref for the bill paid; list responses may include it. */
  bill_reference?: string;
  /** Status of the bill that owns this payment — used for per-row delete eligibility. */
  bill_status?: string;
  payment_date: string | null;
  amount: string;
  currency_code: string;
  payment_method: string;
  payment_status: string;
  reference_no: string;
  note: string;
  xero_payment_id: string;
  created_by: string | null;
  /** Resolved full name of the user who recorded the payment; populated by the list endpoint. */
  created_by_name?: string;
  created_at: string;
  updated_at: string;
};

export type PaymentListResponse = {
  paid_total: string;
  payments: PaymentItem[];
};

export type PaymentCreatePayload = {
  payment_date?: string | null;
  amount?: string;
  currency_code?: string;
  payment_method?: string;
  payment_status?: string;
  reference_no?: string;
  note?: string;
};

export function fetchPayments(billId: string): Promise<PaymentListResponse> {
  return apiFetch(`/bills/${billId}/payments`);
}

/** A bill's payment with its files, as `POST /bills/bank-slips/` answers it. */
export type BankSlipPayment = Omit<
  PaymentItem,
  "currency_code" | "note" | "xero_payment_id" | "updated_at"
> & {
  currency_code?: string;
  attachments: PaymentAttachment[];
};

/** At most this many bills a `fetchBankSlips` call names (the API's limit). */
export const BANK_SLIP_BATCH = 100;

/**
 * The bank slips of the bills on the list's screen in one read (TESTING 2026-12-29: one
 * `GET /bills/<id>/payments` per row, then one per payment for its files): each named bill of
 * this company with its own payments, newest first, and their files. An id that is not one of
 * this company's bills is left out of the answer.
 */
export function fetchBankSlips(
  ids: readonly string[],
): Promise<{ bills: { bill_id: string; payments: BankSlipPayment[] }[] }> {
  return apiFetch("/bills/bank-slips/", { method: "POST", body: JSON.stringify({ ids }) });
}

export function createPayment(billId: string, payload: PaymentCreatePayload): Promise<PaymentItem> {
  return apiFetch(`/bills/${billId}/payments`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updatePayment(
  billId: string,
  paymentId: string,
  payload: Partial<PaymentCreatePayload>,
): Promise<PaymentItem> {
  return apiFetch(`/bills/${billId}/payments/${paymentId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function deletePayment(billId: string, paymentId: string): Promise<{ message: string }> {
  return apiFetch(`/bills/${billId}/payments/${paymentId}`, {
    method: "DELETE",
  });
}

export function listPaymentAttachments(
  billId: string,
  paymentId: string,
): Promise<PaymentAttachment[]> {
  return apiFetch(`/bills/${billId}/payments/${paymentId}/attachments`);
}

export function deletePaymentAttachment(
  billId: string,
  paymentId: string,
  paymentAttachmentId: string,
): Promise<{ message: string } | undefined> {
  return apiFetch(`/bills/${billId}/payments/${paymentId}/attachments/${paymentAttachmentId}`, {
    method: "DELETE",
  });
}

/** Upload a file for a payment (e.g. bank slip). Multipart field `file`; `attachment_role` query defaults to bank_slip. */
export async function uploadPaymentAttachment(
  billId: string,
  paymentId: string,
  file: File,
  attachmentRole: string = "bank_slip",
): Promise<PaymentAttachment> {
  const form = new FormData();
  form.append("file", file);

  const qs = new URLSearchParams();
  qs.set("attachment_role", attachmentRole);

  return apiFetch<PaymentAttachment>(
    `/bills/${billId}/payments/${paymentId}/attachments?${qs.toString()}`,
    {
      method: "POST",
      body: form,
    },
  );
}

// ── Audit   ─────────────────────────────────────────────────────────

export type AuditItem = {
  id: string;
  bill_id: string;
  action: string;
  detail: string;
  date: string;
  user_id: string;
  user_name: string;
  user_email: string;
  user_first_name?: string | null;
  user_last_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
};

export function fetchAuditHistory(billId: string): Promise<AuditItem[]> {
  return apiFetch(`/bills/${billId}/audit`);
}

// ── Config ──────────────────────────────────────────────────────────

/**
 * Pass forceChartSync on Settings so Xero vs DB reconcile runs even if another list ran recently (bypasses server debounce).
 * Pass billDropdown for add/edit bill flows so the API returns only EXPENSE/DIRECTCOSTS accounts (still entity-scoped, active, chart sync rules).
 */
export function fetchEntityBillAccounts(options?: {
  forceChartSync?: boolean;
  billDropdown?: boolean;
  includeInactive?: boolean;
  accountType?: string;
}): Promise<EntityBillAccount[]> {
  const params = new URLSearchParams();
  if (options?.forceChartSync) params.set("force_chart_sync", "true");
  if (options?.billDropdown) params.set("bill_dropdown", "true");
  if (options?.includeInactive) params.set("include_inactive", "true");
  if (options?.accountType) params.set("account_type", options.accountType);
  const q = params.toString();
  return apiFetch(`/entity-bill-accounts/${q ? `?${q}` : ""}`);
}

export function updateEntityBillAccount(
  accountId: string,
  payload: Partial<Pick<EntityBillAccount, "is_active" | "sort_order">>,
): Promise<EntityBillAccount> {
  return apiFetch(`/entity-bill-accounts/${accountId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export type EntityBillContact = {
  id: string;
  entity_id: string;
  xero_contact_id: string;
  xero_org_id: string | null;
  name: string;
  category: string | null;
  /** The add's answer only: what it did (Jayden, 2026-12-23) - a new supplier, one the entity has,
   * Xero's contact of the name linked, or a deleted one brought back. */
  how?: "made" | "found" | "xero" | "back" | null;
};

/** Collapse duplicate API rows that share the same Xero ContactID (trim, case-insensitive).   */
export function dedupeEntityBillContactsByXeroId(
  contacts: EntityBillContact[],
): EntityBillContact[] {
  const seen = new Set<string>();
  const out: EntityBillContact[] = [];
  for (const c of contacts) {
    const raw = (c.xero_contact_id || "").trim();
    if (raw) {
      const key = raw.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(c);
  }
  return out;
}

/** ID dedupe then normalized display name (matches `get_entity_bill_contacts` picker output). */
export function dedupeEntityBillContactsForPicker(
  contacts: EntityBillContact[],
): EntityBillContact[] {
  const byId = dedupeEntityBillContactsByXeroId(contacts);
  const seenNames = new Set<string>();
  const out: EntityBillContact[] = [];
  for (const c of byId) {
    const nameKey = c.name.trim().replace(/\s+/g, " ").toLowerCase();
    if (!nameKey) {
      out.push(c);
      continue;
    }
    if (seenNames.has(nameKey)) continue;
    seenNames.add(nameKey);
    out.push(c);
  }
  return out;
}

export function fetchEntityBillContacts(): Promise<EntityBillContact[]> {
  return apiFetch("/entity-bill-contacts/");
}

/** Create a contact in Xero and persist `xero_contact_sync` (same auth as list). */
export function createEntityBillContact(payload: { name: string }): Promise<EntityBillContact> {
  return apiFetch<EntityBillContact>("/entity-bill-contacts/", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * A supplier the publish restored before sending (the owner, 2026-12-02 - replaces the decisions doc's
 * C4 question): archived in Minty only, it is active again and the publish goes on. Nothing is asked.
 * One archived in Xero is refused instead (`contactArchivedOf`, the user 2026-12-11).
 */
export type RestoredContact = { id: string; name: string };

/** The publish refusal's `code` when the bill's supplier is archived in Xero (the user, 2026-12-11). */
export const CONTACT_ARCHIVED = "contact_archived";

/**
 * The bill's supplier is archived in Xero (the user, 2026-12-11): the publish answers 409
 * `{error, code: "contact_archived", contact: {id, name}}` (`detail` before the shared format) and sends nothing - the API's sentence and
 * the supplier, or null for any other error. The page shows the sentence in a one-button dialog.
 */
export function contactArchivedOf(
  err: unknown,
): { sentence: string; contact: RestoredContact | null } | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as { code?: unknown; contact?: unknown } | null | undefined;
  if (body?.code !== CONTACT_ARCHIVED) return null;
  const contact = body.contact as Partial<RestoredContact> | null | undefined;
  return {
    sentence: sentenceOf(body, err.message),
    contact:
      typeof contact?.id === "string" && typeof contact.name === "string"
        ? { id: contact.id, name: contact.name }
        : null,
  };
}

/** A republish refused for what the bill is in Xero (2026-12-24): paid there and changed in Minty,
 * or deleted / voided there (Republish makes it again). */
export type XeroRefusal = { code: "xero_paid" | "xero_deleted"; sentence: string };

/** The 409 `xero_paid` / `xero_deleted` of a single publish, or null for any other error. */
export function xeroRefusalOf(err: unknown): XeroRefusal | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as { code?: unknown } | null | undefined;
  if (body?.code !== "xero_paid" && body?.code !== "xero_deleted") return null;
  return { code: body.code, sentence: sentenceOf(body, err.message) };
}

/** `POST /bills/{id}/publish/`'s answer. */
export type PublishedBill = BillDetail & { restored_contacts?: RestoredContact[] };

/** The toast for the suppliers a publish restored, or null when it restored none. */
export function restoredSentence(contacts: readonly RestoredContact[] | undefined): string | null {
  const names = Array.from(new Set((contacts ?? []).map((c) => c.name)));
  if (names.length === 0) return null;
  const list =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `Restored ${list} to publish.`;
}

/** A bill with the same date, supplier and amount as the one being saved (DUP1). */
export type DuplicateBill = {
  id: string;
  reference: string;
  contact: string;
  amount: string;
  invoice_date: string | null;
};

/**
 * The duplicate reminder (owner's decisions doc DUP1, 2026-11-19): a bill save answers 409
 * `{error, duplicates}` (`detail` before the shared format) when another bill (not voided, not this one) has the same date, supplier
 * and amount, and saves nothing; the same body again with `confirm_duplicate: true` saves it. The
 * API's sentence and the matching bills, or null for any other error.
 */
export function duplicateBillsOf(
  err: unknown,
): { sentence: string; duplicates: DuplicateBill[] } | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as { duplicates?: unknown } | null | undefined;
  const list = body?.duplicates;
  if (!Array.isArray(list) || list.length === 0) return null;
  return {
    sentence: sentenceOf(body, err.message),
    duplicates: list as DuplicateBill[],
  };
}

// ── Auth ─────────────────────────────────────────────────────────────

/**
 * Tells the server the user is signing out, then resolves either way.
 *
 * The billing cookies are cleared client-side by `clearAuth()`, so this call is
 * not what ends the session — it is what drops the user's sign-in presence, which
 * is how Minty's Settings > Users decides who to list. Every Log out button has to
 * make it, or signing out from that screen leaves the person listed as present.
 *
 * Never throws, and deliberately bypasses `apiFetch`: that wrapper answers an
 * expiring or rejected token by redirecting to login, which would hijack the
 * navigation the caller is about to perform. A logout the user asked for must not
 * be blocked by a network failure either; the worst case is a stale row that ages
 * out of the presence window on its own.
 */
export async function logoutSession(): Promise<void> {
  const auth = getAuth();
  if (!auth?.token) return;
  try {
    await fetch(`${API_BASE}/api/v1/auth/logout`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.token}`,
        "X-Entity-Id": auth.entityId,
      },
    });
  } catch {
    // proceed with local logout even if the server call fails
  }
}

// ── Xero status ──────────────────────────────────────────────────────

/**
 * Whether the current company has a live Xero connection (a linked org, not revoked, and a
 * refresh token on the connector). Payment Request Settings hides its account codes when it
 * is not. A failed read rejects - it is not "not connected".
 */
export async function fetchXeroStatus(): Promise<boolean> {
  return (await fetchConnection()).connected;
}

/**
 * The connection and who keeps the books: `mintyOnly` when the company keeps its books in Minty
 * with no Xero (Xero optional, 2026-11-10) - nothing to publish, and its bill codes are its own.
 */
export async function fetchConnection(): Promise<{ connected: boolean; mintyOnly: boolean }> {
  const data = await apiFetch<{ connected: boolean; minty_only?: boolean }>("/auth/xero-status");
  return { connected: data.connected, mintyOnly: !!data.minty_only };
}

export function fetchCurrencies(): Promise<CurrencyInfo[]> {
  return apiFetch("/currencies/");
}
