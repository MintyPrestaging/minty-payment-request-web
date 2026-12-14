"use client";

import { createPortal } from "react-dom";
import { useEffect, useId, useRef, useState } from "react";
import { UploadBox } from "@minty/shared/ui";
import { pushAppScrollLock } from "@/lib/appScrollRoot";
import { ApiError } from "@/lib/api";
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
  PreviewBlock,
  ViewFullButton,
} from "@/lib/filePreview";
import { filesNotOpenable, filesTooBig } from "@/lib/formMessages";
import { FileRowRemoveButton } from "@/components/payment-request/FileRowRemoveButton";

export type UploadInvoiceAttachmentModalProps = {
  open: boolean;
  onClose: () => void;
  onUpload: (files: File[]) => Promise<void> | void;
};

type UploadedEntry = { id: string; file: File };

function getUploadedFileIconInfo(filename: string): { icon: string; iconClass: string } {
  const ext = filename.trim().split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return { icon: "picture_as_pdf", iconClass: "text-status-danger-ink" };
  if (
    ext === "jpg" ||
    ext === "jpeg" ||
    ext === "png" ||
    ext === "heic" ||
    ext === "heif" ||
    ext === "webp" ||
    ext === "gif"
  )
    return { icon: "image", iconClass: "text-status-info-ink" };
  if (ext === "html" || ext === "htm")
    return { icon: "html", iconClass: "text-status-warning-ink" };
  return { icon: "draft", iconClass: "text-text-secondary" };
}

