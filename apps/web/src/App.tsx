
import { useEffect, useRef, useState } from "react";
import "./App.css";
import { applyBallToScore, claimWicketToast, formatBallNotation, mergeBallsBySeq, shouldApplyScoreSnapshot, takeContiguousBalls } from "./live-state.js";

const API = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(/\/+$/, "");
const WS_URL = (import.meta.env.VITE_WS_URL || "ws://localhost:4000").replace(/\/+$/, "");

type Ball = {
  seq: number;
  innings: number;
  inningsCycle: number;
  over: number;
  ballInOver: number;
  legalDelivery: boolean;
  extraType: string | null;
  batter: string;
  bowler: string;
  runs: number;
  totalRuns: number;
  wickets: number;
  commentary: string | null;
};

type Match = {
  id: string;
  title: string;
  teamA: string;
  teamB: string;
  currentInnings: number;
  currentInningsCycle: number;
  status: string;
  totalOvers: number;
};

type Score = {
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
  result?: string | null;
  status?: string;
  currentInnings?: number;
};

type ChatMessage = {
  id: string;
  text: string;
  user: { name: string };
};

type LeaderboardEntry = {
  rank: number;
  userId: string;
  name: string;
  points: number;
};

function formatExtraType(value: string | null) {
  const type = (value || "").toLowerCase().replace(/[-_]/g, " ");

  if (type === "wide") return "WIDE";
  if (type === "no ball") return "NO BALL";

  return type.toUpperCase();
}

function formatExtraAbbreviation(value: string | null) {
  const type = formatExtraType(value);
  if (type === "WIDE") return "wd";
  if (type === "NO BALL") return "nb";
  if (type === "LEG BYE") return "lb";
  if (type === "BYE") return "b";
  return "ex";
}

