# Payment requests — the list, the dialog, the detail page

The screens of the bills module. Every write goes to minty-payment-request-api (`lib/api.ts`), and
that service's rules are the ones that hold (`minty-payment-request-api/docs/features/payment-requests.md`);
this page is what the person sees and where each piece of the screen lives.

## The list (`/entity/<shortid>/<name>/payment-request`, `components/payment-request/PaymentRequestView.tsx`)

- **Tabs** are the bill statuses (`PaymentRequestToolbar.PAYMENT_REQUEST_STATUS_FILTERS`):
  All, Payment Requested, Partially Paid, Returned, Paid, Draft, Voided — the display
  labels for `submitted`, `partially_paid`, `returned`, `paid`, `draft`, `void`
  (`lib/billStatusDisplay.ts`). On desktop several can be stacked; on mobile it is a
  single-select menu.
- **What it reads (TESTING 2026-12-29):** the list once (`GET /bills/`, a hundred rows a page, walked to the end; the company's currency only formats the rows' money, so its arrival redraws them instead of reading the list again), then the Bank Slip column of the rows on screen in one `POST /bills/bank-slips/` (`lib/bankSlipEnrichment.ts` `fetchBankSlipEnrichments`: each row's own payments and their files; it was one `GET /bills/<id>/payments` per row, then one per payment for its files). Cached per bill until a change; a failed read marks its rows "didn't load" with Try again, never an Upload. The payment modal still reads its one bill's payments itself.
- **Filters**: search (supplier, reference, description), amount range, a date range on
  invoice or due date, Xero publish state (`lib/paymentRequestSearch.ts`, sorting in
  `lib/paymentRequestRowSort.ts`). A range the wrong way round says so under its pair as it is
  typed - "The first amount is more than the second. Make the first amount the smaller one."
  (compared with `parseAmount`, only once both are filled) and "The start date is after the end
  date. Choose a start on or before the end." - and Apply is disabled with its reason beside it
  until the range is in order. The search matches amounts only when the query reads as one
  (`isAmountQuery`: digits with commas and a decimal point, optionally behind a currency code or
  "$" - "1,324", "HKD 1324", "HK$1,324.00"); a text query with digits in it ("BG3x", "Shop 24")
  matches supplier, reference and description only, never a total that shares its digits
  (2026-12-25). The box keeps at least 6rem: with rows ticked at 1440px the status tabs wrap
  rather than squeeze it (it shrank to "Se", 2026-12-25).
- Two renderings of the same rows: the **table** (`PaymentRequestTable.tsx`) and the
  **easy view** (`PaymentRequestEasyView.tsx`, cards with a row-actions menu —
  `role="menu"`, "More options for <supplier>"), toggled in the header
  (`components/layout/EasyViewToggle.tsx`); `PaymentRequestTotalsBanner` sums what is
  shown; pagination in `PaymentRequestPagination`. Bulk delete of drafts from the table.
- **Download CSV** (owner, 2026-11-13; `components/payment-request/BillCsvDownload.tsx`), beside
  Bulk Actions and shown at every width, with no dialog: the list's own ticks and filters choose.
  With bills ticked it downloads those ("Download CSV (N)"); with none ticked, every bill the
  filters leave - status, search, amount, dates, Xero - as shown. The file is `bills_` (or
  `bills_selected_`) plus a range, `<start>_to_<end>`: the list's date filter, and for an end it leaves
  open the downloaded bills' own earliest or latest date (invoice date, or Submitted Date when the
  filter's type says so) - so with no filter, the bills' whole span (`billsCsvRange`,
  `billsCsvFileName`; today's day only when no bill has a date). It sends their ids to `POST /api/v1/bills/export.csv` (`downloadBillsCsv`
  in `lib/api.ts`, on `apiFetch`'s own auth and errors) and saves the file through
  `lib/saveExport.ts` - the one place excused from the "no download" lock in
  `__tests__/no_new_tab_file_links.test.ts`, because it saves an export the person asked for,
  never an uploaded file. "Your CSV is downloading."; a refusal's sentence is a toast. Held only
  when the list is empty. One line per bill (the API's `docs/features/payment-requests.md`).
- Every amount is shown in the **entity's currency** (`lib/entityCurrency.ts` from
  `GET /api/auth/entity-currency`), never the bill's stored code.
- Every amount **input** (Add Payment, the detail and Easy View edits, Record Payment, the
  amount filter) is `@minty/shared/amountInput` (owner, 2026-10-26): commas as it is typed, the
  caret kept on its digit, the places padded on blur; a 12th whole digit, a place beyond the
  currency's or a letter is refused. The places are the company currency's
  (`decimal_places` from the same endpoint - `useEntityCurrencyDecimals()` /
  `useEntityCurrencyState().decimals`, 2 when absent): a JPY company's fields take no point and
  send `"1234"`, an HKD one's `"1234.50"` (`toAmountString(amount, decimals)` in the create
  dialog, `buildBillUpdatePayload` and Record Payment).
- The Add Payment Request dialog uses `useEntityCurrencyState()`: with no currency set it says
  so under Amount (linking to the hub's General tab, "Settings, under General") and disables Confirm and Save as
  Draft; a failed read says so with **Try again**. Neither shows as an empty box.
- **Bank slip counts** load per visible row (`lib/bankSlipEnrichment.ts`). An unknown count is
  never shown as zero: while loading the row shows "…", and a failed lookup is logged and shows
  **Retry** (`BankSlipLoadState.tsx`, re-reads the rows on screen) — never **Upload**, which
  could hide slips that already exist. Easy view shows nothing while loading, Retry on failure.

## Colours (owner, 2026-11-18)

Colours: @minty/shared colors.css roles only (owner 2026-11-18); Dark follows the device from launch (owner 2026-12-04) - no app dark block, no `[color-scheme:light]` (native date pickers follow the page), the always-visible scrollbar on `scrollbar-*` roles; one bill-status map in lib/billStatusDisplay.ts; no raw hex — **tests**/no_raw_colours.test.ts. Tones: Draft and Voided Neutral, Payment Requested Info, Paid Success, Partially Paid and Returned Warning, Payment failed and Upload failed Danger. Amounts are plain text, never coloured by status. Kept on purpose (allow-listed in the test): `app/landing` (its Minty Action hexes), ConfirmDialog's orange `#ea9713` (waits for the owner), the full-screen viewer's dark chrome (`bg-black/90` and white on it).

## Question dialogs (owner, 2026-11-17)

Every yes/no question - the four delete/void confirms (`AttachmentDeleteConfirmModal`, `BulkDeleteConfirmModal`, `PaymentDeleteConfirmModal`, `RowDeleteConfirmModal`, through `components/payment-request/ConfirmDialog.tsx`), `OverpaymentWarningModal` and `SubscriptionNoticeModal` - draws minty-web's `ConfirmDialog` (the copy at `features/subscription/components/`, with three local options: `role`, so they stay `alertdialog`s named by their title and described by their body; node labels; `confirmHref` for the notice's link). This replaces 2026-10-13's "Part 14 wins here" for questions (Figma comparison: Independent Minty, node 505:589). Titles, sentences and labels are unchanged; destructive confirms take minty-web's red tone, the rest teal; Escape closes; a click on the blurred backdrop does nothing (the user, 2026-12-14). Forms and details (Add Payment, Record payment, Upload, Bank slip details) and the full-screen viewer keep their Part 14 frames for now.

## Add Payment (`components/PaymentRequestModal.tsx`)

The dialog (`role="dialog"`, _Add Payment Request_): amount, description, the **supplier**
(a searchable input over the entity's synced contacts — `BillContactPicker.tsx`; it opens with the note "Type a supplier name to add a new supplier" on top, even with no supplier yet (owner, 2026-11-12); "create
new" makes the contact in Xero; if that fails — e.g. the entity has no Xero connection —
the menu closes, the field turns red and the API's message shows under it until the name
is edited; a new supplier's name over 100 characters says "Keep the supplier's name to 100
characters or fewer." under the field as it is typed, and the create option is held until it
is shorter - the API refuses the same, since `Bill.contact_name` holds 100), the **account code** (a combobox over
`entity_bill_account_xero`), bill number (with a suggested reference from
`GET /api/bills/suggested-reference/`; the field's placeholder is "Enter a payment number" in
the dialog and on the page's edit - never a sample number with another company's prefix,
2026-12-25), invoice date and due date (`#pr-invoice-date`,
`#pr-due-date`, native date inputs behind a formatted overlay — `DateTextField.tsx`), and
the attachments drop zone (`input[aria-label="Choose files to attach"]`; pdf, jpg, png,
html — **no spreadsheets since 2026-10-09**, so every accepted type is one the browser can
draw; every file is uploaded exactly as chosen - no shrinking here (`lib/compressImage.ts` is gone);
the API stores a photo as a 2048 px JPEG and any other file as uploaded (the user, 2026-11-26)). The allowlist is the shared
`ATTACHMENT_ACCEPT` / `isAllowedAttachment` from `lib/fileAttachmentPreview.ts`, so this
modal, the upload-invoice modal and the bank-slip modal agree by construction.

**The upload box (the user's design, 2026-12-10; "we need pettycash and prw consistent").** All
three boxes - this modal's, Upload attachment's and Upload Bank Slip's - are `@minty/shared/ui`'s
`UploadBox`, the same box as Petty Cash's receipt: light teal and dashed, a white tile with an
upload arrow, the title ("Upload an invoice", "Upload attachments", "Upload bank slips"), then
"Browse files or drag and drop · PDF, JPG, PNG, HEIC, HTML up to 10MB" (`ATTACHMENT_FORMATS`). Only
this modal's adds "Minty reads it and fills in the amount, supplier, dates and account code for
you." with a sparkle on the tile, and only while a file attached now would be read (switched on,
not used up, not latched off); with it a **Beta** pill follows the title and the sparkle twinkles
(`animate-minty-sparkle`, still under reduced motion; `@minty/shared` v0.64, the user, 2026-12-10,
who removed the "Read with Minty" button on the Uploaded files line the same day). The whole box is
the button and takes drops itself: a dropped file goes through the same size and type checks as a
picked one (`addFiles` / `addStagedFiles`), and the hidden file input is the app's own. While
Minty scans, only this modal's input stays in the page, disabled; the box is not drawn.
**Outline buttons are grey** (same day): every secondary outline button - the modals' Cancel, the
detail page's Cancel, the table's Upload, the column picker's and the filter panel's Reset - is
white with a 1px `border-input` border and `text-primary` text, hover `state-hover`: the same roles
as Petty Cash's. The selected status pill keeps its teal.

**Phone camera and iPhone HEIC (the user, 2026-11-24).** No "Take photo" button: the `accept`
list mixes images and PDF, so iOS's sheet offers Take Photo / Photo Library / Choose File and
Android's chooser offers its camera; there is no `capture` (it would skip Files and PDFs). JPEG
is listed first, so iOS hands a HEIC photo over as JPEG; a real HEIC (Files, a Mac, Android
"high-efficiency" photos) is taken and stored as it is, and `application/octet-stream` counts as
no type (the extension decides, as the API does). `PreviewBlock` draws a HEIC as it is where the
browser can (Safari 17+); where the `<img>` fails, a saved one is fetched through the API's
`/preview/?as=jpeg` (`lib/previewProxy.ts`), a JPEG made on the fly, and a staged one says "This
photo can be viewed once it's saved." Saved invoice attachments carry the proxy path for HEIC
as for PDF; a saved HEIC bank slip goes through the fetched preview, not its presigned URL. The
reader reads a HEIC too. The server
(`attachment_service.py`) still accepts Excel — it is shared with bank slips and with Xero
re-publish of bills that already hold one — so narrowing it is a separate decision.

**Refusals (2026-11-04).** Messages follow Part 11 (the issue, then the action), one wording for
the new-bill dialog, the bill and draft edit forms and the upload dialogs (`lib/formMessages.ts`),
e.g. "The amount is still empty. Add the amount to continue.", "scan.pdf is over 10 MB. Choose a
file up to 10 MB.". A refused Confirm says each problem under its field and moves focus to the
first one, in the form's order. There is no summary at the top (owner, 2026-12-04: it repeated
the lines under the fields; onboarding dropped its copy the same day). A required field's label carries a
screen-reader-only "(required)" beside the red `*` (`components/RequiredMark.tsx`). Save as Draft
is never blocked.

