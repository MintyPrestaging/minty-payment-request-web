"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, createEntityBillContact, type EntityBillContact } from "@/lib/api";
import { useToast } from "@/components/Toast";
import {
  SUPPLIER_ADDED,
  SUPPLIER_ADDED_IN_MINTY,
  supplierBack,
  supplierFound,
  supplierFromXero,
} from "@/lib/formMessages";

/** The toast after "+ Add": never "added" when the name was the entity's or Xero's already
 * (Jayden, 2026-12-23). A company without Xero keeps a new supplier in Minty: the API answers it
 * with no organisation. */
function addedMessage(created: EntityBillContact): string {
  if (created.how === "found") return supplierFound(created.name);
  if (created.how === "xero") return supplierFromXero(created.name);
  if (created.how === "back") return supplierBack(created.name);
  return created.xero_org_id ? SUPPLIER_ADDED : SUPPLIER_ADDED_IN_MINTY;
}

/** The API's cap (Bill.contact_name holds 100), checked as the name is typed. */
const NEW_SUPPLIER_NAME_MAX = 100;
const NAME_TOO_LONG = "Keep the supplier's name to 100 characters or fewer.";
/** Shown on top as the list opens, before anything is typed (owner, 2026-11-12). */
const TYPE_TO_ADD = "Type a supplier name to add a new supplier";

const inputClassBase =
  "box-border h-11 min-h-[44px] w-full border bg-surface-card px-3 text-base text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 sm:min-h-11 sm:text-sm ";

export type BillContactPickerProps = {
  id: string;
  contacts: EntityBillContact[];
  xeroContactId: string;
  contactName: string;
  onChange: (patch: { xero_contact_id: string; contact: string }) => void;
  /** After GET, merges `ensureMerged` into the list when missing (e.g. new contact not yet in index). */
  refetchContacts: (ensureMerged?: EntityBillContact) => Promise<void>;
  disabled?: boolean;
  error?: boolean;
  /** Mandatory: announced here, since the label's red asterisk is aria-hidden. */
  required?: boolean;
  /** Corner radius on the text field (default matches bill modal). */
  controlRoundedClassName?: string;
};

