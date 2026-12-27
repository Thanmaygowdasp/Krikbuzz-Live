import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ChatRateLimiter, isMatchChatOpen } from "./chat-rate-limiter.js";

describe("chat policy and rate limiter", () => {
    it("rejects chat for completed matches while keeping live chat open", () => {
        assert.equal(isMatchChatOpen("COMPLETED"), false);
        assert.equal(isMatchChatOpen("LIVE"), true);
    });

    it("allows five messages and rejects the sixth inside ten seconds", () => {
        const limiter = new ChatRateLimiter();
        for (let index = 0; index < 5; index++) {
            assert.notEqual(limiter.reserve("fan-1", 1_000 + index), null);
        }
        assert.equal(limiter.reserve("fan-1", 1_005), null);
    });

    it("admits at most five simultaneous requests for one user", async () => {
        const limiter = new ChatRateLimiter();
        const results = await Promise.all(
            Array.from({ length: 20 }, () => Promise.resolve(limiter.reserve("fan-2", 2_000)))
        );
        assert.equal(results.filter(Boolean).length, 5);
    });

    it("cleans expired users and releases failed message reservations", () => {
        const limiter = new ChatRateLimiter(5, 10_000, 10, 1);
        const reservation = limiter.reserve("temporary", 1_000);
        assert.notEqual(reservation, null);
        assert.equal(limiter.size(), 1);

        limiter.release("temporary", reservation!);
        assert.equal(limiter.size(), 0);

        limiter.reserve("expired", 1_000);
        limiter.reserve("current", 12_000);
        assert.equal(limiter.size(), 1);
    });
});
