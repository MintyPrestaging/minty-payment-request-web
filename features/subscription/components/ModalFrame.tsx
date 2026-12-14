"use client";

// COPY of minty-web/components/ui/ModalFrame.tsx (2026-10-01; there since 2026-10-05) - lifted into @minty/shared at Part 3 step 4;
// change all three (minty-web, here, Flask's port: Minty static/js/minty_dialog.js + static/css/minty_dialog.css).
// Local change (2026-11-17, owner: every question on minty-web's dialog): `role` and the described-by link,
// so the payment-request confirms stay `alertdialog`s named and described by their own words; labels may be nodes.

/**
 * Every portal modal's frame: the page blurred behind a pale backdrop, and one card over it.
 * Escape closes it through `onDismiss` (a click on the backdrop never does - the user, 2026-12-14) - unless `busy`, when nothing
 * closes it, because what the card is doing (a charge, a move) must not be abandoned mid-way.
 *
 * Extracted from `ConfirmDialog` (Figma 04-G / section 06) so a modal without a Minty in the
 * corner is the same modal rather than a second copy of the backdrop and the keyboard handling.
 * `className` dresses the card. (The billing-account dialogs are not on it: they are
 * onboarding's sheet - `AccountSheet` - whose scrim scrolls with a tall card form.)
 */

import { useEffect, type ReactNode } from "react";

export function ModalFrame({
  labelledBy,
  busy,
  onDismiss,
  role = "dialog",
  describedBy,
  className,
  children,
}: {
  /** The id of the heading that names the dialog. */
  labelledBy: string;
  busy: boolean;
  onDismiss: () => void;
  /** `alertdialog` for a question that must be answered (the payment-request confirms, 2026-11-17). */
  role?: "dialog" | "alertdialog";
  /** The id of what describes the dialog (its sentences). */
  describedBy?: string;
  className: string;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onDismiss]);

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-4">
      <div aria-hidden="true" className="absolute inset-0 bg-surface-card/60 backdrop-blur-[3px]" />
      <div
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        className={`relative w-full ${className}`}
      >
        {children}
      </div>
    </div>
  );
}
