/**
 * Vercel AI SDK + xAI Grok remote MCP integration for Cirque.
 * Requires `ai` and `@ai-sdk/xai`, plus `XAI_API_KEY`.
 */
import { xai } from "@ai-sdk/xai";
import { generateText } from "ai";

async function main() {
  const { text } = await generateText({
    model: xai("grok-4.3"),
    prompt: "Which resorts lead the Cirque snowfall dashboard and what is Little Cottonwood Canyon status?",
    tools: {
      cirque: xai.tools.mcpServer({
        serverUrl: "https://mcp.cirque.ski/mcp",
        serverLabel: "cirque",
      }),
    },
  });
  console.log(text);
}

main().catch(console.error);
