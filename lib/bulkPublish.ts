import {
  ApiError,
  contactArchivedOf,
  isXeroAuthError,
  publishBill,
  XERO_RECONNECT_MESSAGE,
  type PublishedBill,
  type RestoredContact,
} from "@/lib/api";

/**
 * Bulk Publish on the list: each selected bill is published on its own and EVERY answer is waited
 * for, so one refusal never hides what the others did. The answers are sorted:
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
};

const NOT_SENT = "This payment didn't quite make it over to Xero. Mind trying again?";

/**
 * Xero allows an organisation 60 calls a minute and 5 at once, and a first publish spends about 6
 * (2026-12-24: bulk publish lost bills and files to Xero's limit). So the list sends 2 bills at a
 * time, and a bill Xero is busy for is sent again after the wait the API names (`Retry-After`),
 * up to 5 tries and 4 minutes a bill, before it counts as not published.
 */
export const PUBLISH_POOL = 2;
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

export async function publishEach(
  ids: readonly string[],
  publish: (id: string) => Promise<Partial<PublishedBill> | unknown> = publishBill,
  /** Told as each bill is done, whichever way it went (the publishing overlay's count). */
  onSettled?: (done: number, total: number) => void,
  clock: RetryClock = {},
): Promise<BulkPublishResult> {
  let done = 0;
  let next = 0;
  const answers: PromiseSettledResult<unknown>[] = new Array(ids.length);
  const worker = async () => {
    while (next < ids.length) {
      const i = next;
      next += 1;
      try {
        answers[i] = { status: "fulfilled", value: await publishWithRetry(ids[i], publish, clock) };
      } catch (reason) {
        answers[i] = { status: "rejected", reason };
      }
      onSettled?.((done += 1), ids.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PUBLISH_POOL, ids.length) }, worker));
  const result: BulkPublishResult = { published: [], restored: [], failed: [] };
  const seen = new Set<string>();
  answers.forEach((answer, i) => {
    const id = ids[i];
    if (answer.status === "fulfilled") {
      result.published.push(id);
      const restored =
        (answer.value as Partial<PublishedBill> | null | undefined)?.restored_contacts ?? [];
      for (const contact of restored) {
        if (seen.has(contact.id)) continue;
        seen.add(contact.id);
        result.restored.push(contact);
      }
      return;
    }
    const err: unknown = answer.reason;
    result.failed.push({
      id,
      message: isXeroAuthError(err)
        ? XERO_RECONNECT_MESSAGE
        : (contactArchivedOf(err)?.sentence ?? (err instanceof ApiError ? err.message : NOT_SENT)),
    });
  });
  return result;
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
