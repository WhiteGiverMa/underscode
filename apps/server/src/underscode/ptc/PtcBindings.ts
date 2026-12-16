import type { ResolvedMcpServer } from "@t3tools/contracts";
import { MANAGED_CODE_ENGINE } from "@t3tools/shared/toolActivity";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import type { Binding, Engine } from "./CodeEngineSupervisor.ts";

type Grant = Omit<Binding, "leaseId" | "leaseSecret" | "revision">;
interface Lease {
  readonly generation: number;
  readonly binding: Binding;
  readonly server: ResolvedMcpServer;
}

/** Called under the service's routing lock. A stale release can only target its own credential. */
export const makeBindings = Effect.fn("PtcBindings.make")(function* (engine: Engine) {
  const random = yield* SecureRandom.SecureRandom;
  const leases = new Map<string, Lease>();
  const current = (credential: string) => {
    const lease = leases.get(credential);
    return lease?.generation === engine.generation() && engine.endpoint() !== undefined
      ? lease
      : undefined;
  };
  const revoke = Effect.fn("PtcBindings.revoke")(function* (credential: string) {
    const lease = current(credential);
    leases.delete(credential);
    if (lease) yield* engine.send({ op: "revoke", leaseId: lease.binding.leaseId });
  });
  const bind = Effect.fn("PtcBindings.bind")(function* (
    credential: string,
    grant: Grant,
    invalidate: readonly string[] = [],
  ) {
    const previous = current(credential);
    const old = previous?.binding;
    const leaseId = old?.leaseId ?? (yield* random.uuidV4());
    const leaseSecret =
      old?.leaseSecret ??
      (yield* random.randomBytes(32).pipe(
        Effect.map((bytes) => Buffer.from(bytes).toString("base64url")),
        Effect.orDie,
      ));
    const scopeChanged =
      old === undefined ||
      !Equal.equals(old.roots, grant.roots) ||
      !Equal.equals(old.policy, grant.policy);
    const gatewayChanged = !Equal.equals(old?.gateway, grant.gateway);
    const changed =
      scopeChanged ||
      gatewayChanged ||
      old === undefined ||
      !Equal.equals(old.servers, grant.servers);
    if (!changed) {
      if (invalidate.length === 0 || !previous) return previous?.server;
      if (
        !(yield* engine.send({ op: "invalidate", leaseId, serverNames: [...new Set(invalidate)] }))
      ) {
        yield* revoke(credential);
        return undefined;
      }
      return previous.server;
    }
    if (old) {
      leases.delete(credential);
      if (!(yield* engine.send({ op: "revoke", leaseId }))) return undefined;
    }
    const binding: Binding = { ...grant, leaseId, leaseSecret, revision: yield* random.uuidV4() };
    if (!(yield* engine.send({ op: "bind", binding }))) {
      yield* revoke(credential);
      return undefined;
    }
    const endpoint = engine.endpoint();
    if (!endpoint) return undefined;
    const server: ResolvedMcpServer = {
      name: MANAGED_CODE_ENGINE,
      transport: {
        type: "http",
        url: endpoint,
        headers: [{ name: "Authorization", value: `Bearer ${leaseSecret}`, sensitive: true }],
      },
    };
    leases.set(credential, { binding, server, generation: engine.generation() });
    if (old) {
      const names = new Set(invalidate);
      for (const [name, previousServer] of Object.entries(old.servers)) {
        if (
          scopeChanged ||
          (gatewayChanged && previousServer.kind === "gateway") ||
          !Equal.equals(previousServer, grant.servers[name])
        )
          names.add(name);
      }
      if (
        names.size &&
        !(yield* engine.send({ op: "invalidate", leaseId, serverNames: [...names] }))
      ) {
        yield* revoke(credential);
        return undefined;
      }
    }
    return server;
  });
  const close = Effect.gen(function* () {
    yield* Effect.forEach([...leases.keys()], revoke, { discard: true });
    yield* engine.stop;
  });
  return { bind, revoke, current, close };
});