export function UploadInvoiceAttachmentModal({
  open,
  onClose,
  onUpload,
}: UploadInvoiceAttachmentModalProps) {
  const titleId = useId();
  const previewSubtitleId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadedFiles, setUploadedFiles] = useState<UploadedEntry[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const uploadErrorId = useId();
  /** A file problem, not a server one: a failed upload leaves its files staged, a refused one does not. */
  const filesMissing = Boolean(uploadError) && uploadedFiles.length === 0;

  const previewFile = previewFileId
    ? (uploadedFiles.find((x) => x.id === previewFileId)?.file ?? null)
    : null;

  useEffect(() => {
    if (!previewFile) {
      setPreviewObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(previewFile);
    setPreviewObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [previewFile]);

  useEffect(() => {
    if (previewFileId && !uploadedFiles.some((x) => x.id === previewFileId)) setPreviewFileId(null);
  }, [uploadedFiles, previewFileId]);

  useEffect(() => {
    if (!open) {
      setUploadedFiles([]);
      setUploadError(null);
      setUploading(false);
      setPreviewFileId(null);
      setViewerOpen(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return pushAppScrollLock();
  }, [open]);

  // Two levels, not three: the full-screen viewer swallows Escape in the capture phase
  // (AttachmentFullScreenViewer), so this handler never sees the keystroke that closes it.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (previewFileId) {
        setPreviewFileId(null);
        return;
      }
      if (!uploading) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, previewFileId, uploading]);

  /** Files picked or dropped on the box: checked, then added. */
  const addFiles = (list: File[]) => {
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
    const added: UploadedEntry[] = Array.from(list).map((file) => ({
      id:
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`,
      file,
    }));
    setUploadedFiles((prev) => [...prev, ...added]);
    setPreviewFileId(added[added.length - 1]?.id ?? null);
    setUploadError(null);
  };

  const handleFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    addFiles(Array.from(e.target.files ?? []));
    e.target.value = "";
  };

  const removeFile = (entryId: string) => {
    setUploadedFiles((prev) => prev.filter((x) => x.id !== entryId));
  };

  const handleUploadClick = async () => {
    if (uploadedFiles.length === 0) {
      setUploadError("I need at least one file to work with first.");
      return;
    }
    if (uploading) return;
    setUploadError(null);
    setUploading(true);
    try {
      await Promise.resolve(onUpload(uploadedFiles.map((x) => x.file)));
      onClose();
    } catch (e) {
      setUploadError(
        e instanceof ApiError
          ? e.message
          : "That upload didn't quite go through. Mind trying again?",
      );
    } finally {
      setUploading(false);
    }
  };

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center overflow-clip overscroll-none p-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] sm:p-4 md:p-6"
      role="presentation"
    >
      {/* A click on the backdrop never closes it (the user, 2026-12-14); Escape and its buttons do. */}
      <div aria-hidden="true" className="absolute inset-0 bg-overlay-scrim backdrop-blur-[1px]" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={previewFile ? previewSubtitleId : undefined}
        className="relative z-[1] flex max-h-[min(100dvh-1rem,760px)] w-full min-w-0 max-w-[520px] flex-col rounded-xl bg-surface-card shadow-xl ring-1 ring-border-subtle sm:max-h-[min(92dvh,760px)] sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border-subtle px-4 pb-3 pt-4 sm:gap-4 sm:px-6 sm:pb-4 sm:pt-6">
          <div className="min-w-0 pr-2">
            <h2
              id={titleId}
              className="text-lg font-bold leading-snug text-text-primary sm:text-xl md:text-2xl"
            >
              Upload Attachment
            </h2>
            <p className="mt-1 text-sm text-text-secondary">
              Add invoice images or PDFs to this payment.
            </p>
          </div>
          <button
            type="button"
            onClick={() => !uploading && onClose()}
            className={`-mr-1 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-state-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus ${uploading ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
            aria-label="Close"
            disabled={uploading}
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

          {/* Vertical layout aligned with bank slip modal: preview → file list → dashed upload */}
          <div className="flex flex-col gap-6">
            {/* nothing to preview, no preview box (the user, 2026-12-11): empty, it hides */}
            <div className="min-w-0 empty:hidden">
              {previewFile && previewObjectUrl ? (
                <div className="flex flex-col">
                  <div className="flex gap-3 pb-2">
                    <span
                      className={`material-symbols-outlined mt-0.5 shrink-0 text-[28px] leading-none sm:text-[32px] ${getUploadedFileIconInfo(previewFile.name).iconClass}`}
                      aria-hidden
                    >
                      {getUploadedFileIconInfo(previewFile.name).icon}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium text-text-primary sm:text-base">
                        {previewFile.name}
                      </p>
                      <p
                        id={previewSubtitleId}
                        className="mt-1 text-[11px] font-medium uppercase tracking-wide text-text-muted sm:text-xs"
                      >
                        Document preview<span className="text-text-disabled"> • </span>
                        {formatFileSize(previewFile.size)}
                      </p>
                    </div>
                  </div>
                  <div className="relative mt-3 min-h-[min(42dvh,280px)] overflow-auto rounded-lg bg-state-hover p-2 sm:min-h-[min(45dvh,320px)] sm:p-3">
                    <ViewFullButton name={previewFile.name} onClick={() => setViewerOpen(true)} />
                    <PreviewBlock {...fileToPreviewItem(previewFile, previewObjectUrl)} />
                  </div>
                </div>
              ) : null}
            </div>

            <div className="min-w-0">
              <div className="mb-2 flex items-baseline justify-between gap-3">
                <p className="min-w-0 text-[11px] font-semibold uppercase tracking-wide text-text-secondary">
                  Selected files ({uploadedFiles.length})
                  <RequiredMark />
                </p>
                {uploadedFiles.length > 0 ? (
                  <span className="shrink-0 text-[10px] font-medium text-text-muted sm:text-[11px]">
                    Click the file to preview
                  </span>
                ) : null}
              </div>

              <ul className="flex flex-col gap-2">
                {uploadedFiles.map(({ id, file }) => {
                  const { icon, iconClass } = getUploadedFileIconInfo(file.name);
                  const selected = previewFileId === id;
                  return (
                    <li
                      key={id}
                      className={
                        "relative flex items-center justify-start rounded-lg border bg-surface-card px-3 py-2.5 pr-11 sm:gap-2 sm:pr-3 " +
                        (selected
                          ? "border-border-selected ring-2 ring-border-selected/20"
                          : "border-border-input")
                      }
                    >
                      <button
                        type="button"
                        onClick={() => setPreviewFileId(id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center justify-start gap-2 rounded-md text-left"
                        aria-pressed={selected}
                        aria-label={"Preview " + file.name}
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
                        label={"Remove " + file.name}
                        onClick={() => removeFile(id)}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>

            <UploadBox
              title="Upload attachments"
              formats={ATTACHMENT_FORMATS}
              invalid={filesMissing}
              onOpen={() => fileInputRef.current?.click()}
              onDrop={addFiles}
            >
              <input
                onClick={(e) => e.stopPropagation()}
                ref={fileInputRef}
                type="file"
                className="hidden"
                multiple
                accept={ATTACHMENT_ACCEPT}
                onChange={handleFilesSelected}
                aria-label="Choose files to attach"
                aria-required="true"
                aria-invalid={filesMissing ? true : undefined}
                aria-describedby={uploadError ? uploadErrorId : undefined}
              />
            </UploadBox>
          </div>
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-border-subtle px-4 py-3 sm:flex-row sm:justify-end sm:gap-3 sm:px-6 sm:py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={uploading}
            className="box-border h-12 min-h-[48px] w-full min-w-0 cursor-pointer rounded-lg border border-border-input bg-surface-card px-3 text-sm font-semibold text-text-primary transition-colors hover:bg-state-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus disabled:cursor-not-allowed disabled:opacity-50 sm:h-11 sm:min-h-[44px] sm:flex-1 sm:px-4"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleUploadClick()}
            disabled={uploading}
            className="box-border h-12 min-h-[48px] w-full min-w-0 cursor-pointer rounded-lg border border-transparent bg-action-primary px-4 text-sm font-semibold text-action-on-primary shadow-sm transition-colors hover:bg-action-primary-hover active:bg-action-primary-pressed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus disabled:cursor-not-allowed disabled:opacity-60 sm:h-11 sm:min-h-[44px] sm:flex-1"
          >
            {uploading ? "Uploading…" : "Upload"}
          </button>
        </div>
      </div>
      {viewerOpen && previewFile && previewObjectUrl ? (
        <AttachmentFullScreenViewer
          item={fileToPreviewItem(previewFile, previewObjectUrl)}
          onClose={() => setViewerOpen(false)}
        />
      ) : null}
    </div>,
    document.body,
  );
}
