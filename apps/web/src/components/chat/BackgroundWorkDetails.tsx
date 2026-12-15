import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  type EnvironmentId,
  type OrchestrationV2PendingBackgroundTask,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  isPullRequestWatchTask,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import { T, useGT, useMessages, msg } from "gt-react";
import { useId, useState, useSyncExternalStore, type ComponentProps, type MouseEvent } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { observeResize } from "../../lib/observeResize";
import { readLocalApi } from "../../localApi";
import { useChildThreadInputs, useQuietThreadShell } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { InlineButton } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { ScrollArea } from "../ui/scroll-area";
import { TooltipScrollDismissArea } from "../ui/tooltip";
import { BackgroundWorkStatus } from "./AgentElapsed";
import { CommandOutputPanel, useCommandOutputStreaming } from "./CommandOutputPanel";
import { ShellCommandBlock } from "./ShellCommandBlock";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import { SubagentTurnItemLink } from "./V2LifecycleRow";
import { WatchedPullRequests } from "./WatchedPullRequests";
import { findTimelineRow, scrollToTimelineItem } from "./timelineItemLocator";

function PendingSubagentStatus({
  environmentId,
  childThreadId,
}: {
  environmentId: EnvironmentId;
  childThreadId: ThreadId | null | undefined;
}) {
  const m = useMessages();
  const child = useQuietThreadShell(
    childThreadId ? scopeThreadRef(environmentId, childThreadId) : null,
  )?.source;
  return (
    <span className="shrink-0 text-xs font-normal text-muted-foreground">
      {threadRelationshipStatusLabel(child?.activityRunStatus ?? child?.status ?? null, m)}
    </span>
  );
}

function BackgroundCommand({ command }: { command: string }) {
  const gt = useGT();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const measure = (box: HTMLDivElement | null) => {
    if (!box) return;
    const update = () => setClipped(box.scrollHeight > box.clientHeight + 1);
    update();
    return observeResize(box, update);
  };
  return (
    <div className="min-w-0 flex-1">
      <div className="font-mono whitespace-pre-wrap wrap-anywhere">
        <div id={id} ref={measure} className={expanded ? undefined : "line-clamp-4"}>
          <ShellCommandBlock command={commandDisplayText(command)} />
        </div>
      </div>
      {clipped || expanded ? (
        <InlineButton
          className="mt-1"
          tone="muted"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded(!expanded);
          }}
        >
          {expanded ? gt`Show less` : gt`Show more`}
        </InlineButton>
      ) : null}
    </div>
  );
}

export type BackgroundWorkDetailsProps = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly onOpenThread: ComponentProps<typeof SubagentTurnItemLink>["onOpenThread"];
  readonly onLocateTimelineEntry?: ((entryId: string) => void) | undefined;
  /** The single task's text as the line shows it; without it, Details is always offered. */
  readonly lineLabel: string | undefined;
};

type BackgroundWorkSection = {
  readonly task: OrchestrationV2PendingBackgroundTask;
  readonly item: ThreadStructure["turnItems"][number] | undefined;
  readonly itemId: TurnItemId | undefined;
  readonly sourceThreadId: ThreadId;
  readonly command: string | undefined;
  readonly commandAsTitle: boolean;
  readonly title: string;
  readonly outputItemId: TurnItemId | undefined;
  readonly childThreadId: ThreadId | undefined;
  readonly agent: Extract<ThreadStructure["turnItems"][number], { type: "subagent" }> | undefined;
  readonly addsToLine: boolean;
};

function subscribeNoop(): () => void {
  return () => undefined;
}

function subscribeTimelineRows(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("scroll", onStoreChange, true);
  window.addEventListener("resize", onStoreChange);
  return () => {
    observer.disconnect();
    window.removeEventListener("scroll", onStoreChange, true);
    window.removeEventListener("resize", onStoreChange);
  };
}

function useLocatableBackgroundItemIds(
  sections: ReadonlyArray<BackgroundWorkSection>,
  enabled: boolean,
): ReadonlySet<TurnItemId> {
  const locateCandidates = enabled
    ? sections.flatMap((section) =>
        section.itemId === undefined
          ? []
          : [{ itemId: section.itemId, threadId: section.sourceThreadId }],
      )
    : [];
  const shouldObserveDom = enabled && locateCandidates.length > 0;
  const locatableKey = useSyncExternalStore(
    shouldObserveDom ? subscribeTimelineRows : subscribeNoop,
    () =>
      shouldObserveDom
        ? locateCandidates
            .flatMap(({ itemId, threadId }) =>
              findTimelineRow(threadId, itemId) === null ? [] : [itemId],
            )
            .join("\n")
        : "",
    () => "",
  );
  return new Set<TurnItemId>(
    locatableKey === "" ? [] : locatableKey.split("\n").map((itemId) => itemId as TurnItemId),
  );
}

