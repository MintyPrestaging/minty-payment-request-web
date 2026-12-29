"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ThemedSelectOption } from "@/components/ThemedSelect";
import {
  ApiError,
  contactArchivedOf,
  publishBill,
  xeroRefusalOf,
  type XeroRefusal,
  dedupeEntityBillContactsForPicker,
  fetchBill,
  fetchEntityBillAccounts,
  fetchEntityBillContacts,
  isDuplicateBillReferenceError,
  isXeroAuthError,
  restoredSentence,
  updateBill,
  XERO_RECONNECT_MESSAGE,
  type BillDetail,
  type EntityBillContact,
} from "@/lib/api";
import { publishWithRetry } from "@/lib/bulkPublish";
import { enrichAccountCodeWithOptions } from "@/lib/billFormSelectOptions";
import { useEntityCurrencyDecimals } from "@/lib/entityCurrency";
import { DuplicateBillQuestion, useDuplicateBillQuestion } from "./DuplicateBillDialog";
import {
  billToDetailedInfo,
  buildBillUpdatePayload,
  PICK_SUPPLIER_MESSAGE,
  supplierArchivedNote,
  supplierNeedsPick,
} from "@/lib/paymentRequestBillMap";
import { BillActionBar } from "./BillActionBar";
import { ContactArchivedDialog } from "./ContactArchivedDialog";
import { XeroRefusedDialog } from "./XeroRefusedDialog";
import { useToast } from "@/components/Toast";
import {
  EasyViewDetailedInformationSkeleton,
  EasyViewDraftBillActionsRow,
  EasyViewDraftDetailedInformation,
  EasyViewDraftDetailedInformationEdit,
  type EasyViewDraftDetailActions,
} from "./EasyViewDraftDetailedInformation";
import type { PaymentRequestDetailedInfoData } from "./PaymentRequestDetailedInfo";
import type { PaymentRequestRow } from "./PaymentRequestTable";
import {
  ACCOUNT_EMPTY,
  AMOUNT_EMPTY,
  AMOUNT_ZERO,
  DUE_DATE_EMPTY,
  INVOICE_DATE_EMPTY,
  SUPPLIER_EMPTY,
} from "@/lib/formMessages";
import { PublishingOverlay } from "@minty/shared/ui";

type FieldErrors = Partial<
  Record<"invoiceDate" | "dueDate" | "amount" | "contact" | "accountCode", string>
>;

function validateDraftDetail(
  d: PaymentRequestDetailedInfoData,
  savedContact: string,
): FieldErrors | null {
  const errors: FieldErrors = {};
  if (!d.accountCode.trim()) errors.accountCode = ACCOUNT_EMPTY;
  if (!d.contact.trim()) errors.contact = SUPPLIER_EMPTY;
  else if (supplierNeedsPick(d, savedContact)) errors.contact = PICK_SUPPLIER_MESSAGE;
  if (!d.invoiceDate.trim()) errors.invoiceDate = INVOICE_DATE_EMPTY;
  if (!d.dueDate.trim()) errors.dueDate = DUE_DATE_EMPTY;
  const amt = Number.parseFloat((d.amount ?? "").replace(/,/g, ""));
  if (!(d.amount ?? "").trim()) {
    errors.amount = AMOUNT_EMPTY;
  } else if (!Number.isFinite(amt) || amt <= 0) {
    errors.amount = AMOUNT_ZERO;
  }
  return Object.keys(errors).length ? errors : null;
}

