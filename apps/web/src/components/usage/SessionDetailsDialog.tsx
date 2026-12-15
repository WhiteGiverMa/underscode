import type {
  ProviderThreadId,
  ScopedThreadRef,
  SessionPromptSnapshot,
  UsageSessionSummary,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { useGT, useLocale, useMessages } from "gt-react";
import type { ReactNode } from "react";
import { useQuietThreadProjection } from "../../state/entities";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { UsageShareBar } from "./UsageShareBar";
import { costTypeSegments, sessionCacheHitDisplay } from "./usageBreakdown";

export type SessionDetailsTab = "usage" | "context";
type ModelCost = NonNullable<NonNullable<UsageSessionSummary>["models"]>[number];

function modelParts(row: ModelCost) {
  const parts = row.categories;
  const unsplit = Math.max(
    0,
    (row.costUsd ?? 0) - parts.input - parts.cacheRead - parts.cacheWrite - parts.output,
  );
  return { ...parts, unsplit };
}

function modelPrice(value: number | null, partial: boolean, unpriced: string) {
  return value === null ? unpriced : (partial ? "≥ " : "") + formatUsd(value);
}

function ModelCostsTable({ models }: { models: readonly ModelCost[] }) {
  const gt = useGT();
  const m = useMessages();
  const rows = models.map((row) => ({ row, segments: costTypeSegments(modelParts(row)) }));
  const columns = (rows[0]?.segments ?? []).flatMap(({ label }, index) =>
    rows.length > 1 && rows.some(({ segments }) => segments[index]!.value > 0)
      ? [{ label, index }]
      : [],
  );
  return (
    <Table aria-label={gt`Model`}>
      <TableHeader>
        <TableRow>
          <TableHead>{gt`Model`}</TableHead>
          {columns.map((c) => (
            <TableHead key={c.index}>
              <div className="text-end">{m(c.label)}</div>
            </TableHead>
          ))}
          <TableHead>
            <div className="text-end">{gt({ context: "session usage row label" })`Cost`}</div>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ row, segments }) => (
          <TableRow key={row.model}>
            <TableCell>{row.model}</TableCell>
            {columns.map((c) => (
              <TableCell key={c.index}>
                <div className="text-end">
                  {row.costUsd === null ? "–" : formatUsd(segments[c.index]!.value)}
                </div>
              </TableCell>
            ))}
            <TableCell>
              <div className="text-end">{modelPrice(row.costUsd, row.partial, gt`Unpriced`)}</div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function CostParts({ models }: { models: readonly ModelCost[] }) {
  const gt = useGT();
  const categories = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: 0 };
  for (const row of models) {
    const parts = modelParts(row);
    for (const key of ["input", "cacheRead", "cacheWrite", "output", "unsplit"] as const)
      categories[key] += parts[key];
  }
  return (
    <UsageShareBar
      label={gt`Cost by type`}
      segments={costTypeSegments(categories)}
      format={formatUsd}
    />
  );
}

function UsageDetails({ usage }: { usage: UsageSessionSummary }) {
  const gt = useGT();
  if (!usage) return <p>{gt`Unavailable`}</p>;
  const stats = [
    [
      gt({ context: "session usage row label" })`Cost`,
      modelPrice(usage.costUsd, usage.partialCost, gt`Unpriced`),
    ],
    [
      gt`Input / output`,
      formatTokens(usage.inputTokens) + " / " + formatTokens(usage.outputTokens),
    ],
    [gt`Cache hit rate`, sessionCacheHitDisplay(usage)],
  ];
  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-xl font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {usage.models && (
        <>
          <CostParts models={usage.models} />
          {usage.models.length > 0 && <ModelCostsTable models={usage.models} />}
        </>
      )}
    </div>
  );
}

function PromptTokenRow({
  label,
  tokens,
  usedTokens,
  locale,
}: {
  readonly label: ReactNode;
  readonly tokens: number | null;
  readonly usedTokens: number;
  readonly locale: ReturnType<typeof useLocale>;
}) {
  return (
    <div className="ms-4 grid grid-cols-[1fr_auto_4rem] gap-2 py-1">
      <span>{label}</span>
      <span>{tokens === null ? "–" : formatCount(tokens, locale)}</span>
      <span className="text-end text-muted-foreground">
        {tokens === null ? "–" : formatPercent(tokens / usedTokens)}
      </span>
    </div>
  );
}

