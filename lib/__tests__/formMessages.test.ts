// The bill forms' messages (lib/formMessages.ts): Part 11's issue-then-action wording, one for
// every form (owner, 2026-11-04).

import { describe, expect, it } from "vitest";

import {
  ACCOUNT_EMPTY,
  AMOUNT_TOO_LONG,
  filesNotOpenable,
  filesTooBig,
  SUPPLIER_ADDED,
  SUPPLIER_ADDED_IN_MINTY,
  supplierBack,
  supplierFound,
  supplierFromXero,
} from "@/lib/formMessages";

describe("the bill forms' messages", () => {
  it("name the file and the limit, one or several", () => {
    expect(filesTooBig(["scan.pdf"])).toBe("scan.pdf is over 10 MB. Choose a file up to 10 MB.");
    expect(filesTooBig(["a.pdf", "b.png"])).toBe(
      "These files are over 10 MB: a.pdf, b.png. Choose files up to 10 MB.",
    );
    expect(filesNotOpenable(["books.xlsx"])).toBe(
      "I can't open books.xlsx. Choose a PDF, JPEG, PNG, HEIC or HTML file.",
    );
    expect(AMOUNT_TOO_LONG).toBe(
      "The amount is too long. Use up to 11 digits before the decimal point.",
    );
    expect(SUPPLIER_ADDED).toBe("Supplier added to Xero.");
    expect(SUPPLIER_ADDED_IN_MINTY).toBe("Supplier added.");
    // a name the entity or Xero has already is never "added" (Jayden, 2026-12-23)
    expect(supplierFound("Forten Limited")).toBe(
      "You already have Forten Limited, so I've selected it for you.",
    );
    expect(supplierFromXero("7-ELEVEN")).toBe(
      "7-ELEVEN is already in Xero, so I've added it and selected it for you.",
    );
    expect(supplierBack("Corner Bakery")).toBe(
      "Corner Bakery is back, so I've selected it for you.",
    );
    // asked of every company, with or without Xero
    expect(ACCOUNT_EMPTY).toBe("The account is still empty. Choose an account to continue.");
  });

  it("never use the words Part 11 rules out", () => {
    const all = [
      filesTooBig(["x"]),
      filesNotOpenable(["x"]),
      AMOUNT_TOO_LONG,
      SUPPLIER_ADDED,
      SUPPLIER_ADDED_IN_MINTY,
      supplierFound("x"),
      supplierFromXero("x"),
      supplierBack("x"),
    ].join(" ");
    expect(all).not.toMatch(/error|invalid|mandatory|required field/i);
  });
});
