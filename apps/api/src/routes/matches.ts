
import { Router } from "express";
import { prisma } from "../prisma.js";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { authenticate } from "../middleware/auth.js";
import { broadcastChat } from "../live.js";
import {
    moderateChatWithAI,
    answerMatchQuestionWithAI
} from "../services/match-ai.js";
import { ChatRateLimiter, isMatchChatOpen } from "../services/chat-rate-limiter.js";
import { formatOversFromLegalBalls } from "../services/delivery.js";

const router = Router();

const predictionSchema = z.object({
    innings: z.number().int().min(1).max(2),
    over: z.number().int().min(0).max(49),
    bucket: z.enum(["0-5", "6-10", "11+"])
});

// Submit a prediction
router.post("/:id/predictions", authenticate, async (req, res) => {
    const parsed = predictionSchema.safeParse(req.body);

    if (!parsed.success) {
        return res.status(400).json({ error: "Invalid prediction" });
    }

    if (req.user?.role !== "FAN") {
        return res.status(403).json({ error: "Fan access required" });
    }

    const { innings, over, bucket } = parsed.data;
    const matchId = String(req.params.id);
    const userId = req.user.id;

    try {
        const prediction = await prisma.$transaction(async (tx) => {
            // Serialize prediction admission with ball creation for this match.
            await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${matchId}))`);

            const match = await tx.match.findUnique({
                where: { id: matchId }
            });

            if (!match || match.status !== "LIVE") {
                throw new Error("MATCH_UNAVAILABLE");
            }

            if (match.currentInnings !== innings) {
                throw new Error("INVALID_INNINGS");
            }

            const inningsCycle = match.currentInningsCycle;

            const legalBalls = await tx.ball.count({
                where: {
                    matchId,
                    inningsCycle,
                    innings,
                    legalDelivery: true
                }
            });

            const currentOver = Math.floor(legalBalls / 6);

            const currentOverStarted = await tx.ball.findFirst({
                where: {
                    matchId,
                    inningsCycle,
                    innings,
                    over: currentOver
                },
                select: { id: true }
            });

            const nextOver = currentOverStarted
                ? currentOver + 1
                : currentOver;

            if (over !== nextOver) {
                throw new Error("PREDICTION_LOCKED");
            }

            return tx.prediction.create({
                data: {
                    userId,
                    matchId,
                    innings,
                    inningsCycle,
                    over,
                    bucket
                }
            });
        }, {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted
        });

        return res.status(201).json({
            message: "Prediction submitted",
            prediction
        });

    } catch (error) {
        if (
            error instanceof Error &&
            ["MATCH_UNAVAILABLE", "INVALID_INNINGS", "PREDICTION_LOCKED"].includes(error.message)
        ) {
            return res.status(409).json({ error: error.message });
        }

        if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            ["P2002", "P2034"].includes(error.code)
        ) {
            return res.status(409).json({
                error: "You already predicted this over"
            });
        }

        console.error("Prediction error:", error);
        return res.status(500).json({ error: "Prediction failed" });
    }
});

// Leaderboard: cumulative points across innings cycles
router.get("/:id/leaderboard", async (req, res) => {
    try {
        const predictions = await prisma.prediction.findMany({
            where: {
                matchId: String(req.params.id),
                scored: true
            },
            include: {
                user: {
                    select: {
                        id: true,
                        name: true
                    }
                }
            }
        });

        const scores = new Map<
            string,
            { userId: string; name: string; points: number }
        >();

        for (const prediction of predictions) {
            const existing = scores.get(prediction.userId);

            if (existing) {
                existing.points += prediction.points;
            } else {
                scores.set(prediction.userId, {
                    userId: prediction.userId,
                    name: prediction.user.name,
                    points: prediction.points
                });
            }
        }

        const leaderboard = Array.from(scores.values())
            .sort((a, b) => b.points - a.points)
            .map((entry, index) => ({
                rank: index + 1,
                ...entry
            }));

        return res.json({ leaderboard });

    } catch (error) {
        console.error("Leaderboard error:", error);
        return res.status(500).json({
            error: "Unable to fetch leaderboard"
        });
    }
});

// Get matches
router.get("/", async (_req, res) => {
    try {
        const matches = await prisma.match.findMany({
            orderBy: { createdAt: "desc" }
        });

        return res.json(matches);
    } catch {
        return res.status(500).json({ error: "Unable to fetch matches" });
    }
});

// Get balls after a sequence number
router.get("/:id/balls", async (req, res) => {
    try {
        const since = Math.max(0, Number(req.query.since) || 0);

        const balls = await prisma.ball.findMany({
            where: {
                matchId: String(req.params.id),
                seq: { gt: since }
            },
            orderBy: { seq: "asc" }
        });

        return res.json({ balls });
    } catch {
        return res.status(500).json({ error: "Unable to fetch balls" });
    }
});

// Scoreboard: only the current innings cycle

// Scoreboard: returns a consistent snapshot for the requested or current innings.
router.get("/:id/scoreboard", async (req, res) => {
    try {
        const matchId = String(req.params.id);

        const snapshot = await prisma.$transaction(
            async (tx) => {
                const match = await tx.match.findUnique({
                    where: { id: matchId }
                });

                if (!match) return null;

                const requestedInnings = Number(req.query.innings);

                const innings =
                    requestedInnings === 1 || requestedInnings === 2
                        ? requestedInnings
                        : match.currentInnings;

                const inningsCycle = match.currentInningsCycle;

                const deliveries = await tx.ball.findMany({
                    where: {
                        matchId,
                        inningsCycle,
                        innings
                    },
                    orderBy: { seq: "asc" }
                });

                const firstInnings = await tx.ball.aggregate({
                    where: {
                        matchId,
                        inningsCycle,
                        innings: 1
                    },
                    _sum: {
                        totalRuns: true
                    }
                });

                const latestBall = await tx.ball.aggregate({
                    where: { matchId },
                    _max: { seq: true }
                });

                return {
                    match,
                    innings,
                    inningsCycle,
                    deliveries,
                    firstInningsRuns: firstInnings._sum.totalRuns ?? 0,
                    lastSeq: latestBall._max.seq ?? 0
                };
            },
            {
                isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead
            }
        );

        if (!snapshot) {
            return res.status(404).json({
                error: "Match not found"
            });
        }

        const {
            match,
            innings,
            inningsCycle,
            deliveries,
            firstInningsRuns,
            lastSeq
        } = snapshot;

        const runs = deliveries.reduce(
            (sum, ball) => sum + ball.totalRuns,
            0
        );

        const wickets = deliveries.reduce(
            (sum, ball) => sum + ball.wickets,
            0
        );

        const legalBalls = deliveries.filter(
            ball => ball.legalDelivery
        ).length;

        const overs = formatOversFromLegalBalls(legalBalls);

        const runRate = legalBalls > 0
            ? Number((runs / (legalBalls / 6)).toFixed(2))
            : 0;

        const target = innings === 2
            ? firstInningsRuns + 1
            : null;

        const runsRequired = target !== null
            ? Math.max(0, target - runs)
            : null;

        const ballsRemaining = innings === 2
            ? Math.max(0, match.totalOvers * 6 - legalBalls)
            : null;

        let result: string | null = null;

        if (innings === 2 && match.status === "COMPLETED") {
            if (runs > firstInningsRuns) {
                result = `${match.teamB} won by ${10 - wickets} wickets with ${ballsRemaining} balls remaining`;
            } else if (runs === firstInningsRuns) {
                result = "Match tied";
            } else {
                result = `${match.teamA} won by ${firstInningsRuns - runs} runs`;
            }
        }

        return res.json({
            innings,
            currentInnings: match.currentInnings,
            inningsCycle,
            lastSeq,
            runs,
            wickets,
            overs,
            legalBalls,
            runRate,
            target,
            runsRequired,
            ballsRemaining,
            result,
            status: match.status,
            totalOvers: match.totalOvers
        });

    } catch (error) {
        console.error("Scoreboard error:", error);

        return res.status(500).json({
            error: "Unable to calculate scoreboard"
        });
    }
});


// One-process sliding window; admission is reserved synchronously before DB I/O.
const chatRateLimiter = new ChatRateLimiter();

// Get recent chat messages
router.get("/:id/chat", async (req, res) => {
    try {
        const messages = await prisma.chatMessage.findMany({
            where: { matchId: String(req.params.id) },
            include: {
                user: { select: { id: true, name: true } }
            },
            orderBy: { createdAt: "desc" },
            take: 50
        });

        return res.json({ messages: messages.reverse() });
    } catch (error) {
        console.error("Chat fetch error:", error);
        return res.status(500).json({ error: "Unable to fetch chat" });
    }
});

// Send a chat message
router.post("/:id/chat", authenticate, async (req, res) => {
    const parsed = z.object({
        text: z.string().trim().min(1).max(500)
    }).safeParse(req.body);

    if (!parsed.success) {
        return res.status(400).json({ error: "Invalid chat message" });
    }

    if (req.user?.role !== "FAN") {
        return res.status(403).json({ error: "Fan access required" });
    }

    const userId = req.user.id;
    const matchId = String(req.params.id);
    try {
        const match = await prisma.match.findUnique({
            where: { id: matchId }
        });

        if (!match) {
            return res.status(404).json({ error: "Match not found" });
        }

        if (!isMatchChatOpen(match.status)) {
            return res.status(409).json({
                error: "MATCH_COMPLETED",
                message: "Chat is closed for completed matches."
            });
        }

        const reservation = chatRateLimiter.reserve(userId);
        if (!reservation) {
            return res.status(429).json({
                error: "Maximum 5 messages per 10 seconds"
            });
        }

        let moderation;
        try {
            moderation = await moderateChatWithAI(parsed.data.text);
        } catch {
            chatRateLimiter.release(userId, reservation);
            return res.status(503).json({
                error: "CHAT_MODERATION_UNAVAILABLE",
                message: "Chat moderation is temporarily unavailable. Please try again."
            });
        }

        if (!moderation.allowed) {
            chatRateLimiter.release(userId, reservation);
            return res.status(422).json({
                error: "MESSAGE_REJECTED",
                message: moderation.reason
            });
        }

        const text = parsed.data.text;
        const message = await prisma.chatMessage.create({
            data: {
                userId,
                matchId,
                text
            },
            include: {
                user: { select: { id: true, name: true } }
            }
        }).catch(error => {
            chatRateLimiter.release(userId, reservation);
            throw error;
        });

        broadcastChat(matchId, message);

        return res.status(201).json({ message });
    } catch (error) {
        console.error("Chat send error:", error);
        return res.status(500).json({ error: "Unable to send message" });
    }
});

// Ask the match: build every statistic from one consistent snapshot
router.post("/:id/ask", async (req, res) => {
    const parsed = z.object({
        question: z.string().trim().min(1).max(300)
    }).safeParse(req.body);

    if (!parsed.success) {
        return res.status(400).json({ error: "INVALID_QUESTION" });
    }

    try {
        const matchId = String(req.params.id);
        const snapshot = await prisma.$transaction(async tx => {
            const match = await tx.match.findUnique({ where: { id: matchId } });
            if (!match) return null;
            const innings = match.currentInnings;
            const inningsCycle = match.currentInningsCycle;
            const deliveries = await tx.ball.findMany({
                where: { matchId, inningsCycle, innings },
                orderBy: { seq: "asc" }
            });
            const latestBall = await tx.ball.aggregate({
                where: { matchId },
                _max: { seq: true }
            });
            return { match, innings, inningsCycle, deliveries, snapshotSeq: latestBall._max.seq ?? 0 };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

        if (!snapshot) {
            return res.status(404).json({ error: "MATCH_NOT_FOUND" });
        }

        const { match, innings, inningsCycle, deliveries, snapshotSeq } = snapshot;

        const runs = deliveries.reduce(
            (sum, ball) => sum + ball.totalRuns, 0
        );

        const wickets = deliveries.reduce(
            (sum, ball) => sum + ball.wickets, 0
        );

        const legalBalls = deliveries.filter(
            ball => ball.legalDelivery
        ).length;

        const overs = formatOversFromLegalBalls(legalBalls);

        const runRate = legalBalls > 0
            ? Number((runs / (legalBalls / 6)).toFixed(2))
            : 0;

        const latestBall = deliveries.length > 0
            ? deliveries[deliveries.length - 1]
            : undefined;

        const batterRuns = new Map<string, number>();
        for (const delivery of deliveries) {
            if (delivery.batter && Number.isFinite(delivery.runs)) {
                batterRuns.set(
                    delivery.batter,
                    (batterRuns.get(delivery.batter) ?? 0) + delivery.runs
                );
            }
        }
        const topScorers = Array.from(batterRuns, ([batter, playerRuns]) => ({
            batter,
            runs: playerRuns
        })).sort((a, b) => b.runs - a.runs || a.batter.localeCompare(b.batter));

        const answer = await answerMatchQuestionWithAI(parsed.data.question, {
            teamA: match.teamA,
            teamB: match.teamB,
            innings,
            runs,
            wickets,
            overs,
            runRate,
            latestBall: latestBall ? {
                batter: latestBall.batter,
                bowler: latestBall.bowler,
                runs: latestBall.runs,
                totalRuns: latestBall.totalRuns,
                wickets: latestBall.wickets,
                extras: latestBall.extras,
                extraType: latestBall.extraType
            } : undefined,
            topScorers
        });

        return res.json({ answer, snapshotSeq, innings, inningsCycle });
    } catch (error) {
        console.error("Ask match error:", error);
        return res.status(500).json({ error: "ASK_FAILED" });
    }
});

export default router;
