
import type { Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { prisma } from "./prisma.js";
import { enrichBallCommentaryOnce, fallbackBallCommentary } from "./services/match-ai.js";
import { canGenerateWicket, createDeliveryOutcome } from "./services/delivery.js";
import { createSequencedBall } from "./services/ball-sequence.js";
import {
    DEMO_MATCH_ID,
    restartCompletedDemoMatch,
    shouldStopCompletedSimulator,
    SimulatorRegistry
} from "./services/simulator-registry.js";
import {
    settleCompletedInnings,
    settleCompletedOver,
    type PredictionSettlementStore
} from "./services/prediction-settlement.js";

type BallEvent = {
    type: "ball";
    seq: number;
    [key: string]: unknown;
};
type CommentaryEvent = { type: "commentary"; seq: number; commentary: string };
type ClientEvent = BallEvent | CommentaryEvent;

const BALL_INTERVAL_MS = 20_000;
const MAX_WICKETS = 10;

const clients = new Map<string, Set<WebSocket>>();
const replaying = new Set<WebSocket>();
const buffers = new Map<WebSocket, ClientEvent[]>();
const simulators = new SimulatorRegistry();

async function restartCompletedDemoCycle(matchId: string, status: string) {
    return restartCompletedDemoMatch(matchId, status, async data => {
        const result = await prisma.match.updateMany({
            where: { id: DEMO_MATCH_ID, status: "COMPLETED" },
            data
        });
        return result.count === 1;
    });
}

const predictionSettlementStore: PredictionSettlementStore = {
    findDeliveries: (matchId, inningsCycle, innings, over) => prisma.ball.findMany({
        where: {
            matchId,
            inningsCycle,
            innings,
            ...(over === undefined ? {} : { over })
        },
        select: { over: true, totalRuns: true, legalDelivery: true }
    }),
    findUnscoredPredictions: (matchId, inningsCycle, innings, over) => prisma.prediction.findMany({
        where: {
            matchId,
            inningsCycle,
            innings,
            scored: false,
            ...(over === undefined ? {} : { over })
        },
        select: { id: true, bucket: true, over: true }
    }),
    markScoredIfUnscored: async (predictionId, points) => {
        const result = await prisma.prediction.updateMany({
            where: { id: predictionId, scored: false },
            data: { points, scored: true }
        });
        return result.count === 1;
    }
};

export function stopSimulator(matchId: string) {
    simulators.stop(matchId);
}

export function stopAllSimulators() {
    simulators.stopAll();
}

function sendBall(socket: WebSocket, event: ClientEvent) {
    if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(event));
    }
}

function broadcast(matchId: string, ball: BallEvent) {
    const matchClients = clients.get(matchId);
    if (!matchClients) return;

    for (const socket of matchClients) {
        if (replaying.has(socket)) {
            buffers.get(socket)?.push(ball);
        } else {
            sendBall(socket, ball);
        }
    }
}

export function broadcastChat(
    matchId: string,
    message: {
        id: string;
        userId: string;
        text: string;
        createdAt: Date;
        user: { name: string };
    }
) {
    const matchClients = clients.get(matchId);
    if (!matchClients) return;

    const event = JSON.stringify({
        type: "chat",
        message
    });

    for (const socket of matchClients) {
        if (socket.readyState === WebSocket.OPEN) {
            socket.send(event);
        }
    }
}

export function broadcastCommentary(matchId: string, event: CommentaryEvent) {
    const matchClients = clients.get(matchId);
    if (!matchClients) return;
    const payload = JSON.stringify(event);
    for (const socket of matchClients) {
        if (replaying.has(socket)) {
            buffers.get(socket)?.push(event);
        } else if (socket.readyState === WebSocket.OPEN) {
            socket.send(payload);
        }
    }
}

