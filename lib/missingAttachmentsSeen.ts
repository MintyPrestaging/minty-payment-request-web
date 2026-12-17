"use client";

/**
 * The bills whose "Files didn't upload" notice (`MissingAttachmentsNotice`) this person has
 * already been shown, so it is shown once per person per bill (the user, 2026-12-17).
 *
 * It lives in `localStorage` - per browser, never sent anywhere - under the signed-in person's
 * id (the token's `user_id`), as a JSON array of bill ids, newest last and capped at
 * `MAX_SEEN`. Every read and write is wrapped: when storage is unavailable (private mode, full,
 * blocked) the in-memory copy still holds for the tab's life. With no `user_id` in the token,
 * only the in-memory copy is kept.
 */
import { decodeJwtPayload, getAuth } from "@/lib/auth";

const STORAGE_KEY_PREFIX = "minty:missing-attachments-seen:";

/** The most bill ids kept per person; the oldest go first. */
export const MAX_SEEN = 500;

/** Per person id ("" with no id): the fallback, and the copy for a tab whose storage fails. */
const memory = new Map<string, Set<string>>();

/** The signed-in person's id (the token's `user_id`), or "" when there is none. Never throws. */
export function currentUserId(): string {
  const token = getAuth()?.token;
  const id = token ? decodeJwtPayload(token)?.user_id : undefined;
  return typeof id === "string" ? id : "";
}

function storageKey(userId: string): string {
  return `${STORAGE_KEY_PREFIX}${userId}`;
}

function readStored(userId: string): string[] {
  if (!userId) return [];
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    /* private mode / unavailable / malformed */
    return [];
  }
}

/** Every bill id this person has been shown the notice for. */
export function seenBillIds(userId: string): Set<string> {
  const seen = new Set(readStored(userId));
  for (const id of memory.get(userId) ?? []) seen.add(id);
  return seen;
}

/** Records that this person has been shown the notice for `billIds`. */
export function markBillsSeen(userId: string, billIds: readonly string[]): void {
  if (billIds.length === 0) return;
  const mem = memory.get(userId) ?? new Set<string>();
  for (const id of billIds) mem.add(id);
  memory.set(userId, mem);
  if (!userId) return;

  const fresh = new Set(billIds);
  const next = [...readStored(userId).filter((id) => !fresh.has(id)), ...fresh].slice(-MAX_SEEN);
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(next));
  } catch {
    /* ignore: the in-memory copy still holds */
  }
}

/** Forgets the in-memory copy; storage is the test's to clear. */
export function _resetMissingAttachmentsSeenForTests(): void {
  memory.clear();
}
