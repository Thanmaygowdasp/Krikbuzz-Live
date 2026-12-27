import OpenAI from "openai";

type BallInput = {
  legalDelivery: boolean;
  batter: string;
  bowler: string;
  runs: number;
  totalRuns: number;
  wickets: number;
  extras: number;
  extraType: string | null;
};

export type MatchQuestionIntent =
  | "run_rate"
  | "runs"
  | "score"
  | "wickets"
  | "overs"
  | "latest_delivery"
  | "top_scorer"
  | "unsupported";

const intents: MatchQuestionIntent[] = [
  "run_rate", "runs", "score", "wickets", "overs", "latest_delivery", "top_scorer", "unsupported"
];
export type MatchContext = {
  teamA: string;
  teamB: string;
  innings: number;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  latestBall?: {
    batter: string;
    bowler: string;
    runs?: number;
    totalRuns: number;
    wickets: number;
    extras?: number;
    extraType?: string | null;
  };
  topScorers?: Array<{ batter: string; runs: number }>;
};

export function classifyMatchQuestionLocally(question: string): MatchQuestionIntent {
  const q = question.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9\s'-]/g, " ").replace(/\s+/g, " ").trim();

  if (/\b(run\s+rate|scoring\s+rate)\b/.test(q)) {
    return "run_rate";
  }

  if (/\b(top|highest|leading)\s+(run\s+)?(scorer|scoring|batter|batsman)\b/.test(q)
    || /\bwho\s+(?:has|have)\s+scored\s+the\s+most\b/.test(q)) {
    return "top_scorer";
  }

  if (/\b(wickets?|dismissals?)\b/.test(q)) {
    return "wickets";
  }

  if (/\b(current\s+score|scoreboard|what\s+is\s+the\s+score|what's\s+the\s+score|score\s+right\s+now|score\s+and\s+overs?)\b/.test(q)) {
    return "score";
  }

  if (/\b(how\s+many\s+runs?(?:\s+have\s+been\s+scored)?|runs?\s+(?:have\s+been\s+)?scored|total\s+runs?)\b/.test(q)) {
    return "runs";
  }

  if (/\b(how\s+many\s+overs?|current\s+over|overs?\s+completed)\b/.test(q)) {
    return "overs";
  }

  if (/\b(last|latest)\s+(ball|delivery)\b/.test(q)) {
    return "latest_delivery";
  }

  return "unsupported";
}

export function asksForUnavailablePlayerStatistics(question: string) {
  const q = question.toLowerCase().replace(/[^a-z0-9\s'-]/g, " ").replace(/\s+/g, " ");
  return /\b(top|highest|leading|most)\s+(run\s+)?(scorer|scoring|batter|batsman)\b/.test(q)
    || /\b(who|which player)\s+(has|have|is)\s+(scored|scoring|the top scorer)\b/.test(q);
}

function answerForIntent(intent: MatchQuestionIntent, match: MatchContext): string {
  if (intent === "run_rate") return `The current run rate is ${match.runRate.toFixed(2)}.`;
  if (intent === "runs") return `A total of ${match.runs} runs have been scored.`;
  if (intent === "score") return `The current score is ${match.runs}/${match.wickets} after ${match.overs} overs.`;
  if (intent === "wickets") return `The batting team has lost ${match.wickets} wickets.`;
  if (intent === "overs") return `The innings is currently at ${match.overs} overs.`;

  if (intent === "latest_delivery") {
    if (!match.latestBall) {
      return "No delivery data is available yet.";
    }

    const outcome = match.latestBall.wickets > 0
      ? `${match.latestBall.wickets} wicket(s) and ${match.latestBall.totalRuns} total run(s)`
      : `${match.latestBall.totalRuns} total run(s)`;
    const extras = match.latestBall.extras ? `, including ${match.latestBall.extras} ${match.latestBall.extraType ?? "extra"} extra(s)` : "";
    return `The latest delivery was bowled by ${match.latestBall.bowler} to ${match.latestBall.batter}: ${outcome}${extras}.`;
  }

  if (intent === "top_scorer") {
    const leaders = match.topScorers ?? [];
    if (leaders.length === 0) return "Batter scoring data is unavailable for this innings.";
    const highest = leaders[0]!.runs;
    const tied = leaders.filter(player => player.runs === highest);
    if (tied.length > 1) {
      return `The top scorers are ${tied.map(player => `${player.batter} (${player.runs})`).join(", ")} runs.`;
    }
    const leader = leaders[0]!;
    return `${leader.batter} is the top scorer with ${leader.runs} runs.`;
  }

  return "I can’t answer that from the match data currently available.";
}

export function answerMatchQuestion(question: string, match: MatchContext): string {
  return answerForIntent(classifyMatchQuestionLocally(question), match);
}

async function classifyWithOpenAI(
  question: string,
  match: MatchContext
): Promise<MatchQuestionIntent | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL;
  if (!apiKey || !model) return null;

  const configuredTimeout = Number(process.env.OPENAI_TIMEOUT_MS);
  const timeout = Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? Math.min(configuredTimeout, 15_000)
    : 4_000;

  try {
    const client = new OpenAI({ apiKey, timeout, maxRetries: 0 });
    const response = await client.responses.create({
      model,
    instructions: "Classify the user's cricket question using only the supplied available match data. Return only one allowed intent. Use unsupported if the requested fact is absent. top_scorer is allowed only when topScorers contains stored batter totals.",
      input: JSON.stringify({ question, availableMatchData: match }),
      text: {
        format: {
          type: "json_schema",
          name: "match_question_intent",
          strict: true,
          schema: {
            type: "object",
            properties: { intent: { type: "string", enum: intents } },
            required: ["intent"],
            additionalProperties: false
          }
        }
      }
    });

    const parsed = JSON.parse(response.output_text) as { intent?: unknown };
    return typeof parsed.intent === "string" && intents.includes(parsed.intent as MatchQuestionIntent)
      ? parsed.intent as MatchQuestionIntent
      : null;
  } catch {
    return null;
  }
}

export async function answerMatchQuestionWithAI(
  question: string,
  match: MatchContext,
  classifyIntent: typeof classifyWithOpenAI = classifyWithOpenAI
): Promise<string> {
  if (asksForUnavailablePlayerStatistics(question) && !match.topScorers?.length) {
    return answerForIntent("top_scorer", match);
  }
  try {
    const intent = await classifyIntent(question, match);
    return answerForIntent(intent ?? classifyMatchQuestionLocally(question), match);
  } catch {
    return answerForIntent(classifyMatchQuestionLocally(question), match);
  }
}


export function moderateChatLocally(text: string) {
  const value = text.normalize("NFKC").toLowerCase().trim();

  if (/(https?:\/\/|www\.)/i.test(value)) {
    return { allowed: false, reason: "Links are not allowed in chat." };
  }

  if (/(.)\1{9,}/.test(value)) {
    return { allowed: false, reason: "Repeated characters are not allowed." };
  }

  const blockedTerms = ["idiot", "stupid", "moron"];

  if (blockedTerms.some(term => new RegExp(`\\b${term}\\b`, "i").test(value))) {
    return { allowed: false, reason: "Please keep the chat respectful." };
  }

  return { allowed: true };
}

export class ChatModerationUnavailableError extends Error {
  constructor() {
    super("Chat moderation provider is unavailable");
    this.name = "ChatModerationUnavailableError";
  }
}

type ModerationProvider = (text: string) => Promise<boolean | null>;

async function moderateWithOpenAI(text: string): Promise<boolean | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const configuredTimeout = Number(process.env.OPENAI_TIMEOUT_MS);
  const timeout = Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? Math.min(configuredTimeout, 15_000)
    : 4_000;

  const client = new OpenAI({ apiKey, timeout, maxRetries: 0 });
  const response = await client.moderations.create({
    model: "omni-moderation-latest",
    input: text
  });
  const result = response.results[0];
  if (!result) throw new Error("OpenAI moderation response contained no result");
  return result.flagged;
}

/** Use AI moderation when configured; configured-provider errors fail closed. */
export async function moderateChatWithAI(
  text: string,
  moderate: ModerationProvider = moderateWithOpenAI
) {
  const local = moderateChatLocally(text);
  if (!local.allowed) return local;

  try {
    const flagged = await moderate(text);
    if (flagged === null) {
      const localFallbackAllowed = process.env.NODE_ENV !== "production"
        && process.env.CHAT_MODERATION_ALLOW_LOCAL_FALLBACK !== "false";
      if (localFallbackAllowed) return local;
      throw new ChatModerationUnavailableError();
    }
    if (flagged) {
      return { allowed: false, reason: "Please keep the chat respectful." };
    }
    return { allowed: true };
  } catch {
    throw new ChatModerationUnavailableError();
  }
}

export type VerifiedCommentaryInput = BallInput & {
  matchId: string;
  innings: number;
  inningsCycle: number;
  over: number;
  ballInOver: number;
};

export function fallbackBallCommentary(ball: VerifiedCommentaryInput) {
  const event = ball.wickets > 0
    ? `A wicket fell; ${ball.totalRuns} total run(s) were added.`
    : `${ball.totalRuns} total run(s) were added.`;
  return `[Fallback commentary] Innings ${ball.innings}, over ${ball.over + 1}: ${event}`;
}

function verifiedCommentaryChoices(ball: VerifiedCommentaryInput) {
  if (ball.wickets > 0) {
    return [
      `Wicket! ${ball.wickets} wicket(s) fell and ${ball.totalRuns} total run(s) were added.`,
      `A wicket falls; the delivery adds ${ball.totalRuns} total run(s).`,
      `The delivery records ${ball.wickets} wicket(s) and ${ball.totalRuns} total run(s).`
    ];
  }

  if (ball.extraType) {
    const extraLabel = ball.extraType.replace(/-/g, " ");
    return [
      `A ${extraLabel} adds ${ball.extras} extra(s) and ${ball.runs} batter run(s), ${ball.totalRuns} total.`,
      `${extraLabel} delivery: ${ball.totalRuns} total run(s), including ${ball.extras} extra(s).`,
      `The delivery adds ${ball.totalRuns} total run(s) from ${ball.runs} batter run(s) and ${ball.extras} extra(s).`
    ];
  }

  if (ball.runs === 0) {
    return [
      "A dot ball; no runs were added.",
      "No runs from the delivery.",
      "The delivery adds no runs."
    ];
  }

  return [
    `The batter scores ${ball.runs} run(s), adding ${ball.totalRuns} to the total.`,
    `${ball.runs} batter run(s) from the delivery; ${ball.totalRuns} total.`,
    `The delivery adds ${ball.totalRuns} total run(s), with ${ball.runs} credited to the batter.`
  ];
}

export type CommentaryProvider = (ball: VerifiedCommentaryInput, choices: string[]) => Promise<string | null>;

async function requestCommentarySentence(ball: VerifiedCommentaryInput, choices: string[]): Promise<string | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL;
  if (!apiKey || !model) return null;

  const configuredTimeout = Number(process.env.OPENAI_TIMEOUT_MS);
  const timeout = Number.isFinite(configuredTimeout) && configuredTimeout > 0
    ? Math.min(configuredTimeout, 5_000)
    : 3_000;
  try {
    const client = new OpenAI({ apiKey, timeout, maxRetries: 0 });
    const response = await client.responses.create({
      model,
      instructions: "Select the single most suitable complete one-line commentary sentence from the supplied verified options. Return it exactly as provided. Do not add, remove, or change facts or text.",
      input: JSON.stringify({
        matchId: ball.matchId,
        innings: ball.innings,
        inningsCycle: ball.inningsCycle,
        over: ball.over,
        ballInOver: ball.ballInOver,
        batter: ball.batter,
        bowler: ball.bowler,
        batterRuns: ball.runs,
        extras: ball.extras,
        extraType: ball.extraType,
        wickets: ball.wickets,
        totalRuns: ball.totalRuns,
        legalDelivery: ball.legalDelivery,
        verifiedCommentaryChoices: choices
      }),
      text: {
        format: {
          type: "json_schema",
          name: "verified_ball_commentary",
          strict: true,
          schema: {
            type: "object",
            properties: { commentary: { type: "string", enum: choices } },
            required: ["commentary"],
            additionalProperties: false
          }
        }
      }
    });
    const result = JSON.parse(response.output_text) as { commentary?: unknown };
    return typeof result.commentary === "string" && choices.includes(result.commentary)
      ? result.commentary
      : null;
  } catch {
    return null;
  }
}

