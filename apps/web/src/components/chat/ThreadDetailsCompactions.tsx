import { formatTokens } from "@t3tools/shared/usageFormat";
import { useGT, useLocale } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import type { CompactionCheckpoint } from "./compactionCheckpoints";

export function ThreadDetailsCompactions({
  checkpoints,
  onLocate,
}: {
  readonly checkpoints: ReadonlyArray<CompactionCheckpoint>;
  readonly onLocate: ((entryId: string) => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  if (checkpoints.length === 0) return null;
  return (
    <div className="px-1 pb-1">
      <Button
        variant="ghost-muted"
        size="micro"
        className="w-full justify-between"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
      >
        <span>{gt`Context compaction`}</span>
        <span className="flex items-center gap-1.5 tabular-nums">
          <span>{checkpoints.length}</span>
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
        </span>
      </Button>
      {expanded ? (
        <ul id={listId} className="flex max-h-48 flex-col overflow-y-auto">
          {checkpoints.map((checkpoint, index) => (
            <li key={checkpoint.id}>
              <Button
                variant="ghost"
                size="micro"
                className="w-full justify-between"
                disabled={onLocate === undefined}
                onClick={() => onLocate?.(checkpoint.rowId)}
              >
                <span className="flex min-w-0 items-center gap-2 tabular-nums">
                  <span className="text-muted-foreground">{index + 1}</span>
                  <span className="text-muted-foreground">
                    {formatShortTimestamp(checkpoint.createdAt, timestampFormat, locale)}
                  </span>
                </span>
                <span className="shrink-0 tabular-nums">
                  {checkpoint.beforeTokenCount === null
                    ? "?"
                    : formatTokens(checkpoint.beforeTokenCount, locale)}
                  {" → "}
                  {checkpoint.afterTokenCount === null
                    ? "?"
                    : formatTokens(checkpoint.afterTokenCount, locale)}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
