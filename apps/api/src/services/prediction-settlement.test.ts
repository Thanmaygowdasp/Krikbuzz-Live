import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    settleCompletedInnings,
    settleCompletedOver,
    pointsForPrediction,
    type PredictionSettlementStore,
    type PredictionToSettle,
    type SettlementDelivery
} from "./prediction-settlement.js";

class MemorySettlementStore implements PredictionSettlementStore {
    readonly awards = new Map<string, number>();

    constructor(
        readonly deliveries: SettlementDelivery[],
        readonly predictions: PredictionToSettle[]
    ) {}

    async findDeliveries(_matchId: string, _cycle: number, _innings: number, over?: number) {
        return this.deliveries.filter(ball => over === undefined || ball.over === over);
    }

    async findUnscoredPredictions(_matchId: string, _cycle: number, _innings: number, over?: number) {
        return this.predictions.filter(prediction =>
            !this.awards.has(prediction.id) && (over === undefined || prediction.over === over)
        );
    }

    async markScoredIfUnscored(predictionId: string, points: number) {
        if (this.awards.has(predictionId)) return false;
        this.awards.set(predictionId, points);
        return true;
    }
}

describe("prediction settlement", () => {
    it("scores exact, adjacent, and distant buckets consistently", () => {
        assert.equal(pointsForPrediction("0-5", 5), 10);
        assert.equal(pointsForPrediction("6-10", 6), 10);
        assert.equal(pointsForPrediction("11+", 11), 10);
        assert.equal(pointsForPrediction("0-5", 6), 3);
        assert.equal(pointsForPrediction("6-10", 5), 3);
        assert.equal(pointsForPrediction("6-10", 11), 3);
        assert.equal(pointsForPrediction("11+", 10), 3);
        assert.equal(pointsForPrediction("0-5", 11), 0);
        assert.equal(pointsForPrediction("11+", 5), 0);
    });

    it("settles a completed six-legal-ball over with exact, adjacent, and other scores", async () => {
        const store = new MemorySettlementStore(
            Array.from({ length: 6 }, (_, index) => ({ over: 0, totalRuns: index === 0 ? 4 : 0, legalDelivery: true })),
            [
                { id: "exact", over: 0, bucket: "0-5" },
                { id: "adjacent", over: 0, bucket: "6-10" },
                { id: "other", over: 0, bucket: "11+" }
            ]
        );

        assert.equal(await settleCompletedOver(store, "match", 1, 1, 0), true);
        assert.deepEqual(Object.fromEntries(store.awards), {
            exact: 10,
            adjacent: 3,
            other: 0
        });
    });

    it("settles a partial final over using actual runs and gives zero for an unplayed future over", async () => {
        const store = new MemorySettlementStore(
            [
                { over: 2, totalRuns: 3, legalDelivery: true },
                { over: 2, totalRuns: 4, legalDelivery: true },
                { over: 2, totalRuns: 0, legalDelivery: true }
            ],
            [
                { id: "partial", over: 2, bucket: "6-10" },
                { id: "never-played", over: 3, bucket: "0-5" }
            ]
        );

        await settleCompletedInnings(store, "match", 1, 1);
        assert.deepEqual(Object.fromEntries(store.awards), {
            partial: 10,
            "never-played": 0
        });
    });

    it("prevents duplicate point awards when settlement is retried", async () => {
        const store = new MemorySettlementStore(
            Array.from({ length: 6 }, () => ({ over: 1, totalRuns: 1, legalDelivery: true })),
            [{ id: "fan-prediction", over: 1, bucket: "6-10" }]
        );

        await settleCompletedOver(store, "match", 1, 1, 1);
        await settleCompletedOver(store, "match", 1, 1, 1);
        assert.equal(store.awards.get("fan-prediction"), 10);
        assert.equal(store.awards.size, 1);
    });
});
