import { describe, expect, it } from "vitest";

import { ApiError, XERO_RECONNECT_MESSAGE } from "@/lib/api";
import type { PublishManyAnswer, PublishRefusal } from "@/lib/api";
import {
  busyWaitSeconds,
  failedSummary,
  MOST_PER_REQUEST,
  publishMany,
  publishWithRetry,
  uploadingSentence,
} from "@/lib/bulkPublish";

/** The bulk endpoint's answer (`POST /bills/publish/`, Step 2 of the bulk-publish fix, 2026-12-24). */
function answer(part: Partial<PublishManyAnswer> = {}): PublishManyAnswer {
  return { published: [], restored_contacts: [], failed: [], files_uploading: 0, ...part };
}
const refusal = (
  id: string,
  detail: string,
  status = 422,
  extra: Partial<PublishRefusal> = {},
) => ({
  id,
  detail,
  status,
  ...extra,
});
const busyOne = (id: string) =>
  refusal(id, "Xero is busy just now. Wait a minute, then publish again.", 503, { busy: true });

describe("publishMany (2026-12-24)", () => {
  it("sends the bills in one request and sorts the answers", async () => {
    const sent: string[][] = [];
    const result = await publishMany(["a", "b", "c", "d"], async (ids) => {
      sent.push([...ids]);
      return answer({
        published: ["a", "b", "d"],
        restored_contacts: [{ id: "c-kee", name: "Kee Wah" }],
        failed: [refusal("c", "This payment request has no line items yet.")],
        files_uploading: 3,
      });
    });
    expect(sent).toEqual([["a", "b", "c", "d"]]);
    expect(result.published).toEqual(["a", "b", "d"]);
    expect(result.restored).toEqual([{ id: "c-kee", name: "Kee Wah" }]);
    expect(result.failed).toEqual([
      { id: "c", message: "This payment request has no line items yet." },
    ]);
    expect(result.filesUploading).toBe(3);
  });

  it("sends more than one request's worth in turns, counting as each comes back", async () => {
    const ids = Array.from({ length: MOST_PER_REQUEST + 3 }, (_, i) => `b${i}`);
    const sizes: number[] = [];
    const counts: [number, number][] = [];
    const result = await publishMany(
      ids,
      async (chunk) => {
        sizes.push(chunk.length);
        return answer({ published: [...chunk], files_uploading: chunk.length });
      },
      (done, total) => counts.push([done, total]),
    );
    expect(MOST_PER_REQUEST).toBe(50);
    expect(sizes).toEqual([50, 3]);
    expect(counts).toEqual([
      [50, 53],
      [53, 53],
    ]);
    expect(result.published).toHaveLength(53);
    expect(result.filesUploading).toBe(53);
  });

  it("counts only the published bills, so a refused one never reads as published (TESTING, 2026-12-24)", async () => {
    const counts: [number, number][] = [];
    await publishMany(
      ["a", "b", "c"],
      async () =>
        answer({
          published: ["a", "c"],
          failed: [refusal("b", "account 498 is a system account")],
        }),
      (done, total) => counts.push([done, total]),
    );
    expect(counts).toEqual([[2, 3]]);
  });

  it("never counts a bill refused as a whole, nor one given up on as busy", async () => {
    const { clock } = fakeClock();
    const counts: [number, number][] = [];
    await publishMany(
      ["a", "b"],
      async (ids) => (ids.length === 2 ? Promise.reject(new ApiError(422, "No.")) : answer()),
      (done, total) => counts.push([done, total]),
      clock,
    );
    await publishMany(
      ["c"],
      async () => answer({ failed: [busyOne("c")] }),
      (done, total) => counts.push([done, total]),
      clock,
    );
    expect(counts.length).toBeGreaterThan(0);
    expect(counts.every(([done]) => done === 0)).toBe(true);
  });

  it("lists a restored supplier once however many requests name it", async () => {
    const ids = Array.from({ length: MOST_PER_REQUEST + 1 }, (_, i) => `b${i}`);
    const result = await publishMany(ids, async (chunk) =>
      answer({ published: [...chunk], restored_contacts: [{ id: "c-kee", name: "Kee Wah" }] }),
    );
    expect(result.restored).toEqual([{ id: "c-kee", name: "Kee Wah" }]);
  });

  it("keeps the archived-in-Xero sentence and says the reconnect one for a sign-in problem", async () => {
    const sentence =
      "Kee Wah is archived in Xero, so this wasn't published. Restore it in Xero, or pick another contact, then publish again.";
    const result = await publishMany(["a", "b"], async () =>
      answer({
        failed: [
          refusal("a", sentence, 409, {
            code: "contact_archived",
            contact: { id: "c-kee", name: "Kee Wah" },
          }),
          refusal("b", '{"Type":"AuthenticationUnsuccessful"}', 502),
        ],
      }),
    );
    expect(result.failed).toEqual([
      { id: "a", message: sentence },
      { id: "b", message: XERO_RECONNECT_MESSAGE },
    ]);
  });

  it("sends only the busy bills again, after the wait, and never calls them failures", async () => {
    const { slept, clock } = fakeClock();
    const sent: string[][] = [];
    const counts: number[] = [];
    const result = await publishMany(
      ["a", "b", "c"],
      async (ids) => {
        sent.push([...ids]);
        if (sent.length === 1)
          return answer({ published: ["a"], failed: [busyOne("b"), busyOne("c")] });
        return answer({ published: [...ids], files_uploading: ids.length });
      },
      (done) => counts.push(done),
      clock,
    );
    expect(sent).toEqual([
      ["a", "b", "c"],
      ["b", "c"],
    ]);
    expect(slept).toEqual([20_000]);
    expect(result.published).toEqual(["a", "b", "c"]);
    expect(result.failed).toEqual([]);
    expect(counts).toEqual([1, 3]); // a busy bill is not counted until it is done
  });

  it("gives up on a bill busy 5 times and reports Xero's busy sentence", async () => {
    const { slept, clock } = fakeClock();
    let tries = 0;
    const result = await publishMany(
      ["a"],
      async () => {
        tries += 1;
        return answer({ failed: [busyOne("a")] });
      },
      undefined,
      clock,
    );
    expect(tries).toBe(5);
    expect(slept).toHaveLength(4);
    expect(result.failed).toEqual([
      { id: "a", message: "Xero is busy just now. Wait a minute, then publish again." },
    ]);
  });

  it("refuses every bill of a request the API refused as a whole, and retries one Xero was busy for", async () => {
    const { slept, clock } = fakeClock();
    let calls = 0;
    const result = await publishMany(
      ["a", "b"],
      async () => {
        calls += 1;
        if (calls === 1) throw busy(9);
        throw new ApiError(422, "The Xero connection needs reconnecting before I can publish.");
      },
      undefined,
      clock,
    );
    expect(slept).toEqual([9000]);
    expect(result.failed.map((f) => f.id)).toEqual(["a", "b"]);
    expect(new Set(result.failed.map((f) => f.message)).size).toBe(1);
  });

  it("says a dropped connection in its own words", async () => {
    const result = await publishMany(["a"], async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(result.failed).toEqual([
      { id: "a", message: "This payment didn't quite make it over to Xero. Mind trying again?" },
    ]);
  });
});

describe("uploadingSentence", () => {
  it("says the bills are in Xero and their files still going, or nothing", () => {
    expect(uploadingSentence(20, 20)).toBe(
      "20 payment requests published. Attachments are still uploading.",
    );
    expect(uploadingSentence(1, 1)).toBe(
      "1 payment request published. Its attachments are still uploading.",
    );
    expect(uploadingSentence(3, 0)).toBeNull();
    expect(uploadingSentence(0, 0)).toBeNull();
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

/** A busy Xero's 503, as the API sends it (2026-12-24): its sentence and the wait. */
function busy(seconds: number | null = 20, status = 503): ApiError {
  const err = new ApiError(status, "Xero is busy just now. Wait a minute, then publish again.");
  err.retryAfter = seconds;
  return err;
}

/** A clock that never really waits: each sleep moves time on and is recorded. */
function fakeClock() {
  let t = 0;
  const slept: number[] = [];
  return {
    slept,
    clock: {
      now: () => t,
      sleep: async (ms: number) => {
        slept.push(ms);
        t += ms;
      },
    },
  };
}

describe("publishWithRetry and Xero's limit (2026-12-24)", () => {
  it("waits 20 s for a 429 that names no wait", async () => {
    const { slept, clock } = fakeClock();
    let first = true;
    await publishWithRetry(
      "a",
      async () => {
        if (first) {
          first = false;
          throw busy(null, 429);
        }
        return {};
      },
      clock,
    );
    expect(slept).toEqual([20_000]);
  });

  it("gives up rather than wait past 4 minutes for one bill", async () => {
    const { slept, clock } = fakeClock();
    await expect(
      publishWithRetry(
        "a",
        async () => {
          throw busy(60);
        },
        clock,
      ),
    ).rejects.toBeInstanceOf(ApiError);
    expect(slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4 * 60_000);
  });

  it("tells any other refusal at once, without waiting", async () => {
    const { slept, clock } = fakeClock();
    const unreachable = new ApiError(503, "Xero didn't answer. Try again in a moment."); // no wait
    await expect(
      publishWithRetry(
        "a",
        async () => {
          throw unreachable;
        },
        clock,
      ),
    ).rejects.toBe(unreachable);
    await expect(
      publishWithRetry(
        "a",
        async () => {
          throw new ApiError(409, "This payment request is being published already.");
        },
        clock,
      ),
    ).rejects.toBeInstanceOf(ApiError);
    expect(slept).toEqual([]);
  });

  it("reads which refusals are busy", () => {
    expect(busyWaitSeconds(busy(12))).toBe(12);
    expect(busyWaitSeconds(busy(null, 429))).toBe(20);
    expect(busyWaitSeconds(busy(null, 503))).toBeNull();
    expect(busyWaitSeconds(new ApiError(422, "No lines."))).toBeNull();
    expect(busyWaitSeconds(new Error("offline"))).toBeNull();
  });
});
