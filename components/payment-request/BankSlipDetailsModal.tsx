"use client";

import { createPortal } from "react-dom";
import type { ChangeEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { UploadBox } from "@minty/shared/ui";
import { isHeic } from "@minty/shared/heic";
import { pushAppScrollLock } from "@/lib/appScrollRoot";
import {
  ApiError,
  deletePaymentAttachment,
  fetchPaymentAttachmentPreview,
  fetchPayments,
  updatePayment,
  uploadPaymentAttachment,
  type PaymentItem,
} from "@/lib/api";
import {
  formatFileSize,
  isAllowedAttachment,
  ATTACHMENT_ACCEPT,
  ATTACHMENT_FORMATS,
} from "@/lib/fileAttachmentPreview";
import { RequiredMark } from "@/components/RequiredMark";
import {
  AttachmentFullScreenViewer,
  fileToPreviewItem,
  nameToPreviewMime,
  PreviewBlock,
  ViewFullButton,
} from "@/lib/filePreview";
import { AttachmentDeleteConfirmModal } from "./AttachmentDeleteConfirmModal";
import { filesNotOpenable, filesTooBig } from "@/lib/formMessages";
import { FileRowRemoveButton } from "@/components/payment-request/FileRowRemoveButton";

export type BankSlipFileRef = { id: string; name: string };

export type BankSlipFileFetchSource = {
  billId: string;
  paymentId: string;
  attachmentId: string;
  fileAttachmentId?: string;
};

export type BankSlipFileDetailsOverride = Partial<{
  createdBy: string;
  createdAt: string;
  toName: string;
  toAccount: string;
  amount: string;
  fromName: string;
  fromAccount: string;
  when: string;
}>;

export type BankSlipFileEntry = BankSlipFileRef & {
  details?: BankSlipFileDetailsOverride;
  previewUrl?: string;
  fetchSource?: BankSlipFileFetchSource;
  fileSizeBytes?: number;
};

/** Row-level metadata (subtitle only in the simplified modal). */
export type BankSlipDetails = {
  createdBy: string;
  createdAt: string;
  toName: string;
  toAccount?: string;
  amount: string;
  fromName: string;
  fromAccount?: string;
  when: string;
  files: BankSlipFileEntry[];
};

export type BankSlipDetailsModalProps = {
  open: boolean;
  onClose: () => void;
  details: BankSlipDetails;
  inlineUploadBillContext?: { billId: string; currencyCode?: string };
  onInlineUploadSuccess?: () => void | Promise<void>;
  /** The Record Payment dialog: keeps slips chosen before the bill has a payment, for the
   *  payment it adds next. Without it the upload asks for the payment first. */
  onStageForNextPayment?: (files: File[]) => void;
  onRemoveFile?: (fileId: string) => void;
  allowRemoveFiles?: boolean;
  onBankSlipFileDeleted?: () => void;
};

const overlayClass =
  "fixed inset-0 z-[300] flex items-center justify-center overflow-clip overscroll-none p-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] sm:p-4 md:p-6";

const shellClass =
  "relative z-[1] flex max-h-[min(100dvh-1rem,760px)] w-full min-w-0 max-w-[520px] flex-col rounded-xl bg-surface-card shadow-xl ring-1 ring-border-subtle sm:max-h-[min(92dvh,760px)] sm:rounded-2xl";

const bankSlipModalFooterCancelClass =
  "box-border h-12 min-h-[48px] w-full min-w-0 cursor-pointer rounded-lg border border-border-input bg-surface-card px-3 text-sm font-semibold text-text-primary transition-colors hover:bg-state-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus disabled:cursor-not-allowed disabled:opacity-50 sm:h-11 sm:min-h-[44px] sm:flex-1 sm:px-4";

const bankSlipModalFooterPrimaryClass =
  "box-border h-12 min-h-[48px] w-full min-w-0 cursor-pointer rounded-lg border border-transparent bg-action-primary px-4 text-sm font-semibold text-action-on-primary shadow-sm transition-colors hover:bg-action-primary-hover active:bg-action-primary-pressed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus disabled:cursor-not-allowed disabled:opacity-60 sm:h-11 sm:min-h-[44px] sm:flex-1";

type StagedBankSlipEntry = { id: string; file: File };

function pickExistingPaymentIdForBankSlipUpload(
  payments: PaymentItem[],
  billId: string,
): string | null {
  const allForBill = payments.filter((p) => p.bill_id === billId);
  // A HKD 0.00 row is an old slip holder (made by this upload before 2026-11-03): a slip goes on
  // the real payment beside it, and on a holder only when the bill has nothing else.
  const real = allForBill.filter((p) => parseFloat(p.amount || "0") > 0);
  const forBill = real.length > 0 ? real : allForBill;
  if (forBill.length === 0) return null;

  const byDateDesc = (a: PaymentItem, b: PaymentItem) => {
    const da = (a.payment_date ?? "").trim();
    const db = (b.payment_date ?? "").trim();
    return db.localeCompare(da);
  };

  const pending = forBill.filter(
    (p) => (p.payment_status ?? "").trim().toLowerCase() === "pending",
  );
  if (pending.length > 0) {
    return [...pending].sort(byDateDesc)[0]!.id;
  }

  const settled = forBill.filter(
    (p) => (p.payment_status ?? "").trim().toLowerCase() !== "pending",
  );
  if (settled.length > 0) {
    return [...settled].sort(byDateDesc)[0]!.id;
  }

  return null;
}

function fileIconForName(filename: string): { icon: string; iconClass: string } {
  const ext = filename.trim().split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return { icon: "picture_as_pdf", iconClass: "text-status-danger-ink" };
  if (ext === "jpg" || ext === "jpeg" || ext === "png" || ext === "heic" || ext === "heif")
    return { icon: "image", iconClass: "text-status-info-ink" };
  if (ext === "html" || ext === "htm")
    return { icon: "html", iconClass: "text-status-warning-ink" };
  return { icon: "draft", iconClass: "text-text-secondary" };
}

function isPdfName(name: string): boolean {
  return name.trim().toLowerCase().endsWith(".pdf");
}

function isImageName(name: string): boolean {
  const ext = name.trim().split(".").pop()?.toLowerCase() ?? "";
  return ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif"].includes(ext);
}

function isHtmlName(name: string): boolean {
  const ext = name.trim().split(".").pop()?.toLowerCase() ?? "";
  return ext === "html" || ext === "htm";
}

/**
 * What makes a previewed file a DIFFERENT file.
 *
 * Both preview components hold state about the file in front of them - a load/ready/error state
 * and a resolved size - and both used to clear it in an effect when the props changed. React's
 * answer for "reset all state when the identity changes" is a `key`: remounting starts the state
 * at its initial value, with no setState inside an effect and no frame showing the previous
 * file's size next to this file's name.
 */
function previewIdentity(
  fileName: string,
  previewUrl?: string,
  fetchSource?: BankSlipFileFetchSource,
): string {
  return [
    fileName,
    previewUrl ?? "",
    fetchSource?.billId ?? "",
    fetchSource?.paymentId ?? "",
    fetchSource?.attachmentId ?? "",
    fetchSource?.fileAttachmentId ?? "",
  ].join("|");
}

function PreviewContent({
  fileName,
  previewUrl,
  fetchSource,
  onResolvedFileSize,
}: {
  fileName: string;
  previewUrl?: string;
  fetchSource?: BankSlipFileFetchSource;
  onResolvedFileSize?: (bytes: number) => void;
}) {
  if (previewUrl) {
    return <BlobOrUrlPreviewContent fileName={fileName} url={previewUrl} />;
  }
  if (fetchSource) {
    return (
      <FetchedPreviewContent
        key={previewIdentity(fileName, previewUrl, fetchSource)}
        fileName={fileName}
        source={fetchSource}
        onResolvedFileSize={onResolvedFileSize}
      />
    );
  }
  return (
    <p className="py-8 text-center text-sm text-text-secondary">
      No preview available for this file.
    </p>
  );
}

function BlobOrUrlPreviewContent({ fileName, url }: { fileName: string; url: string }) {
  const [viewerOpen, setViewerOpen] = useState(false);
  const item = { url, name: fileName, mime: nameToPreviewMime(fileName) };
  return (
    <div className="relative w-full">
      <ViewFullButton name={fileName} onClick={() => setViewerOpen(true)} />
      <PreviewBlock {...item} />
      {viewerOpen ? (
        <AttachmentFullScreenViewer item={item} onClose={() => setViewerOpen(false)} />
      ) : null}
    </div>
  );
}

function FetchedPreviewContent({
  fileName,
  source,
  onResolvedFileSize,
}: {
  fileName: string;
  source: BankSlipFileFetchSource;
  onResolvedFileSize?: (bytes: number) => void;
}) {
  const [viewerOpen, setViewerOpen] = useState(false);
  const [state, setState] = useState<
    | { status: "loading" }
    | { status: "ready"; url: string; mime: string; previewApiPath?: string }
    | { status: "error" }
  >({ status: "loading" });

  // No reset here: the parent keys this component on the file's identity (see previewIdentity),
  // so a different file is a fresh mount whose state already starts at "loading".
  useEffect(() => {
    let cancelled = false;
    const blobObjectUrlRef: { current: string | null } = { current: null };
    (async () => {
      try {
        const preview = await fetchPaymentAttachmentPreview(
          source.billId,
          source.paymentId,
          source.attachmentId,
          source.fileAttachmentId,
        );
        if (cancelled) return;

        // The Django proxy: a PDF is drawn through it so the browser never loads the raw B2
        // presigned URL inside a canvas/frame (Edge's cross-origin block, "Unsafe attempt to load
        // URL https://s3.us-east-005..."); an iPhone HEIC the browser can't draw is fetched
        // through it as a JPEG made on the fly (the user, 2026-11-24).
        const proxyPath = `/api/v1/bills/${source.billId}/payments/${source.paymentId}/attachments/${source.attachmentId}/preview/`;

        if (preview.kind === "embed") {
          const mime = (preview.mime_type || "").toLowerCase();
          const isPdf = mime === "application/pdf" || isPdfName(fileName);
          const previewApiPath = isPdf || isHeic(mime, fileName) ? proxyPath : undefined;
          setState({ status: "ready", url: preview.url, mime, previewApiPath });
          const sz = preview.file_size;
          if (sz != null && Number.isFinite(sz) && sz >= 0) {
            onResolvedFileSize?.(sz);
          }
          return;
        }

        const blob = preview.blob;
        const rawType = (blob.type || "").toLowerCase();
        let previewBlob = blob;
        if (isPdfName(fileName) && (!rawType || rawType === "application/octet-stream")) {
          previewBlob = new Blob([await blob.arrayBuffer()], { type: "application/pdf" });
        } else if (isImageName(fileName) && (!rawType || rawType === "application/octet-stream")) {
          const ext = fileName.trim().split(".").pop()?.toLowerCase() ?? "";
          const imageType =
            ext === "png"
              ? "image/png"
              : ext === "gif"
                ? "image/gif"
                : ext === "webp"
                  ? "image/webp"
                  : ext === "heic" || ext === "heif"
                    ? `image/${ext}`
                    : "image/jpeg";
          previewBlob = new Blob([await blob.arrayBuffer()], { type: imageType });
        }
        const objectUrl = URL.createObjectURL(previewBlob);
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        blobObjectUrlRef.current = objectUrl;
        setState({
          status: "ready",
          url: objectUrl,
          mime: previewBlob.type || "",
          ...(isHeic(previewBlob.type, fileName) ? { previewApiPath: proxyPath } : {}),
        });
        const sz = preview.file_size ?? previewBlob.size;
        if (Number.isFinite(sz) && sz >= 0) {
          onResolvedFileSize?.(sz);
        }
      } catch {
        if (!cancelled) setState({ status: "error" });
      }
    })();
    return () => {
      cancelled = true;
      if (blobObjectUrlRef.current) {
        URL.revokeObjectURL(blobObjectUrlRef.current);
        blobObjectUrlRef.current = null;
      }
    };
  }, [
    source.billId,
    source.paymentId,
    source.attachmentId,
    source.fileAttachmentId,
    onResolvedFileSize,
  ]);

  if (state.status === "loading") {
    return (
      <div className="flex min-h-[200px] items-center justify-center py-8">
        <span className="inline-flex items-center gap-2 text-sm text-text-muted">
          <span
            className="material-symbols-outlined animate-spin text-text-link text-[22px]"
            aria-hidden
          >
            progress_activity
          </span>
          Loading preview…
        </span>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <p className="py-8 text-center text-sm text-text-secondary">Could not load this file.</p>
    );
  }

  const { url, mime } = state;
  const previewApiPath = "previewApiPath" in state ? state.previewApiPath : undefined;
  const showImage = mime.startsWith("image/") || isImageName(fileName);
  const showHtml = (mime === "text/html" || isHtmlName(fileName)) && !showImage;
  // B2 serves PDFs as octet-stream; call it a PDF so PreviewBlock draws it instead of
  // falling through to its "cannot preview" card.
  const showPdf =
    !showHtml &&
    (mime === "application/pdf" || mime === "application/octet-stream" || isPdfName(fileName));
  const item = {
    url,
    name: fileName,
    mime: showImage
      ? mime.startsWith("image/")
        ? mime
        : "image/*"
      : showPdf
        ? "application/pdf"
        : showHtml
          ? "text/html"
          : mime,
    previewApiPath,
  };

  return (
    <div className="relative w-full">
      <ViewFullButton name={fileName} onClick={() => setViewerOpen(true)} />
      <PreviewBlock {...item} />
      {viewerOpen ? (
        <AttachmentFullScreenViewer item={item} onClose={() => setViewerOpen(false)} />
      ) : null}
    </div>
  );
}

function ViewBankSlipInlinePreview({
  fileName,
  previewUrl,
  fetchSource,
  previewSubtitleId,
  fileSizeBytes,
}: {
  fileName: string;
  previewUrl?: string;
  fetchSource?: BankSlipFileFetchSource;
  previewSubtitleId: string;
  fileSizeBytes?: number;
}) {
  // Keyed on the file's identity by the caller (see previewIdentity), so this starts empty for
  // every new file rather than being cleared in an effect.
  const [fetchedSize, setFetchedSize] = useState<number | undefined>(undefined);

  const displayBytes =
    fileSizeBytes != null && Number.isFinite(fileSizeBytes) && fileSizeBytes >= 0
      ? fileSizeBytes
      : fetchedSize;

  const { icon, iconClass } = fileIconForName(fileName);
  return (
    <div className="flex h-full flex-col">
      <div className="flex gap-3 pb-2">
        <span
          className={`material-symbols-outlined mt-0.5 shrink-0 text-[28px] leading-none sm:text-[32px] ${iconClass}`}
          aria-hidden
        >
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-text-primary sm:text-base">{fileName}</p>
          <p
            id={previewSubtitleId}
            className="mt-1 text-[11px] font-medium uppercase tracking-wide text-text-muted sm:text-xs"
          >
            Document preview
            {displayBytes != null && Number.isFinite(displayBytes) ? (
              <>
                <span className="text-text-disabled"> • </span>
                {formatFileSize(displayBytes)}
              </>
            ) : null}
          </p>
        </div>
      </div>
      <div className="mt-3 min-h-[min(50dvh,320px)] overflow-auto rounded-lg bg-state-hover p-2 sm:min-h-[240px] sm:p-3">
        <PreviewContent
          fileName={fileName}
          previewUrl={previewUrl}
          fetchSource={fetchSource}
          onResolvedFileSize={fetchSource ? setFetchedSize : undefined}
        />
      </div>
    </div>
  );
}

function StagedBankSlipInlinePreview({
  file,
  objectUrl,
  previewSubtitleId,
}: {
  file: File;
  objectUrl: string;
  previewSubtitleId: string;
}) {
  const { icon, iconClass } = fileIconForName(file.name);
  const [viewerOpen, setViewerOpen] = useState(false);
  const item = fileToPreviewItem(file, objectUrl);
  return (
    <div className="flex h-full flex-col">
      <div className="flex gap-3 pb-2">
        <span
          className={`material-symbols-outlined mt-0.5 shrink-0 text-[28px] leading-none sm:text-[32px] ${iconClass}`}
          aria-hidden
        >
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-text-primary sm:text-base">{file.name}</p>
          <p
            id={previewSubtitleId}
            className="mt-1 text-[11px] font-medium tracking-wide text-text-muted sm:text-xs"
          >
            Document preview<span className="text-text-disabled"> • </span>
            {formatFileSize(file.size)}
          </p>
        </div>
      </div>
      <div className="relative mt-3 min-h-[min(50dvh,320px)] overflow-auto rounded-lg bg-state-hover p-2 sm:min-h-[240px] sm:p-3">
        <ViewFullButton name={file.name} onClick={() => setViewerOpen(true)} />
        <PreviewBlock {...item} />
      </div>
      {viewerOpen ? (
        <AttachmentFullScreenViewer item={item} onClose={() => setViewerOpen(false)} />
      ) : null}
    </div>
  );
}

export function BankSlipDetailsModal({
  open,
  onClose,
  details,
  inlineUploadBillContext,
  onInlineUploadSuccess,
  onStageForNextPayment,
  onRemoveFile,
  allowRemoveFiles = true,
  onBankSlipFileDeleted,
}: BankSlipDetailsModalProps) {
  const titleId = useId();
  const descriptionId = useId();
  const previewSubtitleId = useId();
  const uploadErrorId = useId();
  const [files, setFiles] = useState<BankSlipFileEntry[]>(() => details.files);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(
    () => details.files[0]?.id ?? null,
  );
  const [selectedStagedId, setSelectedStagedId] = useState<string | null>(null);
  const [stagedUploads, setStagedUploads] = useState<StagedBankSlipEntry[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [pendingDeleteFileId, setPendingDeleteFileId] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const detailsFileIdsSigRef = useRef<string | null>(null);

  const inlineBillId = inlineUploadBillContext?.billId;

  const stagedPreviewFile = selectedStagedId
    ? (stagedUploads.find((x) => x.id === selectedStagedId)?.file ?? null)
    : null;
  const [stagedObjectUrl, setStagedObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!stagedPreviewFile) {
      setStagedObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(stagedPreviewFile);
    setStagedObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [stagedPreviewFile]);

  useEffect(() => {
    if (!open) {
      detailsFileIdsSigRef.current = null;
      return;
    }
    const nextFiles = details.files.map((f) => ({ ...f }));
    const nextSig = nextFiles.map((f) => f.id).join("\0");
    const prevSig = detailsFileIdsSigRef.current;
    detailsFileIdsSigRef.current = nextSig;

    setFiles(nextFiles);
    setPendingDeleteFileId(null);
    setDeleteError(null);
    setDeletePending(false);

    const prevIds = prevSig?.split("\0").filter(Boolean) ?? [];
    const nextIds = nextFiles.map((f) => f.id);

    if (prevSig == null) {
      setSelectedFileId(nextFiles[0]?.id ?? null);
    } else if (nextIds.length > prevIds.length) {
      const appended = nextIds.slice(prevIds.length);
      setSelectedFileId(
        appended.length ? appended[appended.length - 1]! : nextIds[nextIds.length - 1]!,
      );
    } else {
      setSelectedFileId((sel) => {
        if (sel != null && nextFiles.some((f) => f.id === sel)) return sel;
        return nextFiles[0]?.id ?? null;
      });
    }
  }, [open, details]);

  useEffect(() => {
    if (!open) {
      setStagedUploads([]);
      setSelectedStagedId(null);
      setUploadError(null);
      setUploading(false);
    }
  }, [open]);

  useEffect(() => {
    if (selectedStagedId && !stagedUploads.some((x) => x.id === selectedStagedId)) {
      setSelectedStagedId(null);
    }
  }, [stagedUploads, selectedStagedId]);

  useEffect(() => {
    setSelectedFileId((sel) => {
      if (files.length === 0) return null;
      if (sel != null && files.some((f) => f.id === sel)) return sel;
      return files[0].id;
    });
  }, [files]);

  useEffect(() => {
    if (!open) return;
    return pushAppScrollLock();
  }, [open]);

  useEffect(() => {
    if (!open || pendingDeleteFileId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, pendingDeleteFileId]);

  const removeLocal = (fileId: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== fileId));
    onRemoveFile?.(fileId);
  };

  /** Files picked or dropped on the box: checked, then added. */
  const addStagedFiles = (list: File[]) => {
    if (!list.length) return;
    const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
    const oversized = Array.from(list).filter((file) => file.size > MAX_FILE_SIZE);
    if (oversized.length > 0) {
      setUploadError(filesTooBig(oversized.map((f) => f.name)));
      return;
    }
    const disallowed = Array.from(list).filter((file) => !isAllowedAttachment(file));
    if (disallowed.length > 0) {
      setUploadError(filesNotOpenable(disallowed.map((f) => f.name)));
      return;
    }
    const added: StagedBankSlipEntry[] = Array.from(list).map((file) => ({
      id:
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`,
      file,
    }));
    setStagedUploads((prev) => [...prev, ...added]);
    setSelectedStagedId(added[added.length - 1]?.id ?? null);
    setSelectedFileId(null);
    setUploadError(null);
  };

  const handleStagedFilesSelected = (e: ChangeEvent<HTMLInputElement>) => {
    addStagedFiles(Array.from(e.target.files ?? []));
    e.target.value = "";
  };

  const slipInputRef = useRef<HTMLInputElement>(null);

  const removeStaged = (entryId: string) => {
    setStagedUploads((prev) => prev.filter((x) => x.id !== entryId));
    if (selectedStagedId === entryId) setSelectedStagedId(null);
  };

  const handleCommitInlineUpload = async () => {
    if (!inlineBillId || stagedUploads.length === 0) {
      setUploadError("I need at least one bank slip to work with first.");
      return;
    }
    setUploadError(null);
    if (uploading) return;
    setUploading(true);
    let uploaded = false;
    try {
      const { payments } = await fetchPayments(inlineBillId);
      const paymentId = pickExistingPaymentIdForBankSlipUpload(payments, inlineBillId);
      // No payment yet: never make one to hold the slip (that was the HKD 0.00 payment with no
      // date). The Record Payment dialog keeps the files for the payment it adds; anywhere else
      // the payment comes first.
      if (!paymentId) {
        if (onStageForNextPayment) {
          onStageForNextPayment(stagedUploads.map(({ file }) => file));
          setStagedUploads([]);
          setSelectedStagedId(null);
          onClose();
        } else {
          setUploadError(
            "This request has no payment yet. Record the payment first, then attach its bank slip.",
          );
        }
        return;
      }
      const existingPayment = payments.find((p) => p.id === paymentId) ?? null;
      const existingStatus = (existingPayment?.payment_status ?? "").trim().toLowerCase();

      for (const { file } of stagedUploads) {
        await uploadPaymentAttachment(inlineBillId, paymentId, file, "bank_slip");
      }

      if (existingStatus === "pending") {
        await updatePayment(inlineBillId, paymentId, { payment_status: "completed" });
      }

      setStagedUploads([]);
      setSelectedStagedId(null);
      uploaded = true;
    } catch (e) {
      setUploadError(
        e instanceof ApiError
          ? e.message
          : "That upload didn't quite go through. Mind trying again?",
      );
    } finally {
      setUploading(false);
    }
    if (!uploaded) return;
    // Outside the try: the slip is saved, so a failed refresh must not roll the payment back.
    try {
      await onInlineUploadSuccess?.();
    } catch (e) {
      console.error("Bank slip uploaded, but the refresh after it failed:", e);
    }
    onClose();
  };

  const pendingDeleteFile = pendingDeleteFileId
    ? files.find((f) => f.id === pendingDeleteFileId)
    : undefined;

  const confirmDeleteBankSlip = async () => {
    if (!pendingDeleteFileId || !pendingDeleteFile) return;
    setDeleteError(null);
    const wasLast = files.length === 1;
    try {
      if (pendingDeleteFile.fetchSource) {
        setDeletePending(true);
        const { billId, paymentId, attachmentId } = pendingDeleteFile.fetchSource;
        await deletePaymentAttachment(billId, paymentId, attachmentId);
      }
      removeLocal(pendingDeleteFileId);
      setPendingDeleteFileId(null);
      onBankSlipFileDeleted?.();
      if (wasLast) onClose();
    } catch (e) {
      setPendingDeleteFileId(null);
      setDeleteError(
        e instanceof ApiError
          ? e.message
          : "This bank slip's being a bit stubborn. Mind trying again?",
      );
    } finally {
      setDeletePending(false);
    }
  };

  const selectedEntry = files.find((f) => f.id === selectedFileId);
  const showRemoveOnRows = allowRemoveFiles;
  const showInlineUpload = inlineBillId != null;
  const previewingStaged = Boolean(selectedStagedId && stagedPreviewFile && stagedObjectUrl);
  const totalListedFiles = files.length + stagedUploads.length;
  /** A file problem, not a server one: a failed upload leaves its files staged, a refused one does not. */
  const slipsMissing = Boolean(uploadError) && stagedUploads.length === 0;
  const billTitle = details.toName.trim();

  if (!open) return null;

  return createPortal(
    <div className={overlayClass} role="presentation">
      {/* A click on the backdrop never closes it (the user, 2026-12-14); Escape and its buttons do. */}
      <div aria-hidden="true" className="absolute inset-0 bg-overlay-scrim backdrop-blur-[1px]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={
          [
            billTitle ? descriptionId : null,
            previewingStaged || selectedEntry ? previewSubtitleId : null,
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
        className={shellClass}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle px-4 pb-3 pt-4 sm:gap-4 sm:px-6 sm:pb-4 sm:pt-6">
          <div className="min-w-0 pr-2">
            <h2
              id={titleId}
              className="text-lg font-bold leading-snug text-text-primary sm:text-xl md:text-2xl"
            >
              {showInlineUpload ? "Upload Bank Slip" : "Bank Slip"}
            </h2>
            {billTitle ? (
              <p id={descriptionId} className="mt-1 break-words text-sm text-text-secondary">
                {details.toName}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="-mr-1 -mt-1 flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-state-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
            aria-label="Close"
          >
            <span className="material-symbols-outlined text-[22px] leading-none" aria-hidden>
              close
            </span>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-6 sm:py-6">
          {uploadError ? (
            <div
              id={uploadErrorId}
              className="mb-4 rounded-lg border border-status-danger-bg bg-status-danger-bg px-3 py-2 text-sm text-status-danger-ink"
              role="alert"
            >
              {uploadError}
            </div>
          ) : null}
          {deleteError ? (
            <div
              className="mb-4 rounded-lg border border-status-danger-bg bg-status-danger-bg px-3 py-2 text-sm text-status-danger-ink"
              role="alert"
            >
              {deleteError}
            </div>
          ) : null}
          <div className="flex flex-col gap-6">
            {/* nothing to preview while adding slips, no preview box (the user, 2026-12-11): empty,
                it hides; a payment with no slips and nothing to add still says so */}
            <div className="min-w-0 empty:hidden">
              {previewingStaged && stagedPreviewFile && stagedObjectUrl ? (
                <StagedBankSlipInlinePreview
                  file={stagedPreviewFile}
                  objectUrl={stagedObjectUrl}
                  previewSubtitleId={previewSubtitleId}
                />
              ) : selectedStagedId && stagedPreviewFile && !stagedObjectUrl ? (
                <div className="flex min-h-[156px] items-center justify-center rounded-lg border-2 border-dashed border-border-input bg-surface-sunk px-4 text-center text-sm text-text-muted sm:min-h-[176px]">
                  Loading preview…
                </div>
              ) : selectedEntry ? (
                <ViewBankSlipInlinePreview
                  key={previewIdentity(
                    selectedEntry.name,
                    selectedEntry.previewUrl,
                    selectedEntry.fetchSource,
                  )}
                  fileName={selectedEntry.name}
                  previewUrl={selectedEntry.previewUrl}
                  fetchSource={selectedEntry.fetchSource}
                  previewSubtitleId={previewSubtitleId}
                  fileSizeBytes={selectedEntry.fileSizeBytes}
                />
              ) : files.length === 0 && !showInlineUpload ? (
                <div className="flex min-h-[156px] items-center justify-center rounded-lg border-2 border-dashed border-border-input bg-surface-sunk px-4 text-center text-sm text-text-muted sm:min-h-[176px]">
                  No bank slips added for these payments yet.
                </div>
              ) : null}
            </div>

            {/* the title, the files and the box in one block, 8px apart (as Add Payment Request's) */}
            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-3">
                <p className="min-w-0 text-[11px] font-semibold uppercase tracking-wide text-text-secondary">
                  Uploaded files ({totalListedFiles}){showInlineUpload ? <RequiredMark /> : null}
                </p>
                {totalListedFiles > 0 ? (
                  <span className="shrink-0 text-[10px] font-medium text-text-muted sm:text-[11px]">
                    Click the file to preview
                  </span>
                ) : null}
              </div>
              <ul className="flex flex-col gap-2 empty:hidden">
                {files.map((f) => {
                  const { icon, iconClass } = fileIconForName(f.name);
                  const selected = f.id === selectedFileId && selectedStagedId == null;
                  return (
                    <li
                      key={f.id}
                      className={
                        "relative flex items-center justify-start rounded-lg border bg-surface-card px-3 py-2.5 pr-11 sm:gap-2 sm:pr-3 " +
                        (selected
                          ? "border-border-selected ring-2 ring-border-selected/20"
                          : "border-border-input")
                      }
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFileId(f.id);
                          setSelectedStagedId(null);
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center justify-start gap-2 rounded-md text-left"
                        aria-pressed={selected}
                        aria-label={`Preview ${f.name}`}
                      >
                        <span
                          className={`material-symbols-outlined shrink-0 text-[22px] leading-none sm:text-[26px] ${iconClass}`}
                          aria-hidden
                        >
                          {icon}
                        </span>
                        <span className="min-w-0 break-words text-left text-sm leading-snug text-text-primary sm:flex-1 sm:truncate sm:leading-normal">
                          {f.name}
                        </span>
                      </button>
                      {showRemoveOnRows ? (
                        <FileRowRemoveButton
                          label={`Delete ${f.name}`}
                          onClick={() => {
                            setDeleteError(null);
                            setPendingDeleteFileId(f.id);
                          }}
                        />
                      ) : null}
                    </li>
                  );
                })}
                {stagedUploads.map(({ id, file }) => {
                  const { icon, iconClass } = fileIconForName(file.name);
                  const selected = selectedStagedId === id;
                  return (
                    <li
                      key={`staged-${id}`}
                      className={
                        "relative flex items-center justify-start rounded-lg border bg-surface-card px-3 py-2.5 pr-11 sm:gap-2 sm:pr-3 " +
                        (selected
                          ? "border-border-selected ring-2 ring-border-selected/20"
                          : "border-border-input")
                      }
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedStagedId(id);
                          setSelectedFileId(null);
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center justify-start gap-2 rounded-md text-left"
                        aria-pressed={selected}
                        aria-label={`Preview ${file.name}`}
                      >
                        <span
                          className={`material-symbols-outlined shrink-0 text-[22px] leading-none sm:text-[26px] ${iconClass}`}
                          aria-hidden
                        >
                          {icon}
                        </span>
                        <span className="min-w-0 break-words text-left text-sm leading-snug text-text-primary sm:flex-1 sm:truncate sm:leading-normal">
                          {file.name}
                        </span>
                      </button>
                      <FileRowRemoveButton
                        label={`Remove ${file.name}`}
                        onClick={() => removeStaged(id)}
                      />
                    </li>
                  );
                })}
              </ul>

              {showInlineUpload ? (
                <UploadBox
                  title="Upload bank slips"
                  formats={ATTACHMENT_FORMATS}
                  invalid={slipsMissing}
                  disabled={uploading}
                  onOpen={() => slipInputRef.current?.click()}
                  onDrop={addStagedFiles}
                >
                  <input
                    onClick={(e) => e.stopPropagation()}
                    ref={slipInputRef}
                    type="file"
                    className="hidden"
                    multiple
                    accept={ATTACHMENT_ACCEPT}
                    onChange={handleStagedFilesSelected}
                    disabled={uploading}
                    aria-label="Choose bank slips to attach"
                    aria-required="true"
                    aria-invalid={slipsMissing ? true : undefined}
                    aria-describedby={uploadError ? uploadErrorId : undefined}
                  />
                </UploadBox>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-border-subtle px-4 py-3 sm:flex-row sm:justify-end sm:gap-3 sm:px-6 sm:py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={uploading}
            className={bankSlipModalFooterCancelClass}
          >
            Cancel
          </button>
          {showInlineUpload ? (
            <button
              type="button"
              onClick={() => void handleCommitInlineUpload()}
              disabled={uploading || stagedUploads.length === 0}
              className={bankSlipModalFooterPrimaryClass}
            >
              {uploading ? "Uploading…" : "Upload"}
            </button>
          ) : null}
        </div>
      </div>
      <AttachmentDeleteConfirmModal
        open={pendingDeleteFileId != null}
        count={1}
        pending={deletePending}
        variant="bankSlip"
        fileName={pendingDeleteFile?.name}
        onClose={() => {
          if (!deletePending) {
            setPendingDeleteFileId(null);
            setDeleteError(null);
          }
        }}
        onConfirm={() => void confirmDeleteBankSlip()}
      />
    </div>,
    document.body,
  );
}
