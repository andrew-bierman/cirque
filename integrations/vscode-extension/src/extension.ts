/**
 * VS Code / GitHub Copilot native extension registering the Cirque remote MCP server
 * (`https://mcp.cirque.ski/mcp`) and `@cirque` Chat Participant backed by `https://api.cirque.ski`.
 */
export const CIRQUE_REMOTE_MCP_URL = "https://mcp.cirque.ski/mcp";
declare const require: (id: string) => unknown;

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

async function fetchJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${CIRQUE_API_ORIGIN}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

const NOT_CONFIRMED = "Unknown: not confirmed clear or open";

const slugify = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

interface Named {
  slug?: string;
  id?: string;
  name: string;
}

/** Longest catalog entry whose slug or name appears as whole words in the prompt. */
function findMentioned<T extends Named>(entries: T[], prompt: string): T | undefined {
  const haystack = ` ${slugify(prompt)} `;
  let best: { entry: T; length: number } | undefined;
  for (const entry of entries) {
    for (const key of [entry.slug ?? entry.id ?? "", entry.name]) {
      const needle = slugify(key);
      if (needle && haystack.includes(` ${needle} `) && needle.length > (best?.length ?? 0)) {
        best = { entry, length: needle.length };
      }
    }
  }
  return best?.entry;
}

async function resolveResort(query: string): Promise<string | undefined> {
  const catalog = await fetchJson<Named[]>("/v1/resorts");
  const mentioned = findMentioned(catalog ?? [], query);
  if (mentioned) return mentioned.slug;
  const matches = await fetchJson<Array<Named & { isCurated?: boolean }>>(
    `/v1/resorts/search?q=${encodeURIComponent(query.slice(0, 100))}`,
  );
  return matches?.find((match) => match.isCurated)?.slug;
}

const snow = (cm: number | undefined): string =>
  typeof cm === "number" ? `${cm.toFixed(1)} cm (${(cm / 2.54).toFixed(1)} in)` : "--";

async function showAccuracy(stream: ChatStreamLike): Promise<void> {
  stream.progress("Fetching Cirque live verification ledger...");
  const data = await fetchJson<{
    lastVerifiedAt?: string;
    models?: Array<{ displayName: string; sampleCount: number; maeCm: number; crpsCm: number }>;
  }>("/v1/accuracy/live-summary");
  if (!data?.models?.length) {
    stream.markdown("Unable to reach `api.cirque.ski` right now. See [cirque.ski/accuracy](https://cirque.ski/accuracy).");
    return;
  }
  const rows = data.models.map((m) => `| ${m.displayName} | ${m.sampleCount} | ${m.maeCm} | ${m.crpsCm} |`);
  stream.markdown(
    `**Cirque live verification** (lower error is better)\n\n| Model | Samples | MAE cm | CRPS cm |\n|---|---|---|---|\n${rows.join("\n")}\n\nSample counts differ between models, so rows are not a like-for-like ranking. Last verified ${data.lastVerifiedAt ?? "unknown"}. [Method and full results](https://cirque.ski/accuracy)`,
  );
}

interface CorridorStatus {
  checkedAt: string;
  road: { status: string; observations: Array<{ segment: string; condition: string; restriction: string | null }> };
  traction: { status: string; scope?: string };
  closure: { status: string; events: Array<{ direction: string | null }> };
  alerts: { status: string; items: Array<{ message: string }> };
}

