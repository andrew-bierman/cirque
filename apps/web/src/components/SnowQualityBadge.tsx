import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { getSnowQualityMeta } from "@/lib/units";
import type { SnowQuality } from "@cirque/contracts";

const TONE_TO_VARIANT: Record<string, BadgeVariant> = {
  blower: "glacier",
  powder: "alpine",
  packed: "secondary",
  heavy: "amber",
  wind: "amber",
  mixed: "rose",
  dry: "outline",
};

export interface SnowQualityBadgeProps {
  quality: SnowQuality;
  compact?: boolean;
  className?: string;
}

export function SnowQualityBadge({ quality, compact = false, className }: SnowQualityBadgeProps) {
  const meta = getSnowQualityMeta(quality);
  return (
    <Badge variant={TONE_TO_VARIANT[meta.tone] ?? "secondary"} className={className}>
      {compact ? meta.shortLabel : meta.label}
    </Badge>
  );
}
