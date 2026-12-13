/**
 * Server-side remote MCP integration via Gemini Interactions API (`v1beta`).
 * Requires `@google/genai` and `GEMINI_API_KEY`.
 */
import { GoogleGenAI } from "@google/genai";

async function main() {
  const client = new GoogleGenAI({ httpOptions: { apiVersion: "v1beta" } });
  const interaction = await client.interactions.create({
    agent: "antigravity-preview-09-2026",
    input: "Compare 48h Base/Mid/Summit snowfall for Alta and Snowbird and check Little Cottonwood Canyon.",
    environment: "remote",
    tools: [
      {
        type: "mcp_server",
        name: "cirque",
        url: "https://mcp.cirque.ski/mcp",
      },
    ],
  });
  console.log(interaction.output_text);
}

main().catch(console.error);
