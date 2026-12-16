import {
  AuthSettingsWriteScope,
  PTC_HARNESSES,
  PtcHarnessMode,
  type EnvironmentId,
  type PtcChange,
  type PtcHarness,
  type PtcSnapshot,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { CircleHelpIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { useManagedPolicy } from "../../../state/managedPolicy";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { ManagedControl } from "../../ManagedPolicy";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { SettingsRow, SettingsSection } from "../settingsLayout";
import { useSettingsScope } from "../SettingsScopeContext";
import {
  extractPtcErrorCode,
  harnessMode,
  isPtcEngineUnhealthy,
  isPtcPolicyLocked,
  isPtcSupported,
  PTC_HARNESS_LABELS,
  PTC_MODE_LABELS,
  ptcEngineStatusMessage,
  ptcErrorMessage,
  ptcReasonMessage,
} from "./ptcSettings.logic";

export function PtcSettingsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const { scope } = useSettingsScope();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supported = isPtcSupported(serverConfig);
  const canRead = useAtomValue(serverEnvironment.underscodePtcPermissionAtom(environmentId));
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  const query = useEnvironmentQuery(
    supported && canRead ? serverEnvironment.underscodePtc({ environmentId, input: {} }) : null,
    m,
  );
  const updatePtc = useAtomCommand(serverEnvironment.updateUnderscodePtc, {
    reportFailure: false,
  });
  const [mutatingKey, setMutatingKey] = useState<string | null>(null);

  if (!supported) return null;

  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const managedReason = policy && gt`Managed by ${{ organization: policy.organization }}.`;
  const rootLockedReason = isPtcPolicyLocked(policy) ? managedReason : undefined;
  const editDisabledReason = !canRead
    ? gt`This connection lacks permission to manage providers on the selected environment.`
    : !canWriteSettings
      ? gt`This connection lacks permission to change settings on the selected environment.`
      : projectScoped
        ? gt`Code Mode settings apply to the whole environment. Select All projects to change them.`
        : undefined;
  const canEdit = canRead && canWriteSettings && !projectScoped && rootLockedReason === undefined;

  const applyChange = async (snapshot: PtcSnapshot, change: PtcChange, key: string) => {
    setMutatingKey(key);
    const result = await updatePtc({
      environmentId,
      input: {
        expectedRevision: snapshot.revision,
        change,
      },
    });
    setMutatingKey(null);
    if (result._tag === "Failure") {
      const code = extractPtcErrorCode(result.cause);
      toastManager.add({
        type: code === "revision_conflict" ? "info" : "error",
        title: gt`Couldn't update Code Mode settings`,
        description:
          code !== null ? m(ptcErrorMessage(code)) : formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  return (
    <SettingsSection id="underscode-ptc" title={gt`Code Mode (PTC)`}>
      {!canRead ? (
        <SettingsRow
          title={<T>Enable underscode Code Mode (PTC)</T>}
          description={editDisabledReason}
        />
      ) : query.data === null ? (
        query.error === null ? (
          <SettingsRow
            title={
              <span className="inline-flex items-center gap-2">
                <Spinner size="sm" tone="muted" />
                <T>Loading Code Mode status…</T>
              </span>
            }
            role="status"
            aria-live="polite"
            aria-busy="true"
          />
        ) : (
          <SettingsRow
            title={<T>Couldn't load Code Mode status</T>}
            description={<span role="alert">{query.error}</span>}
            control={
              <Button variant="outline" size="sm" onClick={() => query.refresh()}>
                <T>Try again</T>
              </Button>
            }
          />
        )
      ) : (
        <PtcSettingsCardBody
          snapshot={query.data}
          canEdit={canEdit}
          editDisabledReason={editDisabledReason}
          rootLockedReason={rootLockedReason}
          harnessLockedReason={(harness) =>
            isPtcPolicyLocked(policy, harness) ? managedReason : undefined
          }
          mutating={mutatingKey !== null}
          onToggleEnabled={(enabled) =>
            void applyChange(query.data!, { type: "setEnabled", enabled }, "enabled")
          }
          onChangeHarness={(harness, mode) =>
            void applyChange(
              query.data!,
              mode !== "off" && query.data!.harnesses[harness].mode === undefined
                ? { type: "setHarness", harness, enabled: mode === "fold" }
                : { type: "setHarness", harness, mode },
              `harness:${harness}`,
            )
          }
        />
      )}
    </SettingsSection>
  );
}

export function PtcSettingsCardBody({
  snapshot,
  canEdit,
  editDisabledReason,
  rootLockedReason,
  harnessLockedReason,
  mutating,
  onToggleEnabled,
  onChangeHarness,
}: {
  readonly snapshot: PtcSnapshot;
  readonly canEdit: boolean;
  readonly editDisabledReason: string | undefined;
  readonly rootLockedReason: string | undefined;
  readonly harnessLockedReason: (harness: PtcHarness) => string | undefined;
  readonly mutating: boolean;
  readonly onToggleEnabled: (enabled: boolean) => void;
  readonly onChangeHarness: (harness: PtcHarness, mode: PtcHarnessMode) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const engineUnhealthy = isPtcEngineUnhealthy(snapshot.engine.status);
  const engineBadgeVariant = engineUnhealthy
    ? "error"
    : snapshot.engine.status === "ready"
      ? "success"
      : snapshot.engine.status === "starting"
        ? "info"
        : "secondary";
  const engineStatusText = m(ptcEngineStatusMessage(snapshot.engine.status));
  const engineLabel =
    snapshot.engine.status === "ready" && snapshot.engine.version
      ? `${engineStatusText} · ${snapshot.engine.version}`
      : engineStatusText;
  const ptcTooltip = gt`PTC lets the model combine multiple tool calls in a single script and return only the results it needs. Even with many MCP servers connected, every tool definition does not have to stay in context.`;

  return (
    <>
      <SettingsRow
        title={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>
              <T>Enable underscode Code Mode (PTC)</T>
            </span>
            <SharedTooltipTrigger
              render={
                <span
                  tabIndex={0}
                  role="button"
                  aria-label={gt`About Code Mode (PTC)`}
                  className="inline-flex size-5 shrink-0 cursor-help items-center justify-center rounded-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
              label={ptcTooltip}
            >
              <CircleHelpIcon aria-hidden className="size-3.5" />
            </SharedTooltipTrigger>
            <Badge
              size="sm"
              variant={engineBadgeVariant}
              data-ptc-engine-status={snapshot.engine.status}
            >
              {engineLabel}
            </Badge>
          </span>
        }
        description={<T>Code Mode powered by underscode (via Code Engine)</T>}
        status={
          snapshot.enabled && engineUnhealthy ? (
            <p role="alert" data-ptc-engine-alert="true" className="text-xs text-destructive">
              <T>
                Code Engine is unavailable. Built-in and pinned servers remain active, while folded
                MCP servers are unavailable until Code Engine recovers.
              </T>
            </p>
          ) : snapshot.pendingReconnect ? (
            <p data-ptc-pending-reconnect="true" className="text-xs text-muted-foreground">
              <T>Active threads will apply the updated Code Mode configuration when idle.</T>
            </p>
          ) : editDisabledReason ? (
            <p className="text-xs text-muted-foreground">{editDisabledReason}</p>
          ) : undefined
        }
        control={
          <PtcGuardedControl lockedReason={rootLockedReason} disabledReason={editDisabledReason}>
            <Switch
              checked={snapshot.enabled}
              disabled={!canEdit || mutating}
              aria-label={gt`Enable underscode Code Mode (PTC)`}
              data-ptc-master-switch="true"
              onCheckedChange={(checked) => onToggleEnabled(Boolean(checked))}
            />
          </PtcGuardedControl>
        }
      />

      <div
        data-ptc-harness-list="true"
        className="divide-y divide-border/50 border-t border-border/50"
      >
        {PTC_HARNESSES.map((harness) => {
          const state = snapshot.harnesses[harness];
          const mode = harnessMode(state);
          const label = PTC_HARNESS_LABELS[harness];
          const lockedReason = harnessLockedReason(harness);
          const rowDisabled = !canEdit || lockedReason !== undefined || mutating;
          const note =
            state.reason !== undefined && state.supported
              ? m(ptcReasonMessage(state.reason))
              : null;
          const unsupportedLabel = !state.supported
            ? m(ptcReasonMessage(state.reason ?? "unsupported"))
            : null;

          return (
            <div
              key={harness}
              data-ptc-harness-row={harness}
              className="flex min-h-10.5 items-center justify-between gap-4 px-4 py-2 last:rounded-b-xl"
            >
              <div className="min-w-0">
                <div
                  className={cn(
                    "text-sm leading-5 font-medium",
                    !state.supported || (mode === "fold" && !snapshot.enabled)
                      ? "text-muted-foreground"
                      : "text-foreground",
                  )}
                >
                  {label}
                </div>
                {note ? <p className="text-xs leading-4 text-muted-foreground">{note}</p> : null}
              </div>

              <div className="flex max-w-[60%] shrink-0 items-center">
                {!state.supported ? (
                  <Badge size="sm" variant="secondary" data-ptc-harness-unsupported={harness}>
                    {unsupportedLabel}
                  </Badge>
                ) : (
                  <PtcGuardedControl
                    lockedReason={lockedReason}
                    disabledReason={editDisabledReason}
                  >
                    <Select<PtcHarnessMode>
                      value={mode}
                      disabled={rowDisabled}
                      onValueChange={(value) => value && onChangeHarness(harness, value)}
                    >
                      <SelectTrigger
                        size="compact"
                        variant="ghost"
                        className="min-w-0"
                        aria-label={gt`User MCP servers for ${{ harness: label }}`}
                      >
                        <SelectValue>{m(PTC_MODE_LABELS[mode])}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {PtcHarnessMode.literals.map((value) => (
                          <SelectItem
                            key={value}
                            value={value}
                            disabled={value === "off" && state.mode === undefined}
                          >
                            {m(PTC_MODE_LABELS[value])}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </PtcGuardedControl>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function PtcGuardedControl({
  lockedReason,
  disabledReason,
  children,
}: {
  readonly lockedReason: string | undefined;
  readonly disabledReason: string | undefined;
  readonly children: React.ReactNode;
}) {
  if (lockedReason !== undefined) {
    return <ManagedControl reason={lockedReason}>{children}</ManagedControl>;
  }
  if (disabledReason === undefined) return children;
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={0}
          role="group"
          aria-disabled="true"
          aria-label={disabledReason}
          className="inline-flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={disabledReason}
    >
      <span inert className="inline-flex">
        {children}
      </span>
    </SharedTooltipTrigger>
  );
}
