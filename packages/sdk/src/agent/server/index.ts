/**
 * The HTTP endpoint.
 *
 *   GET  /.well-known/agent-card.json   the A2A agent card
 *   POST /a2a        A2A over JSON-RPC 2.0: message/send, tasks/get, tasks/cancel
 *   POST /message    {"message": "..."}  ->  {"response": "..."}
 *   GET  /identity   name, agentId and where to verify the TEE
 *   GET  /health
 *
 *   port   startAgent's `port`, else PORT, else 3000
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { TaskStore } from "../a2a.js";
import { A2A_PATH, AGENT_CARD_PATH, type AgentCardOptions } from "../card.js";
import { a2a, agentCard, health, identity, message, notFound } from "./handlers.js";

const DEFAULT_PORT = 3000;

export interface RunningServer {
  port: number;
  /** Stops accepting new connections. Requests in flight are left to finish. */
  close(): void;
}

/** Starts the endpoint. `run` does one agent run, for POST /a2a and POST /message. */
export function startServer(
  run: (prompt: string) => Promise<string>,
  card: AgentCardOptions,
  port?: number,
): RunningServer {
  const listenOn = port ?? Number(process.env.PORT?.trim() || DEFAULT_PORT);
  const tasks = new TaskStore();

  const routes = [
    { method: "GET", path: "/health", handle: health },
    { method: "GET", path: "/identity", handle: identity },
    {
      method: "GET",
      path: AGENT_CARD_PATH,
      handle: (request: IncomingMessage, response: ServerResponse) => agentCard(request, response, card),
    },
    {
      method: "POST",
      path: A2A_PATH,
      handle: (request: IncomingMessage, response: ServerResponse) => a2a(request, response, run, tasks),
    },
    {
      method: "POST",
      path: "/message",
      handle: (request: IncomingMessage, response: ServerResponse) => message(request, response, run),
    },
  ];

  function route(request: IncomingMessage, response: ServerResponse): void {
    const match = routes.find(
      (candidate) => candidate.method === request.method && candidate.path === request.url?.split("?")[0],
    );
    // Handlers may be async; nothing awaits them, so an unhandled rejection
    // would be invisible. Each handler owns its own error reporting.
    void (match ? match.handle(request, response) : notFound(request, response));
  }

  const server = createServer(route);
  server.listen(listenOn, () => console.log(`listening on :${listenOn}`));

  return {
    port: listenOn,
    close: () => server.close(),
  };
}
