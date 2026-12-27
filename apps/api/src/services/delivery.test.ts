import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canGenerateWicket, createDeliveryOutcome, formatOversFromLegalBalls } from "./delivery.js";

describe("simulated cricket deliveries", () => {
    it("formats legal-ball counts in cricket over notation", () => {
        const examples = new Map([[0, "0.0"], [1, "0.1"], [2, "0.2"], [5, "0.5"], [6, "1.0"], [7, "1.1"], [12, "2.0"]]);
        for (const [legalBalls, expected] of examples) {
            assert.equal(formatOversFromLegalBalls(legalBalls), expected);
        }
        assert.throws(() => formatOversFromLegalBalls(-1));
    });
    it("adds one wide extra, no batter runs, and no legal ball", () => {
        assert.deepEqual(createDeliveryOutcome({
            isWide: true,
            isNoBall: false,
            batterRuns: 4,
            wicketCandidate: true
        }), {
            legalDelivery: false,
            runs: 0,
            extras: 1,
            extraType: "wide",
            wickets: 0,
            totalRuns: 1
        });
    });

    it("includes additional running extras on a wide without crediting the batter", () => {
        const outcome = createDeliveryOutcome({
            isWide: true,
            isNoBall: false,
            batterRuns: 4,
            wicketCandidate: false,
            extraRuns: 3
        });
        assert.equal(outcome.runs, 0);
        assert.equal(outcome.extras, 3);
        assert.equal(outcome.totalRuns, 3);
        assert.equal(outcome.legalDelivery, false);
    });

    it("adds a no-ball extra plus batter runs without counting a legal ball or wicket", () => {
        assert.deepEqual(createDeliveryOutcome({
            isWide: false,
            isNoBall: true,
            batterRuns: 4,
            wicketCandidate: true
        }), {
            legalDelivery: false,
            runs: 4,
            extras: 1,
            extraType: "no-ball",
            wickets: 0,
            totalRuns: 5
        });
    });

    it("preserves legal batter runs and wickets", () => {
        assert.deepEqual(createDeliveryOutcome({
            isWide: false,
            isNoBall: false,
            batterRuns: 2,
            wicketCandidate: true
        }), {
            legalDelivery: true,
            runs: 2,
            extras: 0,
            extraType: null,
            wickets: 1,
            totalRuns: 2
        });
    });

    it("scores byes as legal extras without crediting the batter", () => {
        assert.deepEqual(createDeliveryOutcome({
            isWide: false,
            isNoBall: false,
            batterRuns: 4,
            wicketCandidate: false,
            isBye: true,
            extraRuns: 3
        }), {
            legalDelivery: true,
            runs: 0,
            extras: 3,
            extraType: "bye",
            wickets: 0,
            totalRuns: 3
        });
    });

    it("scores leg-byes as legal extras without crediting the batter", () => {
        assert.deepEqual(createDeliveryOutcome({
            isWide: false,
            isNoBall: false,
            batterRuns: 6,
            wicketCandidate: true,
            isLegBye: true,
            extraRuns: 2
        }), {
            legalDelivery: true,
            runs: 0,
            extras: 2,
            extraType: "leg-bye",
            wickets: 1,
            totalRuns: 2
        });
    });

    it("rejects ambiguous or invalid bye extra inputs", () => {
        assert.throws(() => createDeliveryOutcome({
            isWide: false, isNoBall: false, batterRuns: 0, wicketCandidate: false,
            isBye: true, isLegBye: true
        }));
        assert.throws(() => createDeliveryOutcome({
            isWide: false, isNoBall: false, batterRuns: 0, wicketCandidate: false,
            isBye: true, extraRuns: 0
        }));
    });

    it("allows the tenth wicket but never generates an eleventh", () => {
        assert.equal(canGenerateWicket(9), true);
        assert.equal(canGenerateWicket(10), false);
        assert.equal(createDeliveryOutcome({
            isWide: false,
            isNoBall: false,
            batterRuns: 0,
            wicketCandidate: true,
            currentWickets: 10
        }).wickets, 0);
    });
});
