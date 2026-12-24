"use client";

import type { XeroRefusal } from "@/lib/api";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * A republish refused for what the bill is in Xero (2026-12-24, the bill page only; `xeroRefusalOf`
 * in lib/api.ts). Deleted or voided there: asks, Republish makes it again (`recreate`) / Cancel. Paid
 * there and changed in Minty: the API's sentence, what to do in Xero, and OK. It stays open until a
 * button is pressed (Escape does nothing). On minty-web's `ConfirmDialog` (owner, 2026-11-17), above
 * the page and its forms (z 440).
 */
export function XeroRefusedDialog({
  refusal,
  pending = false,
  onRepublish,
  onClose,
}: {
  /** The refusal; null keeps the dialog closed. */
  refusal: XeroRefusal | null;
  pending?: boolean;
  onRepublish: () => void;
  onClose: () => void;
}) {
  const deleted = refusal?.code === "xero_deleted";
  return (
    <ConfirmDialog
      open={refusal !== null}
      zIndex={440}
      title={deleted ? "Deleted in Xero" : "Paid in Xero"}
      pending={pending}
      acknowledgeOnly={!deleted}
      onConfirm={onRepublish}
      confirmLabel="Republish"
      confirmVariant="primary"
      onClose={onClose}
      onDismiss={() => undefined}
    >
      {deleted
        ? "This payment request was deleted or voided in Xero. Do you want to republish it? It goes back into Xero as a new bill."
        : `${refusal?.sentence ?? ""} Remove the payment in Xero first, then republish.`}
    </ConfirmDialog>
  );
}
