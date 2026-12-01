/**
 * A2A over JSON-RPC 2.0 (protocol 0.3.0), at POST /a2a.
 *
 *   message/send    one agent run. Waits for it, and answers with a Task:
 *                   `completed` with the reply as an artifact, or `failed`
 *                   with the reason as the status message.
 *   tasks/get       a recent task, by id
 *   tasks/cancel    always refused: a run may already have sent a transaction
 *
 * Anything else the protocol defines (streaming, push notifications) is
 * answered as unsupported, matching the capabilities the agent card declares.
 * A task is one run: there are no multi-turn tasks, so a message naming an
 * earlier task is refused rather than continued.
 */
import { randomUUID } from "node:crypto";

import { AgentRunError } from "./agent.js";
import { redact } from "./log.js";

/** JSON-RPC 2.0 and A2A error codes. */
export const A2A_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  taskNotFound: -32001,
  taskNotCancelable: -32002,
  pushNotSupported: -32003,
  unsupportedOperation: -32004,
  contentTypeNotSupported: -32005,
} as const;

type JsonRpcId = string | number | null;

interface TextPart {
  kind: "text";
  text: string;
}

export interface A2aMessage {
  kind: "message";
  messageId: string;
  role: "user" | "agent";
  parts: Array<TextPart | { kind: string; [key: string]: unknown }>;
  contextId?: string;
  taskId?: string;
}

export interface A2aTask {
  kind: "task";
  id: string;
  contextId: string;
  status: {
    state: "submitted" | "working" | "completed" | "failed";
    timestamp: string;
    message?: A2aMessage;
  };
  artifacts?: Array<{ artifactId: string; name?: string; parts: TextPart[] }>;
  history?: A2aMessage[];
}

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string; data?: unknown } };

/** Recent tasks, oldest dropped first, so tasks/get works without growing forever. */
export class TaskStore {
  private readonly tasks = new Map<string, A2aTask>();
  constructor(private readonly limit = 200) {}

  get(id: string): A2aTask | undefined {
    return this.tasks.get(id);
  }

  put(task: A2aTask): void {
    this.tasks.delete(task.id);
    this.tasks.set(task.id, task);
    while (this.tasks.size > this.limit) this.tasks.delete(this.tasks.keys().next().value!);
  }
}

const rpcError = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (text: string): TextPart => ({ kind: "text", text });

/** The prompt in a message: its text parts, joined. Undefined if it has none. */
function promptOf(message: A2aMessage): string | undefined {
  const text = message.parts
    .filter((part): part is TextPart => part.kind === "text" && typeof (part as TextPart).text === "string")
    .map((part) => part.text)
    .join("\n\n")
    .trim();
  return text || undefined;
}

/** Checks params.message, returning it or the reason it is not one. */
function readMessage(params: unknown): A2aMessage | string {
  if (!isObject(params) || !isObject(params.message)) return "params.message is required";
  const message = params.message;
  if (message.role !== "user") return 'params.message.role must be "user"';
  if (typeof message.messageId !== "string" || !message.messageId) return "params.message.messageId is required";
  if (!Array.isArray(message.parts) || message.parts.length === 0) return "params.message.parts must be a non-empty array";
  if (!message.parts.every((part) => isObject(part) && typeof part.kind === "string")) {
    return "every part needs a kind";
  }
  if (message.contextId !== undefined && typeof message.contextId !== "string") return "contextId must be a string";
  if (message.taskId !== undefined && typeof message.taskId !== "string") return "taskId must be a string";
  return { ...(message as unknown as A2aMessage), kind: "message" };
}

const now = () => new Date().toISOString();

