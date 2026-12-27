
import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, describe, it } from "node:test";
import { createServer, type Server } from "node:http";
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import WebSocket from "ws";
import { Prisma } from "@prisma/client";
import authRoutes from "./auth.js";
import matchRoutes from "./matches.js";
import { broadcastCommentary, setupLive } from "../live.js";
import { prisma } from "../prisma.js";

const secret = "isolated-api-test-secret";

process.env.JWT_SECRET = secret;
delete process.env.GEMINI_API_KEY;
delete process.env.GEMINI_MODEL;

const app = express();

app.use(express.json());
app.use("/api/auth", authRoutes);
app.use("/api/matches", matchRoutes);

let server: Server;
let baseUrl = "";
let broadcastBall: ReturnType<typeof setupLive>;

function replaceMethod(target: object, key: string, value: unknown) {
    const record = target as Record<string, unknown>;
    const original = record[key];

    record[key] = value;

    return () => {
        record[key] = original;
    };
}

function mockReadOnlyTransaction() {
    return replaceMethod(
        prisma,
        "$transaction",
        async (callback: unknown) =>
            (callback as (tx: typeof prisma) => Promise<unknown>)(prisma)
    );
}

function token(id: string, role: "FAN" | "ADMIN" = "FAN") {
    return jwt.sign(
        { role },
        secret,
        {
            subject: id,
            expiresIn: "5m"
        }
    );
}

async function request(path: string, init?: RequestInit) {
    return fetch(`${baseUrl}${path}`, init);
}

function post(path: string, body: unknown, authToken?: string) {
    return request(path, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(authToken
                ? { Authorization: `Bearer ${authToken}` }
                : {})
        },
        body: JSON.stringify(body)
    });
}

async function openSocket(matchId: string, since = 0) {
    const socket = new WebSocket(
        `${baseUrl.replace("http", "ws")}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`
    );

    await once(socket, "open");

    return socket;
}

function collectSocketMessages(
    socket: WebSocket,
    count: number
) {
    return new Promise<Array<Record<string, unknown>>>(resolve => {
        const messages: Array<Record<string, unknown>> = [];

        const listener = (data: WebSocket.RawData) => {
            messages.push(
                JSON.parse(data.toString()) as Record<string, unknown>
            );

            if (messages.length >= count) {
                socket.off("message", listener);
                resolve(messages);
            }
        };

        socket.on("message", listener);
    });
}

async function closeSocket(socket: WebSocket) {
    if (socket.readyState === WebSocket.CLOSED) {
        return;
    }

    const closed = once(socket, "close");

    socket.close();

    await closed;
}

