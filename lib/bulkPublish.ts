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

export async function publishEach(
  ids: readonly string[],
  publish: (id: string) => Promise<Partial<PublishedBill> | unknown> = publishBill,
  /** Told as each answer comes back, whichever way it went (the publishing overlay's count). */
  onSettled?: (done: number, total: number) => void,
): Promise<BulkPublishResult> {
  let done = 0;
  const answers = await Promise.allSettled(
    ids.map((id) => publish(id).finally(() => onSettled?.((done += 1), ids.length))),
  );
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
