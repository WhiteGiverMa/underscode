import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { use, useEffect, useEffectEvent, useState } from "react";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Skeleton } from "../ui/skeleton";
import { TimelineRowCtx } from "./timelineRowContext";

// A virtual row may unmount or change groups while the command is still paging.
const pendingWork = new Map<string, Promise<boolean>>();

function loadOnce(key: string, load: () => Promise<boolean>) {
  const pending = pendingWork.get(key);
  if (pending) return pending;
  const request = load().finally(() => pendingWork.delete(key));
  pendingWork.set(key, request);
  return request;
}

export function useDeferredWorkLoading(
  itemIds: ReadonlyArray<string> | undefined,
  expanded: boolean,
) {
  const gt = useGT();
  const { routeThreadKey } = use(TimelineRowCtx);
  const loadWork = useAtomCommand(threadEnvironment.loadEarlierHistory, { reportFailure: false });
  const ref = parseScopedThreadKey(routeThreadKey);
  // The history command follows every cursor. A partial merge must not start another load.
  const key = expanded && ref && itemIds?.length ? JSON.stringify([routeThreadKey, itemIds]) : null;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const failed = key !== null && failedKey === key;
  const load = useEffectEvent(async () => {
    if (!ref || !itemIds) return false;
    const { environmentId, threadId } = ref;
    const results = await Promise.all(
      itemIds.map((workAnchorId) =>
        loadOnce(JSON.stringify([routeThreadKey, workAnchorId]), async () => {
          const result = await loadWork({ environmentId, input: { threadId, workAnchorId } });
          return result._tag === "Success" && result.value._tag === "loaded";
        }),
      ),
    );
    return results.every(Boolean);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load server history when an expanded or restored row mounts.
  useEffect(() => {
    if (!key || failed) return;
    let current = true;
    void load().then((loaded) => {
      if (current && !loaded) setFailedKey(key);
    });
    return () => {
      current = false;
    };
  }, [key, failed]);
  return {
    loading: key !== null && !failed,
    error: failed ? gt`Couldn't load work. Click to retry.` : null,
    retry: () => setFailedKey(null),
  };
}

export function WorkHistorySkeleton() {
  const gt = useGT();
  return (
    <div role="status" aria-label={gt`Loading work history`} className="space-y-2 px-1 pb-1 pt-3">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-center gap-2" aria-hidden="true">
          <Skeleton className="size-3 shrink-0" />
          <Skeleton
            shape="pill"
            className={index === 0 ? "h-2.5 w-2/5" : index === 1 ? "h-2.5 w-3/5" : "h-2.5 w-1/3"}
          />
        </div>
      ))}
    </div>
  );
}

export function DeferredWorkHistory({ itemIds }: { readonly itemIds: ReadonlyArray<string> }) {
  const { loading, error, retry } = useDeferredWorkLoading(itemIds, true);
  if (loading) return <WorkHistorySkeleton />;
  return error ? (
    <button
      type="button"
      onClick={retry}
      className="cursor-pointer px-1 py-1 text-start text-xs text-destructive hover:underline"
    >
      {error}
    </button>
  ) : null;
}
