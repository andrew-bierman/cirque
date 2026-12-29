import { Button } from "@/components/ui/button";
import type { ChartText } from "@/lib/chart-text";
import { TableProperties } from "lucide-react";
import { useId, useState } from "react";

/** The numbers behind a chart, for people who cannot see it or want exact values. */
export function ChartDataTable({ title, text }: { title: string; text: ChartText }) {
  const [isOpen, setIsOpen] = useState(false);
  const tableId = useId();
  const label = isOpen ? "Hide data table" : "Show data table";

  return (
    <div className="mt-3">
      <Button
        variant="ghost"
        size="sm"
        className="-ml-3"
        aria-label={`${label}: ${title}`}
        aria-expanded={isOpen}
        aria-controls={isOpen ? tableId : undefined}
        onClick={() => setIsOpen((open) => !open)}
      >
        <TableProperties className="h-3.5 w-3.5" aria-hidden="true" />
        {label}
      </Button>

      {isOpen && (
        // Focusable so that a keyboard can scroll it
        <section
          id={tableId}
          aria-label={`${title} data`}
          tabIndex={0}
          className="mt-2 max-h-72 overflow-auto rounded-xl border border-border focus-visible:outline-2 focus-visible:outline-glacier"
        >
          <table className="w-full border-collapse text-left text-xs tabular-nums">
            <caption className="sr-only">{title}</caption>
            <thead className="sticky top-0 bg-surface-subtle text-ink-secondary">
              <tr>
                {text.columns.map((column) => (
                  <th key={column} scope="col" className="px-3 py-2 font-medium">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60 text-ink">
              {text.rows.map(([name, ...values], rowIndex) => (
                <tr key={`${name}-${rowIndex}`}>
                  <th scope="row" className="px-3 py-1.5 font-medium whitespace-nowrap">
                    {name}
                  </th>
                  {values.map((value, index) => (
                    <td key={text.columns[index + 1]} className="px-3 py-1.5 whitespace-nowrap">
                      {value}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
