import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages } from "gt-react";

import {
  countEnabledPtcHarnesses,
  isPtcEngineUnhealthy,
  isPtcSupported,
  ptcEngineStatusMessage,
} from "~/components/settings/underscode/ptcSettings.logic";
import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import type { ExtensionDefinition } from "../types";

function usePtcExtensionEnvironment() {
  const scope = useOptionalSettingsScope();
  const { environments } = useEnvironments();
  const selected = scope?.environment ?? null;
  if (selected !== null && isPtcSupported(selected.serverConfig)) {
    return selected;
  }
  return (
    environments.find((environment) => isPtcSupported(environment.serverConfig)) ??
    selected ??
    environments[0] ??
    null
  );
}

const FALSE_ATOM = Atom.make(false);

function usePtcExtensionState() {
  const m = useMessages();
  const environment = usePtcExtensionEnvironment();
  const environmentId = environment?.environmentId ?? null;
  const supported = isPtcSupported(environment?.serverConfig);
  const canRead = useAtomValue(
    environmentId !== null && supported
      ? serverEnvironment.underscodePtcPermissionAtom(environmentId)
      : FALSE_ATOM,
  );
  const query = useEnvironmentQuery(
    environmentId !== null && supported && canRead
      ? serverEnvironment.underscodePtc({ environmentId, input: {} })
      : null,
    m,
  );
  return { environment, environmentId, supported, canRead, snapshot: query.data };
}

function UnderscodePtcExtensionStatus() {
  const { supported, snapshot } = usePtcExtensionState();
  if (!supported) {
    return (
      <Badge size="sm" variant="secondary" data-extension-status="unavailable">
        <T context="extension status">Unavailable</T>
      </Badge>
    );
  }
  if (snapshot === null) {
    return null;
  }
  if (snapshot.enabled && isPtcEngineUnhealthy(snapshot.engine.status)) {
    return (
      <Badge size="sm" variant="error" data-extension-status={snapshot.engine.status}>
        <T context="extension status">Engine unavailable</T>
      </Badge>
    );
  }
  return (
    <Badge
      size="sm"
      variant={snapshot.enabled ? "info" : "secondary"}
      data-extension-status={snapshot.enabled ? "on" : "off"}
    >
      {snapshot.enabled ? (
        <T context="extension status">On</T>
      ) : (
        <T context="extension status">Off</T>
      )}
    </Badge>
  );
}

function UnderscodePtcExtensionControls() {
  const gt = useGT();
  const { environmentId, supported } = usePtcExtensionState();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={!supported}
      render={
        supported ? (
          <Link
            to="/settings/tools"
            {...(environmentId !== null ? { search: { machine: environmentId } } : {})}
            hash="underscode-ptc"
          />
        ) : undefined
      }
    >
      {gt`Configure in Tools`}
    </Button>
  );
}

function UnderscodePtcExtensionDetails() {
  const gt = useGT();
  const m = useMessages();
  const { supported, snapshot } = usePtcExtensionState();
  if (!supported || snapshot === null) return null;

  const engineStatus = m(ptcEngineStatusMessage(snapshot.engine.status));
  const engineSummary =
    snapshot.engine.status === "ready" && snapshot.engine.version
      ? `${engineStatus} · ${snapshot.engine.version}`
      : engineStatus;
  const enabledHarnesses = countEnabledPtcHarnesses(snapshot);

  return (
    <div
      data-extension-ptc-summary="true"
      className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
    >
      <span>{gt`Engine: ${{ status: engineSummary }}`}</span>
      <span>{gt`${{ count: enabledHarnesses }} harnesses enabled`}</span>
      {snapshot.pins.length > 0 ? (
        <span>{gt`${{ count: snapshot.pins.length }} pinned`}</span>
      ) : null}
    </div>
  );
}

export const underscodePtcExtension: ExtensionDefinition = {
  id: "underscode.ptc",
  lifecycle: "configurable",
  scope: "environment",
  title: msg("Code Mode (PTC)"),
  description: msg(
    "Folds MCP servers behind a managed Code Engine sandbox so agents can compose tools in code without flooding context.",
  ),
  renderStatus: UnderscodePtcExtensionStatus,
  renderControls: UnderscodePtcExtensionControls,
  renderDetails: UnderscodePtcExtensionDetails,
};
