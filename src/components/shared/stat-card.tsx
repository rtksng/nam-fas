import type { LucideIcon } from "lucide-react";
import type * as React from "react";

import { InfoTip } from "@/components/shared/info-tip";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface StatCardProps {
  title: string;
  /** The figure, e.g. <Money value={…} /> or a formatted count. */
  value: React.ReactNode;
  /** Small text under the value (comparison, period, …). */
  description?: React.ReactNode;
  /** Explanation shown in an info tooltip next to the title. */
  tooltip?: React.ReactNode;
  icon?: LucideIcon;
  /** Renders skeletons instead of the value/description. */
  isLoading?: boolean;
  className?: string;
}

/** Dashboard metric tile. */
export function StatCard({
  title,
  value,
  description,
  tooltip,
  icon: Icon,
  isLoading = false,
  className,
}: StatCardProps) {
  return (
    <Card className={cn("gap-2", className)}>
      <CardHeader className="flex items-center gap-2">
        <CardTitle className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-medium text-muted-foreground">
          <span className="min-w-0 break-words">{title}</span>
          {tooltip ? <InfoTip label={title}>{tooltip}</InfoTip> : null}
        </CardTitle>
        {Icon ? (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className="size-4" aria-hidden="true" />
          </span>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        {isLoading ? (
          <>
            <Skeleton className="h-8 w-28" />
            {description !== undefined ? <Skeleton className="h-4 w-36" /> : null}
          </>
        ) : (
          <>
            <div className="text-2xl font-semibold tracking-tight text-foreground tabular-nums">{value}</div>
            {description ? <div className="text-xs text-muted-foreground">{description}</div> : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
