// A published request whose file never reached Xero (2026-12-24: Xero's rate limit dropped files
// during bulk publish, silently). The request's page says so and offers Upload again, which sends
// only the missing files; once Xero has them the notice goes. At 360, 768 and 1440.
//
// STUBBED - Next alone.

import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import type { BillListItem } from "../lib/api";
import { billAttachment, billListItem } from "../lib/__fixtures__/bills";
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
const NOTICE = "Published, but 1 attachment didn't upload to Xero.";
const RECEIPT = readFileSync("e2e/fixtures/tiny.jpg");
const saved = billAttachment({
  attachment: {
    ...billAttachment().attachment,
    original_name: "receipt.jpg",
    mime_type: "image/jpeg",
    file_extension: "jpg",
    download_url: "https://files.test/receipt.jpg",
  },
});

function published(missing: number): BillListItem {
  const row = {
    ...billListItem({
      id: "b-1",
      reference: "PR-0001",
      contact: "Young Bros Transport",
      status: "submitted",
      published: "published",
      amount_due: "6000.00",
    }),
    attachments: [saved],
    xero_files_missing: missing,
  };
  return row;
}

for (const width of [360, 768, 1440]) {
  test(`at ${width}px, a file missing in Xero is told, and Upload again sends it`, async ({
    page,
  }) => {
    await requireNextOnly();
    await stubFlaskHub(page);
    const uploads: string[] = [];
    await stubApi(page, { bills: [published(1)] });
    // after the general stub, so this route is asked first
    await page.route("**/api/v1/bills/b-1/xero/attachments/", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      uploads.push(route.request().method());
      await route.fulfill({
        status: 200,
        headers: cors(route),
        contentType: "application/json",
        body: JSON.stringify({
          ...published(0),
          xero_contact_id: "",
          updated_at: "2026-12-24T00:00:00Z",
          line_items: [],
        }),
      });
    });

    await page.route("https://files.test/receipt.jpg", (route) =>
      route.fulfill({ body: RECEIPT, contentType: "image/jpeg" }),
    );

    await page.setViewportSize({ width, height: 900 });
    await handoff(page, creds(), pagesOf(creds()).request("b-1", "PR-0001"));
    await expect(page.getByText("Young Bros Transport").first()).toBeVisible();
    await page.waitForTimeout(800);
    if (process.env.E2E_SHOTS)
      await page.screenshot({
        path: `${process.env.E2E_SHOTS}/${width}/pr-xero-files-missing.png`,
      });

    const notice = page.getByRole("status").filter({ hasText: NOTICE });
    await expect(notice).toBeVisible();
    await expectNoSideScroll(page, width);
    await notice.getByRole("button", { name: "Upload again" }).click();
    await expect(page.getByText(NOTICE)).toHaveCount(0);
    expect(uploads).toEqual(["POST"]);
    await expect(page.getByText("The files are in Xero now.")).toBeVisible();
  });
}
