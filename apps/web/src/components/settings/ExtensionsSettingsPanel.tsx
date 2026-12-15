import { T, useGT, useMessages } from "gt-react";

import { BUILT_IN_EXTENSIONS } from "~/extensions/registry";
import { extensionSearchAnchorId, type ExtensionDescriptor } from "~/extensions/types";
import { Badge } from "../ui/badge";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

function ExtensionRow({ extension }: { readonly extension: ExtensionDescriptor }) {
  const messages = useMessages();
  const Status = extension.renderStatus;
  const Controls = extension.renderControls;
  const Details = extension.renderDetails;
  const hasPoints =
    (extension.provides !== undefined && extension.provides.length > 0) ||
    (extension.uses !== undefined && extension.uses.length > 0);

  return (
    <SettingsRow
      id={extension.searchAnchorId ?? extensionSearchAnchorId(extension.id)}
      data-extension-id={extension.id}
      data-extension-lifecycle={extension.lifecycle}
      title={
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span>{messages(extension.title)}</span>
          {extension.builtin ? (
            <Badge size="sm" variant="secondary">
              <T context="extension origin badge">Built-in</T>
            </Badge>
          ) : null}
          {extension.lifecycle === "always-on" ? (
            <Badge size="sm" variant="outline">
              <T context="extension lifecycle badge">Always on</T>
            </Badge>
          ) : null}
          {Status ? <Status /> : null}
        </span>
      }
      description={messages(extension.description)}
      status={
        hasPoints || Details ? (
          <div className="space-y-1">
            {hasPoints ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {extension.provides?.map((pointId) => (
                  <span
                    key={`provides:${pointId}`}
                    data-extension-provides={pointId}
                    className="inline-flex items-center gap-1 rounded-sm border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-2xs leading-tight text-muted-foreground"
                  >
                    <T context="extension point relationship">Provides:</T>
                    <span>{pointId}</span>
                  </span>
                ))}
                {extension.uses?.map((pointId) => (
                  <span
                    key={`uses:${pointId}`}
                    data-extension-uses={pointId}
                    className="inline-flex items-center gap-1 rounded-sm border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-2xs leading-tight text-muted-foreground"
                  >
                    <T context="extension point relationship">Uses:</T>
                    <span>{pointId}</span>
                  </span>
                ))}
              </div>
            ) : null}
            {Details ? <Details /> : null}
          </div>
        ) : undefined
      }
      control={<Controls />}
    />
  );
}

export function ExtensionsSettingsPanel() {
  const gt = useGT();

  return (
    <SettingsPageContainer>
      <SettingsSection
        id="extensions-built-in"
        title={gt`Built-in`}
        description={gt`Core capabilities packaged as built-in extensions. They stay installed and expose extension points to the workspace.`}
      >
        {BUILT_IN_EXTENSIONS.map((extension) => (
          <ExtensionRow key={extension.id} extension={extension} />
        ))}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
