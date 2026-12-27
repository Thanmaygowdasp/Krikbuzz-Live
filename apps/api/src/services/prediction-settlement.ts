export type PredictionToSettle = {
    id: string;
    bucket: string;
    over: number;
};

export type SettlementDelivery = {
    over: number;
    totalRuns: number;
    legalDelivery: boolean;
};

export type PredictionSettlementStore = {
    findDeliveries(matchId: string, inningsCycle: number, innings: number, over?: number): Promise<SettlementDelivery[]>;
    findUnscoredPredictions(matchId: string, inningsCycle: number, innings: number, over?: number): Promise<PredictionToSettle[]>;
    markScoredIfUnscored(predictionId: string, points: number): Promise<boolean>;
};

const bucketIndex: Record<string, number> = {
    "0-5": 0,
    "6-10": 1,
    "11+": 2
};

export function pointsForPrediction(bucket: string, totalRuns: number) {
    const actualBucket = totalRuns <= 5 ? "0-5" : totalRuns <= 10 ? "6-10" : "11+";
    const predicted = bucketIndex[bucket];
    const actual = bucketIndex[actualBucket];
    if (predicted === undefined) return 0;

    const distance = Math.abs(predicted - actual);
    return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

async function settlePredictions(
    predictions: PredictionToSettle[],
    totalRuns: number,
    store: PredictionSettlementStore
) {
    for (const prediction of predictions) {
        const points = pointsForPrediction(prediction.bucket, totalRuns);
        // Compare-and-set makes a repeated or concurrent settlement a no-op.
        await store.markScoredIfUnscored(prediction.id, points);
    }
}

export async function settleCompletedOver(
    store: PredictionSettlementStore,
    matchId: string,
    inningsCycle: number,
    innings: number,
    over: number
) {
    const deliveries = await store.findDeliveries(matchId, inningsCycle, innings, over);
    if (deliveries.filter(ball => ball.legalDelivery).length !== 6) return false;

    const totalRuns = deliveries.reduce((sum, ball) => sum + ball.totalRuns, 0);
    const predictions = await store.findUnscoredPredictions(matchId, inningsCycle, innings, over);
    await settlePredictions(predictions, totalRuns, store);
    return true;
}

/** At innings end, score every played over; a partial final over uses actual runs. */
export async function settleCompletedInnings(
    store: PredictionSettlementStore,
    matchId: string,
    inningsCycle: number,
    innings: number
) {
    const deliveries = await store.findDeliveries(matchId, inningsCycle, innings);
    const predictions = await store.findUnscoredPredictions(matchId, inningsCycle, innings);
    const runsByOver = new Map<number, number>();
    for (const ball of deliveries) {
        runsByOver.set(ball.over, (runsByOver.get(ball.over) ?? 0) + ball.totalRuns);
    }

    for (const prediction of predictions) {
        const overRuns = runsByOver.get(prediction.over);
        const points = overRuns === undefined ? 0 : pointsForPrediction(prediction.bucket, overRuns);
        await store.markScoredIfUnscored(prediction.id, points);
    }
}