function useBackgroundWorkSections(props: BackgroundWorkDetailsProps) {
  const gt = useGT();
  const streamsOutput = useCommandOutputStreaming(props.environmentId);
  const kindLabel = (kind: string) => {
    switch (kind) {
      case "subagent":
        return gt({ context: "kind of background work" })`subagent`;
      case "command":
        return gt({ context: "kind of background work" })`command`;
      case "monitor":
        return gt({ context: "kind of background work" })`monitor`;
      case "background_task":
        return gt({ context: "kind of background work" })`background task`;
      default:
        return kind.replaceAll("_", " ");
    }
  };
  const watches = props.tasks.filter(isPullRequestWatchTask);
  const sections = props.tasks
    .filter((task) => !isPullRequestWatchTask(task))
    .map((task): BackgroundWorkSection => {
      const itemKey = task.nativeItemId ?? task.taskId;
      const item = props.turnItems.findLast((candidate) =>
        task.itemId === undefined
          ? candidate.id === itemKey ||
            candidate.nativeItemRef?.nativeId === itemKey ||
            (task.kind === "subagent" &&
              candidate.type === "subagent" &&
              candidate.subagentId === task.taskId)
          : candidate.id === task.itemId,
      );
      const command = task.command ?? (item?.type === "command_execution" ? item.input : undefined);
      const description = task.description?.trim();
      const describedApart = !!description && description !== command?.trim();
      const title = describedApart
        ? description
        : command
          ? gt({ context: "title of a background shell command" })`Command`
          : kindLabel(task.kind);
      const itemId = task.itemId ?? item?.id;
      const outputItemId =
        task.kind === "command" &&
        streamsOutput &&
        item?.type === "command_execution" &&
        item.status === "running" &&
        itemId
          ? itemId
          : undefined;
      const agent = task.kind === "subagent" && item?.type === "subagent" ? item : undefined;
      const childThreadId =
        task.kind === "subagent"
          ? (task.childThreadId ?? agent?.childThreadId ?? undefined)
          : undefined;
      const addsToLine =
        (describedApart && description !== props.lineLabel) ||
        (!!command && command.trim() !== props.lineLabel) ||
        !!childThreadId ||
        !!agent;
      return {
        task,
        item,
        itemId,
        sourceThreadId: task.sourceThreadId ?? item?.threadId ?? props.threadId,
        command,
        commandAsTitle: !!command && !describedApart,
        title,
        outputItemId,
        childThreadId,
        agent,
        addsToLine,
      };
    });
  const [only] = props.tasks.length === 1 ? sections : [];
  const [outputSeenFor, setOutputSeenFor] = useState<TurnItemId | null>(null);
  // Only the output says whether a running command has printed anything, so watch it until the
  // first text arrives, then stop. A silent command sends nothing after the first frame.
  const probedItemId =
    only && !only.addsToLine && only.outputItemId !== outputSeenFor ? only.outputItemId : undefined;
  const probe = useEnvironmentQuery<CommandOutputView, unknown>(
    only && probedItemId
      ? orchestrationEnvironment.v2.commandOutput({
          environmentId: props.environmentId,
          input: {
            threadId: only.sourceThreadId,
            itemId: probedItemId,
          },
        })
      : null,
  );
  if (probedItemId && probe.data && probe.data.output.text.length > 0) {
    setOutputSeenFor(probedItemId);
  }
  const repeatsLine =
    !!only && !only.addsToLine && (!only.outputItemId || only.outputItemId !== outputSeenFor);
  return { sections, watches, repeatsLine };
}

