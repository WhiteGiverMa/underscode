/* oxlint-disable effecttsgo/node-builtin-import -- The private control pipe and kill job must belong to the same child handle. */
import * as NodeChildProcess from "node:child_process";
import type { PtcEngine } from "@t3tools/contracts";
import { ManagedTraceResult, traceMiss } from "@t3tools/provider-core/server/managedCodeEngine";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../config.ts";
import { windowsKillJob } from "../../process/windowsJob.ts";

export type Downstream =
  | { kind: "gateway"; name: string }
  | { kind: "http"; url: string; headers: Record<string, string> }
  | {
      kind: "stdio";
      command: string;
      args: readonly string[];
      env: Record<string, string>;
      cwd: string;
      shared: boolean;
    };

export interface Binding {
  readonly leaseId: string;
  readonly leaseSecret: string;
  readonly revision: string;
  readonly roots: readonly { alias: string; path: string; readOnly: boolean }[];
  readonly policy: {
    readOnly: boolean;
    allowShell: boolean;
    allowWrite: boolean;
    allowNetwork: boolean;
    strictWorkspace: boolean;
    commandGuard: "ask" | "off";
  };
  readonly gateway?: { port: number; authorization: string };
  readonly servers: Record<string, Downstream>;
}

type Command =
  | { op: "bind"; binding: Binding }
  | { op: "revoke"; leaseId: string }
  | { op: "invalidate"; leaseId: string; serverNames: readonly string[] }
  | { op: "shutdown" };

type TraceQuery = Pick<Binding, "leaseId" | "revision"> & { readonly traceId: string };
const decodeTrace = Schema.decodeUnknownOption(ManagedTraceResult);
const ack = Schema.Struct({
  type: Schema.Literal("ack"),
  id: Schema.String,
  ok: Schema.Boolean,
  result: Schema.optionalKey(Schema.Unknown),
});

const ready = Schema.Struct({
  type: Schema.Literal("ready"),
  protocolVersion: Schema.Literal(1),
  listenAddr: Schema.String,
  endpointUrl: Schema.String,
  version: Schema.String.check(Schema.isPattern(/^[\w.+-]{1,96}$/)),
  capabilities: Schema.Array(Schema.String),
});
const challenge = Schema.Struct({
  type: Schema.Literal("event"),
  event: Schema.Literal("auth_challenge"),
  leaseId: Schema.String,
  serverName: Schema.String,
  status: Schema.Literal(401),
  wwwAuthenticate: Schema.String,
});
export type Challenge = typeof challenge.Type;
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([ready, challenge, ack])),
);

export function compatible(message: typeof ready.Type) {
  const port = /^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(message.listenAddr)?.[1];
  return (
    port !== undefined &&
    Number(port) <= 65535 &&
    message.endpointUrl === `http://${message.listenAddr}/mcp` &&
    ["managed-v1", "gateway-loopback", "workspace-policy"].every((capability) =>
      message.capabilities.includes(capability),
    )
  );
}

export interface Engine {
  readonly generation: () => number;
  readonly status: () => PtcEngine;
  readonly endpoint: () => string | undefined;
  readonly send: (command: Command) => Effect.Effect<boolean>;
  readonly getTrace: (query: TraceQuery) => Effect.Effect<ManagedTraceResult>;
  readonly stop: Effect.Effect<void>;
}

