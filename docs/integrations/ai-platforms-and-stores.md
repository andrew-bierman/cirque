# Cirque MCP & AI Platform Store Kit

Cirque exposes a read-only Model Context Protocol server (`@cirque/mcp` in `apps/mcp`) with **5 tools** (`search_resorts`, `get_resort_forecast`, `get_resort_observations`, `get_travel_corridor`, `get_snow_dashboard`), **3 resources** (`cirque://resorts/catalog`, `cirque://accuracy/summary`, `cirque://research/paper`), and **3 prompts** (`plan-powder-trip`, `compare-resorts`, `explain-forecast-physics`), plus universal `.md` / `.json` page endpoints and `/llms.txt` on `https://cirque.ski`.

- **Remote MCP Endpoint (Zero-Install Streamable HTTP):** `https://mcp.cirque.ski/mcp`
- **Local Stdio Alternative:** `bunx @cirque/mcp`
- **Icon URL:** `https://cirque.ski/cirque-icon.png`
- **Privacy Policy:** `https://cirque.ski/privacy`
- **Research & LLM Index:** `https://cirque.ski/research.md` · `https://cirque.ski/llms.txt`

---

## 1. Claude (Claude Code / Claude Desktop `.mcpb` / Anthropic Plugin Marketplace)

- **Files:** `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json`, `skills/cirque-forecast/SKILL.md`, `integrations/claude-desktop-extension/manifest.json` (`.mcpb` one-click Desktop Extension)
- **Install in Claude Code:**
  ```sh
  claude plugin marketplace add andrew-bierman/cirque
  claude plugin install cirque@cirque-marketplace
  ```
- **Store / Marketplace Checklist:** Validate `.claude-plugin/marketplace.json` (`claude plugin validate .`) and pack `integrations/claude-desktop-extension/manifest.json` via `mcpb pack` for Claude Desktop.

## 2. OpenAI (ChatGPT Apps SDK Widget + GPT Action + Codex CLI)

- **Files:** `apps/mcp/src/server.ts` (`ui://widget/forecast-card.html` Skybridge widget on `get_resort_forecast`), `integrations/openai/openapi-gpt-action.json`, `integrations/openai/codex-config.toml`
- **ChatGPT Apps SDK / GPT Store Submission:** Connect `https://mcp.cirque.ski/mcp` as an Apps SDK MCP connector (renders the interactive Base/Mid/Summit widget) or import `integrations/openai/openapi-gpt-action.json` as a Custom GPT Action (Authentication: `None`, Privacy Policy: `https://cirque.ski/privacy`, Icon: `https://cirque.ski/cirque-icon.png`).
- **Codex CLI:** Append `integrations/openai/codex-config.toml` to `~/.codex/config.toml`.

## 3. Cursor (Cursor Plugin & MCP Directory)

- **Files:** `.cursor-plugin/plugin.json`, `integrations/cursor/mcp.json`
- **Install:** Copy `integrations/cursor/mcp.json` into `~/.cursor/mcp.json` or `.cursor/mcp.json`.
- **Directory Submission:** Submit `.cursor-plugin/plugin.json` (`https://github.com/andrew-bierman/cirque`) to Cursor's Plugin / MCP directory (`cursor.directory`).

## 4. VS Code & GitHub Copilot (VS Code MCP Gallery)

- **File:** `integrations/vscode/mcp.json`
- **Install:** Copy into `.vscode/mcp.json` in any workspace, or publish via `@cirque/mcp` on npm for one-click VS Code MCP Gallery installation (`vscode:mcp/install?%7B%22name%22%3A%22cirque%22%2C%22command%22%3A%22bunx%22%2C%22args%22%3A%5B%22%40cirque%2Fmcp%22%5D%7D`).

## 5. Windsurf, OpenCode & Antigravity (`agy`)

- **Windsurf:** `integrations/windsurf/mcp-config.json` -> `~/.codeium/windsurf/mcp_config.json`
- **OpenCode:** `integrations/opencode/opencode.json` -> `~/.config/opencode/opencode.json`
- **Antigravity (`agy`):** `integrations/antigravity/mcp-config.json` -> `~/.gemini/antigravity-cli/mcp_config.json`

## 6. Official MCP Registry, Smithery & Glama

- **Official MCP Registry (`registry.modelcontextprotocol.io`):** `apps/mcp/server.json` (`name: "ski.cirque/cirque-mcp"`). Publish `@cirque/mcp` to npm (`cd apps/mcp && npm publish --access public`), then run `mcp-publisher publish` from `apps/mcp`.
- **Smithery (`smithery.ai`):** `apps/mcp/smithery.yaml`
- **Glama (`glama.ai`):** `apps/mcp/glama.json`
