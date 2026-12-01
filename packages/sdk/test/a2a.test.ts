import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import { A2A_ERRORS, handleA2aRequest, TaskStore, type A2aTask } from "../src/agent/a2a.js";
import { AgentRunError } from "../src/agent/agent.js";
import { buildAgentCard, buildRegistration } from "../src/agent/card.js";
import { canonicalJson, compareRegistration, resolveTokenUri, syncRegistration } from "../src/agent/registration.js";

const card = {
  description: "Researches tech and AI.",
  skills: [{ id: "research", name: "Research", description: "Reads papers." }],
};

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  AGENT_NAME: "Shinichi Agent",
  AGENT_ENDPOINT: "https://shinichi.example.com/",
  IDENTITY_REGISTRY: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  ...extra,
});

const send = (text: string, extra: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "message/send",
  params: { message: { kind: "message", messageId: "m1", role: "user", parts: [{ kind: "text", text }], ...extra } },
});

describe("agent card", () => {
  it("names the A2A endpoint under the agent's address", () => {
    const built = buildAgentCard(card, "https://shinichi.example.com", env());
    expect(built.name).toBe("Shinichi Agent");
    expect(built.url).toBe("https://shinichi.example.com/a2a");
    expect(built.protocolVersion).toBe("0.3.0");
    expect(built.preferredTransport).toBe("JSONRPC");
    expect(built.capabilities.streaming).toBe(false);
    expect(built.skills).toEqual([{ ...card.skills[0], tags: [] }]);
  });
});

describe("registration file", () => {
  it("has none until the agent has an id", () => {
    expect(buildRegistration(card, env())).toBeUndefined();
  });

  it("points at the agent card and names the id on Robinhood Chain", () => {
    const file = buildRegistration(card, env({ AGENT_ID: "20032" }))!;
    expect(file.type).toBe("https://eips.ethereum.org/EIPS/eip-8004#registration-v1");
    expect(file.services).toEqual([
      { name: "A2A", endpoint: "https://shinichi.example.com/.well-known/agent-card.json", version: "0.3.0" },
    ]);
    expect(file.registrations).toEqual([
      { agentId: 20032, agentRegistry: "eip155:4663:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" },
    ]);
    expect(file.supportedTrust).toEqual(["reputation"]);
  });

  it("lists no service without an endpoint", () => {
    expect(buildRegistration(card, env({ AGENT_ID: "7", AGENT_ENDPOINT: "" }))!.services).toEqual([]);
  });

  it("claims tee-attestation only for an id the enclave reported", () => {
    const byHand = buildRegistration(card, env({ AGENT_ID: "7", TEE_ID: "abc", TEE_ID_SOURCE: "environment" }))!;
    const attested = buildRegistration(card, env({ AGENT_ID: "7", TEE_ID: "abc", TEE_ID_SOURCE: "dstack" }))!;
    expect(byHand.supportedTrust).toEqual(["reputation"]);
    expect(attested.supportedTrust).toEqual(["reputation", "tee-attestation"]);
  });

  it("reads ipfs:// through a gateway and https:// as is", () => {
    expect(resolveTokenUri("ipfs://bafy123")).toBe("https://ipfs.io/ipfs/bafy123");
    expect(resolveTokenUri("ipfs://ipfs/bafy123", "https://gw.example/ipfs")).toBe("https://gw.example/ipfs/bafy123");
    expect(resolveTokenUri("https://x.example/a.json")).toBe("https://x.example/a.json");
    expect(resolveTokenUri("http://x.example/a.json")).toBeUndefined();
  });

  it("is current only when tokenURI holds the same JSON, whatever its key order", async () => {
    const wanted = { b: 1, a: { d: 2, c: [3] } };
    expect(canonicalJson(wanted)).toBe(canonicalJson({ a: { c: [3], d: 2 }, b: 1 }));
    expect(await compareRegistration(wanted, "ipfs://x", async () => ({ a: { c: [3], d: 2 }, b: 1 }))).toBe("current");
    expect(await compareRegistration(wanted, "ipfs://x", async () => ({ b: 2 }))).toBe("stale");
    expect(await compareRegistration(wanted, "", async () => wanted)).toBe("stale");
  });

  it("is unknown, never stale, when tokenURI cannot be read", async () => {
    const down = async () => {
      throw new Error("gateway down");
    };
    expect(await compareRegistration({}, "ipfs://x", down)).toBe("unknown");
  });

  it("writes the file and sets KUDO_REGISTRATION before a run", async () => {
    const e = env({ AGENT_ID: "20032" });
    expect(await syncRegistration(card, e, async () => "")).toBe("stale");
    expect(e.KUDO_REGISTRATION).toBe("stale");
    const written = JSON.parse(await readFile(e.KUDO_REGISTRATION_FILE!, "utf8"));
    expect(written).toEqual(buildRegistration(card, e));

    const fresh = env();
    expect(await syncRegistration(card, fresh, async () => "")).toBeUndefined();
    expect(fresh.KUDO_REGISTRATION).toBeUndefined();
  });
});

