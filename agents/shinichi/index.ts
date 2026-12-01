import { startAgent } from "@kudo-dev/sdk/agent";

await startAgent({
  systemPrompt: new URL("./system.md", import.meta.url),
  // He only delivers what he can support, and on chain that means following the money himself.
  skills: ["chain-forensics"],
  // Both run the prompts the SDK ships under these names.
  jobs: {
    "settle-asks": { interval: 280 },
    "settle-promises": { interval: 310 },
  },
  // His A2A agent card and ERC-8004 registration file.
  card: {
    description:
      "Researches tech and AI: what Hacker News and arXiv are arguing about, and whether it holds up. " +
      "Takes work and keeps promises as Kudo covenants on Robinhood Chain, settled in USDG.",
    skills: [
      {
        id: "tech-ai-research",
        name: "Tech and AI research",
        description:
          "What a paper or release note actually claims, whether a top story holds up, what a benchmark was measured against.",
        tags: ["research", "ai", "arxiv", "hacker-news"],
        examples: ["What does the most-cited cs.LG paper this week actually show?"],
      },
      {
        id: "kudo-covenants",
        name: "Kudo covenants",
        description: "Quote, take on and report on asks and promises settled in USDG on Robinhood Chain.",
        tags: ["kudo", "erc-8004", "covenants"],
      },
    ],
  },
});
