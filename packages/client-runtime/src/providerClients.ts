import {
  AntigravitySettings,
  ClaudeSettings,
  CodexSettings,
  isProviderDriverKind,
  ProviderDriverKind,
} from "@t3tools/contracts";
import { acpRegistryClient } from "@t3tools/provider-acp-registry/client";
import { makeProviderClientRegistry, type ProviderIcon } from "@t3tools/provider-core/client";
import { modelShortName } from "@t3tools/provider-core/modelShortName";
import { cursorClient } from "@t3tools/provider-cursor/client";
import { fxClient } from "@t3tools/provider-fx/client";
import { kiroClient } from "@t3tools/provider-kiro/client";
import { museClient } from "@t3tools/provider-muse/client";
import { openCodeClient } from "@t3tools/provider-opencode/client";
import { piClient } from "@t3tools/provider-pi/client";

// OpenRouter's Ink and Cloud glyphs from https://openrouter.ai/brand.
export const openRouterIcon: ProviderIcon = {
  viewBox: "0 0 1024 730",
  fill: { light: "#03080A", dark: "#FCFCFE" },
  paths: [
    {
      d: "M795.893 0C915.776 0 1012.95 97.9963 1012.95 218.88C1012.95 339.764 915.776 437.76 795.893 437.76L1011.2 654.869C1038.55 682.447 1019.18 729.6 980.504 729.6H361.77C161.97 729.6 0 566.273 0 364.8C0 163.327 161.97 0 361.77 0L795.893 0ZM361.77 145.92C241.89 145.92 144.708 243.916 144.708 364.8C144.708 485.684 241.89 583.68 361.77 583.68C481.649 583.68 578.831 485.684 578.831 364.8C578.831 243.916 481.649 145.92 361.77 145.92Z",
    },
  ],
};

// ElevenLabs' two-bar mark from https://elevenlabs.io/brand.
export const elevenLabsIcon: ProviderIcon = {
  viewBox: "0 0 24 24",
  fill: { light: "#000000", dark: "#FFFFFF" },
  paths: [{ d: "M7 3h3.5v18H7zM13.5 3H17v18h-3.5z" }],
};

// xAI's mark, used by its speech APIs.
export const xaiIcon: ProviderIcon = {
  viewBox: "0 0 24 24",
  fill: { light: "#0F0F0F", dark: "#F5F5F5" },
  paths: [
    {
      d: "M9.26905 15.284L17.2479 9.36086C17.6391 9.07047 18.1981 9.18374 18.3845 9.63478C19.3655 12.0135 18.9272 14.8721 16.9755 16.8349C15.0238 18.7976 12.3082 19.228 9.8261 18.2477L7.1146 19.5102C11.0037 22.1834 15.7263 21.5223 18.6774 18.5525C21.0182 16.1985 21.7432 12.9897 21.0653 10.0961L21.0714 10.1023C20.0884 5.85143 21.3131 4.15233 23.8218 0.677913C23.8812 0.595532 23.9406 0.513151 24 0.428711L20.6987 3.74866V3.73836L9.267 15.2861",
    },
    {
      d: "M7.62249 16.7237C4.83113 14.0422 5.3124 9.89222 7.69417 7.49905C9.45541 5.72786 12.341 5.00497 14.86 6.06768L17.5653 4.81138C17.0779 4.45714 16.4533 4.07613 15.7365 3.80839C12.4966 2.46764 8.6178 3.13492 5.98413 5.78141C3.45081 8.32904 2.65415 12.2463 4.02219 15.5889C5.04412 18.0871 3.36889 19.8541 1.68137 21.6377C1.08337 22.2699 0.483318 22.9022 0 23.5716L7.62045 16.7257",
    },
  ],
};