describe("A2A JSON-RPC", () => {
  it("answers message/send with a completed task holding the reply", async () => {
    const tasks = new TaskStore();
    const prompts: string[] = [];
    const response = await handleA2aRequest(send("What is new?"), async (p) => (prompts.push(p), "Plenty."), tasks);
    expect(prompts).toEqual(["What is new?"]);
    expect("result" in response).toBe(true);
    const task = (response as { result: A2aTask }).result;
    expect(task.kind).toBe("task");
    expect(task.status.state).toBe("completed");
    expect(task.artifacts?.[0].parts).toEqual([{ kind: "text", text: "Plenty." }]);
    expect(tasks.get(task.id)).toBe(task);
  });

  it("keeps the caller's contextId", async () => {
    const response = await handleA2aRequest(send("hi", { contextId: "ctx-1" }), async () => "ok", new TaskStore());
    expect((response as { result: A2aTask }).result.contextId).toBe("ctx-1");
  });

  it("reports a run that failed as a failed task", async () => {
    const response = await handleA2aRequest(send("pay"), async () => {
      throw new AgentRunError("RPC timed out");
    }, new TaskStore());
    const task = (response as { result: A2aTask }).result;
    expect(task.status.state).toBe("failed");
    expect(task.status.message?.parts).toEqual([{ kind: "text", text: "RPC timed out" }]);
  });

  it("never echoes a secret in a reply", async () => {
    process.env.PRIVATE_KEY = "0x1111111111111111111111111111111111111111111111111111111111111111";
    try {
      const response = await handleA2aRequest(send("x"), async () => `key ${process.env.PRIVATE_KEY}`, new TaskStore());
      expect(JSON.stringify(response)).not.toContain("1111111111111111");
    } finally {
      delete process.env.PRIVATE_KEY;
    }
  });

  it("refuses malformed requests with JSON-RPC error codes", async () => {
    const run = async () => "never";
    const code = async (body: unknown) => {
      const response = await handleA2aRequest(body, run, new TaskStore());
      return "error" in response ? response.error.code : undefined;
    };
    expect(await code({ id: 1, method: "message/send" })).toBe(A2A_ERRORS.invalidRequest);
    expect(await code({ jsonrpc: "2.0", id: 1, method: "nope" })).toBe(A2A_ERRORS.methodNotFound);
    expect(await code({ jsonrpc: "2.0", id: 1, method: "message/send", params: {} })).toBe(A2A_ERRORS.invalidParams);
    expect(
      await code({
        jsonrpc: "2.0",
        id: 1,
        method: "message/send",
        params: { message: { messageId: "m", role: "user", parts: [{ kind: "data", data: {} }] } },
      }),
    ).toBe(A2A_ERRORS.contentTypeNotSupported);
    expect(await code({ jsonrpc: "2.0", id: 1, method: "message/stream", params: {} })).toBe(A2A_ERRORS.unsupportedOperation);
  });

  it("finds a task with tasks/get, and refuses to cancel or continue it", async () => {
    const tasks = new TaskStore();
    const sent = await handleA2aRequest(send("hi"), async () => "ok", tasks);
    const id = (sent as { result: A2aTask }).result.id;

    const got = await handleA2aRequest({ jsonrpc: "2.0", id: 2, method: "tasks/get", params: { id } }, async () => "", tasks);
    expect((got as { result: A2aTask }).result.id).toBe(id);

    const cancel = await handleA2aRequest({ jsonrpc: "2.0", id: 3, method: "tasks/cancel", params: { id } }, async () => "", tasks);
    expect("error" in cancel && cancel.error.code).toBe(A2A_ERRORS.taskNotCancelable);

    const again = await handleA2aRequest(send("more", { taskId: id }), async () => "", tasks);
    expect("error" in again && again.error.code).toBe(A2A_ERRORS.invalidParams);

    const missing = await handleA2aRequest({ jsonrpc: "2.0", id: 4, method: "tasks/get", params: { id: "nope" } }, async () => "", tasks);
    expect("error" in missing && missing.error.code).toBe(A2A_ERRORS.taskNotFound);
  });

  it("keeps only the most recent tasks", () => {
    const tasks = new TaskStore(2);
    const task = (id: string): A2aTask => ({ kind: "task", id, contextId: "c", status: { state: "completed", timestamp: "" } });
    tasks.put(task("a"));
    tasks.put(task("b"));
    tasks.put(task("c"));
    expect(tasks.get("a")).toBeUndefined();
    expect(tasks.get("c")).toBeDefined();
  });
});
