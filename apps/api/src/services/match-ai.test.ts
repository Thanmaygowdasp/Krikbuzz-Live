import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createServer } from "node:http";
import {
    answerMatchQuestion,
    answerMatchQuestionWithAI,
    ChatModerationUnavailableError,
    moderateChatLocally,
    moderateChatWithAI,
    generateBallCommentary,
    fallbackBallCommentary,
    enrichBallCommentaryOnce,
    type VerifiedCommentaryInput
} from "./match-ai.js";

const context = {
    teamA: "India",
    teamB: "Australia",
    innings: 1,
    runs: 87,
    wickets: 3,
    overs: "12.4",
    runRate: 6.87,
    latestBall: {
        batter: "Demo Batter",
        bowler: "Demo Bowler",
        totalRuns: 4,
        wickets: 0
    }
};

describe("Ask the Match local factual answers", () => {
    it("answers run-rate questions with the stored calculated rate", () => {
        assert.equal(answerMatchQuestion("What is the run rate?", context), "The current run rate is 6.87.");
    });

    it("answers how-many-runs questions with total runs", () => {
        assert.equal(answerMatchQuestion("How many runs have been scored?", context), "A total of 87 runs have been scored.");
    });

    it("answers current-score questions with wickets and overs", () => {
        assert.equal(answerMatchQuestion("What is the current score and overs?", context), "The current score is 87/3 after 12.4 overs.");
    });

    it("does not invent top-scorer statistics", () => {
        assert.match(answerMatchQuestion("Who is the top scorer?", context), /unavailable/i);
    });

    it("refuses player-ranking questions even when an AI intent classifier is available", async () => {
        let called = false;
        const answer = await answerMatchQuestionWithAI("Who is the top scorer?", context, async () => {
            called = true;
            return "runs";
        });
        assert.equal(called, false);
        assert.equal(answer, answerMatchQuestion("Who is the top scorer?", context));
    });

    it("falls back to local classification when the provider classifier throws", async () => {
        const answer = await answerMatchQuestionWithAI("What is the run rate?", context, async () => {
            throw new Error("provider unavailable");
        });
        assert.equal(answer, "The current run rate is 6.87.");
    });

    it("answers wicket questions with the stored count", () => {
        assert.equal(answerMatchQuestion("How many wickets have fallen?", context), "The batting team has lost 3 wickets.");
    });

    it("clearly refuses unsupported questions", () => {
        assert.match(answerMatchQuestion("Who will win this match?", context), /can’t answer that/i);
    });

    it("answers top-scorer questions from stored batter totals", () => {
        assert.equal(answerMatchQuestion("Who is the top scorer?", {
            ...context,
            topScorers: [{ batter: "A Batter", runs: 42 }, { batter: "B Batter", runs: 19 }]
        }), "A Batter is the top scorer with 42 runs.");
    });

    it("reports top scorer data as unavailable when there are no stored batter totals", () => {
        assert.match(answerMatchQuestion("Who is the top scorer?", context), /unavailable/i);
    });
});

