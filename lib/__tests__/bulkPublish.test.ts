import { describe, expect, it } from "vitest";

import { ApiError, XERO_RECONNECT_MESSAGE } from "@/lib/api";
import type { PublishQueuedAnswer, PublishRefusal } from "@/lib/api";
import {
  busyWaitSeconds,
  failedSummary,
  MOST_PER_REQUEST,
  publishedSentence,
  publishMany,
  publishWithRetry,
  settled,
} from "@/lib/bulkPublish";

/** The bulk endpoint's 202 (`POST /bills/publish/`, in the background since 2026-12-24). */
function answer(part: Partial<PublishQueuedAnswer> = {}): PublishQueuedAnswer {
  return { queued: [], failed: [], ...part };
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

describe("publishMany, in the background (2026-12-24)", () => {
  it("hands the bills over in one request and sorts queued from refused at the door", async () => {
    const sent: string[][] = [];
    const result = await publishMany(["a", "b", "c"], async (ids) => {
      sent.push([...ids]);
      return answer({
        queued: ["a", "c"],
        failed: [refusal("b", "This payment request is a draft.", 409)],
      });
    });
    expect(sent).toEqual([["a", "b", "c"]]);
    expect(result.queued).toEqual(["a", "c"]);
    expect(result.failed).toEqual([{ id: "b", message: "This payment request is a draft." }]);
  });

  it("sends more than one request's worth in turns", async () => {
    const ids = Array.from({ length: MOST_PER_REQUEST + 3 }, (_, i) => `b${i}`);
    const sizes: number[] = [];
    const result = await publishMany(ids, async (chunk) => {
      sizes.push(chunk.length);
      return answer({ queued: [...chunk] });
    });
    expect(MOST_PER_REQUEST).toBe(50);
    expect(sizes).toEqual([50, 3]);
    expect(result.queued).toHaveLength(53);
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

  it("refuses every bill of a request the API refused as a whole", async () => {
    const result = await publishMany(["a", "b"], async () => {
      throw new ApiError(422, "The Xero connection needs reconnecting before I can publish.");
    });
    expect(result.queued).toEqual([]);
    expect(result.failed.map((f) => f.id)).toEqual(["a", "b"]);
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

describe("settled", () => {
  const row = (
    id: string,
    part: { published?: string; publishing?: boolean; publish_refused_reason?: string | null },
  ) => ({
    id,
    published: "not_published",
    publishing: false,
    publish_refused_reason: null,
    ...part,
  });

  it("counts nothing while the rows are from before the press (the bar opened on N of N, 2026-12-25)", () => {
    const rows = [row("a", { published: "published" }), row("b", {})];
    const state = settled(["a", "b"], rows, false);
    expect(state).toEqual({ done: false, finished: 0, published: [], refused: [] });
    expect(settled(["a", "b"], rows, true).finished).toBe(2);
  });

  it("is not done while any watched bill is publishing", () => {
    const state = settled(
      ["a", "b"],
      [row("a", { published: "published" }), row("b", { publishing: true })],
    );
    expect(state.done).toBe(false);
    expect(state.finished).toBe(1); // the bar's count
  });

  it("sorts the watched bills into published and refused with the server's reason", () => {
    const busyText = "Xero is busy just now. Wait a minute, then publish again.";
    const state = settled(
      ["a", "b", "c", "gone"],
      [
        row("a", { published: "published" }),
        row("b", { publish_refused_reason: "Account 498 can't take an expense." }),
        row("c", { publish_refused_reason: busyText }),
        row("other", { publishing: true }),
      ],
    );
    expect(state.done).toBe(true); // another bill publishing, or one off the list, does not hold it
    expect(state.finished).toBe(4);
    expect(state.published).toEqual(["a"]);
    expect(state.refused).toEqual([
      { id: "b", message: "Account 498 can't take an expense." },
      { id: "c", message: busyText, busy: true },
    ]);
  });
});

describe("the background publish's sentences", () => {
  it("says how many were published", () => {
    expect(publishedSentence(18)).toBe("18 payment requests published.");
    expect(publishedSentence(1)).toBe("1 payment request published.");
    expect(publishedSentence(0)).toBeNull();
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

  // TESTING, 2026-12-24: with 2+ refused the toast never said WHICH ones
  const names: Record<string, string> = {
    a: "Net Connect (MBIXER-1)",
    b: "24 Locks (MBIXER-2)",
    c: "Telus (MBIXER-3)",
  };
  const nameOf = (id: string) => names[id];

  it("names each refused bill with its own reason when it knows the bills", () => {
    expect(
      failedSummary(
        [
          { id: "a", message: "Account 498 can't take an expense in Xero." },
          { id: "b", message: "24 Locks is archived in Xero." },
        ],
        nameOf,
      ),
    ).toBe(
      "2 payment requests weren't published.\n" +
        "Net Connect (MBIXER-1): Account 498 can't take an expense in Xero.\n" +
        "24 Locks (MBIXER-2): 24 Locks is archived in Xero.",
    );
  });

  it("puts the bills Xero stayed busy for on one line", () => {
    const busyText = "Xero is busy just now. Wait a minute, then publish again.";
    expect(
      failedSummary(
        [
          { id: "a", message: busyText, busy: true },
          { id: "b", message: "No account code." },
          { id: "c", message: busyText, busy: true },
        ],
        nameOf,
      ),
    ).toBe(
      "3 payment requests weren't published.\n" +
        "24 Locks (MBIXER-2): No account code.\n" +
        `2 payment requests: ${busyText}`,
    );
  });

  it("lists five bills, then says how many more stay ticked", () => {
    const failed = Array.from({ length: 7 }, (_, i) => ({
      id: `x${i}`,
      message: "No account code.",
    }));
    const lines = failedSummary(failed, (id) => `Bill ${id}`)!.split("\n");
    expect(lines).toHaveLength(7);
    expect(lines[5]).toBe("Bill x4: No account code.");
    expect(lines[6]).toBe("…and 2 more, still ticked.");
  });

  it("falls back to the reasons alone for a bill it can't name", () => {
    expect(failedSummary([{ id: "zz", message: "No account code." }], nameOf)).toBe(
      "1 payment request wasn't published.\nNo account code.",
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
