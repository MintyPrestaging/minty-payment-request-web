import { describe, expect, it } from "vitest";

import { ApiError, XERO_RECONNECT_MESSAGE } from "@/lib/api";
import {
  busyWaitSeconds,
  failedSummary,
  PUBLISH_POOL,
  publishEach,
  publishWithRetry,
} from "@/lib/bulkPublish";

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

describe("publishEach and Xero's limit (2026-12-24)", () => {
  it("sends at most 2 bills at a time", async () => {
    let running = 0;
    let most = 0;
    const result = await publishEach(["a", "b", "c", "d", "e"], async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
      return {};
    });
    expect(most).toBe(PUBLISH_POOL);
    expect(PUBLISH_POOL).toBe(2);
    expect(result.published).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("sends a busy bill again after the wait the API names, and never calls it a failure", async () => {
    const { slept, clock } = fakeClock();
    const tries: Record<string, number> = {};
    const counts: number[] = [];
    const result = await publishEach(
      ["a", "b"],
      async (id) => {
        tries[id] = (tries[id] ?? 0) + 1;
        if (id === "b" && tries[id] < 3) throw busy(7);
        return {};
      },
      (done) => counts.push(done),
      clock,
    );
    expect(result.published).toEqual(["a", "b"]);
    expect(result.failed).toEqual([]);
    expect(tries.b).toBe(3);
    expect(slept).toEqual([7000, 7000]);
    expect(counts).toEqual([1, 2]); // one count a bill, not a try
  });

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

  it("gives up after 5 tries and reports Xero's busy sentence", async () => {
    const { slept, clock } = fakeClock();
    let tries = 0;
    const result = await publishEach(
      ["a"],
      async () => {
        tries += 1;
        throw busy(5);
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