describe("AI ball commentary", () => {
    const ball: VerifiedCommentaryInput = {
        matchId: "commentary-test",
        innings: 1,
        inningsCycle: 1,
        over: 0,
        ballInOver: 2,
        legalDelivery: true,
        batter: "Verified Batter",
        bowler: "Verified Bowler",
        runs: 4,
        extras: 0,
        extraType: null,
        wickets: 0,
        totalRuns: 4
    };

    it("returns a complete provider-selected sentence from verified delivery facts", async () => {
        let providerLine = "";
        const line = await generateBallCommentary(ball, async (_input, choices) => {
            providerLine = choices[1]!;
            return providerLine;
        });
        assert.equal(line, providerLine);
        assert.match(line, /4 batter run\(s\)/);
        assert.match(line, /4 total/);
        assert.doesNotMatch(line, /six|wicket|6 runs/i);
    });

    it("calls the configured Responses API and accepts its validated complete sentence", async () => {
        const selected = "The batter scores 4 run(s), adding 4 to the total.";
        let receivedBody = "";
        const mockServer = createServer(async (request, response) => {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            receivedBody = Buffer.concat(chunks).toString("utf8");
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({
                id: "resp-commentary-test",
                object: "response",
                created_at: 1,
                status: "completed",
                output: [{
                    id: "msg-commentary-test",
                    type: "message",
                    role: "assistant",
                    status: "completed",
                    content: [{
                        type: "output_text",
                        text: JSON.stringify({ commentary: selected }),
                        annotations: []
                    }]
                }]
            }));
        });
        await new Promise<void>(resolve => mockServer.listen(0, "127.0.0.1", resolve));
        const address = mockServer.address();
        assert.ok(address && typeof address !== "string");
        const oldKey = process.env.OPENAI_API_KEY;
        const oldModel = process.env.OPENAI_MODEL;
        const oldBaseUrl = process.env.OPENAI_BASE_URL;
        process.env.OPENAI_API_KEY = "local-mock-key";
        process.env.OPENAI_MODEL = "mock-commentary-model";
        process.env.OPENAI_BASE_URL = `http://127.0.0.1:${address.port}/v1`;
        try {
            assert.equal(await generateBallCommentary(ball), selected);
            assert.match(receivedBody, /verifiedCommentaryChoices/);
            assert.match(receivedBody, /4 batter run/);
        } finally {
            if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
            else process.env.OPENAI_API_KEY = oldKey;
            if (oldModel === undefined) delete process.env.OPENAI_MODEL;
            else process.env.OPENAI_MODEL = oldModel;
            if (oldBaseUrl === undefined) delete process.env.OPENAI_BASE_URL;
            else process.env.OPENAI_BASE_URL = oldBaseUrl;
            mockServer.closeAllConnections();
            await new Promise<void>(resolve => mockServer.close(() => resolve()));
        }
    });

    it("uses a clearly identified factual fallback when the provider fails", async () => {
        const line = await generateBallCommentary(ball, async () => { throw new Error("timeout"); });
        assert.match(line, /^\[Fallback commentary\]/);
        assert.match(line, /4 total run\(s\)/);
    });

    it("rejects provider commentary outside the verified candidate list", async () => {
        const line = await generateBallCommentary(ball, async () => "A six was hit by an invented player.");
        assert.match(line, /^\[Fallback commentary\]/);
        assert.doesNotMatch(line, /six|invented player/i);
    });

    it("persists and publishes one asynchronous enrichment for a delivery", async () => {
        const fallback = fallbackBallCommentary(ball);
        let release!: () => void;
        let providerCalls = 0;
        let updates = 0;
        let fallbackStillStored = true;
        const provider = (_input: typeof ball, choices: string[]) => {
            providerCalls++;
            return new Promise<string>(resolve => { release = () => resolve(choices[0]!); });
        };
        const published: unknown[] = [];
        const store = {
            hasFallback: async () => fallbackStillStored,
            replaceFallback: async () => { updates++; fallbackStillStored = false; return true; }
        };
        const first = enrichBallCommentaryOnce({ ...ball, seq: 1 }, fallback, store, (_id, event) => published.push(event), provider);
        await Promise.resolve();
        const duplicate = enrichBallCommentaryOnce({ ...ball, seq: 1 }, fallback, store, (_id, event) => published.push(event), provider);
        assert.equal(providerCalls, 1);
        release();
        await Promise.all([first, duplicate]);
        assert.equal(updates, 1);
        assert.equal(published.length, 1);
        await enrichBallCommentaryOnce({ ...ball, seq: 1 }, fallback, store, (_id, event) => published.push(event), provider);
        assert.equal(providerCalls, 1);
    });

    it("keeps delayed commentary attached to its own sequence when later balls finish first", async () => {
        const pending = new Map<number, (line: string) => void>();
        const updates: Array<{ seq: number; commentary: string }> = [];
        const broadcasts: Array<{ seq: number; commentary: string }> = [];
        const store = {
            hasFallback: async () => true,
            replaceFallback: async (_matchId: string, seq: number, _fallback: string, commentary: string) => {
                updates.push({ seq, commentary });
                return true;
            }
        };
        const provider = (delivery: typeof ball, choices: string[]) =>
            new Promise<string>(resolve => pending.set(delivery.ballInOver + delivery.over * 6 + 1, () => resolve(choices[0]!)));
        const earlier = { ...ball, seq: 31, over: 5, ballInOver: 0, runs: 1, totalRuns: 1 };
        const later = { ...ball, seq: 32, over: 5, ballInOver: 1, runs: 4, totalRuns: 4 };
        const first = enrichBallCommentaryOnce(earlier, fallbackBallCommentary(earlier), store, (_id, event) => broadcasts.push(event), provider);
        const second = enrichBallCommentaryOnce(later, fallbackBallCommentary(later), store, (_id, event) => broadcasts.push(event), provider);
        await new Promise(resolve => setImmediate(resolve));
        pending.get(32)?.("");
        pending.get(31)?.("");
        await Promise.all([first, second]);
        assert.deepEqual(broadcasts.map(event => event.seq), [32, 31]);
        assert.equal(updates.find(event => event.seq === 31)?.commentary.includes("1 run(s)"), true);
        assert.equal(updates.find(event => event.seq === 32)?.commentary.includes("4 run(s)"), true);
    });
});

