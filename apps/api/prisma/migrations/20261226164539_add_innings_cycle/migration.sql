/*
  Warnings:

  - A unique constraint covering the columns `[userId,matchId,inningsCycle,innings,over]` on the table `Prediction` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "Ball_matchId_innings_over_idx";

-- DropIndex
DROP INDEX "Prediction_matchId_innings_over_idx";

-- DropIndex
DROP INDEX "Prediction_userId_matchId_innings_over_key";

-- AlterTable
ALTER TABLE "Ball" ADD COLUMN     "inningsCycle" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "currentInningsCycle" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "Prediction" ADD COLUMN     "inningsCycle" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE INDEX "Ball_matchId_inningsCycle_innings_over_idx" ON "Ball"("matchId", "inningsCycle", "innings", "over");

-- CreateIndex
CREATE INDEX "Prediction_matchId_inningsCycle_innings_over_idx" ON "Prediction"("matchId", "inningsCycle", "innings", "over");

-- CreateIndex
CREATE UNIQUE INDEX "Prediction_userId_matchId_inningsCycle_innings_over_key" ON "Prediction"("userId", "matchId", "inningsCycle", "innings", "over");
