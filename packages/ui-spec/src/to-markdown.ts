import {
  type CirqueUiSpec,
  KeyValueListPropsSchema,
  MetricPropsSchema,
  SectionPropsSchema,
  TablePropsSchema,
  TextPropsSchema,
} from "./types";

function escapeTableCell(cell: string): string {
  return cell.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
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
      const props = SectionPropsSchema.parse(el.props);
      chunks.push(`## ${props.title.trim()}`);
      if (props.subtitle?.trim()) {
        chunks.push(props.subtitle.trim());
      }
      break;
    }
    case "Metric": {
      const props = MetricPropsSchema.parse(el.props);
      chunks.push(
        props.detail
          ? `- **${props.label}:** ${props.value} — ${props.detail}`
          : `- **${props.label}:** ${props.value}`,
      );
      break;
    }
    case "Badge": {
      const label = typeof el.props.label === "string" ? el.props.label : "";
      if (label) chunks.push(`**${label}**`);
      break;
    }
    case "KeyValueList": {
      const props = KeyValueListPropsSchema.parse(el.props);
      if (props.items.length > 0) {
        chunks.push(
          props.items.map(({ label, value }) => `- **${label}:** ${value}`).join("\n"),
        );
      }
      break;
    }
    case "Table": {
      const props = TablePropsSchema.parse(el.props);
      const headerRow = `| ${props.headers.map(escapeTableCell).join(" | ")} |`;
      const sepRow = `| ${props.headers.map(() => "---").join(" | ")} |`;
      const bodyRows = props.rows.map((row) => {
        const padded = props.headers.map((_, idx) => escapeTableCell(row[idx] ?? ""));
        return `| ${padded.join(" | ")} |`;
      });
      chunks.push([headerRow, sepRow, ...bodyRows].join("\n"));
      break;
    }
    case "Text": {
      const props = TextPropsSchema.parse(el.props);
      if (props.variant === "code") {
        chunks.push(`\`\`\`\n${props.text.trimEnd()}\n\`\`\``);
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
