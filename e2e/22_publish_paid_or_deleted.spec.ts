// A republish of a bill paid or deleted in Xero (2026-12-24, the bill page only): the API answers 409
// `xero_deleted` / `xero_paid` and the request's page shows one dialog that stays until a button is
// pressed - deleted: Republish (sends `{"recreate": true}`) / Cancel; paid: the sentence, what to do
// in Xero, and OK. At 360, 768 and 1440.
//
// STUBBED - Next alone.

import { expect, test, type Page, type Route } from "@playwright/test";

import { billListItem } from "../lib/__fixtures__/bills";
import {
  cors,
  expectNoSideScroll,
  handoff,
  pagesOf,
  requireNextOnly,
  stubApi,
  stubCredentials,
  stubFlaskHub,
} from "./helpers";

const creds = () => stubCredentials();
const DELETED =
  "This payment request was deleted or voided in Xero. Republish it from its page to put it back.";
const PAID = "This payment request has a payment in Xero, so Xero won't change it.";

type Refusal = { status: number; body: Record<string, unknown> };

/** `POST /bills/b-1/publish/`: `first` on the first call, then the stub's bill; the bodies sent. */
async function publishAnswers(page: Page, first: Refusal): Promise<{ bodies: unknown[] }> {
  const sent = { bodies: [] as unknown[] };
  await page.route("**/api/v1/bills/b-1/publish/", async (route: Route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors(route) });
    const raw = route.request().postData();
    sent.bodies.push(raw ? JSON.parse(raw) : null);
    if (sent.bodies.length === 1)
      return route.fulfill({
        status: first.status,
        headers: cors(route),
        contentType: "application/json",
        body: JSON.stringify(first.body),
      });
    return route.fallback();
  });
  return sent;
}

test.beforeEach(async ({ page }) => {
  await requireNextOnly();
  await stubFlaskHub(page);
  await stubApi(page, {
    bills: [
      billListItem({
        id: "b-1",
        reference: "PR-0001",
        contact: "Young Bros Transport",
        status: "submitted",
        amount_due: "6000.00",
      }),
    ],
  });
});

async function publish(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await handoff(page, creds(), pagesOf(creds()).request("b-1", "PR-0001"));
  await expect(page.getByText("Young Bros Transport").first()).toBeVisible();
  await page.getByRole("button", { name: "More payment actions" }).click();
  await page.getByRole("menuitem", { name: /^(Re)?publish$/i }).click();
  await page.waitForTimeout(800);
}

for (const width of [360, 768, 1440]) {
  test(`at ${width}px, a bill deleted in Xero asks; Republish sends recreate once`, async ({
    page,
  }) => {
    const sent = await publishAnswers(page, {
      status: 409,
      body: { detail: DELETED, code: "xero_deleted" },
    });
    await publish(page, width);
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/${width}/pr-publish-deleted.png` });

    const dialog = page.getByRole("alertdialog", { name: "Deleted in Xero" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Do you want to republish it?");
    await expectNoSideScroll(page, width);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", { name: "Republish" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect.poll(() => sent.bodies.length).toBe(2);
    expect(sent.bodies).toEqual([null, { recreate: true }]);
  });

  test(`at ${width}px, a bill paid in Xero says so with OK only`, async ({ page }) => {
    const sent = await publishAnswers(page, {
      status: 409,
      body: { detail: PAID, code: "xero_paid" },
    });
    await publish(page, width);
    if (process.env.E2E_SHOTS)
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/${width}/pr-publish-paid.png` });

    const dialog = page.getByRole("alertdialog", { name: "Paid in Xero" });
    await expect(dialog).toContainText(PAID);
    await expect(dialog).toContainText("Remove the payment in Xero first, then republish.");
    await expect(dialog.getByRole("button", { name: "Republish" })).toHaveCount(0);
    await expectNoSideScroll(page, width);
    await dialog.getByRole("button", { name: "OK" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(sent.bodies).toHaveLength(1);
  });
}
