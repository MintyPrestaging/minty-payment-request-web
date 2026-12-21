import { describe, expect, it } from "vitest";

import { ApiError, XERO_RECONNECT_MESSAGE } from "@/lib/api";
import { failedSummary, publishEach } from "@/lib/bulkPublish";

const restored = (...contacts: { id: string; name: string }[]) => ({ restored_contacts: contacts });

describe("publishEach", () => {
  it("waits for every bill and sorts the answers", async () => {
    const answers: Record<string, () => Promise<unknown>> = {
      a: async () => ({}),
      b: async () => restored({ id: "c-kee", name: "Kee Wah" }),
      c: async () => {
        throw new ApiError(422, "This payment request has no line items yet.");
      },
      d: async () => ({}),
    };

    const result = await publishEach(["a", "b", "c", "d"], (id) => answers[id]());

    expect(result.published).toEqual(["a", "b", "d"]);
    expect(result.restored).toEqual([{ id: "c-kee", name: "Kee Wah" }]);
    expect(result.failed).toEqual([
      { id: "c", message: "This payment request has no line items yet." },
    ]);
  });

  it("tells each answer as it comes back, whichever way it went", async () => {
    const counts: [number, number][] = [];
    const result = await publishEach(
      ["a", "b", "c"],
      async (id) => {
        if (id === "b") throw new ApiError(400, "No account code yet.");
        return {};
      },
      (done, total) => counts.push([done, total]),
    );

    expect(counts).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    expect(result.published).toEqual(["a", "c"]);
    expect(result.failed).toEqual([{ id: "b", message: "No account code yet." }]);
  });

  it("lists a restored supplier once however many bills share it", async () => {
    const result = await publishEach(["a", "b"], async (id) =>
      id === "a"
        ? restored({ id: "c-kee", name: "Kee Wah" })
        : restored({ id: "c-kee", name: "Kee Wah" }, { id: "c-sam", name: "Sam's Fish" }),
    );

    expect(result.restored.map((c) => c.name)).toEqual(["Kee Wah", "Sam's Fish"]);
    expect(result.published).toEqual(["a", "b"]);
  });

  it("keeps the archived-in-Xero sentence, naming the supplier (the user, 2026-12-11)", async () => {
    const sentence =
      "Kee Wah is archived in Xero, so this wasn't published. Restore it in Xero, or pick another contact, then publish again.";
    const result = await publishEach(["a"], async () => {
      throw new ApiError(409, "scrubbed", sentence, {
        detail: sentence,
        code: "contact_archived",
        contact: { id: "c-kee", name: "Kee Wah" },
      });
    });

    expect(result.failed).toEqual([{ id: "a", message: sentence }]);
  });

  it("says the reconnect sentence for a Xero sign-in problem, and its own for a network one", async () => {
    const result = await publishEach(["a", "b"], async (id) => {
      throw id === "a"
        ? new ApiError(502, "Xero said no.", '{"Type":"AuthenticationUnsuccessful"}')
        : new TypeError("Failed to fetch");
    });

    expect(result.failed).toEqual([
      { id: "a", message: XERO_RECONNECT_MESSAGE },
      { id: "b", message: "This payment didn't quite make it over to Xero. Mind trying again?" },
    ]);
  });
});

describe("failedSummary", () => {
  it("is nothing when nothing else failed", () => {
    expect(failedSummary([])).toBeNull();
  });

  it("counts the refusals and says each reason once", () => {
    expect(
      failedSummary([
        { id: "a", message: "Xero is busy. Try again in a minute." },
        { id: "b", message: "Xero is busy. Try again in a minute." },
      ]),
    ).toBe("2 payment requests weren't published. Xero is busy. Try again in a minute.");
    expect(failedSummary([{ id: "a", message: "No account code." }])).toBe(
      "1 payment request wasn't published. No account code.",
    );
  });
});