export function controlChannel(
  child: NodeChildProcess.ChildProcessWithoutNullStreams,
  onChallenge: (event: Challenge) => void,
  closed: (status: PtcEngine["status"]) => void,
  windows: boolean,
) {
  const job = windows && child.pid !== undefined ? windowsKillJob(child.pid, true) : undefined;
  let alive = true;
  let stopping = false;
  let sequence = 0;
  let greeting: typeof ready.Type | undefined;
  let remainder = "";
  const pending = new Map<string, (success: boolean, result?: unknown) => void>();
  const supportsTraces = () => greeting?.capabilities.includes("managed-traces") === true;
  const stop = (status: PtcEngine["status"] = "failed") => {
    if (!alive) return;
    alive = false;
    closed(status);
    for (const settle of pending.values()) settle(false);
    pending.clear();
    child.stdin.destroy();
    job?.stop();
    if (child.pid === undefined) return;
    // Descendants can still hold the detached process group after the leader exits.
    if (!windows) {
      try {
        process.kill(-child.pid, "SIGKILL");
        return;
      } catch {
        // The group may already have exited.
      }
    }
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  const failed = () => stop(greeting === undefined ? "incompatible" : "failed");
  child.on("error", () => stop());
  child.on("exit", () => (stopping ? stop("idle") : failed()));
  child.stdin.on("error", failed);
  child.stdout.on("error", failed);
  child.stdout.on("end", () => {
    if (!stopping) failed();
  });
  child.stderr.on("error", failed);
  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (!alive) return;
    remainder += chunk;
    const lines = remainder.split("\n");
    remainder = lines.pop() ?? "";
    if (remainder.length > 65536) return failed();
    for (const line of lines) {
      if (line.length > 65536) return failed();
      const decoded = decode(line);
      if (Option.isNone(decoded)) return failed();
      const message = decoded.value;
      if (message.type === "ready") {
        if (greeting !== undefined || !compatible(message)) return failed();
        greeting = message;
        pending.get("ready")?.(true);
      } else if (greeting === undefined) return failed();
      else if (message.type === "event") onChallenge(message);
      else pending.get(message.id)?.(message.ok, message.result);
    }
  });
  if (windows && !job) stop();

  const request = (command?: Command | (TraceQuery & { op: "trace/get" })) =>
    Effect.callback<{ ok: boolean; result?: unknown }>((resume) => {
      const id = command === undefined ? "ready" : String(++sequence);
      if (!alive) return resume(Effect.succeed({ ok: false }));
      if (command === undefined && greeting !== undefined)
        return resume(Effect.succeed({ ok: true }));
      pending.set(id, (ok, result) => {
        pending.delete(id);
        resume(Effect.succeed({ ok, result }));
      });
      if (command?.op === "bind" && !supportsTraces()) {
        const { revision: _revision, ...binding } = command.binding;
        child.stdin.write(`${encode({ id, op: "bind", binding })}\n`);
      } else if (command !== undefined) child.stdin.write(`${encode({ id, ...command })}\n`);
      return Effect.sync(() => {
        pending.delete(id);
      });
    });
  const send = (command?: Command) =>
    request(command).pipe(
      Effect.map(({ ok }) => ok),
      Effect.interruptible,
      Effect.timeoutOption(command?.op === "shutdown" ? 1500 : 5000),
      // A rejected bind is local to that lease; an uncertain ACK or a failed revoke isn't.
      Effect.tap((value) =>
        Option.isNone(value) || (!value.value && command?.op === "revoke")
          ? Effect.sync(failed)
          : Effect.void,
      ),
      Effect.map((value) => Option.getOrElse(value, () => false)),
      Effect.onInterrupt(() => Effect.sync(failed)),
    );
  // Unlike a mutation, a cancelled or late lookup cannot leave lease state uncertain.
  const getTrace = Effect.fn("CodeEngineSupervisor.getTrace")(function* ({
    leaseId,
    revision,
    traceId,
  }: TraceQuery): Effect.fn.Return<ManagedTraceResult> {
    if (!supportsTraces() || !revision || !/^[0-9a-f]{16}$/.test(traceId)) return traceMiss;
    const reply = yield* request({ op: "trace/get", leaseId, revision, traceId }).pipe(
      Effect.interruptible,
      Effect.timeoutOption("250 millis"),
    );
    if (Option.isNone(reply) || !reply.value.ok) return traceMiss;
    const decoded = decodeTrace(reply.value.result);
    return Option.isSome(decoded) && decoded.value.found && decoded.value.traceId === traceId
      ? decoded.value
      : traceMiss;
  });
  const shutdown = Effect.gen(function* () {
    if (!alive) return;
    stopping = true;
    yield* send({ op: "shutdown" });
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      yield* Effect.callback<void>((resume) => {
        const done = () => resume(Effect.void);
        child.once("exit", done);
        return Effect.sync(() => {
          child.off("exit", done);
        });
      }).pipe(Effect.interruptible, Effect.timeoutOption(2000));
    }
    stop("idle");
  });
  return { send, getTrace, shutdown, greeting: () => greeting };
}

