// Starts the HR demo API. Scripted agent by default; AGENT_MODEL=claude uses
// Claude through the AI SDK (needs ANTHROPIC_API_KEY).
//
//   node server.ts
//   curl -s localhost:3000/chat -H 'authorization: Bearer demo-alice' -d '{"message":"what is my balance"}'
import type { LanguageModel } from "ai";
import { claudeModel, scriptedModel } from "./agent.ts";
import { createHrServer } from "./app.ts";

const useClaude = process.env["AGENT_MODEL"] === "claude";
const claude: LanguageModel | undefined = useClaude ? await claudeModel() : undefined;
const port = Number(process.env["PORT"] ?? 3000);

const { server } = createHrServer({ modelFor: (user) => claude ?? scriptedModel(user) });
server.listen(port, () => {
  console.log(`HR demo on http://localhost:${String(port)} (agent: ${useClaude ? "claude-opus-5-6" : "scripted"})`);
  console.log("Demo tokens: demo-alice, demo-arjun, demo-maria (manager) in acme; demo-bob, demo-mike (manager) in globex.");
});