function PromptRows({ snapshot }: { snapshot: SessionPromptSnapshot }) {
  const gt = useGT();
  const locale = useLocale();
  const labels = {
    user: gt`User`,
    assistant: gt`Assistant`,
    toolCall: gt`Tool call`,
    toolResult: gt`Tool result`,
    system: gt`System prompt`,
    context: gt`Context window`,
    other: gt`Other`,
  };
  const groups: SessionPromptSnapshot["messages"][number][][] = [];
  for (const message of snapshot.messages) {
    if (message.kind === "user" || !groups.length) groups.push([]);
    groups[groups.length - 1]!.push(message);
  }
  const systemTokens = snapshot.systemGroups.reduce((sum, group) => sum + group.tokens, 0);
  const known = snapshot.messages.reduce((sum, m) => sum + (m.tokens ?? 0), systemTokens);
  return (
    <div className="mt-4">
      {snapshot.systemGroups.length > 0 && (
        <details className="border-t border-border/65 py-2">
          <summary className="cursor-pointer">
            {gt`System and tools`}
            <span className="float-end">{formatCount(systemTokens, locale)}</span>
          </summary>
          {snapshot.systemGroups.map((group) => (
            <PromptTokenRow
              key={group.name}
              label={group.name}
              tokens={group.tokens}
              usedTokens={snapshot.usedTokens}
              locale={locale}
            />
          ))}
        </details>
      )}
      {groups.map((group, i) => {
        const count = group.reduce((sum, m) => sum + (m.tokens ?? 0), 0);
        const unknown = group.some((m) => m.tokens === null);
        return (
          <details key={group[0]!.position} className="border-t border-border/65 py-2">
            <summary className="cursor-pointer">
              {group[0]?.kind === "user"
                ? gt`Turn ${{ number: i + (groups[0]?.[0]?.kind === "user" ? 1 : 0) }}`
                : gt`Context window`}
              <span className="float-end">
                {unknown && count ? "≥ " : ""}
                {unknown && !count ? "–" : formatCount(count, locale)}
              </span>
            </summary>
            {group.map((message) => (
              <PromptTokenRow
                key={message.position}
                label={labels[message.kind]}
                tokens={message.tokens}
                usedTokens={snapshot.usedTokens}
                locale={locale}
              />
            ))}
          </details>
        );
      })}
      {known < snapshot.usedTokens && (groups.length > 0 || snapshot.systemGroups.length > 0) && (
        <div className="flex justify-between border-t py-2">
          <span>{gt`Unattributed`}</span>
          <span>{formatCount(snapshot.usedTokens - known, locale)}</span>
        </div>
      )}
    </div>
  );
}

function ContextDetails({
  session,
  providerThreadId,
  context,
  snapshot,
}: {
  session: ScopedThreadRef;
  providerThreadId: ProviderThreadId;
  context: ContextWindowSnapshot | null;
  snapshot: SessionPromptSnapshot | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const thread = useQuietThreadProjection(session)?.projection;
  const provider = thread?.providerThreads.find((p) => p.id === providerThreadId);
  const used = snapshot?.usedTokens ?? context?.usedTokens;
  const max = snapshot ? snapshot.maxTokens : context?.maxTokens;
  const history = new Map<
    string,
    { ordinal: number; items: Array<{ id: string; label: string }> }
  >();
  if (provider?.driver === "codex" && thread) {
    const runs = new Map(
      thread.runs
        .filter((r) => r.providerThreadId === providerThreadId)
        .map((r) => [r.id, r.ordinal]),
    );
    for (const { item } of thread.visibleTurnItems) {
      const ordinal = item.runId ? runs.get(item.runId) : undefined;
      if (
        !item.runId ||
        ordinal === undefined ||
        (item.providerThreadId && item.providerThreadId !== providerThreadId)
      )
        continue;
      const group = history.get(item.runId) ?? { ordinal, items: [] };
      const label =
        item.type === "user_message"
          ? gt`User`
          : item.type === "assistant_message"
            ? gt`Assistant`
            : item.type === "reasoning"
              ? gt`Reasoning`
              : item.title || item.type.replaceAll("_", " ");
      group.items.push({ id: item.id, label });
      history.set(item.runId, group);
    }
  }
  return (
    <div className="text-sm">
      <p className="text-2xl font-semibold">
        {used == null ? "–" : formatCount(used, locale)}
        {max != null && (
          <span className="text-sm font-normal text-muted-foreground">
            {" "}
            / {formatCount(max, locale)}
          </span>
        )}
      </p>
      {snapshot && <PromptRows snapshot={snapshot} />}
      {history.size > 0 && (
        <details className="mt-4 border-t py-3">
          <summary className="cursor-pointer font-medium">{gt`Reconstructed history`}</summary>
          {[...history.entries()]
            .sort(([, a], [, b]) => a.ordinal - b.ordinal)
            .map(([id, group]) => (
              <details key={id} className="ms-3 mt-2">
                <summary className="cursor-pointer">
                  {gt`Turn ${{ number: group.ordinal }}`}
                </summary>
                <ol className="ms-6 list-decimal text-muted-foreground">
                  {group.items.map(({ id: itemId, label }) => (
                    <li key={itemId}>{label}</li>
                  ))}
                </ol>
              </details>
            ))}
        </details>
      )}
    </div>
  );
}

export function SessionDetailsDialog({
  session,
  providerThreadId,
  usage,
  context,
  tab,
  onTab,
  onClose,
}: {
  session: ScopedThreadRef;
  providerThreadId: ProviderThreadId;
  usage: UsageSessionSummary;
  context: ContextWindowSnapshot | null;
  tab: SessionDetailsTab;
  onTab: (tab: SessionDetailsTab) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{gt`Session details`}</DialogTitle>
          <ToggleGroup
            variant="segmented"
            aria-label={gt`Session details`}
            value={[tab]}
            onValueChange={(next) => {
              if (next[0] === "usage" || next[0] === "context") onTab(next[0]);
            }}
          >
            <Toggle value="usage">{gt`Usage`}</Toggle>
            <Toggle value="context">{gt({ context: "context window row label" })`Context`}</Toggle>
          </ToggleGroup>
        </DialogHeader>
        <DialogPanel>
          <div className="tabular-nums">
            {tab === "usage" ? (
              <UsageDetails usage={usage} />
            ) : (
              <ContextDetails
                session={session}
                providerThreadId={providerThreadId}
                context={context}
                snapshot={usage?.snapshot}
              />
            )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