export function BillContactPicker({
  id,
  contacts,
  xeroContactId,
  contactName,
  onChange,
  refetchContacts,
  disabled = false,
  error = false,
  required = false,
  controlRoundedClassName = "rounded-2xl",
}: BillContactPickerProps) {
  const { showToast } = useToast();
  const listboxId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0, width: 0 });
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const trimmedName = contactName.trim();
  const q = trimmedName.toLowerCase();
  const filtered = contacts.filter((c) => !q || c.name.toLowerCase().includes(q));

  const nameMatchesExisting =
    trimmedName.length > 0 &&
    contacts.some((c) => c.name.trim().toLowerCase() === trimmedName.toLowerCase());

  const showAddNewRow = trimmedName.length > 0 && !nameMatchesExisting;
  const nameTooLong = showAddNewRow && trimmedName.length > NEW_SUPPLIER_NAME_MAX;
  const showHint = !trimmedName && !disabled;
  // the hint alone opens the list, so a company with no supplier yet still learns how to add one
  const menuHasContent = showHint || filtered.length > 0 || showAddNewRow;

  const updatePosition = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setMenuPos({ top: rect.bottom + 4, left: rect.left, width: rect.width });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const onResizeOrScroll = () => updatePosition();
    window.addEventListener("resize", onResizeOrScroll);
    window.addEventListener("scroll", onResizeOrScroll, true);
    return () => {
      window.removeEventListener("resize", onResizeOrScroll);
      window.removeEventListener("scroll", onResizeOrScroll, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (wrapRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  const pick = (c: EntityBillContact) => {
    onChange({ xero_contact_id: c.xero_contact_id, contact: c.name });
    setOpen(false);
    setCreateError(null);
  };

  const handleAddSupplier = async () => {
    const name = trimmedName;
    if (!name || nameTooLong || creating || disabled) return;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createEntityBillContact({ name });
      await refetchContacts(created);
      onChange({
        xero_contact_id: created.xero_contact_id,
        contact: created.name,
      });
      setOpen(false);
      showToast(addedMessage(created), "success");
    } catch (e) {
      setCreateError(
        e instanceof ApiError
          ? e.message
          : "That supplier didn't save just now. Mind trying again?",
      );
      setOpen(false);
    } finally {
      setCreating(false);
    }
  };

  const invalid = error || createError !== null || nameTooLong;
  const borderTone = invalid
    ? "border-action-danger focus:border-action-danger focus:ring-action-danger/20 "
    : "border-border-input focus:border-border-focus focus:ring-border-focus/25 ";

  const addRowText = creating ? "Creating supplier…" : `+ Add '${trimmedName}' as a new supplier`;

  const menu =
    open && menuHasContent ? (
      <ul
        ref={menuRef}
        id={listboxId}
        role="listbox"
        className="fixed z-[410] max-h-60 overflow-y-auto overflow-x-hidden rounded-lg border border-border-input bg-surface-card py-1 shadow-lg ring-1 ring-border-subtle [-webkit-overflow-scrolling:touch]"
        style={{
          top: menuPos.top,
          left: menuPos.left,
          width: Math.max(menuPos.width, 120),
        }}
      >
        {showHint ? (
          // a note, never a choice
          <li
            role="presentation"
            className="border-b border-border-subtle px-3 py-2 text-xs text-text-secondary"
          >
            {TYPE_TO_ADD}
          </li>
        ) : null}
        {filtered.map((c) => (
          <li
            key={c.xero_contact_id}
            role="option"
            aria-selected={xeroContactId === c.xero_contact_id}
            className={
              "cursor-pointer px-3 py-2.5 text-sm text-text-primary transition-colors " +
              (xeroContactId === c.xero_contact_id
                ? "bg-state-selected font-semibold text-text-link"
                : "hover:bg-state-selected")
            }
            onMouseDown={(e) => {
              e.preventDefault();
            }}
            onClick={() => pick(c)}
          >
            {c.name}
          </li>
        ))}
        {showAddNewRow ? (
          <li
            role="option"
            aria-selected={false}
            aria-disabled={nameTooLong || undefined}
            aria-label={
              creating
                ? "Creating supplier"
                : nameTooLong
                  ? `Add ${trimmedName} as a new supplier. ${NAME_TOO_LONG}`
                  : `Add ${trimmedName} as a new supplier`
            }
            className={
              "cursor-pointer px-3 py-2.5 text-left text-sm font-medium break-words text-text-secondary transition-colors " +
              (filtered.length > 0 ? "border-t border-border-subtle " : "") +
              (nameTooLong
                ? "cursor-not-allowed"
                : creating || disabled
                  ? "cursor-not-allowed opacity-60"
                  : "hover:bg-state-selected")
            }
            onMouseDown={(e) => {
              e.preventDefault();
            }}
            onClick={() => {
              if (!disabled && !creating && !nameTooLong) void handleAddSupplier();
            }}
          >
            {nameTooLong ? (
              <>
                {/* The reason lives on the option too: the open menu covers the note under the field. */}
                <span className="block opacity-60">{addRowText}</span>
                <span className="mt-0.5 block text-xs font-normal text-status-danger-ink">
                  {NAME_TOO_LONG}
                </span>
              </>
            ) : (
              addRowText
            )}
          </li>
        ) : null}
      </ul>
    ) : null;

  return (
    <div ref={wrapRef} className="w-full min-w-0">
      <div className="relative min-w-0">
        <input
          ref={inputRef}
          id={id}
          type="text"
          autoComplete="off"
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          aria-autocomplete="list"
          aria-invalid={invalid || undefined}
          aria-required={required || undefined}
          disabled={disabled || creating}
          value={contactName}
          placeholder="Select a supplier"
          onChange={(e) => {
            onChange({ xero_contact_id: "", contact: e.target.value });
            setCreateError(null);
            setOpen(true);
          }}
          onFocus={(e) => !e.currentTarget.dataset.quietFocus && setOpen(true)}
          // a refused Confirm focuses it closed (lib/focusField); a click then opens it
          onClick={() => setOpen(true)}
          className={`${inputClassBase} ${controlRoundedClassName} ${borderTone}`}
        />
      </div>
      {createError ? (
        <p className="mt-1 text-xs text-status-danger-ink" role="alert">
          {createError}
        </p>
      ) : nameTooLong ? (
        <p className="mt-1 text-xs text-status-danger-ink" role="alert">
          {NAME_TOO_LONG}
        </p>
      ) : null}
      {typeof document !== "undefined" && menu ? createPortal(menu, document.body) : null}
    </div>
  );
}
