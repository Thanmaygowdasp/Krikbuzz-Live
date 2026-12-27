import { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";

/** Allocate and persist the next match sequence under a PostgreSQL transaction lock. */
export async function createSequencedBall(
    matchId: string,
    data: Omit<Prisma.BallUncheckedCreateInput, "seq" | "matchId">
) {
    return prisma.$transaction(tx => createSequencedBallInTransaction(tx, matchId, data), {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted
    });
}

export async function createSequencedBallInTransaction(
    tx: Prisma.TransactionClient,
    matchId: string,
    data: Omit<Prisma.BallUncheckedCreateInput, "seq" | "matchId">
) {
    // This transaction-scoped lock coordinates all API processes without schema changes.
    // This function returns PostgreSQL void; executeRaw avoids result-column deserialization.
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${matchId}))`);

    const latest = await tx.ball.findFirst({
        where: { matchId },
        orderBy: { seq: "desc" },
        select: { seq: true }
    });

    return tx.ball.create({
        data: {
            ...data,
            matchId,
            seq: (latest?.seq ?? 0) + 1
        }
    });
}
