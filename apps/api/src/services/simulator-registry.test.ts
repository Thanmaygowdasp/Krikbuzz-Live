import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    resumeLiveSimulators,
    restartCompletedDemoMatch,
    SimulatorRegistry,
    shouldRecoverLiveMatches,
    shouldStartDemoSimulator,
    shouldStopCompletedSimulator,
    startDemoIfMissing
} from "./simulator-registry.js";

describe("simulator lifecycle registry", () => {
    it("allows only one active simulator reservation per match", () => {
        const registry = new SimulatorRegistry();
        assert.equal(registry.reserve("demo"), true);
        assert.equal(registry.reserve("demo"), false);
        assert.equal(registry.reserve("other"), true);
    });

    it("stops and removes a completed simulator and clears its interval", () => {
        const registry = new SimulatorRegistry();
        registry.reserve("demo");
        const timer = setInterval(() => undefined, 60_000);
        registry.attachTimer("demo", timer);

        registry.stop("demo");

        assert.equal(registry.get("demo"), undefined);
    });

    it("defers cleanup until an in-flight tick finishes", () => {
        const registry = new SimulatorRegistry();
        registry.reserve("demo");
        assert.equal(registry.beginTick("demo"), true);
        assert.equal(registry.beginTick("demo"), false);

        registry.stop("demo");
        assert.notEqual(registry.get("demo"), undefined);
        assert.equal(registry.beginTick("demo"), false);

        registry.finishTick("demo");
        assert.equal(registry.get("demo"), undefined);
    });

    it("preserves the local demo while defaulting it off in production", () => {
        assert.equal(shouldStartDemoSimulator("development", undefined), true);
        assert.equal(shouldStartDemoSimulator("production", undefined), false);
        assert.equal(shouldStartDemoSimulator("production", "true"), true);
        assert.equal(shouldStartDemoSimulator("development", "false"), false);
    });

    it("keeps demo and all-live recovery independently configurable in production", () => {
        assert.equal(shouldRecoverLiveMatches("development", undefined), true);
        assert.equal(shouldRecoverLiveMatches("production", undefined), false);
        assert.equal(shouldRecoverLiveMatches("production", "true"), true);
        assert.equal(shouldRecoverLiveMatches("production", "false"), false);
        assert.equal(shouldStartDemoSimulator("production", "true"), true);
    });

    it("resumes every live match and skips completed matches", async () => {
        const started: string[] = [];
        const matches = [
            { id: "match-one", status: "LIVE" },
            { id: "match-two", status: "LIVE" },
            { id: "match-done", status: "COMPLETED" }
        ];

        await resumeLiveSimulators(matches, async matchId => {
            started.push(matchId);
        });

        assert.deepEqual(started, ["match-one", "match-two"]);
    });

    it("starts a missing demo once, preserves a live demo, and respects opt-out", async () => {
        const started: string[] = [];
        const start = async (matchId: string) => { started.push(matchId); };

        assert.equal(await startDemoIfMissing(true, [], start), true);
        assert.deepEqual(started, ["demo"]);
        assert.equal(await startDemoIfMissing(true, [{ id: "demo" }], start), false);
        assert.equal(await startDemoIfMissing(false, [], start), false);
        assert.deepEqual(started, ["demo"]);
    });

    it("reinitializes only a completed demo into a new cycle without deleting history", async () => {
        const resetCalls: unknown[] = [];
        const reset = async (data: Parameters<Parameters<typeof restartCompletedDemoMatch>[2]>[0]) => {
            resetCalls.push(data);
            return true;
        };

        assert.equal(await restartCompletedDemoMatch("demo", "COMPLETED", reset), true);
        assert.deepEqual(resetCalls, [{
            status: "LIVE",
            currentInnings: 1,
            currentInningsCycle: { increment: 1 }
        }]);
        assert.equal(await restartCompletedDemoMatch("demo", "LIVE", reset), false);
        assert.equal(await restartCompletedDemoMatch("other-match", "COMPLETED", reset), false);
        assert.equal(resetCalls.length, 1);
    });

    it("keeps only the demo simulator running after match completion", () => {
        assert.equal(shouldStopCompletedSimulator("demo"), false);
        assert.equal(shouldStopCompletedSimulator("other-match"), true);
    });
});
