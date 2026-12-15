import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CheckIcon, LoaderCircleIcon, XIcon } from "lucide-react";
import { use } from "react";

import { cn } from "~/lib/utils";
import { TimelineRowCtx } from "./timelineRowContext";
import { isShellToolCardEntry } from "./timelineToolCardModel";
import type {
  ToolCardDetailProps,
  ToolCardHeaderProps,
  ToolCardRenderer,
} from "./timelineToolCardModel";
import {
  commandClipboardTarget,
  outputClipboardTarget,
  ShellNameBadge,
  ToolCardCopyButton,
  ToolCardHeaderIcon,
} from "./TimelineToolCardHeader";
import { CommandOutputPanel, useCommandOutputStreaming } from "./CommandOutputPanel";
import { ShellCommandBlock } from "./ShellCommandBlock";
import { useFetchedTurnItem } from "./V2ItemInspector";

export const SHELL_TOOL_CARD_PRIORITY = 100;

interface ShellScope {
  readonly shell: string | null;
  readonly cwd: string | null;
}

function scopeString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function shellScopeFromCommand(
  command:
    | {
        readonly shell?: unknown;
        readonly cwd?: unknown;
      }
    | null
    | undefined,
): ShellScope {
  return {
    shell: scopeString(command?.shell),
    cwd: scopeString(command?.cwd),
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

export function shellScopeFromItem(item: OrchestrationV2TurnItem | undefined): ShellScope {
  if (item?.type === "command_execution") return shellScopeFromCommand(item);
  if (item?.type !== "dynamic_tool") return { shell: null, cwd: null };
  const inputScope = shellScopeFromCommand(isRecord(item.input) ? item.input : null);
  const metadataScope = shellScopeFromCommand(isRecord(item.metadata) ? item.metadata : null);
  return {
    shell: inputScope.shell ?? metadataScope.shell,
    cwd: inputScope.cwd ?? metadataScope.cwd,
  };
}

export function shellCommandFromItem(
  item: OrchestrationV2TurnItem | undefined,
  fallback: string,
): string {
  if (item?.type === "command_execution") return item.input;
  if (item?.type === "dynamic_tool") {
    if (typeof item.input === "string") return item.input;
    if (isRecord(item.input)) {
      for (const key of ["command", "cmd", "script"]) {
        const value = item.input[key];
        if (typeof value === "string" && value.trim().length > 0) return value.trim();
      }
    }
  }
  return fallback;
}

function shellExitCode(item: OrchestrationV2TurnItem): number | null {
  if (item.type === "command_execution") return item.exitCode ?? null;
  if (item.type !== "dynamic_tool") return null;
  const values = [
    isRecord(item.input) ? item.input : null,
    isRecord(item.metadata) ? item.metadata : null,
  ];
  for (const value of values) {
    for (const key of ["exitCode", "exit"]) {
      const candidate = value?.[key];
      if (typeof candidate === "number" && Number.isInteger(candidate)) return candidate;
    }
  }
  return null;
}

function ShellToolCardHeader({ entry, model, density, leadingIconRendered }: ToolCardHeaderProps) {
  const item = entry.projectedItem?.item;
  const command = shellCommandFromItem(item, entry.command ?? model.label);
  const scope = shellScopeFromItem(item);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <ToolCardHeaderIcon
        model={model}
        density={density}
        leadingIconRendered={leadingIconRendered}
      />
      {scope.shell ? <ShellNameBadge shell={scope.shell} /> : null}
      <span
        data-shell-command-preview
        className={cn(
          "min-w-0 truncate font-mono text-foreground/85",
          density === "compact" ? "text-xs leading-6" : "text-sm leading-6",
        )}
      >
        {command}
      </span>
      {scope.cwd ? (
        <span
          data-shell-header-cwd
          className="hidden min-w-0 max-w-56 truncate text-2xs text-muted-foreground lg:inline"
        >
          {scope.cwd}
        </span>
      ) : null}
    </span>
  );
}

function ShellToolCardHeaderActions({ entry, model }: ToolCardHeaderProps) {
  const gt = useGT();
  const item = entry.projectedItem?.item;
  if (!item) return null;
  const exitCode = shellExitCode(item);
  const hasNonZeroExit = exitCode !== null && exitCode !== 0;
  const failed = model.failed || item.status === "failed";
  const running = item.status === "running" || item.status === "pending";
  const statusLabel = hasNonZeroExit
    ? gt`Exit ${{ code: exitCode }}`
    : failed
      ? gt`Failed`
      : running
        ? gt`Running`
        : gt`Completed`;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      {hasNonZeroExit ? (
        <span
          data-shell-status="failed"
          data-tool-exit-code={exitCode}
          role="status"
          aria-label={statusLabel}
          className="rounded-md border border-destructive/25 bg-destructive/5 px-1.5 py-0.5 font-mono text-2xs text-destructive"
        >
          {statusLabel}
        </span>
      ) : (
        <span
          data-shell-status={failed ? "failed" : running ? "running" : "completed"}
          role="status"
          aria-label={statusLabel}
          className={cn(
            "inline-flex items-center gap-1 text-2xs",
            failed ? "text-destructive" : running ? "text-warning" : "text-success-foreground/80",
          )}
        >
          {failed ? (
            <XIcon aria-hidden className="size-3" />
          ) : running ? (
            <LoaderCircleIcon
              aria-hidden
              className="size-3 animate-spin motion-reduce:animate-none"
            />
          ) : (
            <CheckIcon aria-hidden className="size-3" />
          )}
          {running ? <span className="hidden sm:inline">{statusLabel}</span> : null}
        </span>
      )}
    </span>
  );
}

