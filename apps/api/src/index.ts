
import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

import { setupLive, startSimulator, stopAllSimulators } from "./live.js";
import { prisma } from "./prisma.js";
import { authenticate } from "./middleware/auth.js";
import {
    DEMO_MATCH_ID,
    resumeLiveSimulators,
    shouldRecoverLiveMatches,
    shouldStartDemoSimulator,
    startDemoIfMissing
} from "./services/simulator-registry.js";

import matchRoutes from "./routes/matches.js";
import authRoutes from "./routes/auth.js";

dotenv.config();

const app = express();

app.use(helmet());

app.use(cors({
    origin: process.env.WEB_ORIGIN || "http://localhost:5173"
}));

app.use(express.json());

app.use("/api/matches", matchRoutes);
app.use("/api/auth", authRoutes);

app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
});

const server = createServer(app);
server.on("close", stopAllSimulators);

const PORT = Number(process.env.PORT) || 4000;

async function main() {
    const broadcastBall = setupLive(server);

    // Create a new match
    app.post("/api/matches/new", authenticate, async (req, res) => {
        if (req.user?.role !== "ADMIN") {
            return res.status(403).json({
                error: "Admin access required"
            });
        }

        try {
            const teamA = String(req.body.teamA || "").trim();
            const teamB = String(req.body.teamB || "").trim();
            const title = String(req.body.title || "").trim();
            const totalOvers = req.body.totalOvers === undefined
                ? 20
                : Number(req.body.totalOvers);

            if (
                !Number.isInteger(totalOvers) ||
                totalOvers < 1 ||
                totalOvers > 50
            ) {
                return res.status(400).json({
                    error: "Total overs must be a whole number between 1 and 50"
                });
            }

            if (!teamA || !teamB || teamA === teamB) {
                return res.status(400).json({
                    error: "Enter two different team names"
                });
            }

            const matchId = `match-${randomUUID()}`;

            const match = await prisma.match.create({
                data: {
                    id: matchId,
                    title: title || `${teamA} vs ${teamB}`,
                    teamA,
                    teamB,
                    status: "LIVE",
                    currentInnings: 1,
                    totalOvers,
                    currentInningsCycle: 1
                }
            });

            await startSimulator(matchId, broadcastBall);

            return res.status(201).json({
                message: "New match started",
                match
            });

        } catch (error) {
            console.error("Create match error:", error);

            return res.status(500).json({
                error: "Unable to create match"
            });
        }
    });

    const startDemoSimulator = shouldStartDemoSimulator();
    const recoverLiveMatches = shouldRecoverLiveMatches();
    let liveMatches: Array<{ id: string; status: string }> = [];

    if (recoverLiveMatches) {
        liveMatches = await prisma.match.findMany({
            where: { status: "LIVE" },
            select: { id: true, status: true }
        });

        await resumeLiveSimulators(
            liveMatches,
            matchId => startSimulator(matchId, broadcastBall)
        );

    }

    // Demo opt-in does not start unrelated persisted matches in production.
    await startDemoIfMissing(
        startDemoSimulator,
        liveMatches,
        matchId => startSimulator(matchId, broadcastBall)
    );

    server.listen(PORT, "0.0.0.0", () => {
        console.log(`Krikbuzz API running on port ${PORT}`);
        console.log(`WebSocket ready at ws://localhost:${PORT}/ws`);
    });
}

main().catch(console.error);
