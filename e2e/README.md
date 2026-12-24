# Payment-request browser tests

```bash
npm install
npm run test:e2e        # everything, against a stack that is already running

# the stubbed half - Next alone, no Flask, no Django, no Postgres:
npm run dev             # in another terminal
npx playwright test e2e/08 e2e/11 e2e/12 e2e/13 e2e/16
```

Real browser, stack already up (Next :3020 `npm run dev`, minty-payment-request-api :8020, minty-accounts-api :8000,
Postgres). Nothing is started here. Specs skip with a reason when a service or the credentials
are missing.

**Two kinds of spec.** `01`-`07`, `09` and `10` drive the LIVE stack and need the seeded shop.
`08`, `11`, `12`, `13` and `16` answer every `/api/v1/**` call themselves from `lib/__fixtures__/*`
(`stubApi` in `helpers.ts`) and need only `npm run dev` - those are the ones worth running often,
and they work on a bare checkout. The fixture modules are the same ones the Vitest tests read, so
an API-shape change breaks both layers together.

There is also a unit suite: `npm test` (Vitest, no browser, no stack). It covers the pure logic,
`middleware.ts`, the API client and every component; `npm run test:e2e` is what covers the
journeys. Report the run time (mm:ss) of every suite with its result.

Why this exists: this app had no tests of any kind, and phase C8 of `docs/modernisation/modernisation_plan.md`
(in the Minty repo) changes what it renders — `bill_status` (`voided → void`, dead members gone),
`publish_state` (`not_published → draft`) and the bill payload. The status tabs, the labels on
the action bar are pinned here first.

## Credentials

The specs arrive the way Minty sends people: `/landing?code=<one-time code>` (gap 4), the
code swapped for the JWT at accounts-api's `POST /api/handoff/redeem` - which the helpers answer
themselves (`codeFor`; a code they did not issue goes on to the real one). They mint that JWT
themselves with the shared `SECRET_KEY` (see `e2e/helpers.ts` for why nothing is bypassed):

| Variable                                                                | What                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E2E_JWT_SECRET`                                                        | the `SECRET_KEY` shared by Minty and minty-payment-request-api                                                                                                                                                                                                                                                                   |
| `E2E_MINTY_USER` / `E2E_MINTY_ENTITY`                                   | the identity `Minty/scripts/e2e_seed.py --print` creates — the entity has the BILL module on, synced suppliers and bill account codes                                                                                                                                                                                            |
| `E2E_MINTY_ENTITY_NAME`                                                 | optional, default `E2E Petty Cash Shop`                                                                                                                                                                                                                                                                                          |
| `E2E_BASE_URL` / `E2E_PAYMENT_REQUEST_API_URL` / `E2E_ACCOUNTS_API_URL` | the three hosts; default the local ports (`http://localhost:3020` / `:8020` / `:8000`), set them to the deployed hosts for a run against a deployment. `E2E_ACCOUNTS_API_URL` must be the Minty origin the Next server itself resolves (`ACCOUNTS_API_URL`, `lib/env.ts`) - `03` and `05` compare links and redirects against it |
| `E2E_SUBSCRIPTION_API_URL`                                              | minty-subscription-api, whose `/api/me/subscriptions` `05_sidebar` stubs (default `http://localhost:8001`)                                                                                                                                                                                                                       |
| `STUB_CREDS`                                                            | `1` makes the stubbed specs (`08`, `11`, `12`, `13`) use a fixed identity when the live `E2E_*` variables are unset. They do it by default anyway - `stubCredentials()` falls back on its own - so this is only for being explicit                                                                                               |
| `E2E_XERO`                                                              | `1` when the e2e entity is connected to a Xero organisation (a Demo Company, linked by hand): `04_xero_publish` runs and the supplier is `ABC Furniture` instead of the seed's placeholder; `E2E_SUPPLIER_QUERY` / `E2E_SUPPLIER` / `E2E_BILL_ACCOUNT_CODE` override the names                                                   |

Run the seed in the Minty repo before every run. Never commit any of these values.

## Specs

