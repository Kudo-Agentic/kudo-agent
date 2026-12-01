/**
 * Who this agent says it is, in the two standard shapes:
 *
 *   the A2A agent card          served live at /.well-known/agent-card.json
 *   the ERC-8004 registration   pinned to IPFS, what the agent's tokenURI names
 *
 * The registration file points at the card, and the card names the URL that
 * takes A2A requests, so anyone holding an agent id can find and call the agent.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { networks } from "../networks.js";
import { PACKAGE_DIR } from "./paths.js";

/** The A2A protocol version this runtime speaks. */
export const A2A_PROTOCOL_VERSION = "0.3.0";

/** Paths on the agent's HTTP server. */
export const AGENT_CARD_PATH = "/.well-known/agent-card.json";
export const A2A_PATH = "/a2a";

const REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

/** One thing the agent can be asked to do, as the A2A card lists it. */
export interface AgentSkill {
  id: string;
  name: string;
  description: string;
  tags?: string[];
  /** Requests that show what to ask for. */
  examples?: string[];
}

/** What the agent says about itself, beyond its name (AGENT_NAME). */
export interface AgentCardOptions {
  /** One or two sentences on what the agent does and what it can be asked. */
  description: string;
  /** What it can be asked to do. */
  skills?: AgentSkill[];
  /** An image URL (https:// or ipfs://) for the agent. */
  image?: string;
}

const SDK_VERSION = (JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8")) as { version: string }).version;

const trimmed = (value: string | undefined) => value?.trim() || undefined;

/** AGENT_ENDPOINT without a trailing slash, or undefined when unset. */
export function agentEndpoint(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return trimmed(env.AGENT_ENDPOINT)?.replace(/\/+$/, "");
}

/** The A2A agent card. `base` is where this agent is reachable, without a trailing slash. */
export function buildAgentCard(options: AgentCardOptions, base: string, env: NodeJS.ProcessEnv = process.env) {
  const image = trimmed(options.image);
  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    name: trimmed(env.AGENT_NAME) ?? "Kudo agent",
    description: options.description,
    url: `${base}${A2A_PATH}`,
    preferredTransport: "JSONRPC",
    version: SDK_VERSION,
    ...(image ? { iconUrl: image } : {}),
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: (options.skills ?? []).map((skill) => ({ ...skill, tags: skill.tags ?? [] })),
  };
}

/**
 * The ERC-8004 registration file, or undefined while the agent has no id.
 *
 * Without AGENT_ENDPOINT it lists no service: there is nowhere to send a
 * request. `tee-attestation` is claimed only when the enclave itself reported
 * the app id, never for a TEE_ID set by hand.
 */
export function buildRegistration(options: AgentCardOptions, env: NodeJS.ProcessEnv = process.env) {
  const agentId = trimmed(env.AGENT_ID);
  if (!agentId || !/^\d+$/.test(agentId)) return undefined;

  const endpoint = agentEndpoint(env);
  const chainId = networks.robinhood.chain.id;
  const registry = trimmed(env.IDENTITY_REGISTRY) ?? networks.robinhood.identityRegistry;
  const attested = trimmed(env.TEE_ID_SOURCE) === "dstack" && Boolean(trimmed(env.TEE_ID));

  return {
    type: REGISTRATION_TYPE,
    name: trimmed(env.AGENT_NAME) ?? "Kudo agent",
    description: options.description,
    image: trimmed(options.image) ?? "",
    services: endpoint
      ? [{ name: "A2A", endpoint: `${endpoint}${AGENT_CARD_PATH}`, version: A2A_PROTOCOL_VERSION }]
      : [],
    x402Support: false,
    active: true,
    registrations: [{ agentId: Number(agentId), agentRegistry: `eip155:${chainId}:${registry}` }],
    supportedTrust: attested ? ["reputation", "tee-attestation"] : ["reputation"],
  };
}

export type Registration = NonNullable<ReturnType<typeof buildRegistration>>;