export const makeEngine = Effect.fn("CodeEngineSupervisor.make")(function* (
  onChallenge: (event: Challenge) => void,
) {
  const { baseDir } = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const windows = yield* HostProcess.isWindows;
  const bin = windows ? "code-engine.exe" : "code-engine";
  const executable = yield* HostProcess.ExecutablePath;
  const resources = process.resourcesPath ?? path.join(path.dirname(executable), "resources");
  const dataDir = path.join(baseDir, "underscode", "code-engine");
  const candidates = [
    env.UNDERSCODE_CODE_ENGINE_PATH,
    path.join(resources, "code-engine", bin),
    path.join(resources, "bin", bin),
    path.join(path.dirname(executable), bin),
    path.join(home, windows ? ".agents" : ".local", "bin", bin),
    ...(env.PATH ?? env.Path ?? "")
      .split(windows ? ";" : ":")
      .filter((entry) => path.isAbsolute(entry))
      .map((entry) => path.join(entry, bin)),
  ];
  const find = Effect.gen(function* () {
    for (const file of candidates) {
      if (!file || !path.isAbsolute(file)) continue;
      const info = yield* fs.stat(file).pipe(Effect.option);
      if (
        Option.isSome(info) &&
        info.value.type === "File" &&
        (windows || (info.value.mode & 0o111) !== 0)
      )
        return file;
    }
    return undefined;
  });
  let engine: PtcEngine = { status: "idle" };
  let generation = 0;
  let current: ReturnType<typeof controlChannel> | undefined;
  const start = Effect.gen(function* () {
    const file = yield* find;
    if (file === undefined) {
      engine = { status: "missing" };
      return;
    }
    engine = { status: "starting" };
    yield* fs.makeDirectory(dataDir, { recursive: true, mode: 0o700 });
    const channel = yield* Effect.try({
      try: () => {
        const child = NodeChildProcess.spawn(
          file,
          [
            "serve",
            "--managed",
            "--http",
            "127.0.0.1:0",
            "--tools",
            "exec,docs",
            "--catalog-preview",
            "0",
            "--host-profile",
            "auto",
            "--command-guard",
            "ask",
            "--data-dir",
            dataDir,
          ],
          {
            cwd: dataDir,
            windowsHide: true,
            detached: !windows,
            stdio: "pipe",
            env: {
              ...Object.fromEntries(
                Object.entries(env).filter(([key]) =>
                  /^(?:path|pathext|home|userprofile|systemroot|windir|comspec|appdata|localappdata|temp|tmp|tmpdir|lang|lc_all|shell|user|username)$/i.test(
                    key,
                  ),
                ),
              ),
              // Unlike an unknown CLI flag, this opt-in is ignored by older managed-v1 engines.
              MCPLEX_MANAGED_TASKS: "1",
            },
          },
        );
        return controlChannel(
          child,
          onChallenge,
          (status) => {
            current = undefined;
            engine = { status };
          },
          windows,
        );
      },
      catch: () => "spawn_failed" as const,
    });
    if (engine.status !== "starting") return;
    current = channel;
    generation++;
    if (!(yield* channel.send())) return;
    const hello = channel.greeting();
    if (current === channel && hello) engine = { status: "ready", version: hello.version };
  }).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        engine = { status: "failed" };
      }),
    ),
  );
  return {
    generation: () => generation,
    status: () => engine,
    endpoint: () => current?.greeting()?.endpointUrl,
    send: Effect.fn("CodeEngineSupervisor.send")(function* (command: Command) {
      if (!current && command.op === "bind") yield* start;
      return current ? yield* current.send(command) : false;
    }),
    getTrace: (query: TraceQuery) => current?.getTrace(query) ?? Effect.succeed(traceMiss),
    stop: Effect.suspend(() => current?.shutdown ?? Effect.void),
  } satisfies Engine;
});
