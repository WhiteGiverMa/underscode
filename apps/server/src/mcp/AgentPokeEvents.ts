import type { AgentPokeStreamEvent, AgentPokeUrgency, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

export interface AgentPokeInput {
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly message: string;
  readonly urgency: AgentPokeUrgency;
}

export class AgentPokeEvents extends Context.Service<
  AgentPokeEvents,
  {
    readonly publish: (input: AgentPokeInput) => Effect.Effect<AgentPokeStreamEvent>;
    readonly stream: Stream.Stream<AgentPokeStreamEvent>;
  }
>()("t3/mcp/AgentPokeEvents") {}

const make = Effect.gen(function* () {
  const pubsub = yield* PubSub.unbounded<AgentPokeStreamEvent>();
  const sequence = yield* Ref.make(0);
  const startedAt = yield* Clock.currentTimeMillis;

  return {
    publish: Effect.fn("AgentPokeEvents.publish")(function* (input: AgentPokeInput) {
      const nextSequence = yield* Ref.updateAndGet(sequence, (current) => current + 1);
      const now = yield* DateTime.now;
      const event: AgentPokeStreamEvent = {
        version: 1,
        pokeId: `poke:${startedAt.toString(36)}:${nextSequence}`,
        threadId: input.threadId,
        threadTitle: input.threadTitle,
        message: input.message,
        urgency: input.urgency,
        occurredAt: DateTime.formatIso(now),
      };
      yield* PubSub.publish(pubsub, event);
      return event;
    }),
    get stream() {
      return Stream.fromPubSub(pubsub);
    },
  } satisfies AgentPokeEvents["Service"];
});

export const layer = Layer.effect(AgentPokeEvents, make);