/** The LLM returns a complete sentence selected from lines built only from verified facts. */
export async function generateBallCommentary(
  ball: VerifiedCommentaryInput,
  provider: CommentaryProvider = requestCommentarySentence
): Promise<string> {
  const choices = verifiedCommentaryChoices(ball);
  try {
    const commentary = await provider(ball, choices);
    return commentary && choices.includes(commentary) && !/[\r\n]/.test(commentary)
      ? commentary
      : fallbackBallCommentary(ball);
  } catch {
    return fallbackBallCommentary(ball);
  }
}

export type CommentaryUpdateStore = {
  hasFallback(matchId: string, seq: number, fallback: string): Promise<boolean>;
  replaceFallback(matchId: string, seq: number, fallback: string, commentary: string): Promise<boolean>;
};
const commentaryInFlight = new Set<string>();

/** Enriches a persisted ball once; callers intentionally do not await this work. */
export async function enrichBallCommentaryOnce(
  ball: VerifiedCommentaryInput & { seq: number },
  fallback: string,
  store: CommentaryUpdateStore,
  publish: (matchId: string, event: { type: "commentary"; seq: number; commentary: string }) => void,
  provider?: CommentaryProvider
) {
  const key = `${ball.matchId}:${ball.seq}`;
  if (commentaryInFlight.has(key)) return;
  commentaryInFlight.add(key);
  try {
    if (!await store.hasFallback(ball.matchId, ball.seq, fallback)) return;
    const commentary = provider
      ? await generateBallCommentary(ball, provider)
      : await generateBallCommentary(ball);
    if (commentary === fallback) return;
    const changed = await store.replaceFallback(ball.matchId, ball.seq, fallback, commentary);
    if (changed) publish(ball.matchId, { type: "commentary", seq: ball.seq, commentary });
  } catch {
    // Commentary enrichment must never affect scoring or delivery broadcast.
  } finally {
    commentaryInFlight.delete(key);
  }
}
