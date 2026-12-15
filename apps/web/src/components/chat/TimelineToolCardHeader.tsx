import { msg, useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";

import { useCopyToClipboard, type ClipboardTarget } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import type { TimelineToolCardDensity, TimelineToolCardModel } from "./timelineToolCardModel";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";

export function ToolCardIcon({
  model,
  density,
  surface,
  muted,
}: {
  readonly model: TimelineToolCardModel;
  readonly density: TimelineToolCardDensity;
  /** Which column owns the icon; the value is asserted by the card browser tests. */
  readonly surface: "header" | "row";
  readonly muted: boolean;
}) {
  const gt = useGT();
  return (
    <span
      data-tool-card-icon={surface}
      className={cn(
        "flex items-center justify-center",
        density === "compact" ? "size-3.5" : "size-4",
        model.iconClassName,
        density === "compact" && !model.failed && !model.warning && !model.destructive
          ? "request-hop-tool-icon"
          : undefined,
      )}
      role={model.failed ? "img" : undefined}
      aria-label={model.failed ? gt`Tool call failed` : undefined}
    >
      <ToolActivityIconView
        icon={model.toolIcon}
        fallbackName={model.iconName}
        className={cn(
          "block shrink-0 stroke-2",
          density === "compact" ? "size-3.5" : "size-4",
          density === "compact" && "request-hop-tool-icon-svg",
        )}
        muted={muted}
      />
    </span>
  );
}

export function ToolCardHeaderIcon({
  model,
  density,
  leadingIconRendered,
}: {
  readonly model: TimelineToolCardModel;
  readonly density: TimelineToolCardDensity;
  /** The row's leading column already draws the icon; the header must not draw it twice. */
  readonly leadingIconRendered: boolean;
}) {
  if (leadingIconRendered) return null;
  return <ToolCardIcon model={model} density={density} surface="header" muted />;
}

export function ShellNameBadge({ shell }: { readonly shell: string }) {
  return (
    <span
      data-shell-badge
      className="inline-flex shrink-0 items-center rounded-md border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-2xs leading-none text-muted-foreground"
    >
      {shell}
    </span>
  );
}

export function ToolCardCopyButton({
  text,
  label,
  target,
  className,
}: {
  readonly text: string;
  readonly label: string;
  readonly target: ClipboardTarget;
  readonly className?: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1500, target });
  return (
    <span
      className={cn(
        "inline-flex opacity-70 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 focus-within:opacity-100 data-[copied=true]:opacity-100",
        className,
      )}
      data-copied={isCopied ? "true" : undefined}
    >
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={label}
        aria-disabled={text.length === 0 ? true : undefined}
        onClick={() => {
          if (text.length > 0) copyToClipboard(text, undefined);
        }}
      >
        {isCopied ? (
          <CheckIcon aria-hidden className="size-3.5 text-success-foreground" />
        ) : (
          <CopyIcon aria-hidden className="size-3.5" />
        )}
      </Button>
    </span>
  );
}

export const commandClipboardTarget: ClipboardTarget = {
  target: "command",
  unavailableMessage: msg("Clipboard API is unavailable while copying command."),
  failureMessage: msg("Failed to copy command to the clipboard."),
};

export const outputClipboardTarget: ClipboardTarget = {
  target: "output",
  unavailableMessage: msg("Clipboard API is unavailable while copying output."),
  failureMessage: msg("Failed to copy output to the clipboard."),
};

export const codeClipboardTarget: ClipboardTarget = {
  target: "code",
  unavailableMessage: msg("Clipboard API is unavailable while copying code."),
  failureMessage: msg("Failed to copy code to the clipboard."),
};
