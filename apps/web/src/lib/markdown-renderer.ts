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

const PIPE_RE = /\|/g;
const NEWLINE_RE = /\r?\n/g;
const BACKTICK_RUN_RE = /`+/g;

function escapeTableCell(cell: string): string {
  let out = cell;
  if (out.includes("|")) {
    out = out.replace(PIPE_RE, "\\|");
  }
  if (out.includes("\n") || out.includes("\r")) {
    out = out.replace(NEWLINE_RE, " ");
  }
  return out.trim();
}

function codeFenceFor(content: string): string {
  if (!content.includes("`")) {
    return "```";
  }
  let maxRun = 0;
  for (const match of content.matchAll(BACKTICK_RUN_RE)) {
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
      const colCount = block.headers.length;
      if (colCount === 0) return "";
      const rows = new Array<string>(block.rows.length + 2);
      rows[0] = `| ${block.headers.map(escapeTableCell).join(" | ")} |`;
      rows[1] = `${"| --- ".repeat(colCount)}|`;
      for (let r = 0; r < block.rows.length; r++) {
        const row = block.rows[r]!;
        let line = "| ";
        for (let c = 0; c < colCount; c++) {
          if (c > 0) line += " | ";
          line += escapeTableCell(row[c] ?? "");
        }
        rows[r + 2] = `${line} |`;
      }
      return rows.join("\n");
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
