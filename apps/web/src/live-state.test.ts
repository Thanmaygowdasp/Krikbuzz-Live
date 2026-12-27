import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyBallToScore, claimWicketToast, formatBallNotation, mergeBallsBySeq, shouldApplyScoreSnapshot, takeContiguousBalls } from "./live-state.ts";

describe("frontend live state guards", () => {
  it("formats delivery notation from zero-based stored indexes", () => {
    assert.equal(formatBallNotation(0, 0), "0.1");
    assert.equal(formatBallNotation(0, 5), "0.6");
    assert.equal(formatBallNotation(1, 0), "1.1");
  });

  it("does not let delayed score snapshots move behind known balls or scores", () => {
    assert.equal(shouldApplyScoreSnapshot(7, 9, 8), false);
    assert.equal(shouldApplyScoreSnapshot(9, 9, 8), true);
    assert.equal(shouldApplyScoreSnapshot(8, 9, 10), false);
  });

  it("updates the scoreboard immediately from the matching persisted ball", () => {
    const score = {
      innings: 1, inningsCycle: 1, runs: 8, wickets: 1,
      legalBalls: 5, overs: "0.5", runRate: 9.6, lastSeq: 20,
      target: null as number | null
    };
    const updated = applyBallToScore(score, {
      seq: 21, innings: 1, inningsCycle: 1,
      totalRuns: 4, wickets: 1, legalDelivery: true
    });
    assert.deepEqual(updated, {
      ...score, runs: 12, wickets: 2, legalBalls: 6,
      overs: "1.0", runRate: 12, lastSeq: 21
    });
    assert.equal(applyBallToScore(updated!, {
      seq: 21, innings: 1, inningsCycle: 1,
      totalRuns: 4, wickets: 1, legalDelivery: true
    }), null);
  });

  it("keeps wides off the legal-ball count and counts byes as legal", () => {
    const score = {
      innings: 1, inningsCycle: 1, runs: 8, wickets: 1,
      legalBalls: 5, overs: "0.5", runRate: 9.6, lastSeq: 20
    };
    const wide = applyBallToScore(score, {
      seq: 21, innings: 1, inningsCycle: 1, totalRuns: 1, wickets: 0, legalDelivery: false
    });
    assert.equal(wide?.overs, "0.5");
    const bye = applyBallToScore(wide!, {
      seq: 22, innings: 1, inningsCycle: 1, totalRuns: 2, wickets: 0, legalDelivery: true
    });
    assert.equal(bye?.overs, "1.0");
    assert.equal(bye?.runs, 11);
  });

  it("buffers out-of-order balls until missed sequences arrive", () => {
    const pending = new Map<number, { seq: number }>();
    assert.deepEqual(takeContiguousBalls(4, [{ seq: 6 }, { seq: 7 }], pending), []);
    assert.deepEqual(takeContiguousBalls(4, [{ seq: 5 }], pending).map(ball => ball.seq), [5, 6, 7]);
    assert.equal(pending.size, 0);
  });

  it("keeps commentary attached to its sequence and preserves enriched text over a stale REST fallback", () => {
    const previous = [
      { seq: 4, commentary: "[Fallback commentary] delivery adds 2." },
      { seq: 5, commentary: "[Fallback commentary] delivery adds 1." }
    ];
    const incoming = [
      { seq: 5, commentary: "Lively delivery adds 4." },
      { seq: 4, commentary: "Lively delivery adds 2." }
    ];
    assert.deepEqual(mergeBallsBySeq(previous, incoming), [
      { seq: 4, commentary: "Lively delivery adds 2." },
      { seq: 5, commentary: "Lively delivery adds 4." }
    ]);
  });

  it("claims each in-app wicket toast once and ignores non-wicket events", () => {
    const seen = new Set<string>();
    const wicket = { seq: 18, wickets: 1, batter: "Virat Kohli" };
    assert.equal(claimWicketToast("demo", wicket, seen), "WICKET! Virat Kohli is out.");
    assert.equal(claimWicketToast("demo", wicket, seen), null);
    assert.equal(claimWicketToast("demo", { seq: 19, wickets: 0, batter: "Virat Kohli" }, seen), null);
  });
});
