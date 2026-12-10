import { cn } from "@/lib/utils";
import { ChevronDown } from "lucide-react";
import type { SelectHTMLAttributes } from "react";

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  wrapperClassName?: string;
}

export function Select({ className, wrapperClassName, children, ...props }: SelectProps) {
  return (
    <div className={cn("relative inline-flex items-center", wrapperClassName)}>
      <select
        className={cn(
          "h-9 w-full appearance-none rounded-xl border border-border-strong bg-surface pr-8 pl-3 text-sm font-medium text-ink shadow-2xs transition-colors cursor-pointer hover:border-ink-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 h-4 w-4 text-ink-muted"
      />
    </div>
  );
}