async function showCorridor(query: string, stream: ChatStreamLike): Promise<void> {
  const list = (await fetchJson<{ corridors: Array<{ id: string; name: string }> }>("/v1/travel/corridors"))?.corridors;
  if (!list) {
    stream.markdown("Unable to reach `api.cirque.ski` right now. Road status is unknown.");
    return;
  }
  const wanted = slugify(query || "little cottonwood canyon");
  const corridor =
    findMentioned(list, wanted) ?? list.find((c) => `${slugify(c.id)} ${slugify(c.name)}`.includes(wanted));
  if (!corridor) {
    stream.markdown(`Unknown corridor. Try one of: ${list.map((c) => `\`${c.id}\``).join(", ")}.`);
    return;
  }

  stream.progress(`Checking ${corridor.name}...`);
  const data = await fetchJson<CorridorStatus>(`/v1/travel/corridors/${encodeURIComponent(corridor.id)}`);
  if (!data) {
    stream.markdown(`No data for ${corridor.name}. Road status is unknown.`);
    return;
  }
  const closure =
    data.closure.status === "closed"
      ? "**CLOSED**"
      : data.closure.status === "directional"
        ? `**Directional closure** ${data.closure.events.map((e) => e.direction ?? "").join(" ")}`
        : NOT_CONFIRMED;
  const traction =
    data.traction.status === "required"
      ? "**Traction devices required**"
      : data.traction.status === "not_required"
        ? data.traction.scope === "sampled_checkpoints_only"
          ? "No requirement at sampled checkpoints only"
          : "No traction order reported"
        : NOT_CONFIRMED;
  const alerts = data.alerts.items.length > 0 ? data.alerts.items.map((a) => `- ${a.message}`) : [`- ${NOT_CONFIRMED}`];
  const road =
    data.road.observations.length > 0
      ? data.road.observations.map((o) => `- ${o.segment}: ${o.condition}${o.restriction ? ` (${o.restriction})` : ""}`)
      : [`- ${NOT_CONFIRMED}`];
  stream.markdown(
    `**${corridor.name}**\n\nClosure: ${closure}\n\nTraction: ${traction}\n\nAlerts:\n${alerts.join("\n")}\n\nRoad:\n${road.join("\n")}\n\nChecked ${data.checkedAt}. Follow posted signs and officers.`,
  );
}

async function showLeaders(stream: ChatStreamLike): Promise<void> {
  stream.progress("Ranking snowfall leaders...");
  const data = await fetchJson<{ leaders?: Array<{ name: string; snow48h?: { p50Cm: number }; snow7d?: { p50Cm: number } }> }>("/v1/dashboard?limit=5");
  const lines = (data?.leaders ?? []).map((row) => `- **${row.name}**: ${snow(row.snow7d?.p50Cm)} in 7 days, ${snow(row.snow48h?.p50Cm)} in 48h`);
  stream.markdown(lines.length > 0 ? `**Top upcoming snowfall** (median, ranked by 7-day total)\n\n${lines.join("\n")}` : "No dashboard data returned.");
}

async function showForecast(query: string, stream: ChatStreamLike, vscode: VscodeApiLike): Promise<void> {
  if (!query) {
    stream.markdown("Name a resort, for example `@cirque /forecast alta`.");
    return;
  }
  stream.progress("Fetching forecast...");
  const slug = await resolveResort(query);
  const data = slug
    ? await fetchJson<{
        resortName: string;
        briefing?: { headline?: string; bestWindow?: string; snowQualityNote?: string };
        bands?: Record<string, { snow24h?: { p50Cm: number }; snow48h?: { p50Cm: number } }>;
      }>(`/v1/resorts/${encodeURIComponent(slug)}/forecast`)
    : null;
  if (!slug || !data) {
    stream.markdown("Could not find that forecast. Try `@cirque /powder` or search on [cirque.ski](https://cirque.ski).");
    return;
  }
  const rows = ["base", "mid", "summit"].map(
    (band) => `| ${band} | ${snow(data.bands?.[band]?.snow24h?.p50Cm)} | ${snow(data.bands?.[band]?.snow48h?.p50Cm)} |`,
  );
  const url = `https://cirque.ski/forecast/${slug}`;
  stream.markdown(
    `**${data.resortName}**\n\n${data.briefing?.headline ?? ""}\n\n| Elevation | 24h | 48h |\n|---|---|---|\n${rows.join("\n")}\n\n${data.briefing?.snowQualityNote ?? ""}\n\n[Open full forecast](${url})`,
  );
  stream.button?.({ command: "vscode.open", title: "Open on cirque.ski", arguments: [vscode.Uri.parse(url)] });
}

async function handleChatRequest(request: ChatRequestLike, stream: ChatStreamLike, vscode: VscodeApiLike): Promise<void> {
  const query = request.prompt.trim();
  if (request.command === "accuracy") return showAccuracy(stream);
  if (request.command === "corridor") return showCorridor(query, stream);
  if (request.command === "powder") return showLeaders(stream);
  return showForecast(query, stream, vscode);
}

export function activate(context: ExtensionContextLike, vscodeApi?: VscodeApiLike): void {
  // The build marks `vscode` external; the editor provides it at runtime.
  const vscode = vscodeApi ?? (require("vscode") as VscodeApiLike);

  context.subscriptions.push(
    vscode.lm.registerMcpServerDefinitionProvider("cirque.mcp", {
      provideMcpServerDefinitions: () => [
        new vscode.McpHttpServerDefinition(
          "Cirque Mountain Weather",
          vscode.Uri.parse(CIRQUE_REMOTE_MCP_URL),
        ),
      ],
    }),
  );

  const participant = vscode.chat.createChatParticipant("cirque.forecast", async (req, _ctx, stream) => {
    await handleChatRequest(req, stream, vscode);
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