export function setupLive(server: Server) {
    const wss = new WebSocketServer({
        server,
        path: "/ws"
    });

    wss.on("connection", async (socket, request) => {
        let url: URL;
        try {
            url = new URL(request.url || "/ws", "http://localhost");
        } catch {
            socket.close(1008, "Invalid WebSocket URL");
            return;
        }

        const requestedMatchId = url.searchParams.get("matchId");
        const matchId = requestedMatchId ?? "demo";
        if (
            matchId.trim().length === 0 ||
            matchId.length > 128 ||
            /[\u0000-\u001f\u007f]/u.test(matchId)
        ) {
            socket.close(1008, "Invalid match ID");
            return;
        }

        const rawSince = url.searchParams.get("since");
        const since = rawSince === null ? 0 : Number(rawSince);
        if (
            (rawSince !== null && !/^(0|[1-9]\d*)$/.test(rawSince)) ||
            !Number.isSafeInteger(since)
        ) {
            socket.close(1008, "Invalid replay sequence");
            return;
        }

        if (!(await prisma.match.findUnique({ where: { id: matchId } }))) {
            socket.close(1008, "Match not found");
            return;
        }

        if (!clients.has(matchId)) {
            clients.set(matchId, new Set());
        }

        clients.get(matchId)!.add(socket);

        socket.on("close", () => {
            clients.get(matchId)?.delete(socket);
            replaying.delete(socket);
            buffers.delete(socket);
            if (clients.get(matchId)?.size === 0) clients.delete(matchId);
        });

        replaying.add(socket);
        buffers.set(socket, []);

        try {
            const missedBalls = await prisma.ball.findMany({
                where: {
                    matchId,
                    seq: { gt: since }
                },
                orderBy: { seq: "asc" }
            });

            let lastSeq = since;

            for (const ball of missedBalls) {
                if (socket.readyState !== WebSocket.OPEN) return;

                const event = { type: "ball" as const, ...ball };
                sendBall(socket, event);
                lastSeq = ball.seq;
            }

            const pending = buffers.get(socket) || [];

            for (const event of pending.sort((a, b) =>
                a.seq - b.seq || (a.type === "ball" ? -1 : 1)
            )) {
                if (event.type === "commentary" || event.seq > lastSeq) {
                    sendBall(socket, event);
                    if (event.type === "ball") lastSeq = event.seq;
                }
            }

            replaying.delete(socket);
            buffers.delete(socket);

        } catch (error) {
            console.error("WebSocket replay failed:", error);
            socket.close(1011, "Replay failed");
        }

    });

    return broadcast;
}