function BackgroundWorkDetailsSectionList(
  props: BackgroundWorkDetailsProps & {
    readonly sections: ReadonlyArray<BackgroundWorkSection>;
    readonly watches: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
    readonly active?: boolean | undefined;
    readonly onLocated?: (() => void) | undefined;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const trigger = useSideThreadTrigger();
  const subagentsId = useId();
  const parentRef = scopeThreadRef(props.environmentId, props.threadId);
  const requests = useChildThreadInputs(props.active !== false ? parentRef : null);
  const locatableItemIds = useLocatableBackgroundItemIds(
    props.sections,
    props.onLocateTimelineEntry === undefined,
  );
  const makeLocate = (itemId: TurnItemId | undefined, sourceThreadId: ThreadId) => {
    if (itemId === undefined) return undefined;
    const canLocate = props.onLocateTimelineEntry !== undefined || locatableItemIds.has(itemId);
    if (!canLocate) return undefined;
    return () => {
      if (props.onLocateTimelineEntry) {
        props.onLocateTimelineEntry(itemId);
        props.onLocated?.();
        return;
      }
      if (scrollToTimelineItem(sourceThreadId, itemId)) {
        props.onLocated?.();
      }
    };
  };
  const agents = props.sections
    .filter((row) => row.task.kind === "subagent")
    .map((row) => {
      const remote = row.agent?.remoteChild;
      const request = requests.find(
        (child) =>
          child.environmentId === (remote?.environmentId ?? props.environmentId) &&
          child.id === (remote?.threadId ?? row.childThreadId),
      );
      const action = request ? (
        <span className="text-info-foreground group-hover/subagent:underline underline-offset-2">
          {request.hasPendingApprovals ? <T>Open approval</T> : <T>Open question</T>}
        </span>
      ) : null;
      return { ...row, action };
    })
    .sort((a, b) => Number(!!b.action) - Number(!!a.action));
  const other = props.sections.filter((row) => row.task.kind !== "subagent");

  return (
    <div className="divide-y divide-border/70 [&>section:not(:first-child)]:pt-2 [&>section:not(:last-child)]:pb-2">
      {agents.length > 0 ? (
        <section aria-labelledby={subagentsId}>
          <h3 id={subagentsId} className="flex min-h-7 items-center px-2 text-sm font-bold">
            {gt`Subagents`}
          </h3>
          {agents.map(({ task, agent, itemId, sourceThreadId, title, childThreadId, action }) => {
            const locateOptions =
              itemId !== undefined
                ? {
                    canLocateInTimeline: () =>
                      props.onLocateTimelineEntry !== undefined ||
                      findTimelineRow(sourceThreadId, itemId) !== null,
                    onLocateInTimeline: () => {
                      if (props.onLocateTimelineEntry) {
                        props.onLocateTimelineEntry(itemId);
                        props.onLocated?.();
                        return;
                      }
                      if (scrollToTimelineItem(sourceThreadId, itemId)) {
                        props.onLocated?.();
                      }
                    },
                  }
                : {};
            if (!agent) {
              return (
                <ThreadDetailsControl
                  key={task.taskId}
                  part="backgroundAgent"
                  {...(childThreadId
                    ? trigger((intent) => {
                        props.onLocated?.();
                        props.onOpenThread(childThreadId, undefined, intent);
                      }, locateOptions)
                    : { render: <div /> })}
                >
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {formatSubagentDisplayTitle(title)}
                  </span>
                  {action ?? (
                    <PendingSubagentStatus
                      environmentId={props.environmentId}
                      childThreadId={childThreadId}
                    />
                  )}
                </ThreadDetailsControl>
              );
            }
            return (
              <SubagentTurnItemLink
                key={task.taskId}
                parentRef={parentRef}
                item={agent}
                onOpenThread={props.onOpenThread}
                background={{
                  action,
                  fallbackTitle: title,
                  childThreadId,
                  onOpen: () => props.onLocated?.(),
                }}
              />
            );
          })}
        </section>
      ) : null}
      {other.length > 0 ? (
        <section
          aria-label={other.every((row) => row.task.kind === "command") ? gt`Commands` : gt`Tasks`}
        >
          {other.map(
            ({
              task,
              title,
              command,
              commandAsTitle,
              outputItemId,
              item,
              itemId,
              sourceThreadId,
            }) => {
              const locate = makeLocate(itemId, sourceThreadId);
              const handleContextMenu = (event: MouseEvent<HTMLElement>) => {
                if (!locate) return;
                const api = readLocalApi();
                if (!api) return;
                event.preventDefault();
                event.stopPropagation();
                void api.contextMenu
                  .show(
                    [{ id: "locate", label: gt`Locate in timeline` }],
                    { x: event.clientX, y: event.clientY },
                    contextMenuSourceOf(event),
                  )
                  .then(
                    (clicked) => {
                      if (clicked === "locate") locate();
                    },
                    () => undefined,
                  );
              };
              const status = (
                <BackgroundWorkStatus
                  label={
                    (item ? item.status === "waiting" : backgroundWorkHoldsCompletion([task]))
                      ? gt({ context: "status of background work" })`Waiting`
                      : gt({ context: "status of background work" })`Running`
                  }
                  timing={
                    item?.startedAt
                      ? {
                          status: item.status,
                          startedAt: DateTime.formatIso(item.startedAt),
                          completedAt: null,
                        }
                      : null
                  }
                />
              );
              return (
                <div
                  key={task.taskId}
                  data-background-work-item={task.taskId}
                  className="space-y-1.5 px-2 py-1.5 text-sm"
                  onContextMenu={handleContextMenu}
                >
                  {!commandAsTitle ? (
                    <div className="flex items-baseline gap-2">
                      {locate ? (
                        <button
                          type="button"
                          aria-label={title}
                          data-background-work-title-locate="true"
                          data-background-work-title-action="locate"
                          className="cursor-pointer rounded text-left font-medium wrap-anywhere transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                          onClick={locate}
                        >
                          {title}
                        </button>
                      ) : (
                        <span className="font-medium wrap-anywhere">{title}</span>
                      )}
                      {status}
                    </div>
                  ) : null}
                  {command || outputItemId ? (
                    <div className="overflow-hidden rounded-lg border border-border bg-code text-xs">
                      {command ? (
                        <div
                          className={
                            locate
                              ? "flex cursor-pointer items-baseline gap-2 bg-foreground/5 px-3 py-1.5 transition-colors hover:bg-foreground/10"
                              : "flex items-baseline gap-2 bg-foreground/5 px-3 py-1.5"
                          }
                          onClick={
                            locate
                              ? () => {
                                  const selection = window.getSelection();
                                  if (selection && !selection.isCollapsed) return;
                                  locate();
                                }
                              : undefined
                          }
                        >
                          <span aria-hidden className="font-mono text-muted-foreground select-none">
                            $
                          </span>
                          <BackgroundCommand command={command} />
                          {commandAsTitle ? status : null}
                        </div>
                      ) : null}
                      {outputItemId ? (
                        <div
                          role="region"
                          aria-label={m(msg("Output"))}
                          className="border-t border-border px-3 py-1.5 font-mono whitespace-pre-wrap wrap-anywhere first:border-t-0 empty:hidden"
                        >
                          <CommandOutputPanel
                            environmentId={props.environmentId}
                            threadId={sourceThreadId}
                            itemId={outputItemId}
                            resizable={props.tasks.length > 1 ? "compact" : "full"}
                          />
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            },
          )}
        </section>
      ) : null}
      {props.watches.length > 0 ? (
        <WatchedPullRequests
          threadRef={parentRef}
          tasks={props.watches}
          onClose={() => props.onLocated?.()}
        />
      ) : null}
    </div>
  );
}

/** The details body, also embedded in the composer's anchored background-work popover. */
export function BackgroundWorkDetailsContent(
  props: BackgroundWorkDetailsProps & { readonly onLocated?: (() => void) | undefined },
) {
  const { sections, watches } = useBackgroundWorkSections(props);
  return <BackgroundWorkDetailsSectionList {...props} sections={sections} watches={watches} />;
}

export function BackgroundWorkDetails(props: BackgroundWorkDetailsProps) {
  const { sections, watches, repeatsLine } = useBackgroundWorkSections(props);
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        // Opening a dialog that only repeats the line is noise, unless the line is cut off.
        render={
          <InlineButton
            className={repeatsLine ? "hidden in-data-text-cut-off:inline-flex" : undefined}
          />
        }
      >
        <T>Details</T>
      </DialogTrigger>
      <DialogPopup className="max-h-[calc(100dvh-4rem)] max-w-2xl">
        <div className="flex min-h-13 shrink-0 items-center ps-6 pe-12">
          <DialogTitle>
            <T>Background work</T>
          </DialogTitle>
        </div>
        <ScrollArea
          scrollFade
          observeContent
          render={<TooltipScrollDismissArea holdPositionOnExit />}
        >
          <div className="px-4 pb-4">
            <BackgroundWorkDetailsSectionList
              {...props}
              sections={sections}
              watches={watches}
              active={open}
              onLocated={() => setOpen(false)}
            />
          </div>
        </ScrollArea>
      </DialogPopup>
    </Dialog>
  );
}
