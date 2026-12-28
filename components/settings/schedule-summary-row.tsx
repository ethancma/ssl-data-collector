"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// A schedule's summary with an Edit toggle; the editor opens inline below it. Top-level rows align
// the editor with the summary column on wide screens; compact rows (tank-group overrides) stack.
export function ScheduleSummaryRow({
  id,
  title,
  titleLevel: Title = "h2",
  summary,
  muted = false,
  detail,
  next,
  actionLabel,
  actionTarget = title,
  open,
  compact = false,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  titleLevel?: "h2" | "h4";
  summary: string | null;
  muted?: boolean;
  detail?: string | null;
  next?: string | null;
  actionLabel: string;
  actionTarget?: string;
  open: boolean;
  compact?: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const headingId = `${id}-heading`;
  const panelId = `${id}-panel`;
  const Wrapper = compact ? "div" : "section";
  return (
    <Wrapper role={compact ? "group" : undefined} aria-labelledby={headingId}>
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1",
          compact ? "p-3" : "p-4 lg:grid-cols-[9rem_minmax(0,1fr)_10rem_auto] lg:items-center",
        )}
      >
        <Title id={headingId} className="text-sm font-medium">
          {title}
        </Title>
        <div className={cn("col-start-1 row-start-2 min-w-0", !compact && "lg:col-start-2 lg:row-start-1")}>
          <p className={cn("text-sm", (muted || !summary) && "text-muted-foreground")}>{summary ?? "Not scheduled"}</p>
          {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
        </div>
        {!compact && (
          <p className="col-start-1 row-start-3 text-sm text-muted-foreground lg:col-start-3 lg:row-start-1">
            {next && (
              <>
                Next: <span className="text-foreground">{next}</span>
              </>
            )}
          </p>
        )}
        <Button
          type="button"
          variant={open ? "secondary" : "outline"}
          size="sm"
          className={cn("col-start-2 row-start-1", !compact && "lg:col-start-4")}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
        >
          {open ? "Close" : actionLabel}
          <span className="sr-only"> {actionTarget}</span>
        </Button>
      </div>
      {open && (
        <div id={panelId} className={cn("border-t bg-muted/40", compact ? "p-3" : "p-4 lg:pl-44")}>
          {children}
        </div>
      )}
    </Wrapper>
  );
}