**The invoice reader** (owner, 2026-11-04; `lib/invoiceReader.ts` on `@minty/shared/reader`,
the rules shared with Petty Cash's receipt reader; the API side is minty-payment-request-api's
`docs/features/invoice-reader.md`). **Read on attaching** (the user, 2026-11-26; it replaced the
owner's 2026-11-18 **Read invoice** press). **One way in**: picking or dropping files in the
zone (2026-12-07's **Read with Minty** button went 2026-12-10; the box's Beta pill and twinkling
sparkle say a file will be read). The newest readable file of each
attach goes to `POST /bills/extract/` at once, when `GET /bills/extract/status/` (fetched as the
dialog opens; a file attached before it answers is read when it does) says the reader is on and
the company's allowance is not used up (`canRead`). Selecting a file in the list reads nothing;
the same file is never read again (only a failure message's Try again, twice); a new file is (its
predecessor's untouched suggestions go). An HTML file is never read. **The company's AI allowance** (its grants, shared with Petty Cash):
nothing about how much is left is shown (the user, 2026-11-26); it is updated from each read's
answer (`onStatus`), and used up, the reason shows under the box, and
`limit_reached` is not the failure line. A failed read uses none of it. While it reads, Minty
scanning (the user, 2026-12-07: a 3 s silent loop, `public/reader/minty-scanning.*`; Minty at her
laptop in the drop zone before) takes the PREVIEW area's place, the drop zone is hidden (its input
disabled) - "Minty is reading your invoice…" in a person's first
24 hours of reading, "Reading…" after - and the rest of the form stays usable. A read shows for
at least 3 s (`@minty/shared`'s `MIN_READING_MS`): a faster answer fills the fields as the scan
ends. **The caution** (owner,
2026-11-19): once a read has filled, noted or offered anything, `AiCaution` sits under the fields,
above the buttons - "AI suggestions may be inaccurate." (one sentence since 2026-11-23, owner;
the same in Petty Cash) - and is Confirm's and Save as Draft's
description. It stays while the person edits and goes when the bill is saved, the dialog is
reopened, or the read file's suggestions go (another file read, or that file removed).
**An invoice in another currency** (owner, 2026-11-19): the API converts the amount at Frankfurter's
rate (minty-payment-request-api `docs/features/invoice-reader.md`), so it fills like any amount
(an older API's unconverted foreign amount is still only offered in a note). Its line reads
"AI suggested. Please check. USD 12.34 converted at 1 USD = 7.85 HKD." (the user, 2026-12-10:
`convertedShortText`, no rate date; the rate as `rateText` writes it, owner 2026-11-24: "1 {stronger} = n {weaker}", 2 decimals rounded - "1 HKD = 7.43 PHP" for a peso invoice); the caution
stays the one sentence. Draft and Confirm send `exchange` (`exchangeFields`) only while the amount
still holds the converted figure; another amount drops it. The description gets the original amount and the rate after what was read (owner, 2026-11-23): "Office chairs (PHP 10,000.00 @ 1 HKD = 7.43 PHP)" (`@minty/shared`'s `exchangeNote`, owner's launch decisions), or that alone - only when this read's converted amount filled the Amount box, never over a typed description. No rate: the amount stays empty with "I
couldn't get an exchange rate for TWD. Enter the amount in HKD." under it.
**Several invoices in one file - the only refusal** (the user, 2026-11-25; `no_description` is
gone, the description is not mandatory): the API answers `{suggestions: null, reason:
"several_documents"}`, through `useDocumentReader`'s `onRefused`, and an OK-only question opens
(`ConfirmDialog`, `acknowledgeOnly`): "More than one invoice" - "This file seems to contain more
than one invoice. Please upload one invoice per entry." (`SEVERAL_INVOICES`). Nothing is filled,
the file stays, and nothing is blocked; another read or file takes it away. **The outlines after a
read** (the user, 2026-11-25; `@minty/shared` v0.38 `outlined`/`outlineRing`, set at the end of
`withInvoiceSuggestions`): a field the read left empty is outlined red (`EMPTY_RING`) - a warning
only (the Description included, never mandatory); a required field keeps its own red border and
sentence instead. Orange (`CHECK_RING`), the line in the warning ink: an inferred
description and its account, and a due date that fell back to the invoice date (`due_date.fallback`,
the user's bill-date rules 2026-11-27: no due date and no payment terms printed). The line is the
same "AI suggested. Please check." as on teal (the user, 2026-12-10; the detail sentences - and
the fallback's "may show as overdue" - are gone). A supplier not on the list is teal since
2026-12-10. The API always fills
the due date once it has an invoice date (printed, else invoice date + terms, else the invoice
date); a period-only bill's invoice date is the period's last day. Other filled fields keep the teal ring.
Typing takes a field's outline away; another file all of them. No Clear on the line (the user,
2026-12-11; `@minty/shared` v0.64.2): the person empties or changes the field themselves. **Confirm**
(the owner, 2026-12-02; `@minty/shared` v0.46): an amber "Please check" line (the read is unsure;
never a teal one) has Confirm as underlined words - under the sentence on a phone, at the line's end
from `sm`; on the **text fields (invoice date, due date, amount, description) it sits inside the
input** at its right edge as an outline pill (the user, 2026-12-10, the pill 2026-12-11; `InFieldConfirm`, `DateTextField`'s `children`),
and on the account code just left of its arrow (`ThemedSelect`'s `trailing`, a `w-24` slot; the focus a press hands
back never opens the list) - named "Confirm the description" etc. so it is never the form's Confirm; it keeps the
value and takes the ring and line away. The form's Confirm with any amber suggestion unconfirmed is
**refused** (the user, 2026-12-07; until then a warning with Confirm anyway): "Confirm the
suggestions", nothing sent: Go back goes to the first such field, and Confirm all (the user,
2026-12-09; one OK until then) confirms every field it names and sends the request in the same
press (the user, 2026-12-11; until then the person pressed Confirm again). It asks every time until none is left. Teal suggestions never hold it, and Save as Draft is never held. **Required fields a read left
empty** (owner, 2026-11-23): after a read that filled anything, the supplier, account, amount and
the two dates still empty turn red at once with their own sentences (`lib/formMessages.ts`) - with
no focus move, which stays a refused Confirm's.
**A wrong or poor invoice is warned about, never refused** (the user, 2026-11-24): every photo
attached (picked or restored) gets the free photo check (`photoQuality`, no AI), and a finding is
said under the upload by file name - "receipt.jpg looks blurry. Check that it can be read, or take
a clearer one." (also "looks too dark" / "is very small"; PDFs are not checked). After a read,
the API's `document_warning` says what the file may be instead ("This looks like a bank payment
confirmation, not an invoice. ...", "This doesn't look like a receipt or invoice. ...", "This
document is hard to read. ...") beside whatever filled; on a refused read it replaces the general
no-evidence line. Nothing is blocked.

- **Filling:** a suggestion fills the supplier (by its Xero id from the company's list), the
  invoice and due dates, the amount (in the company currency's places), the description and the
  account (by code, from the select's options) - only an **empty** field, or one still at its
  **untouched default** (today's invoice date, the company's default account). Re-picking a
  default counts as touching it. A filled field gets the teal ring and "AI suggested. Please
  check." (the user, 2026-12-10: every field, any band, teal or orange; `AI_SUGGESTED_CHECK`), no Clear (12-11).
  Editing a field makes it the person's. A field holding the person's value keeps
  it, and the invoice's different reading is offered in a grey note with "Use the value from the
  invoice"; the low band only offers. An amount in another currency than the company's is only
  offered. The supplier's line is the phrase alone, even when the invoice prints another name than the
  picked supplier's (the user, 2026-12-10; the 2026-11-23 "The invoice reads ..." sentence is gone). A supplier name that matches nobody goes into the supplier box. With the API's signed
  `new_supplier_token` (the user, 2026-11-23) it is a new supplier:
  - the box is ringed teal with "AI suggested. Please check." (the user, 2026-12-10: no warning,
    since it is created on save, and nothing to confirm);
  - it counts as the supplier for Confirm;
  - Save as Draft and Confirm send `new_contact_token` with its name, and the API adds the
    supplier with the bill (for anyone who may add a bill);
  - typing over the name or picking another supplier drops it. The read creates nothing.

  The read's `read_id` (the user, 2026-12-23) is remembered against the suggestions the form took
  (`rememberReadId` / `readIdOf` in `lib/invoiceReader.ts`, a WeakMap keyed by the suggestions
  object, so a stale answer never lends its id) and sent as `ai_read_id` with Save as Draft and
  Confirm's draft; Confirm's submit then lets the API keep what was submitted beside what the AI
  answered (minty-payment-request-api's `invoice-reader.md`). Removing the file (dropping the
  suggestions) forgets it. Nothing on screen changes.

  Without a token (an older API) the name is only typed text, and the picker's "+ Add ... as a new
  supplier" offers it. The account is always the closest one the reader finds (minty-shared-py
  v0.13). The bill number is never read. A filled field
  is never left red. One polite live region says what was filled or offered.

- **Cancelled by:** another readable file added, or another file read (its predecessor's
  suggestions go; typed values stay),
  removing the file that was read, closing or reopening the dialog, Save as Draft and Confirm.
- **When it can't read:** one quiet line, "I couldn't read this invoice. Enter the details
  yourself." (`role="status"`). Switched off (`disabled`/`not_configured`) is silent and the
  reader stays off for the tab's session (`sessionStorage` `minty.prw.invoice-reader`).
- Tests: `components/__tests__/PaymentRequestModal.reader.test.tsx`.

A staged file previews in place, and its top-right **View full** control opens the
full-screen viewer over the dialog. **With nothing to preview there is no preview box** (the user,
2026-12-11): Add Payment, Upload Invoice Attachment and Upload Bank Slip drew an empty dashed box
("Pick a file and I'll show it here.", "No bank slips here yet."); the preview's wrapper is now
`empty:hidden`. A bank slip view with no slips and nothing to add still says "No bank slips added
for these payments yet." In Upload Bank Slip the heading, files and box sit 8px apart in one block,
as in Add Payment.

**A file row's ×** (Add Payment's invoices, Upload Invoice Attachment, a bank slip's saved and
staged files) is `components/payment-request/FileRowRemoveButton.tsx` (the user, 2026-12-11): a
20px `close` in a 32px square, inside a 44x44 tap area (it was a 32px button); no background until hovered, then a grey square.
The square sits where it always did - 8px from the row's right edge - and rows keep their height.
Petty Cash's receipt row draws the same ×.

### Required fields

**A mandatory field says so before anything is attempted**: a red `*` on its label from the
moment the dialog opens, and the control turns red only once Confirm has actually been refused.
An untouched form is never shown as an error.

- The mark is `components/RequiredMark.tsx`. It is **`aria-hidden`**, because an asterisk read
  aloud is "star"; requiredness is announced on the CONTROL instead, via `aria-required`
  (`DateTextField`, `ThemedSelect` and `BillContactPicker` each take a `required` prop for
  this) or the native attribute. Both halves are needed - the mark for the eye, the attribute
  for everyone else.
- `FieldLabel`'s `required` prop renders it, so Amount, Supplier, Account Code, Invoice Date
  and Due Date get it for free. Payment No. and Description are optional and stay unmarked.
- **The attachments group was the gap (fixed 2026-10-09):** it is a `<p>`, not a `FieldLabel`,
  so it had no `required` prop to set, and its drop zone was hard-coded `border-gray-300` and
  never reddened - unlike every other control here. It now carries the mark, and the drop zone
  red-lines off `fieldErrors.attachments`, which `clearFieldError` already resets when a file
  arrives, so no new state was needed.
- The same treatment is on `UploadInvoiceAttachmentModal` and `BankSlipDetailsModal`. Two
  cautions there: the bank slip only shows the mark when `showInlineUpload` is set, because
  that dialog also just _lists_ saved slips; and both red-line off
  `uploadError && <staged> === 0`, never `uploadError` alone, since that also carries **API
  failures** - a failed POST leaves its files staged, a refused file does not, so blaming the
  drop zone for a server fault is avoided.
- In the bank-slip dialog, pressing Upload with nothing staged is **not reachable** - the
  button is disabled until a file is staged - so the red there comes from a _refused_ file
  (wrong type or too big), which is the path a test covers.

Two buttons: **Save as draft** (`POST /api/bills/draft/`, nothing validated) and
**Confirm**: the form validates the amount, supplier, account, both dates and _at least one
attachment_ before sending and shows each field's error inline (`role="alert"`); then it
saves a draft (`POST /api/bills/draft/`), uploads the files, and only when every file is in
submits it (`PUT /api/bills/{id}` `status=submitted` - the API refuses a submit with no file,
2026-12-11), then opens the new request's detail page. A file that fails to upload leaves the
request a **draft** and the draft opens, where the missing-attachments notice (below) asks
to upload it again. A refused submit says "Saved as a draft, but
it wasn't submitted: {reason}". The API also refuses to **publish** a request with no
attachment ("Add the invoice attachment to publish this payment request.", owner 2026-10-27).

The files go up **one per call** (`lib/uploadAttachments.ts` `uploadEachAttachment`), so one
refused file does not take the others with it. The draft exists by then, so a failed file is
never "didn't save" (Confirm: above); Save as draft opens the draft and the notice asks (only
a clean draft just closes the dialog). Until 2026-10-20 both were only
logged. The detail page's Save and a draft's Submit (and a returned request's Save, which
re-submits it) save the fields first with no status, upload, then remove the files taken off
(uploads before deletes: the API keeps a submitted request's last file), and only then PUT
`status=submitted`: a failed upload stops there, the server moves a returned (or submitted)
request not on Xero back to Draft, and the notice asks (`sendFilesThenSubmit` /
`warnNotSubmitted`).

**Files that didn't upload (the user, 2026-12-11).** Before uploading, `uploadEachAttachment`
tells the API which files are coming (`POST /bills/{id}/attachments/expected`), so a file that
never arrives - a failed upload, or the browser closed first - is on record there.
`MissingAttachmentsNotice` (mounted by `app/entity/[ref]/[slug]/layout.tsx`, on minty-web's
`ConfirmDialog`) asks `POST /bills/attachments-missing/` on every company page and after every
upload (`announceAttachmentsChanged`) and shows every member "Some attachments didn't upload
for {Payment No.}. Click here to upload them again." (several: one link each). The link opens
the request with `?upload=1`: edit mode with the upload dialog, for someone who may edit it.
**Close** hides it until the next page load; it stops once the files are uploaded again. A
request past Draft with no file at all is listed too (one from before the record). The request's History says "{name} started uploading {file}", "{name} couldn't upload
{file}" and "System moved it back to Draft because some attachments didn't upload"
(`ActivityHistoryAccordion.tsx`).

## The detail page (`/entity/<shortid>/<name>/payment-request/<Payment No.>`)

- **Unsaved changes in edit mode (owner, 2026-11-17):** while a field differs from where editing began, a file is staged, or one of the request's files was taken off, a link out (the sidebar, the list, "‹ Back"), the browser's Back and **Cancel** ask "Leave without saving?" in the page - minty-web's `LeaveDialog` (`features/subscription/components/InterruptedDialogs.tsx`, portalled above the sidebar drawer) over `@minty/shared/leaveGuard`. Go Back stays with the changes; Discard changes puts the saved request back (`handleCancel`) and goes on. Nothing changed: Cancel and every link leave at once. A reload or a closed tab leaves without asking (no native browser dialog) - and what was typed is lost (no auto-save since 2026-12-14, below). **Add Payment asks too (the user, 2026-12-11):** with anything typed or attached, its X, Escape and **Cancel** ask the same "Leave without saving?" (the same `LeaveDialog`, at z 440 above the form); Go Back stays, **Discard changes** closes, and the next Add Payment is a new, blank payment. Nothing typed: they close at once. Record payment and Upload don't ask and keep nothing (owner chose the detail page only for the question).

Addressed by the Payment No. (the bill's `reference`) since 2026-10-05, the id when there is none
(`lib/companyPages.ts` `pages.request(id, reference)`). `lib/useRequestId.ts` turns the address
into the bill id: an id as it is, a Payment No. through `GET /bills/by-reference/...` (case-
insensitive; once, shared by the body and the header badge). Once the request has loaded, an id
address (Flask's `?request=<id>` hand-off, an old link) is replaced by the Payment No. one, and an
edit that changes the Payment No. moves the address with it (`router.replace`, so Back is
unchanged). A Payment No. the company does not have shows "I couldn't find that payment request".

**"‹ Back"** in the header (`components/layout/Header.tsx`, "‹ Payments" until 2026-11-13; since 2026-11-27 every app's header back and company, `@minty/shared`'s `HeaderBack` and `HeaderCompany` - on hover the arrow and the word turn teal and only the word is underlined) goes
back to the page the person came from - the list, or another request whose payment history linked
here (`@minty/shared/backLink` v0.20). With nothing in this app before it (a link, a new tab, the
hand-off), it goes to the list, which is also its `href` for a middle-click. The list's tabs and
filters live in the page, not the address, so the list comes back at its default view.

A **voided** request is always addressed by its id (kept on purpose - the user, 2026-12-23, after
the prestaging run-through asked about the switch; `pages.request(id, reference, status)` with
`void` / `Voided`; every list link, row click and payment-history link passes the status): void
bills are left out of the Payment No. uniqueness check, so a live request may reuse it, and the
by-reference lookup prefers the live one. The detail page keeps a voided request on its id
address (moving it there from the Payment No. one, e.g. right after Void) and drops the
remembered Payment No.
(`forgetRequest`), so a reload opens the voided request and the next lookup of that Payment No.
is fresh.

`PaymentRequestDetailBody.tsx` for a submitted-or-later request,
`EasyViewDraftDetailBody.tsx` for a draft. What it holds:

- the header with the status badge (`PaymentRequestDetailStatusBadge`) and the **action
  bar** (`BillActionBar.tsx`): Edit / Save / Cancel, the draft's Submit button, and the
  _payment actions_ menu (`aria-label="More payment actions"` → `role="menu"` "Payment
  actions") with **Publish** (or **Republish** once `bill.published === "published"`, or the API's `in_xero` says it has an invoice in Xero - a republish Xero refused as paid or deleted leaves `published` "failed", 2026-12-25; the list's row menu the same, from `inXero`, while the published mark stays `xeroActive`'s) and
  **Void** / Delete; while a publish runs, the full-screen publishing overlay covers the page
  (see "While a publish runs" below) and the trigger is disabled; a failure is an error toast (`components/Toast.tsx`,
  `role="alert"`). Elevated roles only for publish, void, return and payments
  (`useUserRole`). While the request is being edited, **Publish** / **Republish** is greyed
  with "Save your changes first, then publish." under it in the menu (`publishDisabledReason`,
  the item's `aria-describedby`; 2026-11-20): a publish sends what is saved, not what is being
  typed. Void / Delete stay offered behind their question.
- the attachment preview (`InvoiceAttachmentPreview.tsx`, PDFs rendered with pdf.js from
  `/public/pdfjs` — `@minty/shared/pdfPreview`'s `PdfJsCanvasPreview`; images inline) with upload / delete
  (`UploadInvoiceAttachmentModal`, `AttachmentDeleteConfirmModal`) — the bytes are fetched
  through the backend's `…/preview/` proxy. With no file it says **No invoice attached**,
  and on the detail page (not Easy View, not for read-only users) a **Upload one** button
  opens edit mode with the upload dialog (2026-12-11; was a grey "Invoice attachment
  preview" placeholder). A file whose link the API couldn't make (empty `download_url`) is a
  tile "{name} couldn't load. Refresh the page to try again." with no View full - still
  selectable in edit mode so it can be removed;
- the details card (`PaymentRequestDetailedInfo.tsx`, editable in place). Editing the
  supplier (here and in Easy View's draft edit) needs a pick from the list, or a new supplier,
  only when its text changed from the saved one (owner's decision): a changed name with no
  `xero_contact_id` is refused with "Pick the supplier from the list, or add them as a new
  supplier." where the supplier error shows (`supplierNeedsPick`,
  `lib/paymentRequestBillMap.ts`), while an untouched older request with no Xero contact still
  saves;
- **payments** (`PaymentHistoryCard.tsx`, `RecordPaymentModal.tsx` — date, amount, method,
  reference; the date defaults to today on the person's own clock (`todayLocalISODate`,
  `lib/dateDisplayFormat.ts`, shared with the Add Payment dialog), never UTC's day; `OverpaymentWarningModal` when the sum would exceed the bill;
  `BankSlipDetailsModal.tsx` uploads the slip onto the bill's payment (the newest pending,
  else the newest settled, never an old 0.00 slip holder beside a real one) and can push it to
  the Xero invoice, then closes once the caller has refreshed (a failed refresh is logged,
  never rolled back). **It never creates a payment** (2026-11-03; it used to make a 0.00 one
  with no date to hold a slip): with no payment yet, inside Record Payment the slips wait
  ("Bank slip ready: …") and go onto the payment Add Payment creates; from a list row it says
  "This request has no payment yet. Record the payment first, then attach its bank slip.";
  `PaymentDeleteConfirmModal`);
- the **Activity history** (`ActivityHistoryAccordion.tsx`) rendering the backend's audit
  rows — "submitted", "published to Xero", "uploaded receipt.pdf", "recorded a payment of
  HKD 1,200.00". It sits on the request's own page, so an entry never repeats the request's
  name. It starts collapsed; opening it scrolls the section into view, closing it scrolls
  back to where the page was. A failed read says so ("I couldn't load the history…") with
  Try again, never "No activity yet". The header's status badge sits after the title, and
  on its own line under the header below 640 px. The title is never cut: the company's side gives
  way (its name truncates), as in Petty Cash and minty-web, and below 640 px this page's title
  reads "Request Details" (prestaging run-through, 2026-12-23: it was cut to "Pa…").

Return / un-return / void go through the same action bar with the backend's transitions;
`lib/billStatusRollback.ts` keeps the optimistic status honest when a call fails. Return asks
first, as Void does (prestaging run-through, 2026-12-23): `ConfirmDialog` "Return this
payment?" with Cancel / Return Payment, and nothing is sent until it is confirmed. Each of the
three moves leaves a History row (`returned`, `submitted`, `voided`).

**An archived supplier at publish** (the owner, 2026-12-02 - replaces the decisions doc's C4
question and its "Map and publish" form; the user, 2026-12-11). Archived in Minty only, the API
brings it back before sending, and one Xero merged follows the contact Xero kept - nothing is asked.
The publish answer carries `restored_contacts` (`PublishedBill` in `lib/api.ts`), and the page says
so in an info toast, each supplier once (`restoredSentence`: "Restored Kee Wah to publish.";
several: "Restored A, B and C to publish."). **Archived in Xero, the publish is refused** (the user,
2026-12-11; Minty no longer sets it ACTIVE there): 409 `{detail, code: "contact_archived", contact}`
with nothing sent, read by `contactArchivedOf`; the request's page (`PaymentRequestDetailBody`,
Easy view's `EasyViewDraftDetailBody`) shows the sentence in a one-button dialog
(`ContactArchivedDialog`, "Not published", OK; minty-web's `ConfirmDialog`) instead of a toast -
"Kee Wah is archived in Xero, so this wasn't published. Restore it in Xero, or pick another
contact, then publish again." **Before that, the page says it** (Tonari's "Cash Memo", the user
2026-12-29): while the bill's read has `contact_archived_in_xero` and the supplier is still the saved
one, the Supplier field is red-edged with "<Name> is archived in Xero. Restore it in Xero, or pick
another contact, then publish again." (`supplierArchivedNote` in `lib/paymentRequestBillMap.ts`) on
the request's page (view, unless published, and Edit) and in Easy view (draft, Edit, and the paid or
returned panel); picking another supplier clears it. Another refusal - another active supplier has the Minty-archived
one's name - is a 409 with the API's sentence, shown as the usual error toast. **Paid or deleted in
Xero** (2026-12-24, the bill page only - the list and Bulk Actions show the API's sentence as before):
a republish the API refuses with 409 `code` `xero_deleted` or `xero_paid` (`xeroRefusalOf`) opens
`XeroRefusedDialog` on both bill pages, a dialog that stays until a button is pressed (Escape does
nothing; `ConfirmDialog`'s `onDismiss`). Deleted or voided in Xero: "Deleted in Xero" - "This payment
request was deleted or voided in Xero. Do you want to republish it? It goes back into Xero as a new
bill." with **Republish** / Cancel; Republish publishes again with `{"recreate": true}`
(`publishBill(id, { recreate: true })`), and the API makes the bill again once, adopting a copy Xero
already holds. Paid in Xero and changed in Minty: "Paid in Xero" - the API's sentence and "Remove the
payment in Xero first, then republish." with OK (`e2e/22_publish_paid_or_deleted.spec.ts`).
**The list** (2026-11-19): a row's Publish
and Republish publish that bill while the person waits (`PaymentRequestView`'s `publishOne`, the
detail page's `publishWithRetry`), with its own sentence, the reconnect sentence or the archived one as
an error toast and the restored suppliers as an info toast. **Bulk Actions' Publish runs in the
background (2026-12-24):** `lib/bulkPublish.ts`'s `publishMany` hands the bills over,
`POST /bills/publish/` (up to 50 a request, more in turns), and the API answers 202 at once - each
bill queued for its job or refused at the door (a draft, being published already). No overlay: a
progress toast (`Toast.tsx`'s `showProgress`, the house toast card with a bar, first in the stack and
never timing out) says "Publishing to Xero" with a bar and "7 of 20 done", filling as the bills
finish (`settled`'s `finished`, counted only once the reload after the press is in -
`datasetComplete` - so the bar starts at "0 of N", not at "N of N" from the rows before the press,
2026-12-25; a big run can still jump, as the job takes the bills in batches); its × tucks it into a
small pill ("Publishing 7/20", with a thin bar) that opens it again. The whole toast stack stands at
the top right just under the page's header, measured (`Toast.tsx`'s `stackTop`: a phone puts the
status on its own line), and rises to 16px from the top once the header scrolls away (2026-12-25: on
the header it covered the company's name and the menu). **The run is watched on every page**
(`components/PublishWatch.tsx`, 2026-12-25; it lived on the list page only, and opening a bill lost
the bar and the result): the list page hands over its own complete reads; on any other page the
provider reads the list quietly every 5 s itself; the watched ids are kept per company in
sessionStorage, so a reload goes on watching. A
bill refused at the door is named at once in an error toast. While any row is `publishing`, the list is read again
every 5 s, quietly (no loading state, no bank-slip refetch; `readBills(true)`); each such row says
"Publishing to Xero…" under the supplier (`PublishStateLine`, every view). When the bills this page
sent are done (`settled`), an info toast says "18 payment requests published." (`publishedSentence`)
and an error toast names each refused bill with its reason (`failedSummary` with the rows' names:
"Lee Garden (PR-0103): <reason>", up to 5, then "…and N more, still ticked."; bills Xero stayed busy
for share one line); the refused ones stay ticked - until a search or filter hides them, which drops
the tick (2026-12-25: an old refused tick went again with the next press). A bill the job did not publish keeps its reason
(`publish_refused_reason`): its row says "Not published to Xero: <reason>" in red, and its page shows
"Not published: <reason>" under the payment actions (or "This payment request is being published to
Xero." while it is). A person who left sees the result on the list when they come back. Rows are picked at every
width (2026-11-19, the owner's mobile-first rule): the card list below 1024px has each card's
checkbox in a 44px tap target, and on a phone the toolbar puts search on its own line with Filter,
Download CSV and Bulk Actions on the next (one line from 640px).

**While a publish runs** (the user, 2026-12-21): every publish - the detail page's Publish /
Republish, the easy view's "Publish to Xero" and a row's Publish / Republish (not Bulk Actions' Publish,
in the background since 2026-12-24) - covers the page with `@minty/shared/ui`'s `PublishingOverlay` (v0.72), the same overlay Petty Cash
shows: a spinner, "Publishing to Xero..." (or "Republishing to Xero..."), a bar with no value (one
bill has no real progress to tell) and "Please do not close or navigate away.". Nothing closes it
until the publish ends; a second publish asked for while one runs sends nothing
(`PaymentRequestView`'s `publishRunning`). The old busy states - the "Publishing…" button and status
line, the row's spinning ⋮ - are gone.

**Xero's limit (2026-12-24):** Xero allows an organisation 60 calls a minute and 5 at once, and a first
publish spends about 6, so bulk publishes lost bills and files (23 Dec). The list now publishes
in the background (above): the API's job batches them (about 26 Xero calls for 20 bills instead of
about 125) and waits out a busy Xero itself. The detail page's Publish, a row's Publish and the easy
view's "Publish to Xero" go through `publishWithRetry`: a 429, or a 503 that
carries `Retry-After` (the API's busy Xero; minty-payment-request-api exposes the header to the
browser), is sent again after that wait (20 s when a 429 names none; at most 60 s a wait), up to 5
tries and 4 minutes a bill. Only then does it count as not published, with the API's busy sentence.
Any other refusal is told at once, as before.

**Files missing in Xero (2026-12-24):** a published request whose files Xero never got
(`xero_files_missing` on the bill) shows, under the payment actions, "Published, but 1 attachment
didn't upload to Xero." (or "3 attachments"). Those who may publish also get **Upload again**
(`uploadMissingXeroFiles`: `POST /bills/{id}/xero/attachments/`), which sends only the missing
files and never the invoice. The notice goes once Xero has them, with the toast "The files are in
Xero now."; a file still refused keeps it ("1 attachment still didn't upload. Try again in a
minute.").

## No auto-save (the user, 2026-12-14)

Nothing typed in a bill form is kept in the browser. **A draft is only what Save as Draft writes**:
a real request, listed in the Draft tab. After a close, a reload, a closed tab or an expired
session, **Add Payment opens blank** (a fresh Payment No., today's invoice date), and a request's
Edit and Easy View's draft edit show the request as saved. Closing a form on purpose with anything
typed still asks "Leave without saving?" first (above), since what was typed is then gone.

History: the owner's decisions doc L1 (2026-11-20) kept a browser copy 2 seconds after the last
change and put it back silently (2026-11-24). On 2026-12-11 it was taken off (`c1c25f9`) and put
back the same day as a "safety net" for reloads (`8a49d5c`). Checked live on 12 Dec (M44): a
reload put a typed 4,321 back with no notice, which read as a draft the Draft tab did not list - so
the user took it off for good in this app. Petty Cash, minty-web and onboarding keep theirs.

- **Copies kept before then** are removed on every page load, every person's, files included:
  `components/ui/RetiredDrafts.tsx` (mounted in `app/layout.tsx`) runs `@minty/shared/drafts`
  `clearDraftsForForm` for `pr.add-payment`, `pr.bill-edit` and `pr.easy-view` (as minty-web's
  `RetiredDrafts` does for the cancellation reason). An explicit sign-out still sweeps this
  person's (`components/ui/sidebarHost.ts` `endSession`, `lib/draftScope.ts`).
- Tests: "nothing kept in the browser" in `PaymentRequestModal.test.tsx` (nothing in localStorage
  or the file store while typing; blank after a remount; Save as Draft; the X, Escape and
  Cancel ask, a backdrop click does nothing, and Discard changes leaves the next Add Payment blank), "an edit left
  open is not kept" in `PaymentRequestDetailBody.test.tsx` and `EasyViewDraftDetailBody.test.tsx`,
  `components/ui/__tests__/RetiredDrafts.test.tsx`, and `e2e/18_no_auto_save.spec.ts` (stubbed;
  360 and 1440: type and attach, nothing in localStorage, reload, Add Payment is blank; an old
  copy is removed on load).

## The duplicate reminder before a save (owner's decisions doc DUP1, 2026-11-19)

Just before a bill is saved, the API warns when another bill (not voided, not this one) has the
same date, supplier and amount - only once all three are filled in. Add Payment's Save as Draft
and Confirm (`POST /bills/draft/`, Confirm's first step) and the detail page's and Easy View's
Save Changes / Submit (`PUT /bills/{id}`) may answer 409 `{detail, duplicates: [{id, reference,
contact, amount, invoice_date}]}` with nothing saved (`duplicateBillsOf` in `lib/api.ts` reads
it from `ApiError.body`). The form asks with
`components/payment-request/DuplicateBillDialog.tsx` (minty-web's `ConfirmDialog`, z 440, above
Add Payment): "Save it anyway?", the API's sentence and each matching bill as reference ·
supplier · amount · date (`PR-0002 · ABC Furniture · HKD 6,000.00 · 03 Mar 2026`). **Go back**
(also Escape; Add Payment leaves that Escape to the question) closes it with the
form exactly as typed; **Save anyway** sends the same body again with `confirm_duplicate: true`
and carries on as a normal save (attachments, toasts, navigation). It never blocks. Any other 409
keeps its old handling. The two status roll-backs the app makes after a payment is deleted
(`PUT /bills/{id}` with only `status: "submitted"`, in the detail page and Record payment) send
`confirm_duplicate: true`: they save none of the bill's details, so DUP1 never asks there. Tests:
`lib/__tests__/duplicateBills.test.ts`, and a DUP1 block in `PaymentRequestModal.test.tsx`,
`PaymentRequestDetailBody.test.tsx` and `EasyViewDraftDetailBody.test.tsx`.

## No Publish for a company keeping its books in Minty (Xero optional, 2026-11-10)

`lib/useMintyOnly.ts` asks `GET /api/auth/xero-status` once per company (`minty_only`). For such a
company `BillActionBar` draws no Publish to Xero (neither the button nor the overflow menu's Publish /
Republish), the list toolbar offers none (`canPublish`), and (2026-11-18) the table's row menu has
no Publish / Republish, its rows no Xero mark (the actions header spans one column), and the filter
panel no Xero Status (`mintyOnly` on `PaymentRequestTable` and `PaymentRequestToolbar`); the API
refuses one anyway (422 with its sentence). For a Xero company the row mark's text is the bill's
state, "Published to Xero" / "Not published to Xero". A new supplier toasts "Supplier added." when
the API answers it with no `xero_org_id` (kept in Minty), "Supplier added to Xero." otherwise; a name
the entity or Xero has already is never "added" (Jayden, 2026-12-23; the API's `how`): "You already
have <name>, so I've selected it for you." (`found`), "<name> is already in Xero, so I've added it and
selected it for you." (`xero`), "<name> is back, so I've selected it for you." (`back`) - the same
sentences as Petty Cash (`lib/formMessages.ts`); an
empty account says "Choose an account to continue." for every company. Its suppliers may be Minty's own, named by their row id - the picker, the bill and its edit
take that id as they take a Xero one. Tested in
`components/payment-request/__tests__/BillActionBarMintyOnly.test.tsx`; checked in a browser at
360/768/1440 against the local stack (a bill with a Minty supplier and code, no Publish anywhere).

## Previewing a file: full screen, never a new tab

**The rule (the user's, 2026-10-09): a file always opens a full-screen preview in-app. It
never opens a new tab and it never downloads.** Every preview surface used to be wrapped in
an `<a target="_blank">` (`FullFilePreviewLink`), so clicking a staged receipt left the app;
that component is gone, along with the unused `FileAttachmentPreviewLayer` and the
"Open PDF in new tab" link in `PdfJsCanvasPreview`'s error state.

- **One component, shared since `@minty/shared` v0.37** (2026-11-24, so Petty Cash's receipts
  preview the same way): `@minty/shared/filePreview`, imported through `lib/filePreview.ts`,
  which registers this app's outlined icon font and `fetchProxyBlob`; the pdf.js renderer is
  `@minty/shared/pdfPreview` and `next.config.ts` copies its assets with the preset's
  `copyPdfjsAssets`. Add Payment's inline pane is the package's `FilePreviewPane`: since v0.45
  (the owner, 2026-12-02, "fixed outline like Xero") a fixed frame - half the screen on a phone,
  `min(70dvh,640px)` from `sm` - that the file scrolls inside, so a 4-page PDF no longer pushes
  the fields down the modal; View full stays in the frame's corner. It owns
  `PreviewBlock` (image / pdf.js canvas / sandboxed iframe / "Preview is not available for
  this file type."), `usePinchZoom`, the `ViewFullButton` every inline pane puts in its
  top-right corner, and the overlay itself — a portal at `z-[340]`, above the modals'
  `z-[300]`, `role="dialog" aria-modal`, with Reset zoom and a 44px Close.
- **Escape unwinds one layer at a time.** The viewer listens on `window` in the **capture
  phase** and calls `stopImmediatePropagation()`. The three modals it opens over each keep a
  bubble-phase `window` listener registered earlier, and a window capture listener runs
  before every window bubble listener whatever the order — so one Escape closes the viewer
  and leaves the modal open. Those modals deliberately have **no** `viewerOpen` branch.
- **Focus** starts on Close, is trapped, and returns to the opener on unmount (with a
  fallback: the opener may have been removed, e.g. the file was deleted).
- **The scroll lock is reference counted** (`lib/appScrollRoot.ts`, which re-exports
  `@minty/shared/scrollLock` since v0.37, so this app's modals and the packaged viewer share one
  count). Save-and-restore was
  only safe if cleanups ran strictly LIFO, which React does not guarantee when a parent and
  child unmount in one commit; the out-of-order case left `overflow: hidden` on for good.
- **The viewer creates no object URL.** The caller owns the URL's lifetime and renders the
  viewer only while `previewFile && previewObjectUrl` hold, so removing a file mid-view
  unmounts it in the same commit as the revoke.
- **A reported mime is not trusted** (`resolvePreviewMime` / `nameToPreviewMime`): drag-drop
  can leave `File.type` empty and B2 calls a PDF `application/octet-stream`. Either would
  send a perfectly drawable file to the "cannot preview" card, so the extension decides.
- Surfaces: the Add Payment Request modal, `UploadInvoiceAttachmentModal` (which had no
  enlarge control at all), `BankSlipDetailsModal` (staged, saved and auth-proxy-fetched), and
  `InvoiceAttachmentPreview` on the detail page and easy view.

## Tests

`__tests__/no_new_tab_file_links.test.ts` is the regression lock: it reads `components/`,
`lib/`, `features/` and `app/` and fails on any `target="_blank"`, `window.open` or
`download=` outside a short, self-checking list of genuine external links, and holds that this
app draws no full-screen viewer of its own. The viewer's own tests (the dialog contract, the
capture-phase Escape, focus return, mime resolution) live with it in `@minty/shared`
(`src/filePreview/__tests__/FilePreview.test.tsx`), plus and the preview cases in `PaymentRequestModal.test.tsx`,
`BankSlipDetailsModal.test.tsx` and `InvoiceAttachmentPreview.test.tsx`.

`e2e/02_bill_lifecycle.spec.ts` (draft → listed under Draft; the amount is required;
Confirm without attachment/due date shows both alerts; the draft's detail page) and
`e2e/04_xero_publish.spec.ts` with `E2E_XERO=1` (a complete request confirmed → Payment
Requested → Publish → Republish offered, also after a reload). `e2e/16_back.spec.ts` (stubbed):
the detail page's Back from the list, from another request, and with nothing before it.
`e2e/18_no_auto_save.spec.ts` (stubbed): nothing kept across a reload; Add Payment opens blank.