export default function App() {
  const [match, setMatch] = useState<Match | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [matches, setMatches] = useState<Match[]>([]);

  const [selectedMatchId, setSelectedMatchId] = useState(
    localStorage.getItem("selectedMatchId") || ""
  );

  const [userRole, setUserRole] = useState(
    localStorage.getItem("userRole") || ""
  );

  const [score, setScore] = useState<Score | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);

  const [token, setToken] = useState(
    localStorage.getItem("token") || ""
  );

  const [showLogin, setShowLogin] = useState(false);
  const [isSignup, setIsSignup] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("fan@example.com");
  const [password, setPassword] = useState("");

  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatText, setChatText] = useState("");

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [answerSnapshotSeq, setAnswerSnapshotSeq] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const [connectionState, setConnectionState] = useState<"connecting" | "connected" | "reconnecting">("connecting");
  const [wicketToast, setWicketToast] = useState<{ id: string; text: string } | null>(null);

  const [bucket, setBucket] = useState("6-10");
  const [notice, setNotice] = useState("");

  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);

  const [newTeamA, setNewTeamA] = useState("");
  const [newTeamB, setNewTeamB] = useState("");
  const [newMatchTitle, setNewMatchTitle] = useState("");
  const [showCreateMatch, setShowCreateMatch] = useState(false);

  // Request tracking
  const matchRequestId = useRef(0);
  const selectedMatchIdRef = useRef(selectedMatchId);
  selectedMatchIdRef.current = selectedMatchId;

  // WebSocket tracking
  const socketRef = useRef<WebSocket | null>(null);
  const lastSeqRef = useRef(0);
  const scoreSeqRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const pendingBallsRef = useRef(new Map<number, Ball & { type?: "ball" }>());
  const recoveringBallsRef = useRef(false);
  const notifiedWicketsRef = useRef(new Set<string>());
  const wicketToastTimerRef = useRef<number | null>(null);
  const [newOversOption, setNewOversOption] = useState("20");
  const [customOvers, setCustomOvers] = useState("20");

  useEffect(() => () => {
    if (wicketToastTimerRef.current !== null) window.clearTimeout(wicketToastTimerRef.current);
  }, []);

  // Load matches, scoreboard, ball history and leaderboard.
  async function loadMatch() {
    const requestId = ++matchRequestId.current;

    try {
      const response = await fetch(`${API}/api/matches`);

      if (!response.ok) {
        throw new Error("Could not load matches");
      }

      const data = await response.json();
      const matchList: Match[] = data.matches ?? data ?? [];

      if (requestId !== matchRequestId.current) return;

      setMatches(previous =>
        JSON.stringify(previous) === JSON.stringify(matchList)
          ? previous
          : matchList
      );

      const current =
        matchList.find(item => item.id === selectedMatchId) ??
        matchList[0];

      if (!current) {
        setMatch(null);
        setScore(null);
        setBalls([]);
        setLeaderboard([]);
        return;
      }

      if (current.id !== selectedMatchId) {
        setSelectedMatchId(current.id);
        localStorage.setItem("selectedMatchId", current.id);
      }

      setMatch(previous =>
        previous?.id === current.id &&
          previous.currentInnings === current.currentInnings &&
          previous.currentInningsCycle === current.currentInningsCycle &&
          previous.status === current.status
          ? previous
          : current
      );

      const [
        scoreResponse,
        ballResponse,
        leaderboardResponse
      ] = await Promise.all([
        fetch(
          `${API}/api/matches/${current.id}/scoreboard?innings=${current.currentInnings}`
        ),
        fetch(
          `${API}/api/matches/${current.id}/balls?since=0`
        ),
        fetch(
          `${API}/api/matches/${current.id}/leaderboard`
        )
      ]);

      if (
        !scoreResponse.ok ||
        !ballResponse.ok ||
        !leaderboardResponse.ok
      ) {
        throw new Error("Could not refresh match data");
      }

      const [
        scoreData,
        ballData,
        leaderboardData
      ] = await Promise.all([
        scoreResponse.json(),
        ballResponse.json(),
        leaderboardResponse.json()
      ]);

      if (requestId !== matchRequestId.current) return;

      const incomingBalls: Ball[] = ballData.balls || [];
      const highestSeq = incomingBalls.length > 0
        ? Math.max(...incomingBalls.map(ball => ball.seq))
        : 0;
      const latestKnownSeq = Math.max(lastSeqRef.current, highestSeq);

      if (incomingBalls.length > 0) {
        lastSeqRef.current = latestKnownSeq;
      }

      setBalls(previous =>
        mergeBallsBySeq(previous, incomingBalls)
      );

      // REST history also helps the WebSocket reconnect from the
      // latest known sequence number.
      if (shouldApplyScoreSnapshot(scoreData.lastSeq, latestKnownSeq, scoreSeqRef.current)) {
        scoreSeqRef.current = scoreData.lastSeq;
        setScore(previous =>
          previous?.lastSeq === scoreData.lastSeq &&
            JSON.stringify(previous) === JSON.stringify(scoreData)
            ? previous
            : scoreData
        );
      }

      setLeaderboard(previous =>
        JSON.stringify(previous) ===
          JSON.stringify(leaderboardData.leaderboard || [])
          ? previous
          : leaderboardData.leaderboard || []
      );

    } catch {
      if (requestId === matchRequestId.current) {
        setNotice(
          "Cannot connect to API. Check that the backend is running."
        );
      }
    } finally {
      if (requestId === matchRequestId.current) {
        setInitialLoading(false);
      }
    }
  }

  async function refreshScoreboard(matchId: string, innings: number) {
    try {
      const response = await fetch(
        `${API}/api/matches/${matchId}/scoreboard?innings=${innings}`
      );

      if (!response.ok) return;

      const snapshot = await response.json();

      if (selectedMatchIdRef.current !== matchId) return;
      const actualInnings = snapshot.currentInnings ?? snapshot.innings;

      // The requested innings may be outdated if the match just transitioned.
      if (snapshot.innings !== actualInnings) {
        void refreshScoreboard(matchId, actualInnings);
        return;
      }

      if (
        !shouldApplyScoreSnapshot(
          snapshot.lastSeq,
          lastSeqRef.current,
          scoreSeqRef.current
        )
      ) {
        return;
      }

      scoreSeqRef.current = snapshot.lastSeq;
      setScore(snapshot);

      setMatch(previous => {
        if (!previous || previous.id !== matchId) return previous;

        return {
          ...previous,
          currentInnings: snapshot.currentInnings ?? snapshot.innings,
          currentInningsCycle: snapshot.inningsCycle,
          status: snapshot.status ?? previous.status
        };
      });
    } catch (error) {
      console.error("Failed to refresh scoreboard:", error);
    }
  }

  function selectMatch(matchId: string) {
    ++matchRequestId.current;

    // Reset sequence tracking for the selected match.
    lastSeqRef.current = 0;
    scoreSeqRef.current = 0;
    pendingBallsRef.current.clear();
    recoveringBallsRef.current = false;

    // Close the previous connection.
    socketRef.current?.close();
    socketRef.current = null;

    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    setSelectedMatchId(matchId);
    localStorage.setItem("selectedMatchId", matchId);

    setMatch(null);
    setScore(null);
    setBalls([]);
    setChat([]);
    setLeaderboard([]);
    setAnswer("");
    setAnswerSnapshotSeq(null);
    setNotice("");
  }

  async function createMatch(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();
    const totalOvers = newOversOption === "Custom"
      ? Number(customOvers)
      : Number(newOversOption);

    if (
      !Number.isInteger(totalOvers) ||
      totalOvers < 1 ||
      totalOvers > 50
    ) {
      setNotice("Overs must be a whole number between 1 and 50.");
      return;
    }

    if (!token) {
      setNotice("Please login as admin.");
      return;
    }

    try {
      const response = await fetch(`${API}/api/matches/new`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          teamA: newTeamA,
          teamB: newTeamB,
          title: newMatchTitle,
          totalOvers: newOversOption === "Custom"
            ? Number(customOvers)
            : Number(newOversOption)
        })
      });

      const data = await response.json();

      if (!response.ok) {
        setNotice(data.error || "Could not create match");
        return;
      }

      const createdMatch: Match = data.match;

      setNewTeamA("");
      setNewTeamB("");
      setNewMatchTitle("");
      setShowCreateMatch(false);

      setMatches(previous => [
        createdMatch,
        ...previous.filter(item => item.id !== createdMatch.id)
      ]);

      selectMatch(createdMatch.id);

      setNotice("New match started successfully!");
    } catch {
      setNotice("Could not create match. Check API connection.");
    }
  }

  // Load chat history.
  async function loadChat() {
    if (!match || match.id !== selectedMatchId) return;

    const requestedMatchId = match.id;

    try {
      const response = await fetch(
        `${API}/api/matches/${requestedMatchId}/chat`
      );

      if (!response.ok) return;

      const data = await response.json();

      if (selectedMatchId !== requestedMatchId) return;

      setChat(previous => {
        const messages = data.messages || [];
        const messageMap = new Map<string, ChatMessage>();

        for (const message of messages) {
          messageMap.set(message.id, message);
        }

        // Preserve WebSocket messages received after this
        // polling request started.
        for (const message of previous) {
          if (!messageMap.has(message.id)) {
            messageMap.set(message.id, message);
          }
        }

        return Array.from(messageMap.values());
      });

    } catch {
      // Retry on the next refresh.
    }
  }

  // Match, scoreboard and leaderboard polling.
  // WebSocket is the primary live delivery mechanism.
  useEffect(() => {
    loadMatch();

    const timer = window.setInterval(() => {
      loadMatch();
    }, 3000);

    return () => {
      window.clearInterval(timer);
    };
  }, [selectedMatchId]);

  // WebSocket connection for live balls and chat.
  useEffect(() => {
    if (!match?.id || match.id !== selectedMatchId) return;

    const matchId = match.id;

    let cancelled = false;
    let reconnectDelay = 1000;

    function showWicketToast(ball: Ball) {
      const text = claimWicketToast(matchId, ball, notifiedWicketsRef.current);
      if (!text) return;
      if (wicketToastTimerRef.current !== null) window.clearTimeout(wicketToastTimerRef.current);
      const id = `${matchId}:${ball.seq}:wicket`;
      setWicketToast({ id, text });
      wicketToastTimerRef.current = window.setTimeout(() => {
        setWicketToast(current => current?.id === id ? null : current);
        wicketToastTimerRef.current = null;
      }, 5000);
    }

    function applyReceivedBall(ball: Ball) {
      if (ball.seq <= lastSeqRef.current) return;
      lastSeqRef.current = ball.seq;
      setBalls(previous => mergeBallsBySeq(previous, [ball]));
      setScore(previous => {
        if (!previous) return previous;
        const next = applyBallToScore(previous, ball);
        if (!next) return previous;
        scoreSeqRef.current = next.lastSeq;
        return next;
      });
      setMatch(previous => previous && previous.id === matchId
        ? { ...previous, currentInnings: ball.innings, currentInningsCycle: ball.inningsCycle }
        : previous);

      // The persisted ball is enough to render the score immediately. This request
      // refreshes status/target details without holding up the ball or the UI.
      void refreshScoreboard(matchId, ball.innings);
      showWicketToast(ball);
    }

    function drainPendingBalls() {
      const ready = takeContiguousBalls(
        lastSeqRef.current,
        Array.from(pendingBallsRef.current.values()),
        pendingBallsRef.current
      );
      for (const ball of ready) applyReceivedBall(ball);
    }

    async function recoverMissedBalls() {
      if (recoveringBallsRef.current || cancelled) return;
      recoveringBallsRef.current = true;
      try {
        const response = await fetch(`${API}/api/matches/${matchId}/balls?since=${lastSeqRef.current}`);
        if (response.ok && !cancelled) {
          const data = await response.json() as { balls?: Ball[] };
          for (const ball of (data.balls || []).sort((a, b) => a.seq - b.seq)) {
            if (ball.seq > lastSeqRef.current) pendingBallsRef.current.set(ball.seq, ball);
            drainPendingBalls();
          }
        }
      } catch {
        // Reconnect replay retries recovery if this read fails.
      } finally {
        recoveringBallsRef.current = false;
      }
      if (!cancelled) drainPendingBalls();
    }

    function receiveBall(ball: Ball) {
      if (!Number.isSafeInteger(ball.seq) || ball.seq <= lastSeqRef.current) return;
      pendingBallsRef.current.set(ball.seq, ball);
      drainPendingBalls();
      if (pendingBallsRef.current.size > 0) void recoverMissedBalls();
    }

    function connect() {
      if (cancelled) return;

      const socket = new WebSocket(
        `${WS_URL}/ws?matchId=${encodeURIComponent(matchId)}&since=${lastSeqRef.current}`
      );

      socketRef.current = socket;

      socket.onopen = () => {
        reconnectDelay = 1000;
        setConnectionState("connected");
        void recoverMissedBalls();
      };

      socket.onmessage = event => {
        try {
          const data = JSON.parse(event.data);

          // Live ball event.
          if (data.type === "ball") {
            receiveBall(data as Ball);
          }

          if (data.type === "commentary" && typeof data.seq === "number" && typeof data.commentary === "string") {
            setBalls(previous => previous.map(ball =>
              ball.seq === data.seq
                ? { ...ball, commentary: data.commentary }
                : ball
            ));
          }

          // Live chat event.
          if (data.type === "chat" && data.message) {
            const message = data.message as ChatMessage;

            setChat(previous => {
              if (
                previous.some(item => item.id === message.id)
              ) {
                return previous;
              }

              return [...previous, message];
            });
          }

        } catch {
          console.error("Invalid WebSocket message");
        }
      };

      socket.onclose = () => {
        if (cancelled) return;
        setConnectionState("reconnecting");

        reconnectTimerRef.current = window.setTimeout(() => {
          reconnectDelay = Math.min(
            reconnectDelay * 2,
            10000
          );

          connect();
        }, reconnectDelay);
      };

      socket.onerror = () => {
        socket.close();
      };
    }

    setConnectionState("connecting");
    connect();

    return () => {
      cancelled = true;

      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }

      if (socketRef.current) {
        socketRef.current.close();
        socketRef.current = null;
      }
    };
  }, [match?.id, selectedMatchId]);

  // Chat polling fallback and history synchronization.
  useEffect(() => {
    if (!match || match.id !== selectedMatchId) return;

    loadChat();

    const timer = window.setInterval(() => {
      loadChat();
    }, 5000);

    return () => {
      window.clearInterval(timer);
    };
  }, [match?.id, selectedMatchId]);

  async function login(event: React.FormEvent) {
    event.preventDefault();

    try {
      const endpoint = isSignup ? "signup" : "login";

      const response = await fetch(
        `${API}/api/auth/${endpoint}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify(
            isSignup
              ? { name, email, password }
              : { email, password }
          )
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setNotice(
          data.message ||
          data.error ||
          "Authentication failed"
        );
        return;
      }

      localStorage.setItem("token", data.token);
      setToken(data.token);

      setUserRole(data.user.role);
      localStorage.setItem("userRole", data.user.role);

      setPassword("");
      setName("");
      setShowLogin(false);
      setIsSignup(false);

      setNotice(
        isSignup
          ? "Account created successfully! Welcome to Krikbuzz."
          : `Welcome, ${data.user.name}`
      );

    } catch {
      setNotice(
        "Authentication failed. Check your API server."
      );
    }
  }

  function logout() {
    localStorage.removeItem("userRole");
    localStorage.removeItem("token");

    setUserRole("");
    setToken("");

    setNotice("Logged out successfully");
  }

  async function sendChat(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (
      !token ||
      !match ||
      !matchIsLive ||
      !chatText.trim()
    ) {
      return;
    }

    try {
      const response = await fetch(
        `${API}/api/matches/${match.id}/chat`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            text: chatText
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setNotice(
          data.message ||
          data.error ||
          "Could not send message"
        );
        return;
      }

      setChatText("");

      // The WebSocket broadcasts the new message.
      // Polling remains as a fallback.
      loadChat();

    } catch {
      setNotice("Could not connect to the chat service.");
    }
  }

  async function askMatch(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (!match || !question.trim()) return;

    setAsking(true);
    setAnswer("");
    setAnswerSnapshotSeq(null);
    try {
      const response = await fetch(
        `${API}/api/matches/${match.id}/ask`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            question
          })
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setAnswer(
          data.answer ||
          data.error ||
          "Could not answer this question."
        );
        return;
      }

      setAnswer(
        data.answer || "No answer available"
      );
      if (typeof data.snapshotSeq === "number") {
        setAnswerSnapshotSeq(data.snapshotSeq);
        if (data.snapshotSeq > scoreSeqRef.current && typeof data.innings === "number") {
          void refreshScoreboard(match.id, data.innings);
        }
      }

    } catch {
      setAnswer(
        "Could not connect to match intelligence."
      );
    } finally {
      setAsking(false);
    }
  }

  async function submitPrediction(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();

    if (!token || !match || !matchIsLive) return;

    try {
      const response = await fetch(
        `${API}/api/matches/${match.id}/predictions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            innings: match.currentInnings,
            over: nextPredictionOver,
            bucket
          })
        }
      );

      const data = await response.json();

      if (response.ok) {
        setNotice(
          "Prediction saved! Points will be added after the over is completed."
        );
      } else {
        setNotice(
          data.message ||
          data.error ||
          "Prediction failed"
        );
      }

    } catch {
      setNotice("Could not submit prediction.");
    }
  }

  // Current innings and cycle deliveries.
  const currentInningsBalls = balls.filter(
    ball =>
      ball.innings === match?.currentInnings &&
      ball.inningsCycle === match?.currentInningsCycle
  );

  // Latest over.
  const activeOver = currentInningsBalls.length > 0
    ? Math.max(
      ...currentInningsBalls.map(ball => ball.over)
    )
    : 0;

  const activeOverBalls = currentInningsBalls
    .filter(ball => ball.over === activeOver)
    .sort((a, b) => a.seq - b.seq);

  const legalBallsInOver = activeOverBalls.filter(
    ball => ball.legalDelivery
  ).length;

  const recentBalls = [...activeOverBalls].reverse();

  // Prediction over calculation.
  const legalBallsInInnings = currentInningsBalls.filter(
    ball => ball.legalDelivery
  ).length;

  const currentOver = Math.floor(
    legalBallsInInnings / 6
  );

  const currentOverStarted = currentInningsBalls.some(
    ball => ball.over === currentOver
  );

  const nextPredictionOver = currentOverStarted
    ? currentOver + 1
    : currentOver;

  const matchIsLive = match?.status === "LIVE";

  const battingTeam = match
    ? match.currentInnings === 1
      ? match.teamA
      : match.teamB
    : "";

  const bowlingTeam = match
    ? match.currentInnings === 1
      ? match.teamB
      : match.teamA
    : "";

  // Login page.
  if (showLogin) {
    return (
      <main className="login-page">
        <div className="login-decoration login-decoration-one" />
        <div className="login-decoration login-decoration-two" />

        <a
          className="brand login-brand"
          href="#"
          onClick={event => {
            event.preventDefault();
            setShowLogin(false);
          }}
        >
          <span className="brand-icon">K</span>
          KRIKBUZZ<span className="brand-accent">LIVE</span>
        </a>

        <section className="login-card">
          <div className="login-symbol">K</div>

          <span className="eyebrow">
            WELCOME TO THE FAN ZONE
          </span>

          <h1>
            {isSignup
              ? "Join the fan zone."
              : "Every fan has a seat."}
          </h1>

          <p className="login-description">
            {isSignup
              ? "Create your account to predict overs, earn points and join conversations."
              : "Sign in to predict overs, join conversations and be part of every moment."}
          </p>

          <form
            onSubmit={login}
            className="stack-form login-form"
          >
            <label htmlFor="login-email">
              Email address
            </label>

            <input
              id="login-email"
              type="email"
              value={email}
              onChange={event => setEmail(event.target.value)}
              placeholder="Enter your email"
              required
            />

            {isSignup && (
              <>
                <label htmlFor="signup-name">
                  Full name
                </label>

                <input
                  id="signup-name"
                  value={name}
                  onChange={event => setName(event.target.value)}
                  placeholder="Enter your name"
                  required
                />
              </>
            )}

            <label htmlFor="login-password">
              Password
            </label>

            <input
              id="login-password"
              type="password"
              value={password}
              onChange={event => setPassword(event.target.value)}
              placeholder="Enter your password"
              required
            />

            <button className="primary-btn login-submit">
              {isSignup
                ? "Create account"
                : "Sign in to Krikbuzz"}
            </button>
          </form>

          <div className="login-bottom">
            <span>
              {isSignup
                ? "Already have an account?"
                : "New to Krikbuzz?"}
            </span>

            <button
              type="button"
              onClick={() => {
                setIsSignup(!isSignup);
                setNotice("");
              }}
            >
              {isSignup ? "Sign in" : "Create account"}
            </button>
          </div>

          <div
            className="login-bottom"
            style={{
              borderTop: 0,
              marginTop: 0,
              paddingTop: 8
            }}
          >
            <button
              type="button"
              onClick={() => setShowLogin(false)}
            >
              ← Back to live match
            </button>
          </div>
        </section>

        <p className="login-footer">
          KRIKBUZZ LIVE · BUILT FOR CRICKET FANS
        </p>

        {notice && (
          <div className="notice login-notice" role="status" aria-live="polite">
            {notice}
            <button type="button" className="notice-dismiss" aria-label="Dismiss notification" onClick={() => setNotice("")}>×</button>
          </div>
        )}
      </main>
    );
  }

  if (!match && initialLoading) {
    return (
      <main className="loading">
        <span className="loading-mark">K</span>
        Connecting to Krikbuzz Live...
      </main>
    );
  }

  if (!match) {
    return (
      <main className="loading" role="status" aria-live="polite">
        {notice || "No matches available."}
      </main>
    );
  }

  return (
    <main className="app">
      <header className="topbar">
        <a className="brand" href="#home">
          <span className="brand-icon">K</span>
          KRIKBUZZ<span className="brand-accent">LIVE</span>
        </a>

        <nav>
          <a className="active" href="#score">Live</a>
          <a href="#feed">Commentary</a>
          <a href="#predictions">Predictions</a>
          <a href="#chat">Fan Zone</a>
        </nav>

        {token ? (
          <button
            className="login-btn"
            onClick={logout}
          >
            {userRole === "ADMIN"
              ? "Admin Account · Logout"
              : "Fan Account · Logout"}
          </button>
        ) : (
          <button
            className="login-btn"
            onClick={() => setShowLogin(true)}
          >
            Login ↗
          </button>
        )}
      </header>

      {notice && (
        <div className="notice" role="status" aria-live="polite">
          {notice}
          <button type="button" className="notice-dismiss" aria-label="Dismiss notification" onClick={() => setNotice("")}>×</button>
        </div>
      )}

      {wicketToast && (
        <div className="wicket-toast" role="alert" aria-live="assertive" data-testid="wicket-toast">
          <span>{wicketToast.text}</span>
          <button
            type="button"
            aria-label="Dismiss wicket notification"
            onClick={() => {
              if (wicketToastTimerRef.current !== null) window.clearTimeout(wicketToastTimerRef.current);
              wicketToastTimerRef.current = null;
              setWicketToast(null);
            }}
          >
            ×
          </button>
        </div>
      )}

      <section className="hero-heading" id="home">
        <div>
          <div className="eyebrow">
            <span className="live-dot" />
            LIVE MATCH CENTRE
          </div>

          <h1>
            Cricket, closer<br />
            <span>than ever.</span>
          </h1>

          <p>
            Every ball. Every moment. Every fan.
          </p>
        </div>

        <div className="match-label">
          <span>
            <i className="live-dot" />
            {matchIsLive ? "LIVE NOW" : "COMPLETED"}
          </span>

          <strong>{match.title}</strong>
          <small>
            {match.teamA} vs {match.teamB}
          </small>

          <select
            aria-label="Select match"
            value={match.id}
            onChange={event =>
              selectMatch(event.target.value)
            }
          >
            {matches.map(item => (
              <option key={item.id} value={item.id}>
                {item.title} ({item.status})
              </option>
            ))}
          </select>
        </div>
      </section>

      {userRole === "ADMIN" && (
        <section className="admin-match-panel">
          <button
            className="login-btn"
            onClick={() =>
              setShowCreateMatch(!showCreateMatch)
            }
          >
            {showCreateMatch
              ? "Cancel"
              : "+ Create New Match"}
          </button>

          {showCreateMatch && (
            <form
              onSubmit={createMatch}
              className="create-match-form"
            >
              <input
                type="text"
                aria-label="Team A"
                placeholder="Team A"
                value={newTeamA}
                onChange={event =>
                  setNewTeamA(event.target.value)
                }
                required
              />

              <input
                type="text"
                aria-label="Team B"
                placeholder="Team B"
                value={newTeamB}
                onChange={event =>
                  setNewTeamB(event.target.value)
                }
                required
              />

              <input
                type="text"
                aria-label="Match title (optional)"
                placeholder="Match title (optional)"
                value={newMatchTitle}
                onChange={event =>
                  setNewMatchTitle(event.target.value)
                }
              />
              <label htmlFor="match-overs">Match Overs</label>

              <select
                id="match-overs"
                value={newOversOption}
                onChange={event => setNewOversOption(event.target.value)}
              >
                <option value="10">10 Overs</option>
                <option value="20">20 Overs</option>
                <option value="50">50 Overs</option>
                <option value="Custom">Custom</option>
              </select>

              {newOversOption === "Custom" && (
                <input
                  type="number"
                  aria-label="Custom match overs"
                  placeholder="Enter overs (1–50)"
                  min="1"
                  max="50"
                  step="1"
                  value={customOvers}
                  onChange={event => setCustomOvers(event.target.value)}
                  required
                />
              )}

              <button
                type="submit"
                className="login-btn"
              >
                Start Match
              </button>
            </form>
          )}
        </section>
      )}

      {/* SCOREBOARD */}
      <section className="score-card" id="score">
        <div className="score-top">
          <span>
            <i className="live-dot" />
            {matchIsLive ? "LIVE SCORE" : "FINAL SCORE"}
          </span>

          <span>
            INNINGS {match.currentInnings}
          </span>
        </div>

        <div className="teams">
          <div className="team">
            <span className="team-icon">🏏</span>
            <h2>{battingTeam}</h2>
            <small>Batting team</small>
          </div>

          <div className="main-score" aria-label="Current score">
            <strong aria-live="polite" aria-atomic="true">
              {score
                ? `${score.runs}/${score.wickets}`
                : "--/--"}
            </strong>

            <span>
              {score?.overs || "0.0"} overs
            </span>
          </div>

          {score?.target != null && (
            <div className="score-stats">
              <div>
                <span>Target</span>
                <strong>{score.target}</strong>
              </div>

              <div>
                <span>Runs Required</span>
                <strong>{score.runsRequired}</strong>
              </div>

              <div>
                <span>Balls Remaining</span>
                <strong>{score.ballsRemaining}</strong>
              </div>
            </div>
          )}

          {score?.result && (
            <div className="answer-box">
              <span>FINAL MATCH RESULT</span>
              <strong>{score.result}</strong>
            </div>
          )}

          <div className="team">
            <span className="team-icon">🏏</span>
            <h2>{bowlingTeam}</h2>
            <small>Bowling team</small>
          </div>
        </div>

        <div className="score-stats">
          <div>
            <span>Run rate</span>
            <strong>
              {score?.runRate?.toFixed(2) || "0.00"}
            </strong>
          </div>

          <div>
            <span>Overs</span>
            <strong>{score?.overs || "0.0"}</strong>
          </div>

          <div>
            <span>Wickets</span>
            <strong>{score?.wickets ?? 0}</strong>
          </div>

          <div>
            <span>Status</span>
            <strong
              className={
                matchIsLive
                  ? "live-text"
                  : "completed-text"
              }
            >
              {matchIsLive ? "● LIVE" : "COMPLETED"}
            </strong>
          </div>
        </div>
      </section>

      {/* COMMENTARY AND FAN FEATURES */}
      <section className="content-grid">
        <div
          className="panel commentary-panel"
          id="feed"
        >
          <div className="panel-heading">
            <div>
              <span className="eyebrow">
                BALL BY BALL
              </span>
              <h2>Live commentary</h2>
              <span className="connection-state" role="status" aria-live="polite">
                {connectionState === "connected" ? "WebSocket connected" : connectionState === "reconnecting" ? "Reconnecting to live updates…" : "Connecting to live updates…"}
              </span>
            </div>

            <span className="live-pill">
              {matchIsLive ? "● LIVE" : "COMPLETED"}
            </span>
          </div>

          <div className="recent-over">
            <span>
              OVER {activeOver + 1} · RECENT DELIVERIES
            </span>

            <div className="ball-list">
              {recentBalls.map(ball => (
                <div
                  className={`ball ${ball.wickets > 0
                    ? "wicket"
                    : ball.totalRuns === 4 ||
                      ball.totalRuns === 6
                      ? "boundary"
                      : ""
                    }`}
                  key={ball.seq}
                >
                  {ball.wickets > 0
                    ? "W"
                    : ball.extraType
                      ? `${ball.totalRuns}${formatExtraAbbreviation(ball.extraType)}`
                      : ball.totalRuns}
                </div>
              ))}

              {recentBalls.length === 0 && (
                <span className="muted">
                  Waiting for deliveries...
                </span>
              )}
            </div>

            <p className="fine-print">
              {legalBallsInOver}/6 legal balls completed
            </p>
          </div>

          <div className="feed-list" role="log" aria-label="Ball-by-ball commentary" aria-live="polite" aria-relevant="additions text">
            {activeOverBalls.length > 0 ? (
              <section className="over-group">
                <div className="over-heading">
                  <span>OVER {activeOver + 1}</span>

                  <span>
                    {activeOverBalls.length} deliveries ·{" "}
                    {legalBallsInOver}/6 legal
                  </span>
                </div>

                {[...activeOverBalls]
                  .reverse()
                  .map(ball => (
                    <article
                      className="feed-item"
                      key={ball.seq}
                    >
                      <span className="feed-over">
                        {formatBallNotation(ball.over, ball.ballInOver)}
                      </span>

                      <div>
                        <strong>
                          {ball.bowler} to {ball.batter}
                        </strong>

                        <p>
                          {ball.commentary ||
                            `${ball.totalRuns} run(s) from the delivery.`}
                        </p>

                        {ball.extraType && (
                          <span className="extra-label">
                            {formatExtraType(ball.extraType)}
                          </span>
                        )}
                      </div>

                      <b
                        className={
                          ball.wickets > 0
                            ? "result-wicket"
                            : ball.extraType
                              ? "result-extra"
                              : ""
                        }
                      >
                        {ball.wickets > 0
                          ? "W"
                          : `+${ball.totalRuns}`}
                      </b>
                    </article>
                  ))}
              </section>
            ) : (
              <p className="muted">
                Waiting for live commentary...
              </p>
            )}
          </div>
        </div>

        <div className="side-column">
          {/* PREDICTIONS */}
          <section
            className="panel"
            id="predictions"
          >
            <div className="panel-heading">
              <div>
                <span className="eyebrow">
                  FAN CHALLENGE
                </span>
                <h2>Predict the over</h2>
              </div>

              <span className="panel-icon">🎯</span>
            </div>

            {token && matchIsLive ? (
              <form
                onSubmit={submitPrediction}
                className="stack-form"
              >
                <div className="prediction-over-label">
                  <span>Predicting for</span>
                  <strong>
                    Over {nextPredictionOver + 1}
                  </strong>
                </div>

                <span id="prediction-runs-label" className="choice-label">How many runs?</span>

                <div className="choice-row" role="group" aria-labelledby="prediction-runs-label">
                  {["0-5", "6-10", "11+"].map(item => (
                    <button
                      type="button"
                      className={
                        bucket === item
                          ? "choice selected"
                          : "choice"
                      }
                      aria-pressed={bucket === item}
                      onClick={() => setBucket(item)}
                      key={item}
                    >
                      {item}
                    </button>
                  ))}
                </div>

                <button className="primary-btn">
                  Submit prediction
                </button>
              </form>
            ) : (
              <div className="locked-message">
                <span>🔒</span>

                <p>
                  {!matchIsLive
                    ? "Predictions are closed because this match is completed."
                    : "Sign in to predict the next over and earn points."}
                </p>

                {!token && matchIsLive && (
                  <button
                    className="text-btn"
                    onClick={() => setShowLogin(true)}
                  >
                    Login to participate →
                  </button>
                )}
              </div>
            )}

            <p className="fine-print">
              10 points for exact predictions · 3 for adjacent
            </p>
          </section>

          {/* ASK THE MATCH */}
          <section className="panel" id="ask">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">
                  MATCH INTELLIGENCE
                </span>
                <h2>Ask the match</h2>
              </div>

              <span className="panel-icon">✦</span>
            </div>

            <form
              onSubmit={askMatch}
              className="stack-form"
            >
              <label className="sr-only" htmlFor="match-question">Ask a question about this match</label>
              <input
                id="match-question"
                value={question}
                onChange={event =>
                  setQuestion(event.target.value)
                }
                placeholder="What's the current run rate?"
                required
              />

              <button className="primary-btn" disabled={asking}>
                {asking ? "Checking match data…" : "Ask question"}
              </button>
            </form>

            {answer && (
              <div className="answer-box" role="status" aria-live="polite">
                <span>✦ MATCH ANSWER</span>
                {answer}
                {answerSnapshotSeq !== null && (
                  <small>Based on the consistent stored snapshot through ball #{answerSnapshotSeq}.</small>
                )}
              </div>
            )}

            <p className="fine-print">
              Answers use recorded match statistics.
            </p>
          </section>
        </div>
      </section>

      {/* LEADERBOARD */}
      <section
        className="panel leaderboard-panel"
        id="leaderboard"
      >
        <div className="panel-heading">
          <div>
            <span className="eyebrow">
              FAN RANKINGS
            </span>
            <h2>Leaderboard</h2>
          </div>

          <span className="panel-icon">🏆</span>
        </div>

        {leaderboard.length > 0 ? (
          <div className="leaderboard-list">
            {leaderboard.map(entry => (
              <div
                className="leaderboard-entry"
                key={entry.userId}
              >
                <span className="leaderboard-rank">
                  #{entry.rank}
                </span>

                <strong>{entry.name}</strong>

                <span className="leaderboard-points">
                  {entry.points} pts
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">
            No points awarded yet. Complete an over to see the rankings!
          </p>
        )}
      </section>

      {/* FAN CHAT */}
      <section
        className="panel chat-panel"
        id="chat"
      >
        <div className="panel-heading">
          <div>
            <span className="eyebrow">
              COMMUNITY
            </span>
            <h2>Fan zone</h2>
          </div>

          <span className="live-pill">
            {matchIsLive ? "LIVE CHAT" : "MATCH CHAT"}
          </span>
        </div>

        <div className="chat-messages" role="log" aria-label="Fan chat messages" aria-live="polite" aria-relevant="additions">
          {chat.map(message => (
            <div
              className="chat-message"
              key={message.id}
            >
              <strong>
                {message.user?.name || "Fan"}
              </strong>

              <p>{message.text}</p>
            </div>
          ))}

          {chat.length === 0 && (
            <p className="muted">
              No messages yet. Start the conversation!
            </p>
          )}
        </div>

        {token && matchIsLive ? (
          <form
            onSubmit={sendChat}
            className="chat-form"
          >
            <label className="sr-only" htmlFor="chat-message-input">Chat message</label>
            <input
              id="chat-message-input"
              value={chatText}
              onChange={event =>
                setChatText(event.target.value)
              }
              placeholder="Share your thoughts..."
              required
            />

            <button className="primary-btn">
              Send message ↗
            </button>
          </form>
        ) : (
          <div className="chat-login-prompt">
            <span>
              {!matchIsLive
                ? "This match has ended. Chat is read-only."
                : "Sign in to join the conversation."}
            </span>

            {!token && matchIsLive && (
              <button
                className="text-btn"
                onClick={() => setShowLogin(true)}
              >
                Login to participate →
              </button>
            )}
          </div>
        )}
      </section>

      <footer>
        <a className="brand" href="#home">
          <span className="brand-icon">K</span>
          KRIKBUZZ<span className="brand-accent">LIVE</span>
        </a>

        <p>
          Built for cricket fans. Powered by live data.
        </p>
      </footer>
    </main>
  );
}
