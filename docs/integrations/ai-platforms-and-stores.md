# Cirque MCP & AI Platform Store Kit

Cirque exposes a read-only Model Context Protocol server (`@cirque/mcp` in `apps/mcp`) with:

- **5 Tools:** `search_resorts`, `get_resort_forecast`, `get_resort_observations`, `get_travel_corridor`, `get_snow_dashboard` (with `title` and `readOnlyHint` annotations)
- **5 Resources:** `cirque://resorts/catalog`, `cirque://accuracy/summary`, `cirque://research/paper`, `ui://widget/forecast-card.html`, `ui://widget/snow-dashboard.html`
- **3 Resource Templates (with autocomplete):** `cirque://resorts/{slug}/forecast`, `cirque://resorts/{slug}/observations`, `cirque://corridors/{corridor}`
- **3 Prompts (with autocomplete):** `plan-powder-trip`, `compare-resorts`, `explain-forecast-physics`
- **Universal LLM Web Endpoints:** `.md` / `.json` page suffixes and `/llms.txt` on `https://cirque.ski`

- **Remote MCP Endpoint (Zero-Install Streamable HTTP):** `https://mcp.cirque.ski/mcp`
- **Local Stdio Alternative:** `npm --prefix apps/mcp ci --ignore-scripts && bun apps/mcp/src/index.ts` (from a local checkout; no npm package is published)
- **Icon URL:** `https://cirque.ski/cirque-icon.png`
- **Privacy Policy:** `https://cirque.ski/privacy`
- **Research & LLM Index:** `https://cirque.ski/research.md` · `https://cirque.ski/llms.txt`

## Model metadata and error contract

