/**
 * VS Code / GitHub Copilot native extension registering the Cirque remote MCP server
 * (`https://mcp.cirque.ski/mcp`) and `@cirque` Chat Participant backed by `https://api.cirque.ski`.
 */
export const CIRQUE_REMOTE_MCP_URL = "https://mcp.cirque.ski/mcp";
export const CIRQUE_API_ORIGIN = "https://api.cirque.ski";

export interface Disposable {
  dispose(): void;
}

export interface ExtensionContextLike {
  subscriptions: Disposable[];
}

export interface ChatStreamLike {
  progress(value: string): void;
  markdown(value: string): void;
  button?(command: { command: string; title: string; arguments?: unknown[] }): void;
}

export interface ChatRequestLike {
  command?: string;
  prompt: string;
}

export interface VscodeApiLike {
  Uri: { parse(value: string): unknown };
  McpHttpServerDefinition: new (label: string, uri: unknown, headers?: Record<string, string>, version?: string) => unknown;
  lm: {
    registerMcpServerDefinitionProvider(
      id: string,
      provider: { provideMcpServerDefinitions(): unknown[] },
    ): Disposable;
  };
  chat: {
    createChatParticipant(
      id: string,
      handler: (request: ChatRequestLike, context: unknown, stream: ChatStreamLike) => Promise<void>,
    ): Disposable & {
      followupProvider?: {
        provideFollowups(): Array<{ prompt: string; label: string; command?: string }>;
      };
    };
  };
}

async function fetchJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${CIRQUE_API_ORIGIN}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(7_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function handleChatRequest(request: ChatRequestLike, stream: ChatStreamLike): Promise<void> {
  const query = request.prompt.trim();
  if (request.command === "accuracy") {
    stream.progress("Fetching Cirque-1 live verification ledger...");
    const data = await fetchJson("/v1/accuracy/live-summary");
    stream.markdown(
      data
        ? `**Cirque-1 Live Verification**\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``
        : "Unable to reach `api.cirque.ski` right now. See [cirque.ski/accuracy](https://cirque.ski/accuracy).",
    );
    return;
  }

  if (request.command === "corridor") {
    const id = query || "little-cottonwood-canyon";
    stream.progress(`Checking travel corridor ${id}...`);
    const data = await fetchJson(`/v1/travel/corridors/${encodeURIComponent(id)}`);
    stream.markdown(
      data
        ? `**Travel Corridor (${id})**\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``
        : `No corridor data returned for \`${id}\`.`,
    );
    return;
  }

  if (request.command === "powder") {
    stream.progress("Ranking snowfall leaders...");
    const data = await fetchJson("/v1/dashboard?limit=5");
    const leaders = Array.isArray(data?.leaders) ? data.leaders : [];
    const lines = leaders.map((item) => {
      const row = item as { name?: string; slug?: string; snow48hCm?: number };
      return `- **${row.name ?? row.slug ?? "Resort"}**: ${row.snow48hCm ?? "--"} cm / 48h`;
    });
    stream.markdown(lines.length > 0 ? `**Top Upcoming Snowfall**\n\n${lines.join("\n")}` : "No dashboard data returned.");
    return;
  }

  const slug = query.toLowerCase().replace(/[^a-z0-9-]+/g, "-") || "alta";
  stream.progress(`Fetching forecast for ${slug}...`);
  const data = await fetchJson(`/v1/resorts/${encodeURIComponent(slug)}/forecast`);
  if (!data) {
    stream.markdown(`Could not find forecast for \`${slug}\`. Try \`@cirque /powder\` or search on [cirque.ski](https://cirque.ski).`);
    return;
  }
  const briefing = (data.briefing as { summary?: string } | undefined)?.summary ?? "Elevation-calibrated forecast ready.";
  stream.markdown(`**${String(data.resortName ?? slug)}**\n\n${briefing}\n\n[Open full forecast](https://cirque.ski/forecast/${slug})`);
  stream.button?.({ command: "vscode.open", title: "Open on cirque.ski", arguments: [`https://cirque.ski/forecast/${slug}`] });
}

export function activate(context: ExtensionContextLike, vscodeApi?: VscodeApiLike): void {
  const vscode = vscodeApi ?? (Function("return require('vscode')")() as VscodeApiLike | undefined);
  if (!vscode) return;

  context.subscriptions.push(
    vscode.lm.registerMcpServerDefinitionProvider("cirque.mcp", {
      provideMcpServerDefinitions: () => [
        new vscode.McpHttpServerDefinition(
          "Cirque Mountain Weather",
          vscode.Uri.parse(CIRQUE_REMOTE_MCP_URL),
          undefined,
          "0.2.0",
        ),
      ],
    }),
  );

  const participant = vscode.chat.createChatParticipant("cirque.forecast", async (req, _ctx, stream) => {
    await handleChatRequest(req, stream);
  });
  participant.followupProvider = {
    provideFollowups: () => [
      { prompt: "alta", label: "Alta Forecast", command: "forecast" },
      { prompt: "", label: "Top Powder Leaders", command: "powder" },
      { prompt: "little-cottonwood-canyon", label: "LCC Road Status", command: "corridor" },
    ],
  };
  context.subscriptions.push(participant);
}
