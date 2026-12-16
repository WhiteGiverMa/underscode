import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { PinIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ManagedControl } from "../../ManagedPolicy";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { toastManager } from "../../ui/toast";
import {
  extractPtcErrorCode,
  formatPtcRouteTooltip,
  isPtcPolicyLocked,
  isPtcSupported,
  ptcErrorMessage,
  summarizePtcServerRoute,
  type PtcServerBadgeKind,
} from "./ptcSettings.logic";

function routeBadgeVariant(
  badge: PtcServerBadgeKind,
): "secondary" | "outline" | "warning" | "error" {
  switch (badge) {
    case "folded":
      return "secondary";
    case "pinned":
      return "outline";
    case "conflict":
      return "warning";
    case "unavailable":
      return "error";
  }
}

function RouteBadgeLabel({ badge }: { readonly badge: PtcServerBadgeKind }) {
  switch (badge) {
    case "folded":
      return <T context="MCP server PTC routing badge">PTC folded</T>;
    case "pinned":
      return <T context="MCP server PTC routing badge">Top-level direct</T>;
    case "conflict":
      return <T context="MCP server PTC routing badge">Native conflict</T>;
    case "unavailable":
      return <T context="MCP server PTC routing badge">Unavailable</T>;
  }
}

export function PtcServerRouteControl({
  environmentId,
  serverName,
  projectId = null,
  canEdit,
  editDisabledReason,
  lockedReason,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverName: string;
  readonly projectId?: ProjectId | null;
  readonly canEdit: boolean;
  readonly editDisabledReason: string | undefined;
  readonly lockedReason: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supported = isPtcSupported(serverConfig);
  const canRead = useAtomValue(serverEnvironment.underscodePtcPermissionAtom(environmentId));
  const policy = useManagedPolicy(environmentId);
  const query = useEnvironmentQuery(
    supported && canRead
      ? serverEnvironment.underscodePtc({
          environmentId,
          input: projectId !== null ? { projectId } : {},
        })
      : null,
    m,
  );
  const updatePtc = useAtomCommand(serverEnvironment.updateUnderscodePtc, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);

  if (!supported || !canRead || query.data === null) return null;

  const snapshot = query.data;
  const serverRef = { projectId, name: serverName };
  const summary = summarizePtcServerRoute(snapshot, serverRef);
  const managedReason = policy && gt`Managed by ${{ organization: policy.organization }}.`;
  const effectiveLockedReason =
    lockedReason ?? (isPtcPolicyLocked(policy) ? managedReason : undefined);

  const togglePin = async () => {
    setSaving(true);
    const result = await updatePtc({
      environmentId,
      input: {
        ...(projectId !== null ? { projectId } : {}),
        expectedRevision: snapshot.revision,
        change: {
          type: "setPin",
          server: serverRef,
          pinned: !summary.pinned,
        },
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      const code = extractPtcErrorCode(result.cause);
      toastManager.add({
        type: code === "revision_conflict" ? "info" : "error",
        title: gt`Couldn't update pin for ${{ server: serverName }}`,
        description:
          code !== null ? m(ptcErrorMessage(code)) : formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  return (
    <PtcServerRouteControlView
      serverName={serverName}
      summary={summary}
      canEdit={canEdit}
      saving={saving}
      editDisabledReason={editDisabledReason}
      lockedReason={effectiveLockedReason}
      onTogglePin={() => void togglePin()}
    />
  );
}

export function PtcServerRouteControlView({
  serverName,
  summary,
  canEdit,
  saving = false,
  editDisabledReason,
  lockedReason,
  onTogglePin,
}: {
  readonly serverName: string;
  readonly summary: ReturnType<typeof summarizePtcServerRoute>;
  readonly canEdit: boolean;
  readonly saving?: boolean;
  readonly editDisabledReason: string | undefined;
  readonly lockedReason: string | undefined;
  readonly onTogglePin: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const pinDisabled = !canEdit || lockedReason !== undefined || saving;
  const detailTooltip = formatPtcRouteTooltip(summary.activeRoutes, m);

  const pinActionLabel = summary.pinned
    ? gt`Unpin ${{ server: serverName }} (fold into PTC)`
    : gt`Pin ${{ server: serverName }} to top-level direct`;
  const pinTooltip = summary.pinned
    ? gt`Pinned to top-level direct. Click to fold into PTC.`
    : gt`Folded into PTC. Click to pin to top-level direct.`;

  const pinButton = (
    <Button
      type="button"
      size="icon-sm"
      variant={summary.pinned ? "secondary" : "ghost"}
      disabled={pinDisabled}
      aria-pressed={summary.pinned}
      aria-busy={saving}
      aria-label={pinActionLabel}
      data-ptc-pin-button={serverName}
      onClick={onTogglePin}
    >
      <PinIcon
        aria-hidden
        className={cn(
          "size-3.5",
          summary.pinned ? "fill-current text-foreground" : "text-muted-foreground",
        )}
      />
    </Button>
  );

  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5"
      data-ptc-server-control={serverName}
    >
      {summary.badge !== null ? (
        detailTooltip.length > 0 ? (
          <SharedTooltipTrigger
            render={
              <Badge
                tabIndex={0}
                size="sm"
                variant={routeBadgeVariant(summary.badge)}
                data-ptc-route-badge={summary.badge}
                className="cursor-default"
              />
            }
            label={detailTooltip}
            className="whitespace-pre-line"
          >
            <RouteBadgeLabel badge={summary.badge} />
          </SharedTooltipTrigger>
        ) : (
          <Badge
            size="sm"
            variant={routeBadgeVariant(summary.badge)}
            data-ptc-route-badge={summary.badge}
          >
            <RouteBadgeLabel badge={summary.badge} />
          </Badge>
        )
      ) : null}

      {lockedReason !== undefined ? (
        <ManagedControl reason={lockedReason}>{pinButton}</ManagedControl>
      ) : editDisabledReason !== undefined ? (
        <SharedTooltipTrigger
          render={
            <span
              tabIndex={0}
              role="group"
              aria-disabled="true"
              aria-label={editDisabledReason}
              className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={editDisabledReason}
        >
          <span inert className="inline-flex">
            {pinButton}
          </span>
        </SharedTooltipTrigger>
      ) : (
        <SharedTooltipTrigger render={pinButton} label={pinTooltip} />
      )}
    </span>
  );
}
