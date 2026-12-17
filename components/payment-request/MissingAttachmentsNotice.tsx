"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { fetchMissingAttachments, type MissingAttachmentsBill } from "@/lib/api";
import { currentUserId, markBillsSeen, seenBillIds } from "@/lib/missingAttachmentsSeen";
import { ATTACHMENTS_CHANGED } from "@/lib/uploadAttachments";
import { useCompanyPages } from "@/lib/useCompanyPages";

import { ConfirmDialog } from "./ConfirmDialog";

/**
 * Some attachments didn't upload (the user, 2026-12-11): the server lists the company's requests
 * whose files didn't all arrive (`POST /bills/attachments-missing/`,
 * `bills/services/expected_files.py`), and this pop-up names them. Each request links to its page
 * with its upload dialog open (`?upload=1`).
 *
 * Shown ONCE per person per bill (the user, 2026-12-17): the moment it is shown for some bills,
 * their ids are remembered for this person (`lib/missingAttachmentsSeen.ts`, `localStorage`
 * keyed by the token's `user_id`), and it never shows for them again - not after a reload, not
 * while the bill stays a draft with the file missing. A bill that newly has missing files still
 * shows once. The server still refuses submit/publish while files are missing.
 *
 * Asked again on every address and after any upload (`ATTACHMENTS_CHANGED`); a request already
 * on screen stays until Close or a link, or until its files arrive. On minty-web's
 * `ConfirmDialog`.
 */
export function MissingAttachmentsNotice() {
  const pages = useCompanyPages();
  const pathname = usePathname();
  const [bills, setBills] = useState<MissingAttachmentsBill[]>([]);

  const check = useCallback(() => {
    fetchMissingAttachments()
      .then((found) => {
        const seen = seenBillIds(currentUserId());
        // Keep what is on screen (still missing); add only bills not shown to this person before.
        setBills((shown) => {
          const onScreen = new Set(shown.map((b) => b.id));
          return found.filter((b) => onScreen.has(b.id) || !seen.has(b.id));
        });
      })
      .catch((e) => console.error("Could not check for attachments that didn't upload:", e));
  }, []);

  useEffect(() => {
    check();
  }, [check, pathname]);

  useEffect(() => {
    window.addEventListener(ATTACHMENTS_CHANGED, check);
    return () => window.removeEventListener(ATTACHMENTS_CHANGED, check);
  }, [check]);

  // Showing is seeing: remembered as soon as it is on screen, not only on Close.
  useEffect(() => {
    if (bills.length > 0)
      markBillsSeen(
        currentUserId(),
        bills.map((b) => b.id),
      );
  }, [bills]);

  const close = () => setBills([]);

  if (bills.length === 0) return null;
  const link = (b: MissingAttachmentsBill, text: string) => (
    <Link
      href={`${pages.request(b.id, b.reference)}?upload=1`}
      onClick={close}
      className="font-semibold text-text-link underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
    >
      {text}
    </Link>
  );
  return (
    <ConfirmDialog
      open
      zIndex={430}
      title="Files didn't upload"
      acknowledgeOnly
      acknowledgeLabel="Close"
      onClose={close}
    >
      {bills.length === 1 ? (
        <>
          Some attachments didn&apos;t upload for {bills[0].reference}.{" "}
          {link(bills[0], "Click here to upload them again.")}
        </>
      ) : (
        <>
          <span className="block">
            Some attachments didn&apos;t upload for these payment requests. Click one to upload them
            again.
          </span>
          {bills.map((b) => (
            <span key={b.id} className="mt-2 block">
              {link(b, b.reference)}
            </span>
          ))}
        </>
      )}
    </ConfirmDialog>
  );
}
