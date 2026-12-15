import { BUILT_IN_EXTENSION_DEFINITIONS } from "./builtins";
import { isExtensionIdAvailable, type ExtensionDescriptor, type ExtensionTier } from "./types";

/**
 * Host-stamped built-in extensions. Individual built-in modules never self-declare `builtin`;
 * the host assigns `tier: "builtin"` and `builtin: true` during assembly.
 */
export const BUILT_IN_EXTENSIONS: ReadonlyArray<ExtensionDescriptor> =
  BUILT_IN_EXTENSION_DEFINITIONS.map((definition) => ({
    ...definition,
    tier: "builtin",
    builtin: true,
  }));

export const BUILT_IN_EXTENSION_IDS: ReadonlySet<string> = new Set(
  BUILT_IN_EXTENSIONS.map((extension) => extension.id),
);

const EXTENSIONS_BY_ID: ReadonlyMap<string, ExtensionDescriptor> = new Map(
  BUILT_IN_EXTENSIONS.map((extension) => [extension.id, extension] as const),
);

export function listExtensions(options?: {
  readonly tier?: ExtensionTier;
}): ReadonlyArray<ExtensionDescriptor> {
  if (!options?.tier) return BUILT_IN_EXTENSIONS;
  return BUILT_IN_EXTENSIONS.filter((extension) => extension.tier === options.tier);
}

export function getExtensionById(id: string): ExtensionDescriptor | undefined {
  return EXTENSIONS_BY_ID.get(id);
}

export function isBuiltInExtensionId(id: string): boolean {
  return BUILT_IN_EXTENSION_IDS.has(id);
}

export function isRegistrableExtensionId(id: string): boolean {
  return isExtensionIdAvailable(id, BUILT_IN_EXTENSION_IDS);
}
