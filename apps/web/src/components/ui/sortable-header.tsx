import { cn } from "@/lib/utils";
import type { RowData } from "@tanstack/react-table";
import type { LegacyHeader } from "@tanstack/react-table/legacy";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { ReactNode } from "react";

export interface SortableHeaderButtonProps<TData extends RowData> {
  header: LegacyHeader<TData, unknown>;
  align?: "left" | "right";
  children: ReactNode;
}

export function getAriaSort(
  sorted: false | "asc" | "desc",
): "ascending" | "descending" | "none" {
  if (sorted === "asc") return "ascending";
  if (sorted === "desc") return "descending";
  return "none";
}

export function SortableHeaderButton<TData extends RowData>({
  header,
  align = "left",
  children,
}: SortableHeaderButtonProps<TData>) {
  const canSort = header.column.getCanSort();
  const sorted = header.column.getIsSorted();
  if (!canSort) {
    return <span>{children}</span>;
  }

  const Icon =
    sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;

  return (
    <button
      type="button"
      onClick={header.column.getToggleSortingHandler()}
      className={cn(
        "inline-flex items-center gap-1 rounded-md py-0.5 text-xs font-medium transition-colors cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
        align === "right" && "ml-auto",
        sorted ? "text-ink" : "text-ink-secondary hover:text-ink",
      )}
    >
      <span>{children}</span>
      <Icon
        className={cn(
          "h-3.5 w-3.5 shrink-0",
          sorted ? "text-glacier" : "text-ink-muted",
        )}
        aria-hidden="true"
      />
    </button>
  );
}