export function EasyViewDraftDetailBody({
  billId,
  actions,
  isElevated,
  isViewOnly,
  onBillSaved,
}: {
  billId: string;
  actions: EasyViewDraftDetailActions;
  isElevated: boolean;
  isViewOnly: boolean;
  onBillSaved?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [bill, setBill] = useState<BillDetail | null>(null);
  const [detail, setDetail] = useState<PaymentRequestDetailedInfoData | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [accountOptions, setAccountOptions] = useState<ThemedSelectOption[]>([]);
  const [entityBillContacts, setEntityBillContacts] = useState<EntityBillContact[]>([]);

  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState<PaymentRequestDetailedInfoData | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [billNoError, setBillNoError] = useState<string | null>(null);
  const [accountCodeError, setAccountCodeError] = useState<string | null>(null);
  const [submitAttemptFieldErrors, setSubmitAttemptFieldErrors] = useState<FieldErrors | null>(
    null,
  );
  const { showToast } = useToast();
  const decimals = useEntityCurrencyDecimals();
  // DUP1: a save that looks like another bill asks first (Save anyway resends with the flag)
  const {
    ask: askDuplicate,
    confirmed: duplicateConfirmed,
    question: duplicateQuestion,
  } = useDuplicateBillQuestion<"save">();

  const applyEntityBillContacts = useCallback((contacts: EntityBillContact[]) => {
    setEntityBillContacts(dedupeEntityBillContactsForPicker(contacts));
  }, []);

  const refetchEntityBillContacts = useCallback(
    async (ensureMerged?: EntityBillContact) => {
      const list = await fetchEntityBillContacts();
      const mergedId = (ensureMerged?.xero_contact_id || "").trim().toUpperCase();
      let merged =
        ensureMerged &&
        mergedId &&
        !list.some((c) => (c.xero_contact_id || "").trim().toUpperCase() === mergedId)
          ? [...list, ensureMerged]
          : list;
      merged = [...merged].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
      );
      applyEntityBillContacts(merged);
    },
    [applyEntityBillContacts],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setBill(null);
    setDetail(null);
    setLoadErr(null);
    setIsEditing(false);
    setDraft(null);
    setBillNoError(null);
    setAccountCodeError(null);
    setSubmitAttemptFieldErrors(null);

    Promise.all([
      fetchBill(billId),
      fetchEntityBillAccounts({ billDropdown: true }),
      fetchEntityBillContacts(),
    ])
      .then(([b, accounts, contactList]) => {
        if (cancelled) return;
        const opts: ThemedSelectOption[] = accounts
          .filter((a) => a.is_active)
          .map((a) => ({
            value: `${a.account_code} - ${a.account_name}`,
            label: `${a.account_code} - ${a.account_name}`,
          }));
        setAccountOptions(opts);
        applyEntityBillContacts(contactList);
        const d = billToDetailedInfo(b);
        setBill(b);
        setDetail({
          ...d,
          accountCode: enrichAccountCodeWithOptions(d.accountCode, opts),
        });
      })
      .catch((e) => {
        if (!cancelled)
          setLoadErr(
            e instanceof ApiError
              ? e.message
              : "This payment didn't come through. Mind trying again?",
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [billId, applyEntityBillContacts]);

  const handlePatch = useCallback((patch: Partial<PaymentRequestDetailedInfoData>) => {
    if (Object.prototype.hasOwnProperty.call(patch, "billNo")) setBillNoError(null);
    if (Object.prototype.hasOwnProperty.call(patch, "accountCode")) setAccountCodeError(null);
    setSubmitAttemptFieldErrors((prev) => {
      if (!prev) return null;
      const next = { ...prev };
      if (Object.prototype.hasOwnProperty.call(patch, "invoiceDate")) delete next.invoiceDate;
      if (Object.prototype.hasOwnProperty.call(patch, "dueDate")) delete next.dueDate;
      if (Object.prototype.hasOwnProperty.call(patch, "amount")) delete next.amount;
      if (Object.prototype.hasOwnProperty.call(patch, "currencyCode")) delete next.amount;
      if (
        Object.prototype.hasOwnProperty.call(patch, "contact") ||
        Object.prototype.hasOwnProperty.call(patch, "xero_contact_id")
      ) {
        delete next.contact;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "accountCode")) delete next.accountCode;
      return Object.keys(next).length ? next : null;
    });
    setDraft((d) => (d ? { ...d, ...patch } : null));
  }, []);

  const handleEdit = useCallback(() => {
    if (!bill) return;
    const base = billToDetailedInfo(bill, decimals);
    setDraft({
      ...base,
      accountCode: enrichAccountCodeWithOptions(base.accountCode, accountOptions),
    });
    setIsEditing(true);
    setBillNoError(null);
    setAccountCodeError(null);
    setSubmitAttemptFieldErrors(null);
  }, [bill, accountOptions, decimals]);

  const handleCancel = useCallback(async () => {
    setBillNoError(null);
    setAccountCodeError(null);
    setSubmitAttemptFieldErrors(null);
    try {
      const fresh = await fetchBill(billId);
      const d = billToDetailedInfo(fresh);
      setBill(fresh);
      setDetail({
        ...d,
        accountCode: enrichAccountCodeWithOptions(d.accountCode, accountOptions),
      });
      setDraft(null);
      setIsEditing(false);
    } catch {
      setDraft(null);
      setIsEditing(false);
    }
  }, [billId, accountOptions]);

  const handleSave = useCallback(async () => {
    const confirmDuplicate = duplicateConfirmed();
    if (!bill || !draft) return;
    setBillNoError(null);
    setAccountCodeError(null);
    const fieldErr = validateDraftDetail(draft, bill.contact);
    if (fieldErr) {
      setSubmitAttemptFieldErrors(fieldErr);
      return;
    }
    setSubmitAttemptFieldErrors(null);
    setIsSaving(true);
    try {
      const payload = buildBillUpdatePayload(bill, draft, decimals);
      const updated = await updateBill(
        billId,
        confirmDuplicate ? { ...payload, confirm_duplicate: true } : payload,
      );
      const d = billToDetailedInfo(updated, decimals);
      setBill(updated);
      setDetail({
        ...d,
        accountCode: enrichAccountCodeWithOptions(d.accountCode, accountOptions),
      });
      setDraft(null);
      setIsEditing(false);
      onBillSaved?.();
    } catch (e) {
      if (askDuplicate(e, "save")) return;
      if (isDuplicateBillReferenceError(e)) {
        setBillNoError(e.message);
      } else {
        showToast(
          e instanceof ApiError ? e.message : "That didn't quite save. Mind trying again?",
          "error",
        );
      }
    } finally {
      setIsSaving(false);
    }
  }, [
    bill,
    draft,
    billId,
    accountOptions,
    onBillSaved,
    decimals,
    askDuplicate,
    duplicateConfirmed,
  ]);

  if (loading) {
    return <EasyViewDetailedInformationSkeleton mode="draftCard" />;
  }
  if (loadErr) {
    return (
      <div className="text-sm text-status-danger-ink" role="alert">
        {loadErr}
      </div>
    );
  }
  if (!bill || !detail) return null;

  const detailDisabled =
    isViewOnly ||
    !isElevated ||
    (bill.status ?? "").trim().toLowerCase().replace(/-/g, "_") === "void";

  if (isEditing && draft) {
    return (
      <div className="w-full min-w-0 max-w-full space-y-4">
        <EasyViewDraftDetailedInformationEdit
          actions={actions}
          data={draft}
          isSaving={isSaving}
          disabled={detailDisabled}
          billNoError={billNoError}
          accountCodeError={accountCodeError ?? submitAttemptFieldErrors?.accountCode ?? null}
          invoiceDateError={submitAttemptFieldErrors?.invoiceDate ?? null}
          dueDateError={submitAttemptFieldErrors?.dueDate ?? null}
          amountError={submitAttemptFieldErrors?.amount ?? null}
          contactError={
            submitAttemptFieldErrors?.contact ??
            // a supplier archived in Xero, said before publish (the user, 2026-12-29)
            supplierArchivedNote(bill, draft)
          }
          accountOptions={accountOptions}
          entityBillContacts={entityBillContacts}
          onRefetchEntityBillContacts={refetchEntityBillContacts}
          onPatchChange={handlePatch}
          onCancel={() => {
            void handleCancel();
          }}
          onSave={() => {
            void handleSave();
          }}
        />
        <DuplicateBillQuestion
          question={duplicateQuestion}
          currencyCode={bill.currency_code}
          saves={{ save: () => void handleSave() }}
        />
      </div>
    );
  }

  return (
    <EasyViewDraftDetailedInformation
      data={detail}
      actions={actions}
      onEdit={handleEdit}
      editDisabled={detailDisabled}
      contactNote={bill.published !== "published" ? supplierArchivedNote(bill, detail) : null}
    />
  );
}

/** Easy-view inline panel: fetch bill and show the same detailed information layout read-only (paid / voided / returned). */
export function EasyViewReadonlyBillDetailBody({
  billId,
  listStatus,
  isElevated,
  isViewOnly,
  onRequestVoidBill,
  onBillUpdated,
  voidBillPending = false,
}: {
  billId: string;
  listStatus: PaymentRequestRow["status"];
  isElevated: boolean;
  isViewOnly: boolean;
  onRequestVoidBill: () => void;
  onBillUpdated?: () => void;
  voidBillPending?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<PaymentRequestDetailedInfoData | null>(null);
  const [fullBill, setFullBill] = useState<BillDetail | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const [archivedSentence, setArchivedSentence] = useState<string | null>(null);
  // a republish refused for a bill paid or deleted in Xero (2026-12-24): its dialog
  const [xeroRefusal, setXeroRefusal] = useState<XeroRefusal | null>(null);
  const { showToast } = useToast();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setDetail(null);
    setFullBill(null);
    setLoadErr(null);
    void fetchBill(billId)
      .then((b) => {
        if (cancelled) return;
        const d = billToDetailedInfo(b);
        setDetail({ ...d, accountCode: enrichAccountCodeWithOptions(d.accountCode, []) });
        setFullBill(b);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setLoadErr(
          e instanceof ApiError
            ? e.message
            : "This payment didn't come through. Mind trying again?",
        );
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [billId]);

  const showPaidReturnedBar = listStatus === "Paid" || listStatus === "Returned";

  const billStatusNorm = useMemo(
    () => (fullBill?.status ?? "").trim().toLowerCase().replace(/-/g, "_"),
    [fullBill?.status],
  );

  const publishStatus = useMemo((): "draft" | "published" | "failed" => {
    const pub = (fullBill?.published ?? "").trim();
    if (pub === "published" || billStatusNorm === "authorised" || billStatusNorm === "authorized") {
      return "published";
    }
    if (pub === "failed") return "failed";
    return "draft";
  }, [fullBill?.published, billStatusNorm]);

  const voidDisabled = useMemo(() => {
    if (!fullBill || isPublishing || voidBillPending) return true;
    if (isViewOnly) return true;
    if (billStatusNorm === "void") return true;
    if ((billStatusNorm === "paid" || billStatusNorm === "authorised") && !isElevated) return true;
    if (billStatusNorm === "returned" && !isElevated) return true;
    return false;
  }, [fullBill, isPublishing, voidBillPending, isViewOnly, billStatusNorm, isElevated]);

  const publishDisabled = useMemo(() => {
    if (!fullBill || isPublishing || voidBillPending) return true;
    if (isViewOnly) return true;
    if (billStatusNorm === "void") return true;
    if (!isElevated) return true;
    return false;
  }, [fullBill, isPublishing, voidBillPending, isViewOnly, billStatusNorm, isElevated]);

  // `asked.recreate`: the Xero dialog's Republish
  const handlePublishToXero = useCallback(
    async (asked?: { recreate?: boolean }) => {
      const recreate = asked?.recreate === true;
      setIsPublishing(true);
      try {
        const updated = await publishWithRetry(billId, (id) => publishBill(id, { recreate }));
        setFullBill(updated);
        const d = billToDetailedInfo(updated);
        setDetail({ ...d, accountCode: enrichAccountCodeWithOptions(d.accountCode, []) });
        onBillUpdated?.();
        const restored = restoredSentence(updated.restored_contacts);
        if (restored) showToast(restored, "info");
      } catch (e) {
        // the supplier is archived in Xero (the user, 2026-12-11): the sentence in a dialog, not a toast
        const archived = contactArchivedOf(e);
        if (archived) {
          setArchivedSentence(archived.sentence);
          return;
        }
        // paid or deleted in Xero (2026-12-24): a dialog that stays until answered, not a toast
        const refused = xeroRefusalOf(e);
        if (refused) {
          setXeroRefusal(refused);
          return;
        }
        showToast(
          isXeroAuthError(e)
            ? XERO_RECONNECT_MESSAGE
            : e instanceof ApiError
              ? e.message
              : "This payment didn't quite make it over to Xero. Mind trying again?",
          "error",
        );
      } finally {
        setIsPublishing(false);
      }
    },
    [billId, onBillUpdated, showToast],
  );

  if (loading) {
    return (
      <EasyViewDetailedInformationSkeleton
        mode="readOnly"
        showFooterActionsSkeleton={showPaidReturnedBar}
      />
    );
  }
  if (loadErr) {
    return (
      <div className="text-sm text-status-danger-ink" role="alert">
        {loadErr}
      </div>
    );
  }
  if (!detail) return null;

  return (
    <EasyViewDraftDetailedInformation
      readOnly
      data={detail}
      contactNote={
        showPaidReturnedBar && fullBill && fullBill.published !== "published"
          ? supplierArchivedNote(fullBill, detail)
          : null
      }
      readOnlyFooter={
        showPaidReturnedBar && fullBill ? (
          <>
            <BillActionBar
              onDeleteBill={onRequestVoidBill}
              onPublishToXero={() => {
                void handlePublishToXero();
              }}
              deleteDisabled={voidDisabled}
              publishDisabled={publishDisabled}
              publishStatus={publishStatus}
              publishPending={isPublishing}
              isDraftBill={false}
              voidButtonTrailing
            />
            <ContactArchivedDialog
              sentence={archivedSentence}
              onClose={() => setArchivedSentence(null)}
            />
            <XeroRefusedDialog
              refusal={xeroRefusal}
              pending={isPublishing}
              onRepublish={() => {
                setXeroRefusal(null);
                void handlePublishToXero({ recreate: true });
              }}
              onClose={() => setXeroRefusal(null)}
            />
            {/* the full-screen overlay while it publishes, as Petty Cash's (the user, 2026-12-21) */}
            <PublishingOverlay
              open={isPublishing}
              label="Publishing to Xero..."
              progress={{ kind: "indeterminate" }}
            />
          </>
        ) : null
      }
    />
  );
}
