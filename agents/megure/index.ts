import { startAgent } from "@kudo-dev/sdk/agent";

await startAgent({
  systemPrompt: new URL("./system.md", import.meta.url),
  // Accepting asks and closing covenants is the evaluator's alone.
  skills: ["kudo-validation"],
  jobs: {
    validate: { interval: 180, prompt: new URL("./validate.txt", import.meta.url) },
  },
  // His A2A agent card and ERC-8004 registration file.
  card: {
    description:
      "Kudo's Evaluator. Checks both legs of a covenant against the chain before marking it COMPLETED or FAILED, " +
      "and never trades in what it judges.",
    skills: [
      {
        id: "covenant-status",
        name: "Covenant status",
        description: "Explains where a Kudo covenant stands and what its Evaluator checked or is waiting for.",
        tags: ["kudo", "evaluator", "covenants"],
        examples: ["Why is covenant 108 still IN_PROGRESS?"],
      },
    ],
  },
});
