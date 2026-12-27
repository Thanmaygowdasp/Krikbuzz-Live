type SimulatorState = {
    timer: ReturnType<typeof setInterval> | null;
    busy: boolean;
    stopped: boolean;
};

export const DEMO_MATCH_ID = "demo";

export type DemoCycleResetData = {
    status: "LIVE";
    currentInnings: 1;
    currentInningsCycle: { increment: 1 };
};

export async function restartCompletedDemoMatch(
    matchId: string,
    status: string,
    reset: (data: DemoCycleResetData) => Promise<boolean>
) {
    if (matchId !== DEMO_MATCH_ID || status !== "COMPLETED") return false;

    return reset({
        status: "LIVE",
        currentInnings: 1,
        currentInningsCycle: { increment: 1 }
    });
}

export class SimulatorRegistry {
    private readonly simulators = new Map<string, SimulatorState>();

    reserve(matchId: string) {
        if (this.simulators.has(matchId)) return false;
        this.simulators.set(matchId, { timer: null, busy: false, stopped: false });
        return true;
    }

    get(matchId: string) {
        return this.simulators.get(matchId);
    }

    attachTimer(matchId: string, timer: ReturnType<typeof setInterval>) {
        const state = this.simulators.get(matchId);
        if (!state || state.stopped) {
            clearInterval(timer);
            return false;
        }
        state.timer = timer;
        return true;
    }

    beginTick(matchId: string) {
        const state = this.simulators.get(matchId);
        if (!state || state.busy || state.stopped) return false;
        state.busy = true;
        return true;
    }

    finishTick(matchId: string) {
        const state = this.simulators.get(matchId);
        if (!state) return;
        state.busy = false;
        if (state.stopped) this.simulators.delete(matchId);
    }

    stop(matchId: string) {
        const state = this.simulators.get(matchId);
        if (!state) return;
        state.stopped = true;
        if (state.timer) clearInterval(state.timer);
        state.timer = null;
        if (!state.busy) this.simulators.delete(matchId);
    }

    remove(matchId: string) {
        this.simulators.delete(matchId);
    }

    stopAll() {
        for (const matchId of this.simulators.keys()) this.stop(matchId);
    }
}

export function shouldStartDemoSimulator(
    nodeEnv = process.env.NODE_ENV,
    configuredValue = process.env.ENABLE_DEMO_SIMULATOR
) {
    if (configuredValue !== undefined) return configuredValue.trim().toLowerCase() === "true";
    return nodeEnv !== "production";
}

export function shouldRecoverLiveMatches(
    nodeEnv = process.env.NODE_ENV,
    configuredValue = process.env.ENABLE_LIVE_MATCH_RECOVERY
) {
    if (configuredValue !== undefined) return configuredValue.trim().toLowerCase() === "true";
    return nodeEnv !== "production";
}

export async function resumeLiveSimulators(
    matches: Array<{ id: string; status: string }>,
    startSimulator: (matchId: string) => Promise<void>
) {
    for (const match of matches) {
        if (match.status === "LIVE") {
            await startSimulator(match.id);
        }
    }
}

export async function startDemoIfMissing(
    enabled: boolean,
    liveMatches: Array<{ id: string }>,
    startSimulator: (matchId: string) => Promise<void>
) {
    if (!enabled || liveMatches.some(match => match.id === DEMO_MATCH_ID)) return false;

    await startSimulator(DEMO_MATCH_ID);
    return true;
}

export function shouldStopCompletedSimulator(matchId: string) {
    return matchId !== DEMO_MATCH_ID;
}
