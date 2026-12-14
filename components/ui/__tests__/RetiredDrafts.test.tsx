// Payment Request keeps no auto-saved drafts since 2026-12-14 (the user): what its forms left in
// this browser before then goes on the next page load - every person's, files included.

import { render, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { draftKey, writeDraft, type DraftScope } from "@minty/shared/drafts";

import { RetiredDrafts } from "@/components/ui/RetiredDrafts";
import { draftFiles } from "@/test/draftFiles";

function keep(scope: DraftScope, form: string, record: string): string {
  const key = draftKey(scope, form, record);
  writeDraft(key, {
    v: 1,
    form,
    record,
    shape: 2,
    userId: scope.userId,
    entityId: scope.entityId,
    savedAt: Date.now(),
    basedOn: null,
    value: { amount: "4,321" },
    files: [],
    missing: [],
  });
  return key;
}

describe("RetiredDrafts", () => {
  it("removes every person's Add Payment, Edit and Easy View copies, files included", async () => {
    const ann = { userId: "u-ann", entityId: "e-1" };
    const bob = { userId: "u-bob", entityId: "e-2" };
    const gone = [
      keep(ann, "pr.add-payment", "new"),
      keep(bob, "pr.add-payment", "new"),
      keep(ann, "pr.bill-edit", "bill-1"),
      keep(bob, "pr.easy-view", "bill-2"),
    ];
    draftFiles.data.set(gone[0], [new File(["x"], "invoice.pdf")]);
    const other = keep(ann, "some.other-form", "e-1");

    render(<RetiredDrafts />);

    await waitFor(() => {
      for (const key of gone) expect(localStorage.getItem(key)).toBeNull();
    });
    await waitFor(() => expect(draftFiles.data.has(gone[0])).toBe(false));
    expect(localStorage.getItem(other)).not.toBeNull();
  });
});
