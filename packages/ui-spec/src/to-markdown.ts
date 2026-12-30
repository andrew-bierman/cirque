import type { CirqueUiSpec } from "./types";

const PIPE_RE = /\|/g;
const NEWLINE_RE = /\r?\n/g;
const INLINE_NEWLINE_RE = /\s*\r?\n\s*/g;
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

/** Collapse line breaks so a value can never split a Markdown list item or heading. */
function inline(text: string): string {
  if (!text.includes("\n") && !text.includes("\r")) {
    return text.trim();
  }
  return text.replace(INLINE_NEWLINE_RE, " ").trim();
}

function formatCodeFence(text: string): string {
  const body = text.trimEnd();
  if (!body.includes("`")) {
    return `\`\`\`\n${body}\n\`\`\``;
  }
  let longestRun = 0;
  for (const match of body.matchAll(BACKTICK_RUN_RE)) {
    if (match[0].length > longestRun) {
      longestRun = match[0].length;
    }
  }
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}\n${body}\n${fence}`;
}

function renderElement(
  id: string,
  spec: CirqueUiSpec,
  visited: Set<string>,
  chunks: string[],
): void {
  if (visited.has(id)) return;
  visited.add(id);

  const el = spec.elements[id];
  if (!el) return;

  switch (el.type) {
    case "Stack":
      break;
    case "Section": {
      const props = el.props;
      chunks.push(`## ${inline(props.title)}`);
      if (props.subtitle?.trim()) {
        chunks.push(props.subtitle.trim());
      }
      break;
    }
    case "Metric": {
      const props = el.props;
      chunks.push(
        props.detail?.trim()
          ? `- **${inline(props.label)}:** ${inline(props.value)} — ${inline(props.detail)}`
          : `- **${inline(props.label)}:** ${inline(props.value)}`,
      );
      break;
    }
    case "Badge": {
      const label = inline(el.props.label);
      if (label) chunks.push(`**${label}**`);
      break;
    }
    case "KeyValueList": {
      const items = el.props.items;
      if (items.length > 0) {
        const lines = new Array<string>(items.length);
        for (let i = 0; i < items.length; i++) {
          const item = items[i]!;
          lines[i] = `- **${inline(item.label)}:** ${inline(item.value)}`;
        }
        chunks.push(lines.join("\n"));
      }
      break;
    }
    case "Table": {
      const { headers, rows } = el.props;
      const colCount = headers.length;
      if (colCount > 0) {
        const outRows = new Array<string>(rows.length + 2);
        outRows[0] = `| ${headers.map(escapeTableCell).join(" | ")} |`;
        outRows[1] = `${"| --- ".repeat(colCount)}|`;
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r]!;
          let line = "| ";
          for (let c = 0; c < colCount; c++) {
            if (c > 0) line += " | ";
            line += escapeTableCell(row[c] ?? "");
          }
          outRows[r + 2] = `${line} |`;
        }
        chunks.push(outRows.join("\n"));
      }
      break;
    }
    case "Text": {
      const props = el.props;
      if (props.variant === "code") {
        chunks.push(formatCodeFence(props.text));
      } else {
        chunks.push(props.text.trim());
      }
      break;
    }
  }

  for (const childId of el.children ?? []) {
    renderElement(childId, spec, visited, chunks);
  }
}

/** Render a `@cirque/ui-spec` (`json-render`) tree into clean GitHub-Flavored Markdown. */
export function renderUiSpecToMarkdown(spec: CirqueUiSpec, title?: string): string {
  const chunks: string[] = [];
  if (title?.trim()) {
    chunks.push(`# ${title.trim()}`);
  }
  renderElement(spec.root, spec, new Set<string>(), chunks);
  return chunks.length > 0 ? `${chunks.join("\n\n")}\n` : "";
}
