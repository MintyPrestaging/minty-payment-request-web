// No auto-save in Payment Request (the user, 2026-12-14): nothing typed in Add Payment is kept in
// this browser, so after a reload Add Payment opens blank - the journey checked live on 12 Dec,
// where 4,321 came back. A copy kept before then is removed on the next page load
// (components/ui/RetiredDrafts.tsx). Only Save as Draft writes a draft.
//
// STUBBED - every `/api/v1/**` call is answered from the fixtures, so this needs `npm run dev`
// and nothing else. Phone first (360), then the desktop width.

import { expect, test, type Page } from "@playwright/test";

import {
  expectNoSideScroll,
  handoff,
  pagesOf,
  requireNextOnly,
  stubApi,
  stubCredentials,
  stubFlaskHub,
} from "./helpers";

const creds = () => stubCredentials();

const PDF = { name: "invoice.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") };

async function openList(page: Page, drafts: unknown[]) {
  await stubFlaskHub(page);
  await stubApi(page, {
    extra: {
      "/bills/suggested-reference/": { body: { reference: "PR-E2E-18" } },
      "/bills/extract/status/": { body: { enabled: false } },
    },
  });
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().endsWith("/bills/draft/")) drafts.push(req.url());
  });
  await handoff(page, creds(), pagesOf(creds()).list);
}

async function openAddPayment(page: Page) {
  await page.getByRole("button", { name: /Add Payment/ }).click();
  const dialog = page.getByRole("dialog").first();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#pr-bill-no")).toHaveValue("PR-E2E-18");
  return dialog;
}

/** Every auto-saved draft key in this browser's localStorage. */
const keptKeys = (page: Page) =>
  page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("minty:draft:")));

test.beforeEach(async () => {
  await requireNextOnly();
});

for (const size of [
  { width: 360, height: 740 },
  { width: 1440, height: 900 },
]) {
  test(`Add Payment keeps nothing across a reload (${size.width}px)`, async ({ page }) => {
    await page.setViewportSize(size);
    const drafts: unknown[] = [];
    await openList(page, drafts);

    let dialog = await openAddPayment(page);
    await dialog.locator("#pr-description").fill("Printer paper");
    await dialog.locator("#pr-amount").fill("4321");
    await dialog.locator('input[type="file"]').first().setInputFiles(PDF);
    await expect(dialog.getByRole("button", { name: "Preview invoice.pdf" })).toBeVisible();
    // auto-save used to keep it 2 seconds after the last change
    await page.waitForTimeout(2500);
    expect(await keptKeys(page)).toEqual([]);
    expect(drafts).toHaveLength(0);

    await page.reload();
    await page.waitForLoadState("networkidle");
    dialog = await openAddPayment(page);

    await expect(dialog.locator("#pr-description")).toHaveValue("");
    await expect(dialog.locator("#pr-amount")).toHaveValue("");
    await expect(dialog.getByRole("button", { name: "Preview invoice.pdf" })).toHaveCount(0);
    await expectNoSideScroll(page, size.width);
  });
}

test("a copy kept before 2026-12-14 is removed on the next page load", async ({ page }) => {
  const drafts: unknown[] = [];
  await openList(page, drafts);
  const key = "minty:draft:1:u-old:e-old:pr.add-payment:new";
  await page.evaluate(
    (k) =>
      localStorage.setItem(
        k,
        JSON.stringify({ v: 1, form: "pr.add-payment", record: "new", value: { amount: "4,321" } }),
      ),
    key,
  );

  await page.reload();
  await page.waitForLoadState("networkidle");

  await expect.poll(() => keptKeys(page)).toEqual([]);
});
