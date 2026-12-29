export type DocBlock =
  | { type: "heading"; level: 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; items: readonly string[] }
  | { type: "kv"; items: ReadonlyArray<{ label: string; value: string }> }
  | {
      type: "table";
      headers: readonly string[];
      rows: ReadonlyArray<readonly string[]>;
    }
  | { type: "code"; language?: string; content: string }
  | { type: "raw"; markdown: string };

export interface StructuredPageDoc {
  path: string;
  canonicalUrl: string;
  title: string;
  description: string;
  summary?: string;
  blocks: readonly DocBlock[];
  data: Record<string, unknown>;
}

function escapeTableCell(cell: string): string {
  return cell.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function codeFenceFor(content: string): string {
  let maxRun = 0;
  for (const match of content.matchAll(/`+/g)) {
    if (match[0].length > maxRun) {
      maxRun = match[0].length;
    }
  }
  return "`".repeat(Math.max(3, maxRun + 1));
}

function renderBlock(block: DocBlock): string {
  switch (block.type) {
    case "heading": {
      const prefix = block.level === 2 ? "##" : "###";
      return `${prefix} ${block.text.trim()}`;
    }
    case "paragraph":
      return block.text.trim();
    case "list":
      return block.items.length > 0
        ? block.items.map((item) => `- ${item}`).join("\n")
        : "";
    case "kv":
      return block.items.length > 0
        ? block.items
            .map(({ label, value }) => `- **${label}:** ${value}`)
            .join("\n")
        : "";
    case "table": {
      if (block.headers.length === 0) return "";
      const headerRow = `| ${block.headers.map(escapeTableCell).join(" | ")} |`;
      const sepRow = `| ${block.headers.map(() => "---").join(" | ")} |`;
      const bodyRows = block.rows.map((row) => {
        const padded = block.headers.map((_, idx) =>
          escapeTableCell(row[idx] ?? ""),
        );
        return `| ${padded.join(" | ")} |`;
      });
      return [headerRow, sepRow, ...bodyRows].join("\n");
    }
    case "code": {
      const lang = block.language ?? "";
      const content = block.content.trimEnd();
      const fence = codeFenceFor(content);
      return `${fence}${lang}\n${content}\n${fence}`;
    }
    case "raw":
      return block.markdown.trim();
  }
}

/** Render a structured page document into clean, deterministic GitHub-Flavored Markdown. */
export function renderMarkdownDocument(doc: StructuredPageDoc): string {
  const parts: string[] = [`# ${doc.title}`];
  if (doc.summary?.trim()) {
    parts.push(doc.summary.trim());
  }
  for (const block of doc.blocks) {
    const rendered = renderBlock(block);
    if (rendered) {
      parts.push(rendered);
    }
  }
  return `${parts.join("\n\n")}\n`;
}
