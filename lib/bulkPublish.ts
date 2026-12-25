import {
  ApiError,
  contactArchivedOf,
  isXeroAuthError,
  publishBill,
  publishBills,
  refusalAsError,
  XERO_RECONNECT_MESSAGE,
  type PublishedBill,
  type BillListItem,
  type PublishQueuedAnswer,
} from "@/lib/api";

/**
 * Bulk Publish on the list, in the background (2026-12-24): the selected bills go to the API up to
 * `MOST_PER_REQUEST` a request (`POST /bills/publish/`), which answers at once - each bill queued for
 * the server's job or refused at the door (not found, a draft, already publishing) - so the person can
 * leave the page. The server publishes them (batches, Xero's busy waited out, files after) and the list
 * says how each ended (`publishing`, `publish_refused_reason`); `settled` reads that.
 */
export type BulkPublishResult = {
  queued: string[];
  /** `busy`: Xero stayed busy for it through every try */
  failed: { id: string; message: string; busy?: boolean }[];
};

const NOT_SENT = "This payment didn't quite make it over to Xero. Mind trying again?";

/**
 * Xero allows an organisation 60 calls a minute and 5 at once (2026-12-24: bulk publish lost bills and
 * files to Xero's limit). A bill Xero is busy for is sent again after the wait the API names
 * (`Retry-After`, else 20 s), up to 5 tries and 4 minutes, before it counts as not published.
 */
export const MOST_PER_REQUEST = 50;
const DEFAULT_WAIT_SECONDS = 20;
const LONGEST_WAIT_SECONDS = 60;
const MOST_TRIES = 5;
const MOST_MS_PER_BILL = 4 * 60_000;

export type RetryClock = {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Seconds to wait before sending a busy bill again; null when the refusal is not "busy". */
export function busyWaitSeconds(err: unknown): number | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 429) return err.retryAfter ?? DEFAULT_WAIT_SECONDS;
  // a 503 with a wait is a busy Xero; one without (Xero didn't answer) is told at once
  if (err.status === 503 && err.retryAfter !== null) return err.retryAfter;
  return null;
}

/**
 * Publishes one bill, waiting out a busy Xero by itself (the detail page's Publish and each bill
 * of a bulk publish). Any other refusal, or busy past the limits, is thrown as it came.
 */
export async function publishWithRetry<T = PublishedBill>(
  id: string,
  publish: (id: string) => Promise<T> = publishBill as unknown as (id: string) => Promise<T>,
  { sleep = realSleep, now = Date.now }: RetryClock = {},
): Promise<T> {
  const started = now();
  for (let tries = 1; ; tries += 1) {
    try {
      return await publish(id);
    } catch (err) {
      const wait = busyWaitSeconds(err);
      if (wait === null || tries >= MOST_TRIES) throw err;
      const ms = Math.min(Math.max(wait, 1), LONGEST_WAIT_SECONDS) * 1000;
      if (now() - started + ms > MOST_MS_PER_BILL) throw err;
      await sleep(ms);
    }
  }
}

/** A publish refusal as the sentence shown: reconnect Xero, the archived supplier's, or the API's. */
export function publishErrorMessage(err: unknown): string {
  if (isXeroAuthError(err)) return XERO_RECONNECT_MESSAGE;
  return contactArchivedOf(err)?.sentence ?? (err instanceof ApiError ? err.message : NOT_SENT);
}

export async function publishMany(
  ids: readonly string[],
  publish: (ids: readonly string[]) => Promise<PublishQueuedAnswer> = publishBills,
): Promise<BulkPublishResult> {
  const result: BulkPublishResult = { queued: [], failed: [] };
  for (let start = 0; start < ids.length; start += MOST_PER_REQUEST) {
    const chunk = ids.slice(start, start + MOST_PER_REQUEST);
    try {
      const answer = await publish(chunk);
      result.queued.push(...answer.queued);
      result.failed.push(
        ...answer.failed.map((r) => ({
          id: r.id,
          message: publishErrorMessage(refusalAsError(r)),
        })),
      );
    } catch (err) {
      // the request refused as a whole (a Xero sign-in problem, no answer): every bill of it
      result.failed.push(...chunk.map((id) => ({ id, message: publishErrorMessage(err) })));
    }
  }
  return result;
}

/** How a background publish's bills stand on the list just read. */
export type Settled = {
  /** every watched bill is done (or no longer on the list) */
  done: boolean;
  /** how many of the watched bills are done, for the progress bar */
  finished: number;
  published: string[];
  refused: BulkPublishResult["failed"];
};

/** Reads the watched bills off the list: still publishing, published, or refused with the reason the
 * server wrote. A bill not on the list (another page, a filter) counts as done. `current` false: the
 * rows were read before the press (the reload is still on its way), so nothing counts yet - the bar
 * opened on "N of N" from the old rows, then fell to 0 (2026-12-25). */
export function settled(
  watched: readonly string[],
  rows: readonly Pick<BillListItem, "id" | "published" | "publishing" | "publish_refused_reason">[],
  current = true,
): Settled {
  if (!current) return { done: false, finished: 0, published: [], refused: [] };
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: Settled = { done: true, finished: 0, published: [], refused: [] };
  for (const id of watched) {
    const row = byId.get(id);
    if (!row?.publishing) out.finished += 1;
    if (!row) continue;
    if (row.publishing) {
      out.done = false;
    } else if (row.published === "published") {
      out.published.push(id);
    } else if (row.publish_refused_reason) {
      const busy = row.publish_refused_reason.startsWith("Xero is busy");
      out.refused.push({ id, message: row.publish_refused_reason, ...(busy ? { busy } : {}) });
    }
  }
  return out;
}

/** The toast when the queued bills are in: how many were published. */
export function publishedSentence(count: number): string | null {
  if (count === 0) return null;
  return count === 1 ? "1 payment request published." : `${count} payment requests published.`;
}

/** Bills named one by one in the summary; the rest stay ticked on the list. */
export const MOST_NAMED = 5;

/**
 * The summary toast of a bulk publish's refusals. Given `nameOf` (a bill's "Supplier (reference)" from
 * the list's rows), each bill is named with its own reason, one a line - up to `MOST_NAMED`, then how
 * many more stay ticked (TESTING, 2026-12-24: with 2+ refused it never said which); the bills Xero
 * stayed busy for share one line. Without names, or for a bill it can't name, the reasons alone.
 */
export function failedSummary(
  failed: BulkPublishResult["failed"],
  nameOf?: (id: string) => string | undefined,
): string | null {
  if (failed.length === 0) return null;
  const head =
    failed.length === 1
      ? "1 payment request wasn't published."
      : `${failed.length} payment requests weren't published.`;
  if (!nameOf) {
    const reasons = Array.from(new Set(failed.map((f) => f.message)));
    return `${head} ${reasons.join(" ")}`;
  }
  const busy = failed.filter((f) => f.busy);
  const refused = failed.filter((f) => !f.busy);
  const lines = refused.slice(0, MOST_NAMED).map((f) => {
    const name = nameOf(f.id);
    return name ? `${name}: ${f.message}` : f.message;
  });
  const more = refused.length - MOST_NAMED;
  if (more > 0) lines.push(`…and ${more} more, still ticked.`);
  if (busy.length === 1) {
    const name = nameOf(busy[0].id);
    lines.push(name ? `${name}: ${busy[0].message}` : busy[0].message);
  } else if (busy.length > 1) {
    lines.push(`${busy.length} payment requests: ${busy[0].message}`);
  }
  return [head, ...Array.from(new Set(lines))].join("\n");
}