- **Live models:** `cirque-3.0-conus / cirque-3.0-global` (same string as the API's `mlModelVersion`). `cirque://accuracy/summary` returns it as `models` plus the unseen-holdout benchmarks: `Cirque-3.0-Edge-CONUS` (2.70 cm CRPS, 4.29 cm MAE, 80.4% 80% coverage) and `Cirque-3.0-Edge-Global` (3.15 cm CRPS, 4.75 cm MAE, 81.6%). Source of truth: `README.md` and `apps/engine/experiments/`. Update `CIRQUE_MODELS` in `apps/mcp/src/server.ts` when the API promotes a new model.
- **Versions:** every manifest listed below carries the root `package.json` version and is bumped by `scripts/bump-version.ts`; `apps/mcp/tests/unit.test.ts` fails if one drifts.
- **Errors:** tools return a stable `reason` (`not_found`, `upstream_unavailable`, `invalid_response`, `response_too_large`, `invalid_slug`, `invalid_corridor`) with a plain-language `message`. Travel corridor results replace the API's internal reason codes (for example `no_qualified_keyless_feed`) with a sentence stating the status is unknown, not clear or open. Raw internal codes are never shown to the model.
- **Corridors:** `little-cottonwood-canyon`, `big-cottonwood-canyon`, `donner-pass-i80`, `i-70-vail-pass`.

---

## 1. Claude (Claude Code / Claude Desktop `.mcpb` / Anthropic Plugin Marketplace)

- **Files:** `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json`, `skills/cirque-forecast/SKILL.md`, `integrations/claude-desktop-extension/manifest.json` (`.mcpb` v0.3 Desktop Extension)
- **Install in Claude Code:**
  ```sh
  claude plugin marketplace add andrew-bierman/cirque
  claude plugin install cirque@cirque-marketplace
  ```
- **Remote Connector (Recommended for Claude Desktop / Web):** Add `https://mcp.cirque.ski/mcp` under Settings → Connectors.
- **Store / Marketplace Checklist:** Validate `.claude-plugin/marketplace.json` (`claude plugin validate .`) and pack `integrations/claude-desktop-extension/manifest.json` via `mcpb pack`.

## 2. OpenAI (ChatGPT Apps SDK Widgets + GPT Action + Codex CLI)

- **Files:** `apps/mcp/src/server.ts` (`ui://widget/forecast-card.html` on `get_resort_forecast` and `ui://widget/snow-dashboard.html` on `get_snow_dashboard` with `text/html+skybridge`, `openai:set_globals`, theme sync, and follow-up buttons), `integrations/openai/openapi-gpt-action.json`, `integrations/openai/codex-config.toml`
- **ChatGPT Apps SDK / GPT Store Submission:** Connect `https://mcp.cirque.ski/mcp` as an Apps SDK MCP connector or import `integrations/openai/openapi-gpt-action.json` as a Custom GPT Action (Authentication: `None`, Privacy Policy: `https://cirque.ski/privacy`, Icon: `https://cirque.ski/cirque-icon.png`).
- **Codex CLI:** Append `integrations/openai/codex-config.toml` to `~/.codex/config.toml`.

## 3. Google Gemini (Gemini CLI Extension, Gemini SDK & Antigravity)

- **Gemini CLI Extension:** `integrations/gemini-cli/` (`gemini-extension.json` with `httpUrl: "https://mcp.cirque.ski/mcp"`, `GEMINI.md`, `commands/forecast.toml`, `commands/powder.toml`)
  ```sh
  gemini mcp add --transport http cirque https://mcp.cirque.ski/mcp
  ```
- **Gemini API / SDK (`@google/genai` & `google-genai`):** `integrations/gemini-sdk/interactions-remote-mcp.ts` (Interactions API server-side MCP) and `integrations/gemini-sdk/generate-content-mcp.py` (client-side MCP)
- **Antigravity (`agy`):** `integrations/antigravity/mcp-config.json` (`serverUrl`) -> `~/.gemini/config/mcp_config.json`

## 4. xAI / Grok & Grokbot (Grok Plugin, Responses API & SDKs)

- **Grok Build / Grok Bot Plugin:** `.grok-plugin/plugin.json` + root `.mcp.json` + `skills/cirque-forecast/SKILL.md` (ready for `xai-org/plugin-marketplace` with 40-char commit SHA pinning)
- **xAI Responses API & SDKs:** `integrations/xai/responses-mcp.sh` (`curl`), `integrations/xai/xai-sdk-mcp.py` (`xai_sdk.tools.mcp`), and `integrations/xai/vercel-ai-sdk-xai.ts` (`@ai-sdk/xai`)

## 5. VS Code & GitHub Copilot (Native Extension + MCP Gallery)

- **Native Extension:** `integrations/vscode-extension/` (`package.json` + `src/extension.ts` wiring `mcpServerDefinitionProviders` -> `McpHttpServerDefinition("https://mcp.cirque.ski/mcp")` and `@cirque` `chatParticipants` with `/forecast`, `/powder`, `/corridor`, `/accuracy` and follow-up chips)
- **Build and package:** `bun run package` in `integrations/vscode-extension/` produces `cirque-weather.vsix`. CI uploads it as the `cirque-weather-vsix` artifact and activates the extension in VS Code 1.101.0 and stable.
- **Publish (manual):** upload the VSIX at `marketplace.visualstudio.com/manage`, or add a Trusted Publishing policy there for this repository and `vscode-publish.yml`, then run that workflow from `main`. No token is stored.
- **Workspace Config:** `integrations/vscode/mcp.json` -> `.vscode/mcp.json`

## 6. Cursor, Windsurf, OpenCode & MCP Directories

- **Cursor:** `.cursor-plugin/plugin.json`, `integrations/cursor/mcp.json` -> `~/.cursor/mcp.json`
- **Windsurf:** `integrations/windsurf/mcp-config.json` -> `~/.codeium/windsurf/mcp_config.json`
- **OpenCode:** `integrations/opencode/opencode.json` -> `~/.config/opencode/opencode.json`
- **Official MCP Registry (`registry.modelcontextprotocol.io`):** `apps/mcp/server.json` (`name: "ski.cirque/cirque-mcp"`)
- **Smithery & Glama:** `apps/mcp/smithery.yaml`, `apps/mcp/glama.json`
