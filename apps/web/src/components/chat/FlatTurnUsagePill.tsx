import { useGT } from "gt-react";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  formatCompactUsageCost,
  formatCompactUsageDuration,
  formatCompactUsageTokens,
  type NormalizedUsageMetrics,
} from "./timelineUsageLedger";

export type FlatTurnUsageSummary = Pick<
  NormalizedUsageMetrics,
  | "requestCount"
  | "contextTokens"
  | "cachedInputTokens"
  | "outputTokens"
  | "cacheReadRatio"
  | "costUsd"
  | "partialCost"
  | "durationMs"
  | "requests"
>;

export function flatTurnUsageEqual(
  a: FlatTurnUsageSummary | undefined,
  b: FlatTurnUsageSummary | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.requestCount === b.requestCount &&
    a.contextTokens === b.contextTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.outputTokens === b.outputTokens &&
    a.cacheReadRatio === b.cacheReadRatio &&
    a.costUsd === b.costUsd &&
    a.partialCost === b.partialCost &&
    a.durationMs === b.durationMs &&
    a.requests.length === b.requests.length
  );
}

export function FlatTurnUsagePill({ usage }: { readonly usage: FlatTurnUsageSummary }) {
  const gt = useGT();
  const segments: string[] = [];
  if (usage.outputTokens > 0) {
    segments.push(`Out ${formatCompactUsageTokens(usage.outputTokens)}`);
  }
  if (usage.costUsd !== null) {
    segments.push(formatCompactUsageCost(usage.costUsd, usage.partialCost));
  }
  if (usage.durationMs !== null && usage.durationMs > 0) {
    segments.push(formatCompactUsageDuration(usage.durationMs));
  }
  if (segments.length === 0 && usage.requestCount > 0) {
    segments.push(`${usage.requestCount} req`);
  }
  if (segments.length === 0) {
    return null;
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-flat-turn-usage="true"
            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-2 font-mono text-2xs leading-none text-muted-foreground tabular-nums transition-colors hover:border-border hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            aria-label={gt`Usage`}
          />
        }
      >
        <span>{segments.join(" · ")}</span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" width="md" padding="compact">
        <div className="flex flex-col gap-2 font-mono text-xs tabular-nums">
          <div className="flex items-center justify-between gap-4 border-b border-border/60 pb-1.5 text-muted-foreground">
            <span>{gt`Usage`}</span>
            {usage.requestCount > 0 ? <span>{`${usage.requestCount}x`}</span> : null}
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-2xs">
            <span className="text-muted-foreground">{gt`Context`}</span>
            <span className="text-right text-foreground">
              {formatCompactUsageTokens(usage.contextTokens)}
              {usage.cacheReadRatio !== null
                ? ` (${Math.round(usage.cacheReadRatio * 100)}% R)`
                : ""}
            </span>
            <span className="text-muted-foreground">{gt`Output`}</span>
            <span className="text-right text-foreground">
              {formatCompactUsageTokens(usage.outputTokens)}
            </span>
            {usage.costUsd !== null ? (
              <>
                <span className="text-muted-foreground">{gt`Cost`}</span>
                <span className="text-right text-foreground">
                  {formatCompactUsageCost(usage.costUsd, usage.partialCost)}
                </span>
              </>
            ) : null}
          </div>
          {usage.requests.length > 1 ? (
            <div className="flex max-h-40 flex-col gap-1 overflow-auto border-t border-border/60 pt-1.5 text-2xs text-muted-foreground">
              <div className="grid grid-cols-4 gap-2 text-muted-foreground/75">
                <span>#</span>
                <span className="text-right">{gt`Context`}</span>
                <span className="text-right">{gt`Output`}</span>
                <span className="text-right">{gt`Cost`}</span>
              </div>
              {usage.requests.map((req, idx) => {
                const ctx =
                  req.totals.uncachedInputTokens +
                  req.totals.cachedInputTokens +
                  req.totals.cacheCreationTokens;
                const rowKey = `${req.timestampMs}-${req.model}-${ctx}-${req.totals.outputTokens}-${req.totals.reasoningTokens}`;
                return (
                  <div key={rowKey} className="grid grid-cols-4 gap-2">
                    <span>{`#${idx + 1}`}</span>
                    <span className="text-right">{formatCompactUsageTokens(ctx)}</span>
                    <span className="text-right">
                      {formatCompactUsageTokens(req.totals.outputTokens)}
                    </span>
                    <span className="text-right">
                      {req.costUsd !== null
                        ? formatCompactUsageCost(req.costUsd, req.partialCost)
                        : "-"}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
