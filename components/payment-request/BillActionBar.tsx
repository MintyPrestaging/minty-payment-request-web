"use client";

import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { BillDraftSubmitButton } from "./BillDraftSubmitButton";
import { useMintyOnly } from "@/lib/useMintyOnly";

const ROW_MENU_MIN_WIDTH_PX = 160;

const rowMenuButtonClass =
  "box-border inline-flex h-9 min-h-9 w-9 min-w-9 cursor-pointer items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-state-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus disabled:cursor-not-allowed disabled:text-text-disabled disabled:hover:bg-transparent sm:h-10 sm:min-h-10 sm:w-10 sm:min-w-10";

type BillActionBarProps = {
  onDeleteBill?: () => void;
  onPublishToXero?: () => void;
  deleteDisabled?: boolean;
  publishDisabled?: boolean;
  /** Why Publish is held, shown beside it (a gated button says why; e.g. an edit not saved yet). */
  publishDisabledReason?: string;
  publishStatus?: "draft" | "published" | "failed";
  publishPending?: boolean;
  draftSubmit?: {
    show: boolean;
    onClick: () => void;
    disabled?: boolean;
    pending?: boolean;
  };
  showVoidBill?: boolean;
  endRowPrefix?: ReactNode;
  useActionsOverflowMenu?: boolean;
  overflowShowPublish?: boolean;
  overflowShowRepublish?: boolean;
  overflowMenuTriggerDisabled?: boolean;
  overflowVoidDisabled?: boolean;
  isDraftBill?: boolean;
  /** When true with void/delete shown: same easy-view row as draft — actions `justify-end`, void then publish (publish on the right). */
  voidButtonTrailing?: boolean;
};

