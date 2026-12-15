import type { ComponentType } from "react";
import type { Msg } from "gt-react";

/** Extension tier: `builtin` (host-mounted), `declarative` (e.g. themes/wallpapers), `external`. */
export type ExtensionTier = "builtin" | "declarative" | "external";

/**
 * Semantic control model for an extension:
 * - `always-on`: Core container/foundation that stays active without a toggle switch.
 * - `configurable`: Module stays installed while its behavior is controlled directly by its
 *   own real setting (e.g., mode select or feature toggle), avoiding duplicate master switches.
 */
export type ExtensionLifecycle = "always-on" | "configurable";

export type ExtensionScope = "device" | "environment";

/**
 * Open extension points registered strictly as they are implemented ("open as we build").
 * Future orthogonal layers (such as a standalone background wallpaper layer independent of
 * color themes, e.g. `appearance.wallpaper`) will be added here only when shipped.
 */
export type ExtensionPointId = "timeline.floating-dock.slot" | "timeline.bottom-collapse.target";

/**
 * Author-facing definition for an extension module.
 * Built-in modules do not self-declare `builtin` or `tier`; the host registry stamps both.
 */
export interface ExtensionDefinition {
  readonly id: string;
  readonly lifecycle: ExtensionLifecycle;
  readonly scope: ExtensionScope;
  readonly title: string | Msg;
  readonly description: string | Msg;
  /** Settings search anchor ID on `/settings/extensions`. */
  readonly searchAnchorId?: string;
  /** Extension points exposed by this extension. */
  readonly provides?: ReadonlyArray<ExtensionPointId>;
  /** Extension points consumed by this extension (weakly coupled metadata). */
  readonly uses?: ReadonlyArray<ExtensionPointId>;
  /** Optional inline status indicator rendered beside the title badges. */
  readonly renderStatus?: ComponentType;
  /** Primary control area bound directly to the underlying feature state. */
  readonly renderControls: ComponentType;
  /** Optional live runtime summary rendered below the extension metadata. */
  readonly renderDetails?: ComponentType;
}

/** Host-registered extension descriptor with host-owned identity metadata. */
export interface ExtensionDescriptor extends ExtensionDefinition {
  readonly tier: ExtensionTier;
  readonly builtin: boolean;
}

export const RESERVED_EXTENSION_NAMESPACES = ["underscode", "t3code", "builtin"] as const;

const EXTENSION_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

function matchesIdOrSubnamespace(candidate: string, reserved: string): boolean {
  return candidate === reserved || candidate.startsWith(`${reserved}.`);
}

/**
 * Guards reserved host namespaces and built-in extension IDs (including dotted sub-IDs)
 * so future declarative or external extensions cannot shadow built-in capabilities.
 */
export function isExtensionIdAvailable(id: string, builtInIds: Iterable<string>): boolean {
  const normalized = id.trim().toLowerCase();
  if (normalized.length === 0 || normalized !== id || !EXTENSION_ID_PATTERN.test(normalized)) {
    return false;
  }
  for (const namespace of RESERVED_EXTENSION_NAMESPACES) {
    if (matchesIdOrSubnamespace(normalized, namespace)) {
      return false;
    }
  }
  for (const builtInId of builtInIds) {
    if (matchesIdOrSubnamespace(normalized, builtInId.trim().toLowerCase())) {
      return false;
    }
  }
  return true;
}

export function canUninstallExtension(extension: Pick<ExtensionDescriptor, "builtin">): boolean {
  return !extension.builtin;
}

export function extensionSearchAnchorId(id: string): string {
  return `extension-${id.replaceAll(".", "-")}`;
}
