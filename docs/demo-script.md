# Demonstration script

This script requires an intentionally configured local/demo PostgreSQL database and a provisioned admin account. It is not a claim that live production behavior was tested.

1. Start the API and Vite frontend with `npm.cmd run dev`.
2. Register a Fan account and log in.
3. Open the live match centre; show the scoreboard and ball feed updating from persisted events.
4. Open the same match in a second browser tab and compare incoming WebSocket events.
5. Disconnect/reconnect one tab (or reload) and show replay after its last sequence.
6. Submit one over prediction. Attempt a duplicate and show its conflict response.
7. Let an over settle and show the leaderboard refresh. For a controlled demonstration, use test fixtures rather than altering production data.
8. Send a normal chat message from one tab and show it in the other. Demonstrate a blocked message and the sixth message within the rate window.
9. Ask a supported question such as “What is the run rate?” then an unsupported one such as “Who is the top scorer?”
10. Resize the browser or use device emulation to inspect the mobile layout and keyboard focus behavior.
11. To show admin functionality, promote a pre-existing demo account using the documented trusted-console procedure, then create a match. Never share its password or token.

WebSocket, database persistence, external provider behavior and responsive rendering should be described only to the level actually observed during the demonstration.