export function BillActionBar({
  onDeleteBill,
  onPublishToXero,
  deleteDisabled,
  publishDisabled,
  publishDisabledReason,
  publishStatus,
  publishPending,
  draftSubmit,
  showVoidBill = true,
  endRowPrefix,
  useActionsOverflowMenu = false,
  overflowShowPublish = false,
  overflowShowRepublish = false,
  overflowMenuTriggerDisabled = false,
  overflowVoidDisabled = false,
  isDraftBill = false,
  voidButtonTrailing = false,
}: BillActionBarProps) {
  // A company keeping its books in Minty has nothing to publish (Xero optional, 2026-11-10).
  const mintyOnly = useMintyOnly();
  const removeMenuLabel = isDraftBill ? "Delete" : "Void";
  const removePrimaryLabel = isDraftBill ? "Delete Payment" : "Void Payment";
  const isPublished = publishStatus === "published";
  const menuId = useId();
  const publishReasonId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });

  useLayoutEffect(() => {
    if (!menuOpen || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    setPos({ top: r.bottom + 4, left: Math.max(8, r.right - ROW_MENU_MIN_WIDTH_PX) });
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    const onMouseDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("[data-bill-action-menu-panel]")) return;
      if (t.closest("[data-bill-action-menu-trigger]")) return;
      setMenuOpen(false);
    };
    const onScroll = () => setMenuOpen(false);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menuOpen]);

  const publishItemDisabled = Boolean(publishDisabled || publishPending);
  const toggleMenu = () => {
    if (overflowMenuTriggerDisabled || publishPending) return;
    setMenuOpen((o) => !o);
  };

  const overflowMenu =
    useActionsOverflowMenu && menuOpen
      ? createPortal(
          <div
            data-bill-action-menu-panel
            id={menuId}
            role="menu"
            aria-label="Payment actions"
            className="fixed z-[400] rounded-lg border border-border-default bg-surface-card py-1 shadow-lg"
            style={{ top: pos.top, left: pos.left, minWidth: ROW_MENU_MIN_WIDTH_PX }}
          >
            {(overflowShowPublish || overflowShowRepublish) && !mintyOnly ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  disabled={publishItemDisabled}
                  aria-describedby={publishDisabledReason ? publishReasonId : undefined}
                  className="block w-full cursor-pointer px-3 py-2 text-left text-sm font-medium text-text-secondary transition-colors hover:bg-state-hover disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => {
                    if (publishItemDisabled) return;
                    setMenuOpen(false);
                    void onPublishToXero?.();
                  }}
                >
                  {overflowShowRepublish ? "Republish" : "Publish"}
                </button>
                {publishDisabledReason ? (
                  // w-0 + min-w-full: the line wraps to the menu's width instead of widening it.
                  <p
                    id={publishReasonId}
                    className="w-0 min-w-full px-3 pb-2 text-xs text-text-muted"
                  >
                    {publishDisabledReason}
                  </p>
                ) : null}
              </>
            ) : null}
            <button
              type="button"
              role="menuitem"
              disabled={overflowVoidDisabled}
              className="block w-full cursor-pointer px-3 py-2 text-left text-sm font-medium text-status-danger-ink transition-colors hover:bg-status-danger-bg disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => {
                if (overflowVoidDisabled) return;
                setMenuOpen(false);
                onDeleteBill?.();
              }}
            >
              {removeMenuLabel}
            </button>
          </div>,
          document.body,
        )
      : null;

  const voidBillButton =
    showVoidBill !== false ? (
      <button
        type="button"
        onClick={onDeleteBill}
        disabled={deleteDisabled}
        className="inline-flex h-10 min-h-[44px] w-auto shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md bg-status-danger-bg px-3 text-sm font-medium text-status-danger-ink transition-colors hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action-danger disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
      >
        {removePrimaryLabel}
        <span className="material-symbols-outlined text-[20px] leading-none" aria-hidden>
          block
        </span>
      </button>
    ) : null;

  const centerActions = (
    <>
      {endRowPrefix}
      {draftSubmit?.show ? (
        <BillDraftSubmitButton
          onClick={draftSubmit.onClick}
          disabled={draftSubmit.disabled}
          pending={draftSubmit.pending}
        />
      ) : null}
      {useActionsOverflowMenu ? (
        <>
          {/* While a publish runs the page shows the full-screen publishing overlay (the user,
              2026-12-21); `publishPending` only holds the trigger. */}
          <button
            ref={btnRef}
            type="button"
            data-bill-action-menu-trigger
            disabled={overflowMenuTriggerDisabled || publishPending}
            className={rowMenuButtonClass}
            aria-label="More payment actions"
            aria-expanded={menuOpen ? "true" : "false"}
            aria-haspopup="menu"
            aria-controls={menuOpen ? menuId : undefined}
            onClick={(e) => {
              e.preventDefault();
              toggleMenu();
            }}
          >
            <span className="material-symbols-outlined text-[22px] leading-none" aria-hidden>
              more_vert
            </span>
          </button>
          {overflowMenu}
        </>
      ) : mintyOnly ? null : (
        <button
          type="button"
          onClick={isPublished || publishDisabled ? undefined : onPublishToXero}
          disabled={isPublished || publishPending || publishDisabled}
          title={
            publishDisabled
              ? (publishDisabledReason ??
                "This payment's been voided, so there's nothing to publish.")
              : undefined
          }
          className={
            "inline-flex h-10 min-h-[44px] w-auto max-w-full shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 sm:gap-2 sm:px-4 " +
            (isPublished
              ? "border-2 border-status-success-ink bg-status-success-bg text-status-success-ink cursor-default"
              : publishDisabled
                ? "border border-border-default bg-surface-sunk text-text-disabled cursor-not-allowed"
                : "border border-border-default bg-surface-card text-text-secondary cursor-pointer hover:bg-state-hover focus-visible:outline-border-focus")
          }
        >
          {isPublished ? (
            <>
              <span
                className="material-symbols-outlined text-[20px] leading-none text-status-success-ink"
                aria-hidden
              >
                check_circle
              </span>
              Published to Xero
            </>
          ) : (
            "Publish to Xero"
          )}
          <img
            src="/xero-active.png"
            alt=""
            width={40}
            height={40}
            className={
              "h-10 w-10 shrink-0 object-contain" + (publishDisabled ? " grayscale opacity-40" : "")
            }
            aria-hidden
          />
        </button>
      )}
    </>
  );

  if (voidButtonTrailing && voidBillButton) {
    return (
      <div className="flex w-full min-w-0 flex-row flex-wrap items-center justify-end gap-2 sm:gap-3">
        {voidBillButton}
        {centerActions}
      </div>
    );
  }

  return (
    <div
      className={`flex w-full min-w-0 flex-row items-center gap-2 sm:gap-3 ${showVoidBill === false ? "justify-end" : "justify-between"}`}
    >
      {voidBillButton}
      <div className="flex min-w-0 flex-1 flex-row flex-wrap items-center justify-end gap-2 sm:gap-3">
        {centerActions}
      </div>
    </div>
  );
}
