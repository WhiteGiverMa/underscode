import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render, stubGlobal } from "../../test/render";
import { VoiceRecordingCountdownBadge } from "../components/chat/ComposerSpeechButton";
import { chooseAudioDestination } from "./voiceConsent";
import {
  VoiceInputSession,
  useVoiceInputSessionSnapshot,
  useVoiceRecordingCountdown,
} from "./voiceInputSession";

function stubAudioCapture() {
  let receive: ((event: { data: Float32Array | "stopped" }) => void) | undefined;
  const resources = new DisposableStack();
  resources.use(
    stubGlobal(
      "AudioContext",
      class {
        audioWorklet = { addModule: async () => {} };
        createMediaStreamSource() {
          return { connect() {} };
        }
        resume = async () => {};
        close = async () => {};
      },
    ),
  );
  resources.use(
    stubGlobal(
      "AudioWorkletNode",
      class {
        port = {
          set onmessage(handler: typeof receive) {
            receive = handler;
          },
          postMessage(message: string) {
            if (message === "stop") receive?.({ data: "stopped" });
          },
          close() {},
        };
        connect() {}
        disconnect() {}
      },
    ),
  );
  resources.use(
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue({
      getTracks: () => [{ stop: vi.fn(), addEventListener() {} }],
    } as unknown as MediaStream),
  );
  return {
    feed: (samples: Float32Array) => receive?.({ data: samples }),
    [Symbol.dispose]: () => resources.dispose(),
  };
}

const target = new BearerConnectionTarget({
  environmentId: EnvironmentId.make("deepseek-env"),
  label: "Laptop",
  connectionId: "remote",
});
const prepared = {
  environmentId: target.environmentId,
  label: target.label,
  target,
  httpBaseUrl: "https://voice.example.test",
  socketUrl: "wss://voice.example.test/ws",
  httpAuthorization: { _tag: "Bearer" as const, token: "audio-grant" },
};

function CountdownHarness({ session }: { session: VoiceInputSession }) {
  const { state, recordingStartedAt, recordingMaxDurationSeconds } =
    useVoiceInputSessionSnapshot(session);
  const remaining = useVoiceRecordingCountdown(
    state.phase === "recording" ? recordingStartedAt : null,
    state.phase === "recording" ? recordingMaxDurationSeconds : null,
  );
  return (
    <div>
      <span data-testid="phase">{state.phase}</span>
      {remaining !== null ? <VoiceRecordingCountdownBadge remainingSeconds={remaining} /> : null}
    </div>
  );
}

it("shows WeChat-style remaining seconds countdown for DeepSeek and auto-stops to submit at 119s", async () => {
  using _timers = fakeTimers();
  using capture = stubAudioCapture();
  const committed: string[] = [];
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/voice/cloud/keys")) {
      return Response.json({
        openai: false,
        xai: false,
        openrouter: false,
        elevenlabs: false,
        deepseek: true,
      });
    }
    if (url.includes("/api/voice/cloud/deepseek/transcribe")) {
      return Response.json({ text: "auto submitted transcript" });
    }
    return new Response(new Float32Array([0.1, 0.2]).buffer);
  });

  chooseAudioDestination({
    kind: "cloud",
    environmentId: target.environmentId,
    provider: "deepseek",
  });
  const raw = JSON.parse(window.localStorage.getItem("t3code:voice-audio-grant:v1")!) as {
    id: string;
  };
  const session = new VoiceInputSession({
    prepared,
    grantId: raw.id,
    cloudProvider: "deepseek",
    cloudModel: undefined,
  });

  try {
    await using screen = await render(<CountdownHarness session={session} />);
    await session.start({
      ownerKey: "draft-1",
      label: "Test",
      persistent: false,
      open: null,
      readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
      commitDraft: (text) => committed.push(text),
      readContext: () => ({
        environmentId: target.environmentId,
        projectName: null,
        projectWords: [],
        clientSettings: DEFAULT_CLIENT_SETTINGS,
        cleanup: false,
        cleanupPrepared: null,
        partialText: false,
      }),
    });
    capture.feed(new Float32Array([0.1, 0.2]));

    await expect.element(screen.getByTestId("phase")).toHaveTextContent("recording");
    expect(screen.getByText("10s left").query()).toBeNull();

    // At 108s (11s left), countdown is still hidden.
    await vi.advanceTimersByTimeAsync(108_000);
    expect(screen.getByText("10s left").query()).toBeNull();

    // At 109s (10s left), countdown appears.
    await vi.advanceTimersByTimeAsync(1_000);
    await expect.element(screen.getByText("10s left")).toBeVisible();

    // At 116s (3s left), countdown ticks down to urgent state.
    await vi.advanceTimersByTimeAsync(7_000);
    await expect.element(screen.getByText("3s left")).toBeVisible();

    // At 119s (0s left), session automatically stops and submits transcription.
    await vi.advanceTimersByTimeAsync(3_000);
    await expect.element(screen.getByTestId("phase")).toHaveTextContent("idle");
    expect(committed).toEqual(["auto submitted transcript"]);
  } finally {
    session.dispose();
    fetchSpy.mockRestore();
    chooseAudioDestination(null);
  }
});

it("keeps non-DeepSeek cloud recordings unlimited without countdown or auto-stop", async () => {
  using _timers = fakeTimers();
  using capture = stubAudioCapture();
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/api/voice/cloud/keys")) {
      return Response.json({
        openai: true,
        xai: false,
        openrouter: false,
        elevenlabs: false,
        deepseek: false,
      });
    }
    return new Response(new Float32Array([0.1, 0.2]).buffer);
  });

  chooseAudioDestination({
    kind: "cloud",
    environmentId: target.environmentId,
    provider: "openai",
  });
  const raw = JSON.parse(window.localStorage.getItem("t3code:voice-audio-grant:v1")!) as {
    id: string;
  };
  const session = new VoiceInputSession({
    prepared,
    grantId: raw.id,
    cloudProvider: "openai",
    cloudModel: undefined,
  });

  try {
    await using screen = await render(<CountdownHarness session={session} />);
    await session.start({
      ownerKey: "draft-2",
      label: "Test",
      persistent: false,
      open: null,
      readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
      commitDraft: () => {},
      readContext: () => ({
        environmentId: target.environmentId,
        projectName: null,
        projectWords: [],
        clientSettings: DEFAULT_CLIENT_SETTINGS,
        cleanup: false,
        cleanupPrepared: null,
        partialText: false,
      }),
    });
    capture.feed(new Float32Array([0.1, 0.2]));

    await expect.element(screen.getByTestId("phase")).toHaveTextContent("recording");
    await vi.advanceTimersByTimeAsync(130_000);
    await expect.element(screen.getByTestId("phase")).toHaveTextContent("recording");
    expect(screen.getByRole("status").query()).toBeNull();
  } finally {
    session.dispose();
    fetchSpy.mockRestore();
    chooseAudioDestination(null);
  }
});
