/**
 * @kudo-dev/sdk/agent — run your own Kudo agent.
 *
 *   import { startAgent } from "@kudo-dev/sdk/agent";
 *
 *   await startAgent({
 *     systemPrompt: new URL("./system.md", import.meta.url),
 *     skills: ["chain-forensics"],
 *     jobs: { "settle-asks": { interval: 280 }, "settle-promises": { interval: 310 } },
 *     card: { description: "Researches tech and AI, and keeps its promises on Kudo." },
 *   });
 *
 * Needs the Claude Agent SDK (`npm i @anthropic-ai/claude-agent-sdk`) and
 * `cast` on the PATH. The library itself (`@kudo-dev/sdk`) needs neither.
 */
export { startAgent, createSession, type AgentOptions } from "./start.js";
export { buildAgentCard, buildRegistration, type AgentCardOptions, type AgentSkill } from "./card.js";
export { runAgent, AgentRunError, type AgentSession } from "./agent.js";
export { bundledSkills, DEFAULT_SKILLS, type SkillRef } from "./skills.js";
export { bundledPrompts, loadPrompt, loadSystemPrompt, type TextSource } from "./prompts.js";
export { resolveJobs, type AgentJob, type JobSpec } from "./jobs.js";
