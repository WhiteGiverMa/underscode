import type { ExtensionDefinition } from "../types";
import { timelineBottomCollapseExtension } from "./timelineBottomCollapse";
import { timelineFloatingDockExtension } from "./timelineFloatingDock";
import { underscodePtcExtension } from "./underscodePtc";

/**
 * Single authoritative list of built-in extension definitions assembled by the host.
 * Future orthogonal built-in extensions (for example, an independent background wallpaper
 * layer `appearance.wallpaper` orthogonal to color themes) register here once implemented.
 */
export const BUILT_IN_EXTENSION_DEFINITIONS: ReadonlyArray<ExtensionDefinition> = [
  timelineFloatingDockExtension,
  timelineBottomCollapseExtension,
  underscodePtcExtension,
];
