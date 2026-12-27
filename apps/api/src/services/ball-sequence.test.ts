import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@prisma/client";
import { createSequencedBallInTransaction } from "./ball-sequence.js";

describe("match ball sequence allocation", () => {
    it("acquires the transaction lock before reading history and inserts max + 1", async () => {
        const calls: string[] = [];
        let lockQuery: Prisma.Sql | undefined;
        let createdData: Record<string, unknown> | undefined;
        const tx = {
            $executeRaw: async (query: Prisma.Sql) => {
                calls.push("lock");
                lockQuery = query;
                return 1;
            },
            ball: {
                findFirst: async () => {
                    calls.push("read");
                    return { seq: 42 };
                },
                create: async ({ data }: { data: Record<string, unknown> }) => {
                    calls.push("create");
                    createdData = data;
                    return data;
                }
            }
        } as unknown as Prisma.TransactionClient;

        await createSequencedBallInTransaction(tx, "demo", {
            innings: 1,
            inningsCycle: 1,
            over: 7,
            ballInOver: 0,
            legalDelivery: true,
            batter: "Test batter",
            bowler: "Test bowler",
            runs: 1,
            extras: 0,
            extraType: null,
            wickets: 0,
            totalRuns: 1,
            commentary: null
        });

        assert.deepEqual(calls, ["lock", "read", "create"]);
        assert.match(lockQuery?.sql ?? "", /pg_advisory_xact_lock\(hashtext\(\?\)\)/);
        assert.deepEqual(lockQuery?.values, ["demo"]);
        assert.equal(createdData?.matchId, "demo");
        assert.equal(createdData?.seq, 43);
    });

    it("starts a match at sequence one when it has no stored balls", async () => {
        const tx = {
            $executeRaw: async () => 1,
            ball: {
                findFirst: async () => null,
                create: async ({ data }: { data: Record<string, unknown> }) => data
            }
        } as unknown as Prisma.TransactionClient;

        const ball = await createSequencedBallInTransaction(tx, "new-match", {
            innings: 1,
            inningsCycle: 1,
            over: 0,
            ballInOver: 0,
            legalDelivery: true,
            batter: "Test batter",
            bowler: "Test bowler",
            runs: 0,
            extras: 0,
            extraType: null,
            wickets: 0,
            totalRuns: 0,
            commentary: null
        });

        assert.equal(ball.seq, 1);
    });
});