export async function startSimulator(
    matchId: string,
    broadcastBall: (matchId: string, ball: BallEvent) => void
) {
    if (!simulators.reserve(matchId)) return;

    try {
        let match = await prisma.match.upsert({
            where: { id: matchId },
            update: {},
            create: {
                id: matchId,
                title: "Krikbuzz Live Demo",
                teamA: "India",
                teamB: "Australia",
                status: "LIVE",
                currentInnings: 1,
                currentInningsCycle: 1
            }
        });
        if (match.status === "COMPLETED") {
            const restarted = await restartCompletedDemoCycle(matchId, match.status);
            if (!restarted) {
                simulators.remove(matchId);
                return;
            }

            match = await prisma.match.findUniqueOrThrow({ where: { id: matchId } });
        }
    } catch (error) {
        simulators.remove(matchId);
        throw error;
    }

    if (!simulators.get(matchId)) return;

    console.log(`Match ${matchId} ready!`);
    console.log(`Ball interval: ${BALL_INTERVAL_MS}ms`);

    const timer = setInterval(async () => {
        if (!simulators.beginTick(matchId)) return;

        try {
            const match = await prisma.match.findUniqueOrThrow({
                where: { id: matchId }
            });

            if (match.status === "COMPLETED") {
                if (matchId === DEMO_MATCH_ID) {
                    await restartCompletedDemoCycle(matchId, match.status);
                } else {
                    stopSimulator(matchId);
                }
                return;
            }
            const maxLegalBalls = match.totalOvers * 6;

            const innings = match.currentInnings;
            const inningsCycle = match.currentInningsCycle;

            const inningsBalls = await prisma.ball.findMany({
                where: {
                    matchId,
                    inningsCycle,
                    innings
                },
                select: {
                    legalDelivery: true,
                    wickets: true,
                    totalRuns: true
                }
            });

            const legalBalls = inningsBalls.filter(
                ball => ball.legalDelivery
            ).length;

            const currentWickets = inningsBalls.reduce(
                (sum, ball) => sum + ball.wickets,
                0
            );

            if (
                legalBalls >= maxLegalBalls ||
                currentWickets >= MAX_WICKETS
            ) {
                await settleCompletedInnings(
                    predictionSettlementStore,
                    matchId,
                    inningsCycle,
                    innings
                );
                if (innings === 1) {
                    await prisma.match.update({
                        where: { id: matchId },
                        data: { currentInnings: 2 }
                    });

                    console.log("First innings completed. Second innings started.");
                } else {
                    await prisma.match.update({
                        where: { id: matchId },
                        data: { status: "COMPLETED" }
                    });

                    console.log("Match completed. Second innings ended.");
                    if (shouldStopCompletedSimulator(matchId)) stopSimulator(matchId);
                }

                return;
            }

            const isWide = Math.random() < 0.06;
            const isNoBall = !isWide && Math.random() < 0.03;
            const isBye = !isWide && !isNoBall && Math.random() < 0.02;
            const isLegBye = !isWide && !isNoBall && !isBye && Math.random() < 0.02;
            const extraRuns = isWide || isBye || isLegBye
                ? 1 + Math.floor(Math.random() * 3)
                : undefined;

            const runs = [0, 0, 1, 1, 2, 3, 4, 6][
                Math.floor(Math.random() * 8)
            ];

            const wicketCandidate =
                canGenerateWicket(currentWickets) &&
                Math.random() < 0.04
                    ? true
                    : false;

            const outcome = createDeliveryOutcome({
                isWide,
                isNoBall,
                batterRuns: runs,
                wicketCandidate,
                currentWickets,
                isBye,
                isLegBye,
                extraRuns
            });

            const batter = "Demo Batter";
            const bowler = "Demo Bowler";
            const commentaryInput = {
                matchId,
                inningsCycle,
                innings,
                over: Math.floor(legalBalls / 6),
                ballInOver: legalBalls % 6,
                legalDelivery: outcome.legalDelivery,
                batter,
                bowler,
                runs: outcome.runs,
                extras: outcome.extras,
                extraType: outcome.extraType,
                wickets: outcome.wickets,
                totalRuns: outcome.totalRuns
            };
            const fallbackCommentary = fallbackBallCommentary(commentaryInput);
            const ball = await createSequencedBall(matchId, {
                ...commentaryInput,
                commentary: fallbackCommentary
            });

            broadcastBall(matchId, {
                type: "ball",
                ...ball
            });

            // The delivery is already committed and broadcast. AI enrichment is
            // best-effort and cannot delay score progression or the next tick.
            void enrichBallCommentaryOnce(
                { ...commentaryInput, seq: ball.seq },
                fallbackCommentary,
                {
                    hasFallback: async (id, seq, fallback) => Boolean(await prisma.ball.findFirst({
                        where: { matchId: id, seq, commentary: fallback },
                        select: { id: true }
                    })),
                    replaceFallback: async (id, seq, fallback, commentary) => {
                        const result = await prisma.ball.updateMany({
                            where: { matchId: id, seq, commentary: fallback },
                            data: { commentary }
                        });
                        return result.count === 1;
                    }
                },
                broadcastCommentary
            );

            const updatedRuns =
                inningsBalls.reduce((sum, item) => sum + item.totalRuns, 0) +
                ball.totalRuns;

            const updatedWickets = currentWickets + ball.wickets;
            const updatedLegalBalls =
                legalBalls + (ball.legalDelivery ? 1 : 0);

            if (innings === 1) {
                if (
                    updatedLegalBalls >= maxLegalBalls ||
                    updatedWickets >= MAX_WICKETS
                ) {
                    await settleCompletedInnings(
                        predictionSettlementStore,
                        matchId,
                        inningsCycle,
                        innings
                    );
                    await prisma.match.update({
                        where: { id: matchId },
                        data: { currentInnings: 2 }
                    });

                    console.log("Second innings started.");
                }
            } else {
                const firstInnings = await prisma.ball.aggregate({
                    where: {
                        matchId,
                        inningsCycle,
                        innings: 1
                    },
                    _sum: { totalRuns: true }
                });

                const target = (firstInnings._sum.totalRuns ?? 0) + 1;

                if (
                    updatedRuns >= target ||
                    updatedLegalBalls >= maxLegalBalls ||
                    updatedWickets >= MAX_WICKETS
                ) {
                    await settleCompletedInnings(
                        predictionSettlementStore,
                        matchId,
                        inningsCycle,
                        innings
                    );
                    await prisma.match.update({
                        where: { id: matchId },
                        data: { status: "COMPLETED" }
                    });

                    console.log("Match completed.");
                    if (shouldStopCompletedSimulator(matchId)) stopSimulator(matchId);
                }
            }

            if (ball.legalDelivery && updatedLegalBalls % 6 === 0) {
                await settleCompletedOver(
                    predictionSettlementStore,
                    matchId,
                    inningsCycle,
                    innings,
                    Math.floor(updatedLegalBalls / 6) - 1
                );
            }

            console.log(
                `Ball #${ball.seq} | Cycle ${inningsCycle} | Innings ${innings} | ${ball.totalRuns} runs`
            );

        } catch (error) {
            console.error("Simulator error:", error);
        } finally {
            simulators.finishTick(matchId);
        }
    }, BALL_INTERVAL_MS);
    simulators.attachTimer(matchId, timer);
}
