import {
  ApiError,
  contactArchivedOf,
  isXeroAuthError,
  publishBill,
  publishBills,
  refusalAsError,
  XERO_RECONNECT_MESSAGE,
  type PublishedBill,
  type PublishManyAnswer,
  type RestoredContact,
} from "@/lib/api";

/**
 * Bulk Publish on the list (Step 2 of the bulk-publish fix, 2026-12-24): the selected bills go in one
 * request (`POST /bills/publish/`, up to `MOST_PER_REQUEST` a request; the API sends the new invoices to
 * Xero in batches and their files follow in the background), and every bill's own answer is read, so
 * one refusal never hides what the others did. The answers are sorted:
 *
 * - `published` - in Xero now;
 * - `restored` - the archived suppliers those publishes restored first (the owner, 2026-12-02), each
 *   once however many bills share it;
 * - `failed` - any refusal, with the API's own sentence (a Xero sign-in problem reads as the
 *   reconnect sentence, as on a single bill; a supplier archived in Xero - 409 `contact_archived`,
 *   the user 2026-12-11 - its sentence naming the supplier, which the one summary toast says).
 */
export type BulkPublishResult = {
  published: string[];
  restored: RestoredContact[];
  failed: { id: string; message: string }[];
  /** bills whose files are still going to Xero after the answer */
  filesUploading: number;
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

function messageOf(err: unknown): string {
  if (isXeroAuthError(err)) return XERO_RECONNECT_MESSAGE;
  return contactArchivedOf(err)?.sentence ?? (err instanceof ApiError ? err.message : NOT_SENT);
}

export async function publishMany(
  ids: readonly string[],
  publish: (ids: readonly string[]) => Promise<PublishManyAnswer> = publishBills,
  /**
   * Told as answers come back: how many bills are published so far (the publishing overlay's
   * "N of M published"). A refused bill is never counted (TESTING, 2026-12-24: 28 published read
   * "29 of 29 published"), so the count ends short of the total when one is refused.
   */
  onSettled?: (done: number, total: number) => void,
  { sleep = realSleep, now = Date.now }: RetryClock = {},
): Promise<BulkPublishResult> {
  const result: BulkPublishResult = { published: [], restored: [], failed: [], filesUploading: 0 };
  const seen = new Set<string>();
  const started = now();
  let pending = [...ids];
  let done = 0;
  for (let tries = 1; pending.length > 0; tries += 1) {
    const busy: { id: string; err: unknown }[] = [];
    let wait = 0;
    for (let start = 0; start < pending.length; start += MOST_PER_REQUEST) {
      const chunk = pending.slice(start, start + MOST_PER_REQUEST);
      let answer: PublishManyAnswer;
      try {
        answer = await publish(chunk);
      } catch (err) {
        // the request refused as a whole: every bill of it, or all sent again when Xero was busy
        const seconds = busyWaitSeconds(err);
        if (seconds !== null) {
          busy.push(...chunk.map((id) => ({ id, err })));
          wait = Math.max(wait, seconds);
        } else {
          result.failed.push(...chunk.map((id) => ({ id, message: messageOf(err) })));
        }
        onSettled?.(done, ids.length);
        continue;
      }
      result.published.push(...answer.published);
      result.filesUploading += answer.files_uploading ?? 0;
      for (const contact of answer.restored_contacts ?? []) {
        if (seen.has(contact.id)) continue;
        seen.add(contact.id);
        result.restored.push(contact);
      }
      done += answer.published.length;
      for (const refusal of answer.failed) {
        const err = refusalAsError(refusal);
        if (refusal.busy) {
          busy.push({ id: refusal.id, err });
          wait = Math.max(wait, DEFAULT_WAIT_SECONDS);
        } else {
          result.failed.push({ id: refusal.id, message: messageOf(err) });
        }
      }
      onSettled?.(done, ids.length);
    }
    pending = busy.map((b) => b.id);
    if (pending.length === 0) break;
    const ms = Math.min(Math.max(wait, 1), LONGEST_WAIT_SECONDS) * 1000;
    if (tries >= MOST_TRIES || now() - started + ms > MOST_MS_PER_BILL) {
      result.failed.push(...busy.map((b) => ({ id: b.id, message: messageOf(b.err) })));
      break;
    }
    await sleep(ms);
  }
  // the order the bills were picked in
  const order = new Map(ids.map((id, i) => [id, i]));
  const byPick = (a: string, b: string) => (order.get(a) ?? 0) - (order.get(b) ?? 0);
  result.published.sort(byPick);
  result.failed.sort((a, b) => byPick(a.id, b.id));
  return result;
}

/** The toast once the invoices are in Xero and their files still going; null when none are. */
export function uploadingSentence(published: number, filesUploading: number): string | null {
  if (published === 0 || filesUploading === 0) return null;
  return published === 1
    ? "1 payment request published. Its attachments are still uploading."
    : `${published} payment requests published. Attachments are still uploading.`;
}

/**
 * One toast for the refusals: the count, then each distinct
 * sentence once (three bills refused for the same reason say it once). Null when there are none.
 */
export function failedSummary(failed: BulkPublishResult["failed"]): string | null {
  if (failed.length === 0) return null;
  const reasons = Array.from(new Set(failed.map((f) => f.message)));
  const head =
    failed.length === 1
      ? "1 payment request wasn't published."
      : `${failed.length} payment requests weren't published.`;
  return `${head} ${reasons.join(" ")}`;
}