describe("HTTP and WebSocket integration with mocked persistence", () => {
    before(async () => {
        server = createServer(app);

        broadcastBall = setupLive(server);

        await new Promise<void>(resolve => {
            server.listen(0, "127.0.0.1", resolve);
        });

        const address = server.address();

        assert.ok(address && typeof address !== "string");

        baseUrl = `http://127.0.0.1:${address.port}`;
    });

    after(async () => {
        server.closeAllConnections();

        await new Promise<void>(resolve => {
            server.close(() => resolve());
        });
    });

    it("signs up and logs in through the auth routes", async () => {
        let storedUser: Record<string, unknown> | null = null;

        const undoFind = replaceMethod(
            prisma.user,
            "findUnique",
            async () => storedUser
        );

        const undoCreate = replaceMethod(
            prisma.user,
            "create",
            async ({ data }: { data: Record<string, unknown> }) => {
                storedUser = {
                    id: "signup-user",
                    ...data
                };

                return storedUser;
            }
        );

        try {
            const signup = await post("/api/auth/signup", {
                name: "Test Fan",
                email: "Fan@Example.com",
                password: "password123"
            });

            assert.equal(signup.status, 201);

            const signupBody = await signup.json() as {
                user: { role: string };
                token: string;
            };

            assert.equal(signupBody.user.role, "FAN");
            assert.ok(signupBody.token);

            const login = await post("/api/auth/login", {
                email: "fan@example.com",
                password: "password123"
            });

            assert.equal(login.status, 200);

            assert.ok(
                (await login.json() as { token: string }).token
            );
        } finally {
            undoCreate();
            undoFind();
        }
    });

    it("throttles repeated signup/login attempts per client", async () => {
        const undoFind = replaceMethod(
            prisma.user,
            "findUnique",
            async () => null
        );

        try {
            const responses = [];

            for (let index = 0; index < 9; index++) {
                responses.push(
                    await post("/api/auth/login", {
                        email: `unknown-${index}@example.test`,
                        password: "not-a-password"
                    })
                );
            }

            assert.equal(responses.at(-1)?.status, 429);

            assert.ok(
                responses.slice(0, -1).every(
                    response => response.status === 401
                )
            );
        } finally {
            undoFind();
        }
    });

    it("rejects missing, malformed, and expired/invalid authentication", async () => {
        const noToken = await post(
            "/api/matches/demo/chat",
            { text: "hello" }
        );

        const badToken = await post(
            "/api/matches/demo/chat",
            { text: "hello" },
            "not-a-jwt"
        );

        assert.equal(noToken.status, 401);
        assert.equal(badToken.status, 401);
    });

    it("lists matches through the HTTP route", async () => {
        const undo = replaceMethod(
            prisma.match,
            "findMany",
            async () => [
                { id: "match-a", status: "LIVE" }
            ]
        );

        try {
            const response = await request("/api/matches");

            assert.equal(response.status, 200);

            assert.equal(
                (await response.json() as Array<{ id: string }>)[0].id,
                "match-a"
            );
        } finally {
            undo();
        }
    });

    it("returns ball history in ascending sequence order", async () => {
        const undo = replaceMethod(
            prisma.ball,
            "findMany",
            async () => [
                { seq: 3 },
                { seq: 1 },
                { seq: 2 }
            ].sort((a, b) => a.seq - b.seq)
        );

        try {
            const response = await request(
                "/api/matches/demo/balls?since=0"
            );

            const body = await response.json() as {
                balls: Array<{ seq: number }>;
            };

            assert.deepEqual(
                body.balls.map(ball => ball.seq),
                [1, 2, 3]
            );
        } finally {
            undo();
        }
    });

    it("calculates scoreboard totals and legal overs from persisted deliveries", async () => {
        const undoTransaction = mockReadOnlyTransaction();

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({
                id: "demo",
                currentInnings: 1,
                currentInningsCycle: 1,
                status: "LIVE",
                teamA: "India",
                teamB: "Australia"
            })
        );

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => [
                {
                    totalRuns: 1,
                    wickets: 0,
                    legalDelivery: false,
                    extraType: "wide"
                },
                {
                    totalRuns: 4,
                    wickets: 0,
                    legalDelivery: false,
                    extraType: "no-ball"
                },
                {
                    totalRuns: 3,
                    wickets: 0,
                    legalDelivery: true,
                    extraType: "bye"
                },
                {
                    totalRuns: 2,
                    wickets: 0,
                    legalDelivery: true,
                    extraType: "leg-bye"
                },
                ...Array.from(
                    { length: 6 },
                    () => ({
                        totalRuns: 1,
                        wickets: 0,
                        legalDelivery: true,
                        extraType: null
                    })
                )
            ]
        );

        const undoAggregate = replaceMethod(
            prisma.ball,
            "aggregate",
            async () => ({
                _sum: { totalRuns: 0 },
                _max: { seq: 12 }
            })
        );

        try {
            const response = await request(
                "/api/matches/demo/scoreboard?innings=1"
            );

            const score = await response.json() as {
                runs: number;
                legalBalls: number;
                overs: string;
                runRate: number;
                lastSeq: number;
            };

            assert.equal(score.runs, 16);
            assert.equal(score.legalBalls, 8);
            assert.equal(score.overs, "1.2");
            assert.equal(score.runRate, 12);
            assert.equal(score.lastSeq, 12);
        } finally {
            undoAggregate();
            undoBalls();
            undoMatch();
            undoTransaction();
        }
    });

    it("enforces fan/admin prediction authorization and rejects duplicate submission", async () => {
        let created = false;

        const calls: string[] = [];

        let transactionIsolation: string | undefined;

        const tx = {
            $executeRaw: async () => {
                calls.push("lock");
                return 1;
            },

            match: {
                findUnique: async () => {
                    calls.push("match");

                    return {
                        status: "LIVE",
                        currentInnings: 1,
                        currentInningsCycle: 1
                    };
                }
            },

            ball: {
                count: async () => 0,
                findFirst: async () => null
            },

            prediction: {
                create: async () => {
                    if (created) {
                        throw new Prisma.PrismaClientKnownRequestError(
                            "duplicate",
                            {
                                code: "P2002",
                                clientVersion: "test"
                            }
                        );
                    }

                    created = true;

                    return { id: "prediction-1" };
                }
            }
        };

        const undo = replaceMethod(
            prisma,
            "$transaction",
            async (
                callback: unknown,
                options?: { isolationLevel?: string }
            ) => {
                transactionIsolation = options?.isolationLevel;

                return (
                    callback as (
                        transaction: typeof tx
                    ) => unknown
                )(tx);
            }
        );

        try {
            const admin = await post(
                "/api/matches/demo/predictions",
                {
                    innings: 1,
                    over: 0,
                    bucket: "0-5"
                },
                token("admin", "ADMIN")
            );

            assert.equal(admin.status, 403);

            const fan = await post(
                "/api/matches/demo/predictions",
                {
                    innings: 1,
                    over: 0,
                    bucket: "0-5"
                },
                token("fan-submit")
            );

            const duplicate = await post(
                "/api/matches/demo/predictions",
                {
                    innings: 1,
                    over: 0,
                    bucket: "0-5"
                },
                token("fan-submit")
            );

            assert.equal(fan.status, 201);
            assert.equal(duplicate.status, 409);

            assert.deepEqual(
                calls.slice(0, 2),
                ["lock", "match"]
            );

            assert.equal(
                transactionIsolation,
                Prisma.TransactionIsolationLevel.ReadCommitted
            );
        } finally {
            undo();
        }
    });

    it("locks predictions to the next unstarted over and validates buckets", async () => {
        const createdOvers: number[] = [];

        let started = true;
        let legalBalls = 2;

        const tx = {
            $executeRaw: async () => 1,

            match: {
                findUnique: async () => ({
                    status: "LIVE",
                    currentInnings: 1,
                    currentInningsCycle: 1
                })
            },

            ball: {
                count: async () => legalBalls,
                findFirst: async () =>
                    started ? { id: "first-ball-of-over" } : null
            },

            prediction: {
                create: async ({
                    data
                }: {
                    data: {
                        over: number;
                        bucket: string;
                    };
                }) => {
                    createdOvers.push(data.over);

                    return {
                        id: `prediction-${createdOvers.length}`,
                        ...data
                    };
                }
            }
        };

        const undo = replaceMethod(
            prisma,
            "$transaction",
            async (callback: unknown) =>
                (
                    callback as (
                        transaction: typeof tx
                    ) => unknown
                )(tx)
        );

        try {
            const locked = await post(
                "/api/matches/demo/predictions",
                {
                    innings: 1,
                    over: 0,
                    bucket: "0-5"
                },
                token("fan-over-lock")
            );

            assert.equal(locked.status, 409);

            const nextOver = await post(
                "/api/matches/demo/predictions",
                {
                    innings: 1,
                    over: 1,
                    bucket: "11+"
                },
                token("fan-over-lock")
            );

            assert.equal(nextOver.status, 201);
            assert.deepEqual(createdOvers, [1]);

            const invalidBucket = await post(
                "/api/matches/demo/predictions",
                {
                    innings: 1,
                    over: 1,
                    bucket: "wide"
                },
                token("fan-invalid-bucket")
            );

            assert.equal(invalidBucket.status, 400);
            assert.equal(createdOvers.length, 1);

            started = false;
            legalBalls = 0;

            const preStart = await post(
                "/api/matches/demo/predictions",
                {
                    innings: 1,
                    over: 0,
                    bucket: "6-10"
                },
                token("fan-prestart")
            );

            assert.equal(preStart.status, 201);
        } finally {
            undo();
        }
    });

    it("aggregates prediction leaderboard scores", async () => {
        const undo = replaceMethod(
            prisma.prediction,
            "findMany",
            async () => [
                {
                    userId: "fan",
                    points: 10,
                    user: { id: "fan", name: "Fan" }
                },
                {
                    userId: "fan",
                    points: 3,
                    user: { id: "fan", name: "Fan" }
                }
            ]
        );

        try {
            const response = await request(
                "/api/matches/demo/leaderboard"
            );

            const body = await response.json() as {
                leaderboard: Array<{ points: number }>;
            };

            assert.equal(body.leaderboard[0].points, 13);
        } finally {
            undo();
        }
    });

    it("rejects completed-match chat before storage", async () => {
        let createCalled = false;

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({ status: "COMPLETED" })
        );

        const undoChat = replaceMethod(
            prisma.chatMessage,
            "create",
            async () => {
                createCalled = true;
                return {};
            }
        );

        try {
            const response = await post(
                "/api/matches/demo/chat",
                { text: "hello" },
                token("completed-chat")
            );

            assert.equal(response.status, 409);
            assert.equal(createCalled, false);
        } finally {
            undoChat();
            undoMatch();
        }
    });

    it("returns 503 and does not store chat if production moderation is unconfigured", async () => {
        const oldNodeEnv = process.env.NODE_ENV;
        const oldKey = process.env.GEMINI_API_KEY;
        const oldFallback = process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK;

        process.env.NODE_ENV = "production";

        delete process.env.GEMINI_API_KEY;

        process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK = "true";

        let stored = 0;

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({ status: "LIVE" })
        );

        const undoCreate = replaceMethod(
            prisma.chatMessage,
            "create",
            async () => {
                stored++;
                return {};
            }
        );

        try {
            const response = await post(
                "/api/matches/demo/chat",
                { text: "ordinary cricket chat" },
                token("unconfigured-moderation-fan")
            );

            assert.equal(response.status, 503);
            assert.equal(stored, 0);
        } finally {
            undoCreate();
            undoMatch();

            if (oldNodeEnv === undefined) {
                delete process.env.NODE_ENV;
            } else {
                process.env.NODE_ENV = oldNodeEnv;
            }

            if (oldKey === undefined) {
                delete process.env.GEMINI_API_KEY;
            } else {
                process.env.GEMINI_API_KEY = oldKey;
            }

            if (oldFallback === undefined) {
                delete process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK;
            } else {
                process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK = oldFallback;
            }
        }
    });

    it("keeps completed-match chat history readable", async () => {
        const undo = replaceMethod(
            prisma.chatMessage,
            "findMany",
            async () => [
                {
                    id: "old-message",
                    text: "Great match",
                    user: {
                        id: "fan",
                        name: "Fan"
                    }
                }
            ]
        );

        try {
            const response = await request(
                "/api/matches/demo/chat"
            );

            assert.equal(response.status, 200);

            assert.equal(
                (await response.json() as {
                    messages: Array<{ id: string }>;
                }).messages[0].id,
                "old-message"
            );
        } finally {
            undo();
        }
    });

    it("does not store or broadcast locally rejected chat", async () => {
        let createCalled = false;

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({ status: "LIVE" })
        );

        const undoCreate = replaceMethod(
            prisma.chatMessage,
            "create",
            async () => {
                createCalled = true;
                return {};
            }
        );

        const undoBallFind = replaceMethod(
            prisma.ball,
            "findMany",
            async () => []
        );

        const socket = await openSocket("demo");

        let broadcastCount = 0;

        socket.on("message", () => {
            broadcastCount++;
        });

        try {
            const response = await post(
                "/api/matches/demo/chat",
                { text: "that was stupid" },
                token("moderated-fan")
            );

            await new Promise(resolve => setTimeout(resolve, 20));

            assert.equal(response.status, 422);
            assert.equal(createCalled, false);
            assert.equal(broadcastCount, 0);

            const acceptedEvent = collectSocketMessages(socket, 1);

            const accepted = await post(
                "/api/matches/demo/chat",
                { text: "Nice cover drive" },
                token("moderated-fan")
            );

            assert.equal(accepted.status, 201);

            assert.equal(
                (await acceptedEvent)[0]?.type,
                "chat"
            );

            assert.equal(createCalled, true);
        } finally {
            await closeSocket(socket);

            undoBallFind();
            undoCreate();
            undoMatch();
        }
    });

    it("rate-limits chat after five stored messages", async () => {
        let created = 0;

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({ status: "LIVE" })
        );

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => []
        );

        const undoChat = replaceMethod(
            prisma.chatMessage,
            "create",
            async ({ data }: { data: { text: string } }) => {
                created++;

                return {
                    id: String(created),
                    ...data,
                    user: { name: "Fan" }
                };
            }
        );

        const socket = await openSocket("demo");

        try {
            const received = collectSocketMessages(socket, 5);

            const auth = token("rate-limit-fan");

            const responses = [];

            for (let i = 0; i < 6; i++) {
                responses.push(
                    await post(
                        "/api/matches/demo/chat",
                        { text: `hello ${i}` },
                        auth
                    )
                );
            }

            assert.deepEqual(
                responses.map(response => response.status),
                [201, 201, 201, 201, 201, 429]
            );

            assert.equal(created, 5);
            assert.equal((await received).length, 5);
        } finally {
            await closeSocket(socket);

            undoChat();
            undoBalls();
            undoMatch();
        }
    });

    it("releases a rate-limit reservation after a database write fails", async () => {
        let attempts = 0;

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({ status: "LIVE" })
        );

        const undoChat = replaceMethod(
            prisma.chatMessage,
            "create",
            async ({ data }: { data: { text: string } }) => {
                attempts++;

                if (attempts === 1) {
                    throw new Error("mock database failure");
                }

                return {
                    id: "stored-after-retry",
                    ...data,
                    user: { name: "Fan" }
                };
            }
        );

        try {
            const auth = token("chat-write-retry");

            const failed = await post(
                "/api/matches/demo/chat",
                { text: "first attempt" },
                auth
            );

            const retried = await post(
                "/api/matches/demo/chat",
                { text: "retry" },
                auth
            );

            assert.equal(failed.status, 500);
            assert.equal(retried.status, 201);
            assert.equal(attempts, 2);
        } finally {
            undoChat();
            undoMatch();
        }
    });

    it("stores and broadcasts chat only to clients subscribed to that match", async () => {
        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async ({ where }: { where: { id: string } }) => ({
                id: where.id,
                status: "LIVE"
            })
        );

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => []
        );

        const stored: Record<string, unknown>[] = [];

        const undoCreate = replaceMethod(
            prisma.chatMessage,
            "create",
            async ({ data }: { data: Record<string, unknown> }) => {
                const message = {
                    id: "chat-1",
                    ...data,
                    createdAt: new Date(),
                    user: {
                        id: "chat-fan",
                        name: "Fan"
                    }
                };

                stored.push(message);

                return message;
            }
        );

        const demoClientA = await openSocket("demo");
        const demoClientB = await openSocket("demo");
        const otherClient = await openSocket("other-match");

        let otherCount = 0;

        otherClient.on("message", () => {
            otherCount++;
        });

        try {
            const eventA = collectSocketMessages(demoClientA, 1);
            const eventB = collectSocketMessages(demoClientB, 1);

            const response = await post(
                "/api/matches/demo/chat",
                { text: "What a yorker!" },
                token("chat-broadcast-fan")
            );

            assert.equal(response.status, 201);

            const [[messageA], [messageB]] = await Promise.all([
                eventA,
                eventB
            ]);

            assert.equal(stored[0]?.matchId, "demo");
            assert.equal(messageA.type, "chat");
            assert.equal(messageB.type, "chat");

            assert.deepEqual(
                messageA.message,
                messageB.message
            );

            await new Promise(resolve => setTimeout(resolve, 20));

            assert.equal(otherCount, 0);
        } finally {
            await Promise.all([
                closeSocket(demoClientA),
                closeSocket(demoClientB),
                closeSocket(otherClient)
            ]);

            undoCreate();
            undoBalls();
            undoMatch();
        }
    });

    it("answers Ask the Match from stored match and ball facts", async () => {
        const undoTransaction = mockReadOnlyTransaction();

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({
                id: "demo",
                teamA: "India",
                teamB: "Australia",
                currentInnings: 1,
                currentInningsCycle: 1
            })
        );

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => [
                {
                    seq: 1,
                    legalDelivery: true,
                    totalRuns: 4,
                    wickets: 0,
                    batter: "A",
                    bowler: "B"
                },
                {
                    seq: 2,
                    legalDelivery: true,
                    totalRuns: 2,
                    wickets: 1,
                    batter: "A",
                    bowler: "B"
                }
            ]
        );

        const undoAggregate = replaceMethod(
            prisma.ball,
            "aggregate",
            async () => ({
                _max: { seq: 2 }
            })
        );

        try {
            const response = await post(
                "/api/matches/demo/ask",
                { question: "How many wickets have fallen?" }
            );

            assert.equal(response.status, 200);

            const body = await response.json() as {
                answer: string;
                snapshotSeq: number;
                innings: number;
            };

            assert.equal(
                body.answer,
                "The batting team has lost 1 wickets."
            );

            assert.equal(body.snapshotSeq, 2);
            assert.equal(body.innings, 1);
        } finally {
            undoAggregate();
            undoBalls();
            undoMatch();
            undoTransaction();
        }
    });

    it("derives top scorer from batter runs in the stored current innings", async () => {
        const undoTransaction = mockReadOnlyTransaction();

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({
                id: "demo",
                teamA: "India",
                teamB: "Australia",
                currentInnings: 1,
                currentInningsCycle: 1
            })
        );

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => [
                {
                    seq: 1,
                    legalDelivery: true,
                    totalRuns: 4,
                    runs: 4,
                    wickets: 0,
                    batter: "Asha",
                    bowler: "B"
                },
                {
                    seq: 2,
                    legalDelivery: true,
                    totalRuns: 3,
                    runs: 1,
                    wickets: 0,
                    batter: "Asha",
                    bowler: "B"
                },
                {
                    seq: 3,
                    legalDelivery: true,
                    totalRuns: 4,
                    runs: 4,
                    wickets: 0,
                    batter: "Mira",
                    bowler: "B"
                }
            ]
        );

        const undoAggregate = replaceMethod(
            prisma.ball,
            "aggregate",
            async () => ({
                _max: { seq: 3 }
            })
        );

        try {
            const response = await post(
                "/api/matches/demo/ask",
                { question: "Who is the top scorer?" }
            );

            assert.equal(response.status, 200);

            assert.equal(
                (await response.json() as { answer: string }).answer,
                "Asha is the top scorer with 5 runs."
            );
        } finally {
            undoAggregate();
            undoBalls();
            undoMatch();
            undoTransaction();
        }
    });

    it("connects and broadcasts a live ball over WebSocket", async () => {
        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({ id: "demo" })
        );

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => []
        );

        const socket = await openSocket("demo", 0);

        try {
            const received = once(socket, "message");

            broadcastBall("demo", {
                type: "ball",
                seq: 1,
                totalRuns: 4
            });

            const [data] = await received;

            assert.equal(
                JSON.parse(data.toString()).seq,
                1
            );
        } finally {
            await closeSocket(socket);

            undoBalls();
            undoMatch();
        }
    });

    it("broadcasts identical ordered balls to multiple clients", async () => {
        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async ({ where }: { where: { id: string } }) => ({
                id: where.id
            })
        );

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => []
        );

        const first = await openSocket("demo");
        const second = await openSocket("demo");

        try {
            const receivedFirst = collectSocketMessages(first, 2);
            const receivedSecond = collectSocketMessages(second, 2);

            broadcastBall("demo", {
                type: "ball",
                seq: 10,
                totalRuns: 1
            });

            broadcastBall("demo", {
                type: "ball",
                seq: 11,
                totalRuns: 4
            });

            const [a, b] = await Promise.all([
                receivedFirst,
                receivedSecond
            ]);

            assert.deepEqual(
                a.map(event => event.seq),
                [10, 11]
            );

            assert.deepEqual(
                b.map(event => event.seq),
                [10, 11]
            );
        } finally {
            await Promise.all([
                closeSocket(first),
                closeSocket(second)
            ]);

            undoBalls();
            undoMatch();
        }
    });

    it("reconnects with since and replays missed balls in ascending sequence order", async () => {
        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({ id: "demo" })
        );

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => [
                { seq: 4 },
                { seq: 2 },
                { seq: 3 }
            ]
                .filter(ball => ball.seq > 1)
                .sort((a, b) => a.seq - b.seq)
        );

        const socket = new WebSocket(
            `${baseUrl.replace("http", "ws")}/ws?matchId=demo&since=1`
        );

        const messages: number[] = [];

        const messageHandler = (data: WebSocket.RawData) => {
            messages.push(
                (JSON.parse(data.toString()) as { seq: number }).seq
            );

            if (messages.length === 3) {
                socket.close();
            }
        };

        socket.on("message", messageHandler);

        try {
            await once(socket, "close");

            assert.deepEqual(messages, [2, 3, 4]);
        } finally {
            undoBalls();
            undoMatch();
        }
    });

    it("orders replay and buffers ball commentary updates during reconnect replay", async () => {
        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => ({ id: "demo" })
        );

        let release!: () => void;
        let signalStarted!: () => void;

        const gate = new Promise<void>(resolve => {
            release = resolve;
        });

        const started = new Promise<void>(resolve => {
            signalStarted = resolve;
        });

        const undoBalls = replaceMethod(
            prisma.ball,
            "findMany",
            async () => {
                signalStarted();

                await gate;

                return [
                    { seq: 2 },
                    { seq: 3 }
                ];
            }
        );

        const socket = new WebSocket(
            `${baseUrl.replace("http", "ws")}/ws?matchId=demo&since=1`
        );

        try {
            const opened = once(socket, "open");

            await opened;

            const received = collectSocketMessages(socket, 4);

            await started;

            broadcastBall("demo", {
                type: "ball",
                seq: 3,
                totalRuns: 1
            });

            broadcastBall("demo", {
                type: "ball",
                seq: 4,
                totalRuns: 2
            });

            broadcastCommentary("demo", {
                type: "commentary",
                seq: 2,
                commentary: "Lively delivery: verified."
            });

            release();

            const events = await received;

            assert.deepEqual(
                events.map(event => event.type),
                ["ball", "ball", "commentary", "ball"]
            );

            assert.deepEqual(
                events.map(event => event.seq),
                [2, 3, 2, 4]
            );
        } finally {
            release();

            await closeSocket(socket);

            undoBalls();
            undoMatch();
        }
    });

    it("closes malformed replay cursors and unknown match IDs safely", async () => {
        let matchLookups = 0;

        const undoMatch = replaceMethod(
            prisma.match,
            "findUnique",
            async () => {
                matchLookups++;
                return null;
            }
        );

        try {
            const malformedSince = new WebSocket(
                `${baseUrl.replace("http", "ws")}/ws?matchId=demo&since=NaN`
            );

            const [malformedCode] = await once(
                malformedSince,
                "close"
            ) as [number, Buffer];

            assert.equal(malformedCode, 1008);
            assert.equal(matchLookups, 0);

            const malformedId = new WebSocket(
                `${baseUrl.replace("http", "ws")}/ws?matchId=%00bad&since=0`
            );

            const [idCode] = await once(
                malformedId,
                "close"
            ) as [number, Buffer];

            assert.equal(idCode, 1008);
            assert.equal(matchLookups, 0);

            const unknown = new WebSocket(
                `${baseUrl.replace("http", "ws")}/ws?matchId=missing&since=0`
            );

            const [unknownCode] = await once(
                unknown,
                "close"
            ) as [number, Buffer];

            assert.equal(unknownCode, 1008);
            assert.equal(matchLookups, 1);
        } finally {
            undoMatch();
        }
    });
});