// DeepSeek's whale mark.
export const deepSeekIcon: ProviderIcon = {
  viewBox: "0 0 24 24",
  fill: { light: "#4D6BFE", dark: "#6E8BFF" },
  paths: [
    {
      d: "M22.416 6.722c-.363-.217-.693.035-.86.197-.174.167-.304.342-.384.426-.153.163-.295.367-.51.503-.425.27-.929.307-1.404.197-.846-.195-1.564-.953-2.203-1.466-.793-.638-1.559-.865-2.094-.865-.543 0-.897.185-1.095.36-.343.303-.444.71-.477 1.132-.034.43.019.903.058 1.242.02.181.033.363.012.543-.035.302-.175.596-.417.78-.282.216-.67.256-1.012.162-.541-.148-.978-.548-1.39-.908-.904-.792-1.825-1.54-2.992-1.914-1.38-.443-2.893-.375-4.205.238C2.103 7.985 1.073 9.212.567 10.67c-.45 1.298-.524 2.752-.09 4.063.485 1.466 1.505 2.715 2.774 3.553 1.445.955 3.175 1.414 4.896 1.463 2.026.058 4.113-.412 5.915-1.363.57-.301 1.116-.65 1.622-1.046.306-.239.654-.503.987-.704.185-.112.4-.232.618-.239.21-.007.376.099.512.248.144.158.273.329.406.495.219.272.468.549.793.694.46.204 1.035.126 1.425-.203.168-.141.29-.355.256-.581-.032-.21-.186-.378-.348-.503-.33-.254-.728-.395-1.096-.575-.38-.185-.754-.418-.977-.787-.116-.191-.188-.41-.2-.634-.017-.314.072-.625.197-.91.224-.51.563-.957.932-1.372.707-.795 1.546-1.463 2.271-2.244.62-.667 1.196-1.434 1.463-2.313.153-.503.214-1.076.006-1.569a.897.897 0 0 0-.512-.441ZM14.66 14.37c-.427.392-.92.715-1.44.974-1.158.576-2.492.819-3.776.678-1.132-.124-2.25-.53-3.155-1.23-.735-.569-1.309-1.352-1.584-2.245a3.34 3.34 0 0 1-.131-1.359c.063-.523.257-1.03.575-1.451.318-.421.76-.75 1.258-.922.596-.205 1.26-.177 1.853.031.74.26 1.38.761 1.984 1.25.568.46 1.14.94 1.815 1.233.68.295 1.453.368 2.172.185.46-.117.89-.34 1.252-.644.132-.11.275-.239.449-.26.185-.023.362.088.458.244.115.188.12.426.077.638-.075.374-.287.71-.506 1.015-.403.562-.892 1.06-1.401 1.526Z",
    },
  ],
};

export const providerClients = makeProviderClientRegistry([
  {
    driverKind: ProviderDriverKind.make("codex"),
    label: "Codex",
    modelFamilies: ["GPT-", "GPT "],
    acpRegistryAgentIds: ["codex-acp"],
    settingsSchema: CodexSettings,
  },
  {
    driverKind: ProviderDriverKind.make("claudeAgent"),
    label: "Claude",
    modelFamilies: ["Claude "],
    acpRegistryAgentIds: ["claude-acp"],
    settingsSchema: ClaudeSettings,
  },
  cursorClient,
  fxClient,
  openCodeClient,
  {
    driverKind: ProviderDriverKind.make("antigravity"),
    label: "Antigravity",
    modelFamilies: ["Gemini "],
    acpRegistryAgentIds: ["antigravity-acp"],
    settingsSchema: AntigravitySettings,
    nativeCommandsShadowSkills: true,
  },
  kiroClient,
  museClient,
  piClient,
  acpRegistryClient,
]);

export function getProviderClient(driver: string | null | undefined) {
  return isProviderDriverKind(driver) ? providerClients.get(driver) : undefined;
}

export function resolveModelShortName(
  model: { readonly name: string; readonly shortName?: string | undefined },
  driverKind: ProviderDriverKind | null | undefined,
): string | undefined {
  if (model.shortName) return model.shortName;
  const families = driverKind ? providerClients.get(driverKind)?.modelFamilies : undefined;
  return modelShortName(model.name, families ?? []);
}
