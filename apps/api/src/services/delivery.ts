export type DeliveryOutcome = {
    legalDelivery: boolean;
    runs: number;
    extras: number;
    extraType: "wide" | "no-ball" | "bye" | "leg-bye" | null;
    wickets: number;
    totalRuns: number;
};

export function canGenerateWicket(currentWickets: number) {
    return currentWickets < 10;
}

/** Convert a legal-delivery count to cricket overs notation (for example, 7 -> 1.1). */
export function formatOversFromLegalBalls(legalBalls: number) {
    if (!Number.isSafeInteger(legalBalls) || legalBalls < 0) {
        throw new RangeError("Legal-ball count must be a non-negative safe integer");
    }
    return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

/** Build a simulator delivery using the scoring rules represented by Ball. */
export function createDeliveryOutcome(input: {
    isWide: boolean;
    isNoBall: boolean;
    batterRuns: number;
    wicketCandidate: boolean;
    currentWickets?: number;
    isBye?: boolean;
    isLegBye?: boolean;
    extraRuns?: number;
}): DeliveryOutcome {
    if (input.isBye && input.isLegBye) {
        throw new Error("A delivery cannot be both a bye and a leg-bye");
    }
    if ((input.isWide || input.isNoBall) && (input.isBye || input.isLegBye)) {
        throw new Error("Wide/no-ball and bye extras cannot be combined by this simulator");
    }
    const isWide = input.isWide;
    const isNoBall = !isWide && input.isNoBall;
    const isBye = !isWide && !isNoBall && input.isBye === true;
    const isLegBye = !isWide && !isNoBall && input.isLegBye === true;
    const additionalRuns = input.extraRuns ?? 1;
    if ((isWide || isBye || isLegBye) && (!Number.isInteger(additionalRuns) || additionalRuns < 1)) {
        throw new RangeError("Wide, bye and leg-bye extras must be a positive integer");
    }
    const legalDelivery = !isWide && !isNoBall;
    const runs = isWide || isBye || isLegBye ? 0 : input.batterRuns;
    const extras = isWide ? additionalRuns : isNoBall ? 1 : isBye || isLegBye ? additionalRuns : 0;
    const wickets = legalDelivery && canGenerateWicket(input.currentWickets ?? 0) && input.wicketCandidate ? 1 : 0;
    const extraType = isWide ? "wide" : isNoBall ? "no-ball" : isBye ? "bye" : isLegBye ? "leg-bye" : null;

    return {
        legalDelivery,
        runs,
        extras,
        extraType,
        wickets,
        totalRuns: runs + extras
    };
}