function ShellToolCardDetailsContent({ entry, density }: ToolCardDetailProps) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const projectedItem = entry.projectedItem!;
  const environmentStreams = useCommandOutputStreaming(ctx.activeThreadEnvironmentId);
  const streamsOutput =
    projectedItem.item.type === "command_execution" &&
    (ctx.turnItemSource === undefined
      ? environmentStreams
      : ctx.turnItemSource.commandOutput !== undefined);
  const { item, output } = useFetchedTurnItem(
    projectedItem,
    ctx.activeThreadEnvironmentId,
    ctx.turnItemSource,
    streamsOutput,
  );
  const command = shellCommandFromItem(item, entry.command ?? "");
  const exitCode = shellExitCode(item);
  const scope = shellScopeFromItem(item);
  const outputText = output.output ?? "";
  const renderHeader = (outputText: string) => (
    <div
      className={cn(
        "flex items-center justify-between gap-2 py-1 text-2xs text-muted-foreground",
        density === "compact" ? "px-1.5" : "px-2.5",
      )}
    >
      <span>{gt`Output`}</span>
      <ToolCardCopyButton
        text={outputText}
        label={gt`Copy output`}
        target={outputClipboardTarget}
      />
    </div>
  );
  return (
    <div
      data-shell-tool-card
      data-density={density}
      className={cn(
        "group/card min-w-0 overflow-hidden",
        density === "compact" ? "text-2xs" : "rounded-lg border border-border/70 bg-code text-xs",
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground",
          density === "compact"
            ? "border-b border-border/40 px-1.5 py-1"
            : "border-b border-border/60 bg-muted/20 px-2.5 py-1.5",
        )}
      >
        {scope.cwd ? (
          <span data-shell-cwd className="min-w-0 wrap-anywhere font-mono">
            {scope.cwd}
          </span>
        ) : scope.shell ? (
          <span className="font-mono">{scope.shell}</span>
        ) : (
          <span>{gt`Terminal`}</span>
        )}
        {exitCode !== null ? (
          <span className="ms-auto shrink-0 font-mono">{gt`Exit ${{ code: exitCode }}`}</span>
        ) : null}
      </div>
      <div className="group/shell-command relative">
        <div
          className={cn(
            "max-h-56 overflow-y-auto font-mono leading-relaxed whitespace-pre-wrap break-words select-text",
            density === "compact" ? "py-1.5 ps-1.5 pe-9" : "py-2.5 ps-3 pe-10",
          )}
        >
          <ShellCommandBlock command={command} />
        </div>
        <div className="absolute end-1.5 top-1">
          <ToolCardCopyButton
            text={command}
            label={gt`Copy command`}
            target={commandClipboardTarget}
            className={density === "compact" ? "" : "bg-code/90"}
          />
        </div>
      </div>
      <div
        className={cn(
          density === "compact" ? "border-t border-border/40" : "border-t border-border/60",
        )}
      >
        {streamsOutput ? (
          <div
            className="px-2 pb-2 font-mono whitespace-pre-wrap break-words select-text"
            role="region"
            aria-label={gt`Command output`}
          >
            <CommandOutputPanel
              environmentId={ctx.activeThreadEnvironmentId}
              threadId={projectedItem.sourceThreadId}
              itemId={projectedItem.sourceItemId}
              source={ctx.turnItemSource?.commandOutput}
              renderHeader={renderHeader}
            />
          </div>
        ) : (
          <>
            {renderHeader(outputText)}
            {outputText ? (
              <pre
                tabIndex={0}
                role="region"
                aria-label={gt`Command output`}
                className={cn(
                  "max-h-80 overflow-auto font-mono leading-relaxed whitespace-pre-wrap break-words text-foreground/85 select-text",
                  density === "compact" ? "max-h-56 px-1.5 pb-1.5" : "px-3 pb-2.5",
                )}
              >
                {outputText}
              </pre>
            ) : output.pending ? (
              <div
                className={cn(
                  "text-muted-foreground italic",
                  density === "compact" ? "px-1.5 pb-1.5" : "px-3 pb-2.5",
                )}
              >
                {gt`Loading output…`}
              </div>
            ) : output.error ? (
              <div
                className={cn(
                  "text-destructive",
                  density === "compact" ? "px-1.5 pb-1.5" : "px-3 pb-2.5",
                )}
              >
                {gt`Couldn't load output: ${{ error: output.error }}`}
              </div>
            ) : (
              <div
                className={cn(
                  "font-mono text-muted-foreground italic",
                  density === "compact" ? "px-1.5 pb-1.5" : "px-3 pb-2.5",
                )}
              >
                {gt`(no output, exit code ${{ code: exitCode ?? 0 }})`}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ShellToolCardDetails(props: ToolCardDetailProps) {
  return props.entry.projectedItem ? <ShellToolCardDetailsContent {...props} /> : null;
}

export const shellToolCardRenderer: ToolCardRenderer = {
  id: "shell",
  priority: SHELL_TOOL_CARD_PRIORITY,
  matches: isShellToolCardEntry,
  renderHeader: (props) => <ShellToolCardHeader {...props} />,
  renderHeaderActions: (props) => <ShellToolCardHeaderActions {...props} />,
  renderDetails: (props) => <ShellToolCardDetails {...props} />,
};
