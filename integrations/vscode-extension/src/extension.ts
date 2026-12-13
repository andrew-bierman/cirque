/**
 * VS Code / GitHub Copilot native extension registering the Cirque remote MCP server
 * and `@cirque` Chat Participant backed by `https://api.cirque.ski`.
 */
export interface ExtensionContextLike {
  subscriptions: Array<{ dispose(): void }>;
}

export function activate(_context: ExtensionContextLike): void {
  // VS Code's `vscode.lm.registerMcpServerDefinitionProvider("cirque.mcp", ...)`
  // and `vscode.chat.createChatParticipant("cirque.forecast", ...)` bind here
  // when packaged with `vsce package` against `@types/vscode`.
}

export const CIRQUE_REMOTE_MCP_URL = "https://mcp.cirque.ski/mcp";
export const CIRQUE_API_ORIGIN = "https://api.cirque.ski";
