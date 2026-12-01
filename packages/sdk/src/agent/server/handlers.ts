/** What each endpoint does. */
import type { IncomingMessage, ServerResponse } from "node:http";

import { handleA2aRequest, A2A_ERRORS, type TaskStore } from "../a2a.js";
import { AgentRunError } from "../agent.js";
import { agentEndpoint, buildAgentCard, type AgentCardOptions } from "../card.js";
import { redact } from "../log.js";
import { allowLongRun, readBody, sendJson } from "./http.js";

export function health(_request: IncomingMessage, response: ServerResponse): void {
  sendJson(response, 200, { ok: true });
}

/**
 * GET /identity — who this agent is and where its attestation can be checked.
 *
 * `attestation` is null outside a TEE. Note that this answer comes from the
 * agent itself, so it is a pointer, not proof: the Trust Center page is where
 * the claim is actually checked, independently of us.
 */
export function identity(_request: IncomingMessage, response: ServerResponse): void {
  sendJson(response, 200, {
    name: process.env.AGENT_NAME?.trim() || null,
    agentId: process.env.AGENT_ID?.trim() || null,
    teeId: process.env.TEE_ID?.trim() || null,
    attestation: process.env.TEE_TRUST_URL?.trim() || null,
    // False for a hand-set TEE_ID: the report exists, but describes another app.
    attested: process.env.TEE_ID_SOURCE?.trim() === "dstack",
  });
}

export function notFound(_request: IncomingMessage, response: ServerResponse): void {
  sendJson(response, 404, {
    error: "Not found. Try GET /.well-known/agent-card.json, POST /a2a, POST /message, GET /identity or GET /health.",
  });
}

/** POST /message  {"message": "..."}  ->  {"response": "..."}. `run` does one agent run. */
export async function message(
  request: IncomingMessage,
  response: ServerResponse,
  run: (prompt: string) => Promise<string>,
): Promise<void> {
  let body: unknown;
  try {
    body = JSON.parse(await readBody(request));
  } catch (error) {
    return sendJson(response, 400, {
      error: error instanceof Error ? error.message : "Invalid JSON body.",
    });
  }

  const text = (body as { message?: unknown } | null)?.message;
  if (typeof text !== "string" || !text.trim()) {
    return sendJson(response, 400, { error: 'Body must be {"message": "<text>"}.' });
  }

  try {
    allowLongRun(request, response);
    sendJson(response, 200, { response: redact(await run(text.trim())) });
  } catch (error) {
    const reason = redact(error instanceof Error ? error.message : String(error));
    console.error(`POST /message failed: ${reason}`);

    // A run that started and ended badly is the agent's failure (502); anything
    // else is ours (500).
    sendJson(response, error instanceof AgentRunError ? 502 : 500, { error: reason });
  }
}

/**
 * Where this agent is reachable: AGENT_ENDPOINT, else the host the request
 * came in on (behind a proxy, the scheme it reports).
 */
function baseUrl(request: IncomingMessage): string {
  const configured = agentEndpoint();
  if (configured) return configured;
  const forwarded = request.headers["x-forwarded-proto"];
  const scheme = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim() || "http";
  return `${scheme}://${request.headers.host ?? "localhost"}`;
}

/** GET /.well-known/agent-card.json — the A2A agent card. */
export function agentCard(request: IncomingMessage, response: ServerResponse, card: AgentCardOptions): void {
  sendJson(response, 200, buildAgentCard(card, baseUrl(request)));
}

/** POST /a2a — A2A over JSON-RPC 2.0 (see a2a.ts). Protocol errors are JSON-RPC errors, always with status 200. */
export async function a2a(
  request: IncomingMessage,
  response: ServerResponse,
  run: (prompt: string) => Promise<string>,
  tasks: TaskStore,
): Promise<void> {
  let body: unknown;
  try {
    body = JSON.parse(await readBody(request));
  } catch (error) {
    return sendJson(response, 200, {
      jsonrpc: "2.0",
      id: null,
      error: { code: A2A_ERRORS.parse, message: error instanceof Error ? error.message : "Invalid JSON body." },
    });
  }

  allowLongRun(request, response);
  sendJson(response, 200, await handleA2aRequest(body, run, tasks));
}