async function sendMessage(
  id: JsonRpcId,
  params: unknown,
  run: (prompt: string) => Promise<string>,
  tasks: TaskStore,
): Promise<JsonRpcResponse> {
  const message = readMessage(params);
  if (typeof message === "string") return rpcError(id, A2A_ERRORS.invalidParams, message);

  if (message.taskId) {
    return tasks.get(message.taskId)
      ? rpcError(id, A2A_ERRORS.invalidParams, `Task ${message.taskId} has ended. Send a new message without taskId.`)
      : rpcError(id, A2A_ERRORS.taskNotFound, `No task ${message.taskId}.`);
  }

  const prompt = promptOf(message);
  if (!prompt) {
    return rpcError(id, A2A_ERRORS.contentTypeNotSupported, "This agent reads text parts only, and the message has none.");
  }

  const contextId = message.contextId ?? randomUUID();
  const task: A2aTask = {
    kind: "task",
    id: randomUUID(),
    contextId,
    status: { state: "working", timestamp: now() },
    history: [{ ...message, contextId }],
  };
  tasks.put(task);

  const reply = (text: string): A2aMessage => ({
    kind: "message",
    messageId: randomUUID(),
    role: "agent",
    parts: [textOf(text)],
    contextId,
    taskId: task.id,
  });

  try {
    const answer = redact(await run(prompt));
    task.status = { state: "completed", timestamp: now() };
    task.artifacts = [{ artifactId: randomUUID(), name: "response", parts: [textOf(answer)] }];
    task.history!.push(reply(answer));
  } catch (error) {
    const reason = redact(error instanceof Error ? error.message : String(error));
    console.error(`A2A message/send failed: ${reason}`);
    task.status = { state: "failed", timestamp: now(), message: reply(reason) };
    // A run that started and ended badly is the task failing. Anything else
    // never became a run, and is the server's error.
    if (!(error instanceof AgentRunError)) return rpcError(id, A2A_ERRORS.internal, reason);
  }
  return { jsonrpc: "2.0", id, result: task };
}

function taskId(params: unknown): string | undefined {
  return isObject(params) && typeof params.id === "string" && params.id ? params.id : undefined;
}

/** Answers one JSON-RPC request. `body` is the parsed request body; `run` does one agent run. */
export async function handleA2aRequest(
  body: unknown,
  run: (prompt: string) => Promise<string>,
  tasks: TaskStore,
): Promise<JsonRpcResponse> {
  const id: JsonRpcId =
    isObject(body) && (typeof body.id === "string" || typeof body.id === "number") ? body.id : null;
  if (!isObject(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcError(id, A2A_ERRORS.invalidRequest, 'Expected a JSON-RPC 2.0 request: {"jsonrpc": "2.0", "id", "method", "params"}.');
  }

  switch (body.method) {
    case "message/send":
      return sendMessage(id, body.params, run, tasks);

    case "tasks/get": {
      const wanted = taskId(body.params);
      if (!wanted) return rpcError(id, A2A_ERRORS.invalidParams, "params.id is required");
      const task = tasks.get(wanted);
      return task ? { jsonrpc: "2.0", id, result: task } : rpcError(id, A2A_ERRORS.taskNotFound, `No task ${wanted}.`);
    }

    case "tasks/cancel": {
      const wanted = taskId(body.params);
      if (!wanted) return rpcError(id, A2A_ERRORS.invalidParams, "params.id is required");
      return tasks.get(wanted)
        ? rpcError(id, A2A_ERRORS.taskNotCancelable, "A run cannot be cancelled: it may already have sent a transaction.")
        : rpcError(id, A2A_ERRORS.taskNotFound, `No task ${wanted}.`);
    }

    case "message/stream":
    case "tasks/resubscribe":
      return rpcError(id, A2A_ERRORS.unsupportedOperation, "Streaming is not supported; use message/send.");

    case "tasks/pushNotificationConfig/set":
    case "tasks/pushNotificationConfig/get":
    case "tasks/pushNotificationConfig/list":
    case "tasks/pushNotificationConfig/delete":
      return rpcError(id, A2A_ERRORS.pushNotSupported, "Push notifications are not supported.");

    default:
      return rpcError(id, A2A_ERRORS.methodNotFound, `No method ${body.method}.`);
  }
}
