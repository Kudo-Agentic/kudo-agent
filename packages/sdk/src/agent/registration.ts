/**
 * Keeps the agent's ERC-8004 registration file in step with who it is.
 *
 * Before every run the runtime writes the file it should have to
 * KUDO_REGISTRATION_FILE, and compares it with what the agent's tokenURI holds
 * now. KUDO_REGISTRATION says how that went:
 *
 *   current   tokenURI already holds this file; nothing to do
 *   stale     tokenURI is empty or holds something else: the agent pins the
 *             file and points tokenURI at it (the kudo-runtime skill)
 *   unknown   the check failed (RPC or gateway down): leave tokenURI alone
 *
 * Unset while the agent has no id yet. The agent does the pinning and the
 * write itself, at a shell, like every other write it makes; the runtime only
 * decides whether one is due.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, http, type Address } from "viem";

import { identityRegistryAbi } from "../abi/registries.js";
import { buildRegistration, type AgentCardOptions } from "./card.js";

export type RegistrationStatus = "current" | "stale" | "unknown";

const DEFAULT_GATEWAY = "https://ipfs.io/ipfs/";
const FETCH_TIMEOUT_MS = 15_000;

/** JSON with keys sorted, so two files compare equal however their keys were ordered. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );
}

/** Where to fetch a tokenURI from: ipfs:// through a gateway, https:// as is. Undefined for anything else. */
export function resolveTokenUri(uri: string, gateway = DEFAULT_GATEWAY): string | undefined {
  if (uri.startsWith("ipfs://")) return `${gateway.replace(/\/*$/, "/")}${uri.slice("ipfs://".length).replace(/^ipfs\//, "")}`;
  if (uri.startsWith("https://")) return uri;
  return undefined;
}

/** The JSON a tokenURI holds. data: URIs are decoded in place. Throws if it cannot be read. */
export async function readTokenUri(uri: string, gateway?: string): Promise<unknown> {
  const data = /^data:application\/json(;base64)?,(.*)$/s.exec(uri);
  if (data) {
    const body = data[1] ? Buffer.from(data[2], "base64").toString("utf8") : decodeURIComponent(data[2]);
    return JSON.parse(body);
  }

  const url = resolveTokenUri(uri, gateway);
  if (!url) throw new Error(`Cannot read a tokenURI of this kind: ${uri.slice(0, 60)}`);
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

/** Compares the file the agent should have with what its tokenURI holds. */
export async function compareRegistration(
  wanted: unknown,
  tokenUri: string,
  read: (uri: string) => Promise<unknown> = readTokenUri,
): Promise<RegistrationStatus> {
  if (!tokenUri.trim()) return "stale";
  try {
    return canonicalJson(await read(tokenUri)) === canonicalJson(wanted) ? "current" : "stale";
  } catch (error) {
    // A tokenURI we cannot read is not proof it is wrong: the gateway may be down.
    console.error(`could not read tokenURI ${tokenUri.slice(0, 80)}: ${error instanceof Error ? error.message : error}`);
    return "unknown";
  }
}

async function readOnChainUri(env: NodeJS.ProcessEnv, agentId: string): Promise<string> {
  const client = createPublicClient({ transport: http(env.RPC_URL!.trim()) });
  return client.readContract({
    address: env.IDENTITY_REGISTRY!.trim() as Address,
    abi: identityRegistryAbi,
    functionName: "tokenURI",
    args: [BigInt(agentId)],
  });
}

/** The last file found current, so a run after that costs no RPC call or fetch. */
let lastCurrent: string | undefined;

/**
 * Writes the registration file and sets KUDO_REGISTRATION, as described above.
 * Never throws: a failed check is `unknown`, and the run goes ahead.
 */
export async function syncRegistration(
  card: AgentCardOptions,
  env: NodeJS.ProcessEnv = process.env,
  readUri: (env: NodeJS.ProcessEnv, agentId: string) => Promise<string> = readOnChainUri,
): Promise<RegistrationStatus | undefined> {
  const wanted = buildRegistration(card, env);
  if (!wanted) {
    delete env.KUDO_REGISTRATION;
    return undefined;
  }

  const body = `${JSON.stringify(wanted, null, 2)}\n`;
  if (!env.KUDO_REGISTRATION_FILE) {
    env.KUDO_REGISTRATION_FILE = join(await mkdtemp(join(tmpdir(), "kudo-registration-")), "registration.json");
  }
  await writeFile(env.KUDO_REGISTRATION_FILE, body);

  let status: RegistrationStatus;
  if (lastCurrent === body) {
    status = "current";
  } else {
    try {
      const gateway = env.IPFS_GATEWAY?.trim() || undefined;
      status = await compareRegistration(wanted, await readUri(env, String(wanted.registrations[0].agentId)), (uri) =>
        readTokenUri(uri, gateway),
      );
    } catch (error) {
      console.error(`could not read tokenURI: ${error instanceof Error ? error.message : error}`);
      status = "unknown";
    }
    lastCurrent = status === "current" ? body : undefined;
  }

  env.KUDO_REGISTRATION = status;
  return status;
}