describe("local chat moderation", () => {
    it("allows ordinary text and rejects links and configured blocked terms", () => {
        assert.equal(moderateChatLocally("Nice shot!").allowed, true);
        assert.equal(moderateChatLocally("visit https://example.test").allowed, false);
        assert.equal(moderateChatLocally("that was stupid").allowed, false);
    });

    it("uses provider moderation without blocking normal cricket discussion", async () => {
        const result = await moderateChatWithAI("That was a great yorker!", async () => false);
        assert.deepEqual(result, { allowed: true });
    });

    it("rejects content flagged by the AI provider", async () => {
        const result = await moderateChatWithAI("abusive content", async () => true);
        assert.equal(result.allowed, false);
    });

    it("fails closed when a configured moderation provider fails", async () => {
        await assert.rejects(
            moderateChatWithAI("unclassified message", async () => {
                throw new Error("provider timeout");
            }),
            ChatModerationUnavailableError
        );
    });

    it("uses local moderation when no AI provider is configured", async () => {
        assert.deepEqual(await moderateChatWithAI("What a boundary!", async () => null), { allowed: true });
        assert.equal((await moderateChatWithAI("that was stupid", async () => null)).allowed, false);
    });

    it("fails closed in production when the AI provider is unavailable", async () => {
        const oldNodeEnv = process.env.NODE_ENV;
        const oldFallback = process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK;
        process.env.NODE_ENV = "production";
        process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK = "true";
        try {
            await assert.rejects(
                moderateChatWithAI("unclassified abusive text", async () => null),
                ChatModerationUnavailableError
            );
        } finally {
            if (oldNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = oldNodeEnv;
            if (oldFallback === undefined) delete process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK;
            else process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK = oldFallback;
        }
    });

    it("allows development to opt out of local moderation fallback", async () => {
        const oldNodeEnv = process.env.NODE_ENV;
        const oldFallback = process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK;
        process.env.NODE_ENV = "development";
        process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK = "false";
        try {
            await assert.rejects(
                moderateChatWithAI("ordinary cricket chat", async () => null),
                ChatModerationUnavailableError
            );
        } finally {
            if (oldNodeEnv === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = oldNodeEnv;
            if (oldFallback === undefined) delete process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK;
            else process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK = oldFallback;
        }
    });
});
