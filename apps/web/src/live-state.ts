export type SequencedBall = {
  seq: number;
  commentary: string | null;
};

function commentaryRank(value: string | null) {
  if (!value) return 0;
  return value.startsWith("[Fallback commentary]") ? 1 : 2;
}

/** Merge replay/poll results without replacing enriched commentary with an older fallback. */
export function mergeBallsBySeq<T extends SequencedBall>(previous: T[], incoming: T[]) {
  const bySequence = new Map<number, T>();
  for (const ball of previous) bySequence.set(ball.seq, ball);
  for (const ball of incoming) {
    const existing = bySequence.get(ball.seq);
    if (!existing || commentaryRank(ball.commentary) >= commentaryRank(existing.commentary)) {
      bySequence.set(ball.seq, ball);
    }
  }
  return Array.from(bySequence.values()).sort((a, b) => a.seq - b.seq);
}

/** Reject scoreboard snapshots older than either a known ball or the current score. */
export function shouldApplyScoreSnapshot(
  snapshotSeq: number,
  latestBallSeq: number,
  currentScoreSeq: number,
  snapshotInnings?: number,
  currentInnings?: number
) {
  if (!Number.isSafeInteger(snapshotSeq)) return false;

  // Always accept a snapshot for a newer innings.
  if (
    snapshotInnings !== undefined &&
    currentInnings !== undefined &&
    snapshotInnings > currentInnings
  ) {
    return true;
  }

  return snapshotSeq >= latestBallSeq &&
    snapshotSeq >= currentScoreSeq;
} 

export type WicketToastBall = {
  seq: number;
  wickets: number;
  batter: string;
};

/** One in-app toast claim per wicket ball for this page lifetime. */
export function claimWicketToast(
  matchId: string,
  ball: WicketToastBall,
  seen: Set<string>
) {
  if (ball.wickets <= 0) return null;
  const key = `${matchId}:${ball.seq}:wicket`;
  if (seen.has(key)) return null;
  seen.add(key);
  return `WICKET! ${ball.batter} is out.`;
}

export function formatBallNotation(overIndex: number, ballInOver: number) {
  return `${overIndex}.${ballInOver + 1}`;
}

export type ScoreSnapshot = {
  innings: number;
  inningsCycle: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  lastSeq: number;
  target?: number | null;
  runsRequired?: number | null;
  ballsRemaining?: number | null;
};

export type ScoreBall = {
  seq: number;
  innings: number;
  inningsCycle: number;
  totalRuns: number;
  wickets: number;
  legalDelivery: boolean;
};

/** Apply one persisted delivery immediately when it belongs to this scoreboard snapshot. */
export function applyBallToScore<T extends ScoreSnapshot>(score: T, ball: ScoreBall): T | null {
  if (
    ball.seq <= score.lastSeq ||
    ball.innings !== score.innings ||
    ball.inningsCycle !== score.inningsCycle
  ) return null;

  const runs = score.runs + ball.totalRuns;
  const wickets = score.wickets + ball.wickets;
  const legalBalls = score.legalBalls + (ball.legalDelivery ? 1 : 0);
  return {
    ...score,
    runs,
    wickets,
    legalBalls,
    overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
    runRate: legalBalls > 0 ? Number((runs / (legalBalls / 6)).toFixed(2)) : 0,
    lastSeq: ball.seq,
    ...(score.target == null ? {} : { runsRequired: Math.max(0, score.target - runs) })
  };
}

/** Keep out-of-order WebSocket deliveries buffered until every preceding sequence arrives. */
export function takeContiguousBalls<T extends { seq: number }>(
  lastSeq: number,
  incoming: T[],
  pending: Map<number, T>
) {
  for (const ball of incoming) {
    if (ball.seq > lastSeq) pending.set(ball.seq, ball);
  }
  const ready: T[] = [];
  let nextSeq = lastSeq + 1;
  while (pending.has(nextSeq)) {
    ready.push(pending.get(nextSeq)!);
    pending.delete(nextSeq);
    nextSeq++;
  }
  return ready;
}