| File                                  | Journeys                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01_handoff.spec.ts`                  | no token → module selection; the handoff sets the cookies and opens the list at the company's address; another company's page goes to Flask, an old or misspelt address to the company's own (307s); the seven status tabs; the database entitlement (not the JWT claim) decides whether the module shows                                                                                                                                                               |
| `02_bill_lifecycle.spec.ts`           | Add Payment dialog: save as draft (supplier and account-code pickers) → listed under Draft; Confirm without attachment/due date shows both validation alerts; the draft's detail page                                                                                                                                                                                                                                                                                   |
| `03_payer_portal.spec.ts`             | the old `/profile/*` addresses (the pages moved to minty-web on 2026-10-01): each answers a 307 to Minty's `/profile` or `/handoff/minty-web?next=<minty-web page>` with its query string, with and without the billing cookie; the drawer's `/profile/*.svg` assets are still served. Needs only Next                                                                                                                                                                  |
| `04_xero_publish.spec.ts`             | `E2E_XERO=1` only: a complete request (dates, attachment) confirmed → Payment Requested → Publish from the payment actions menu → Republish offered, also after a reload — the real ACCPAY invoice, attachment upload and the Minty token hand-off                                                                                                                                                                                                                      |
| `05_sidebar.spec.ts`                  | the sidebar copied from minty-web, over a stubbed Flask profile and billing API: initials → My Profile (440 px, plan, role, the overview), ‹ and Escape; the menu's links from here (Settings and Bills = the company's own addresses); a save sends only what changed and the header follows; a refusal in the card; a failed subscriptions read (a 404 too) shows the card's error and Try again re-reads; Logout clears the cookies and leaves for Minty's `/logout` |
| `06`, `07` (removed 2026-11-10)       | Payment Settings moved into the hub (minty-web `features/payment-settings/e2e/13_payment_settings.spec.ts`); this app's old address only sends the person on, through accounts-api                                                                                                                                                                                                                                                                                      |
| `08_list_filters.spec.ts`             | **stubbed.** The list's own behaviour in table view and easy view: the status tabs, search (contains while typing, exact on submit), the advanced filter by amount and its Reset, a draft abandoned in the filter panel, column sorting both ways, the pager over 24 requests, the Easy view choice remembered across a reload, bulk actions needing at least two rows, and the void confirmation. Plus 360/768/1440                                                    |
| `09_detail_payments.spec.ts`          | **live stack, serial.** A request created through the dialog, opened by its Payment No., part-paid, refused for more than what is left, Full Pay withdrawn once a part payment exists, the payment deleted and the balance rolled back, then voided so the shop is left as it was found                                                                                                                                                                                 |
| `10_detail_attachments.spec.ts`       | **live stack, serial.** A staged attachment surviving a reload (the IndexedDB draft store), the pdf.js preview actually drawing onto a canvas, a second attachment added, a delete asking first, the last attachment refused, a bank slip put on a payment - then the rows it created removed. Plus 360/768/1440 on the request's page                                                                                                                                  |
| `11_landing_safety.spec.ts`           | **Next only.** `/landing` with `next` spelled eight off-site ways (`//evil.com`, `/\evil.com`, a tab, a newline, a CR, an absolute URL, `javascript:`, a bare host) never leaves the app; a same-origin path is honoured; the three cookies read back with `path=/`, the token's own `exp` (30 minutes), `SameSite=Lax` and no `Secure` over http; no token at all, and a page with no cookie, leave for Minty                                                          |
| `12_read_only.spec.ts`                | **stubbed.** A system superuser on a company they are not a member of: the banner, the list readable, Add Payment dead with its reason, no row offering a payment, the request's Edit dead, Payment Settings' ticks and Save dead. Plus 360/768/1440                                                                                                                                                                                                                    |
| `13_subscription_notice.spec.ts`      | **stubbed.** The notice once on the way in, the payer's way to fix it through `/enter`, dismissed and never in the way of the list, NOT shown again on a reload in the same sign-in, shown again under a new `sid`, a failed read showing nothing and blocking nothing, nothing to report not interrupting, and a non-payer told who to ask                                                                                                                             |
| `16_back.spec.ts`                     | **stubbed.** The detail page's ‹ Back: to the list it came from, to the other request it came from, and to the list with nothing before it (2026-11-13)                                                                                                                                                                                                                                                                                                                 |
| `18_no_auto_save.spec.ts`             | **stubbed.** No auto-save in Payment Request (2026-12-14): type and attach in Add Payment, nothing is kept in localStorage, reload, Add Payment is blank; a copy kept before then is removed on the next page load. At 360 and 1440                                                                                                                                                                                                                                     |
| `19_publish_while_editing.spec.ts`    | **stubbed.** The detail page in edit mode at 360 and 1440: the payment actions menu greys Publish with "Save your changes first, then publish." beside it, Void still offered, the menu on screen (2026-11-20)                                                                                                                                                                                                                                                          |
| `20_publish_archived_contact.spec.ts` | **stubbed.** The request's Publish refused with 409 `contact_archived` (the user, 2026-12-11): the sentence in a one-button dialog (OK) instead of a toast, at 360, 768 and 1440                                                                                                                                                                                                                                                                                        |
| `21_xero_files_missing.spec.ts`       | **stubbed.** A published request with a file Xero never got (2026-12-24): the notice under the payment actions, Upload again sends one POST, the notice goes and the toast says the files are in Xero, at 360, 768 and 1440                                                                                                                                                                                                                                             |

## Findings the suite records

- **F5** — FIXED in phase C7 (2026-09-17): `/api/me/subscriptions` answers 200 for a payer with no companies. The spec that recorded it left with this app's portal pages (2026-10-01); minty-web's suite covers the portal now.

## Not covered here

Stripe card capture. Submitting a request for real and publishing it are covered only by
`04_xero_publish` against a connected shop (`E2E_XERO=1`); without it the attachment upload
stays with minty-payment-request-api's API tests (storage stubbed).
