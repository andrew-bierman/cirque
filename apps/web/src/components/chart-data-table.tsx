import { Button } from "@/components/ui/button";
import type { ChartText } from "@/lib/chart-text";
import {
  buildChartCsvFilename,
  copyTextToClipboard,
  downloadCsvFile,
  serializeChartTextToCsv,
} from "@/lib/forecast-export";
import { Check, Copy, Download, TableProperties, X } from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";

type CsvCopyState = "idle" | "copied" | "failed";

/** The numbers behind a chart, for people who cannot see it or want exact values. */
export const ChartDataTable = memo(function ChartDataTable({ title, text }: { title: string; text: ChartText }) {
  const [isOpen, setIsOpen] = useState(false);
  const [csvCopyState, setCsvCopyState] = useState<CsvCopyState>("idle");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tableId = useId();
  const label = isOpen ? "Hide data table" : "Show data table";

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyCsv = async () => {
    const csv = serializeChartTextToCsv(text);
    const ok = await copyTextToClipboard(csv);
    setCsvCopyState(ok ? "copied" : "failed");
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCsvCopyState("idle");
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleDownloadCsv = () => {
    const csv = serializeChartTextToCsv(text);
    downloadCsvFile(buildChartCsvFilename(title), csv);
  };

  const hasRows = text.rows.length > 0;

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
        <>
          {/* Focusable immediately after toggle so Tab scrolls the table region directly */}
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

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <span className="tabular-nums">
              {text.rows.length} {text.rows.length === 1 ? "row" : "rows"}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="ghost"
                size="sm"
                disabled={!hasRows}
                aria-label={`Copy CSV: ${title}`}
                onClick={handleCopyCsv}
                className="h-7 px-2 text-xs"
              >
                {csvCopyState === "copied" ? (
                  <Check className="h-3.5 w-3.5 text-glacier" aria-hidden="true" />
                ) : csvCopyState === "failed" ? (
                  <X className="h-3.5 w-3.5 text-rose-ink" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {csvCopyState === "copied"
                    ? "CSV copied"
                    : csvCopyState === "failed"
                      ? "Copy failed"
                      : "Copy CSV"}
                </span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={!hasRows}
                aria-label={`Download CSV: ${title}`}
                onClick={handleDownloadCsv}
                className="h-7 px-2 text-xs"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download CSV</span>
              </Button>
              <span aria-live="polite" className="sr-only">
                {csvCopyState === "copied"
                  ? `${title} CSV copied to clipboard`
                  : csvCopyState === "failed"
                    ? `Could not copy ${title} CSV`
                    : ""}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
});
