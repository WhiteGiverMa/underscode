import { getMessages, msg, mSource } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import {
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
  presentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import type { AnyRouter } from "@tanstack/react-router";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  AgentPokeStreamEvent,
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Option from "effect/Option";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";
import {
  BellRingIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { isWindowsPlatform } from "../lib/utils";
import { environmentSummaries } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import {
  flashWindowAttention,
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
  threadNotificationTag,
  unlockNotificationAudio,
} from "../threadNotifications";
import { resolveBackgroundThreadRequest } from "./backgroundThreadAnnouncement";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";
import { isThreadPoppedOut, isThreadPopoutFocused, revealThreadPopout } from "../threadPopoutStore";
import { toastManager } from "./ui/toast";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectSnapshots,
  resolveSidebarProjectScope,
} from "../sidebarProjectGrouping";
import { useUiStateStore } from "../uiStateStore";
import { environmentProjects } from "../state/projects";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly status: ThreadListStatus;
}

type ToastId = ReturnType<typeof toastManager.add>;

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  reconnecting: boolean;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
}

interface WatchedPokeEnvironment {
  enabled: boolean;
  unsubscribe: () => void;
}

const MAX_REMEMBERED_POKE_IDS = 256;

/**
 * Turns thread status transitions in every connected environment into sounds, in-app toasts,
 * and desktop notifications, and keeps the dock badge in step with the unread ones.
 */
export function startThreadNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const pending = new Map<
    string,
    {
      environmentId: EnvironmentId;
      threadId: ThreadId;
      notification: Notification;
      visitedAtMs: number;
    }
  >();
  const watched = new Map<EnvironmentId, WatchedEnvironment>();
  const pokeWatchers = new Map<EnvironmentId, WatchedPokeEnvironment>();
  const seenPokeIds = new Set<string>();
  let notificationSequence = 0;
  let scopedProjectKeys: ReadonlySet<string> | null = null;
  const inProjectScope = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) =>
    scopedProjectKeys === null || scopedProjectKeys.has(`${environmentId}:${thread.projectId}`);

  const rememberPokeId = (pokeId: string): boolean => {
    if (seenPokeIds.has(pokeId)) return false;
    seenPokeIds.add(pokeId);
    if (seenPokeIds.size > MAX_REMEMBERED_POKE_IDS) {
      const oldest = seenPokeIds.values().next().value;
      if (oldest !== undefined) seenPokeIds.delete(oldest);
    }
    return true;
  };

  const visitedAtMs = (thread: Pick<EnvironmentThreadShell, "lastVisitedAt">) =>
    thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : Number.NEGATIVE_INFINITY;
  const trackNotification = (
    environmentId: EnvironmentId,
    thread: Pick<EnvironmentThreadShell, "id" | "lastVisitedAt">,
    notification: Notification,
  ) => {
    const tag = threadNotificationTag(environmentId, thread.id);
    pending.get(tag)?.notification.close();
    pending.set(tag, {
      environmentId,
      threadId: thread.id,
      notification,
      visitedAtMs: visitedAtMs(thread),
    });
    setNotificationBadge(pending.size);
  };
  // Visits are only recorded while a window is focused, so a later visit means another client read it.
  const closeVisitedPending = (environmentId: EnvironmentId, thread: EnvironmentThreadShell) => {
    const tag = threadNotificationTag(environmentId, thread.id);
    const entry = pending.get(tag);
    if (entry === undefined || !(visitedAtMs(thread) > entry.visitedAtMs)) return;
    entry.notification.close();
    pending.delete(tag);
    setNotificationBadge(pending.size);
  };
  // Toast ids by thread key, so hiding or opening a thread, or removing its environment, closes them.
  const openToasts = new Map<string, Array<ToastId>>();
  const forgetToast = (key: string, toastId: ToastId) => {
    const remaining = (openToasts.get(key) ?? []).filter((id) => id !== toastId);
    if (remaining.length === 0) openToasts.delete(key);
    else openToasts.set(key, remaining);
  };
  const closeToasts = (shouldClose: (key: string) => boolean) => {
    for (const [key, toastIds] of openToasts) {
      if (!shouldClose(key)) continue;
      for (const toastId of toastIds) toastManager.close(toastId);
      openToasts.delete(key);
    }
  };
  const activeThread = () =>
    (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
    };
  const closeOpenedThreadToasts = () => {
    const { environmentId, threadId } = activeThread();
    if (environmentId === undefined || threadId === undefined) return;
    const opened = threadKey({ environmentId, threadId });
    closeToasts((key) => key === opened);
  };
  // A notification shown before the tag filter turned on must not stay on screen. While hiding,
  // one whose thread left the live list (archived) cannot be judged, so it closes too.
  const closeHiddenPending = () => {
    const hidden = registry.get(environmentThreadShells.hiddenThreadKeysAtom);
    const live = registry.get(environmentThreadShells.anyEnvironmentHidingAtom)
      ? new Set(registry.get(environmentThreadShells.threadRefsAtom).map(threadKey))
      : null;
    const shouldClose = (key: string) => {
      const ref = parseThreadKey(key);
      const state = watched.get(ref.environmentId)?.previous.get(ref.threadId);
      return (
        hidden.has(key) ||
        (live !== null && !live.has(key)) ||
        (scopedProjectKeys !== null && (!state || !inProjectScope(ref.environmentId, state.thread)))
      );
    };
    closeToasts(shouldClose);
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (!shouldClose(threadKey(entry))) continue;
      entry.notification.close();
      pending.delete(tag);
    }
    if (count !== pending.size) setNotificationBadge(pending.size);
  };
  const clearPending = () => {
    for (const { notification } of pending.values()) notification.close();
    pending.clear();
    setNotificationBadge(0);
  };

  const showDesktopNotification = (input: {
    environmentId: EnvironmentId;
    thread: Pick<EnvironmentThreadShell, "id" | "lastVisitedAt">;
    title: string;
    body: string;
    requireWindowsInteraction: boolean;
  }) => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const { environmentId, thread, title, body, requireWindowsInteraction } = input;
    const threadRef = { environmentId, threadId: thread.id };
    const windows = isWindowsPlatform(navigator.platform);
    const tag = threadNotificationTag(environmentId, thread.id);
    try {
      const notification = new Notification(title, {
        body,
        // Windows closes a toast that reuses a tag as soon as it shows, so its click never fires;
        // trackNotification closes the thread's previous one instead.
        tag: windows ? `${tag}-${(notificationSequence += 1)}` : tag,
        silent: true,
        // Windows drops clicks after a toast moves into Notification Center.
        requireInteraction: requireWindowsInteraction && windows,
      });
      trackNotification(environmentId, thread, notification);
      notification.addEventListener("click", () => {
        notification.close();
        if (revealThreadPopout(threadRef)) return;
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: thread.id },
        });
      });
    } catch {
      // Some browsers expose Notification but reject desktop presentation.
    }
  };

  const present = (
    environmentId: EnvironmentId,
    state: NotificationState,
    kind: ThreadNotificationKind,
    m: MessageResolver,
  ) => {
    const { thread, status } = state;
    if (
      !inProjectScope(environmentId, thread) ||
      registry
        .get(environmentThreadShells.hiddenThreadKeysAtom)
        .has(threadKey({ environmentId, threadId: thread.id }))
    )
      return;
    const {
      notificationMode: mode,
      inAppNotificationsEnabled,
      flashTaskbarOnAttention,
    } = getClientSettings();
    const active = activeThread();
    const title =
      kind === "completion"
        ? m(msg("Thread completed"))
        : status === "approval"
          ? m(msg("Approval needed"))
          : status === "limited"
            ? m(msg("Usage limit reached"))
            : status === "failed"
              ? m(msg("Thread failed"))
              : status === "request"
                ? m(msg("Guest request"))
                : m(msg("Input needed"));
    const threadRef = { environmentId, threadId: thread.id };
    const windowFocused = document.visibilityState === "visible" && document.hasFocus();
    const popoutFocused = isThreadPopoutFocused(threadRef);
    const unfocusedAttention = Boolean(flashTaskbarOnAttention) && !windowFocused && !popoutFocused;
    if (unfocusedAttention) {
      flashWindowAttention();
    }
    if (hasNotificationSound(mode) || unfocusedAttention) {
      void playNotificationSound(kind, () => {
        const current = getClientSettings();
        return (
          hasNotificationSound(current.notificationMode) ||
          (Boolean(current.flashTaskbarOnAttention) &&
            !(document.visibilityState === "visible" && document.hasFocus()))
        );
      });
    }
    // A thread watched in its own focused window needs no toast or OS notification.
    if (popoutFocused) return;
    if (
      inAppNotificationsEnabled &&
      windowFocused &&
      // The main window has only a placeholder for a popped-out thread.
      (active.environmentId !== environmentId ||
        active.threadId !== thread.id ||
        isThreadPoppedOut(threadRef))
    ) {
      const toastKey = threadKey({ environmentId, threadId: thread.id });
      const toastId: ToastId = toastManager.add({
        onRemove: (): void => forgetToast(toastKey, toastId),
        type: kind === "completion" ? "success" : status === "failed" ? "error" : "warning",
        title,
        description: thread.title,
        data: {
          hideCopyButton: true,
          leadingIcon:
            kind === "completion" ? (
              <CircleCheckIcon aria-hidden className="size-4 text-success-foreground" />
            ) : status === "approval" ? (
              <ShieldQuestionIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "limited" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-warning-foreground" />
            ) : status === "failed" ? (
              <CircleAlertIcon aria-hidden className="size-4 text-destructive-foreground" />
            ) : (
              <MessageCircleQuestionIcon aria-hidden className="size-4 text-info-foreground" />
            ),
        },
        actionProps: {
          children: m(msg("Open thread")),
          onClick: () => {
            toastManager.close(toastId);
            if (revealThreadPopout(threadRef)) return;
            void router.navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId: thread.id },
            });
          },
        },
      });
      openToasts.set(toastKey, [...(openToasts.get(toastKey) ?? []), toastId]);
      return;
    }
    if (!(hasDesktopNotifications(mode) || unfocusedAttention) || windowFocused) return;
    showDesktopNotification({
      environmentId,
      thread,
      title,
      body: thread.title,
      requireWindowsInteraction: kind === "completion",
    });
  };

  const presentPoke = (environmentId: EnvironmentId, event: AgentPokeStreamEvent) => {
    if (!rememberPokeId(event.pokeId)) return;
    if (registry.get(serverEnvironment.settingsValueAtom(environmentId))?.agentPokeEnabled !== true)
      return;
    const threadRef = { environmentId, threadId: event.threadId };
    const toastKey = threadKey(threadRef);
    if (registry.get(environmentThreadShells.hiddenThreadKeysAtom).has(toastKey)) return;

    const soundKind = event.urgency === "normal" ? "completion" : "input";
    void playNotificationSound(
      soundKind,
      () =>
        registry.get(serverEnvironment.settingsValueAtom(environmentId))?.agentPokeEnabled === true,
    );

    const windowFocused = document.visibilityState === "visible" && document.hasFocus();
    const popoutFocused = isThreadPopoutFocused(threadRef);
    if (!windowFocused && !popoutFocused) {
      flashWindowAttention();
    }
    if (popoutFocused) return;

    void getMessages().then((m) => {
      if (
        !pokeWatchers.get(environmentId)?.enabled ||
        registry.get(serverEnvironment.settingsValueAtom(environmentId))?.agentPokeEnabled !==
          true ||
        registry.get(environmentThreadShells.hiddenThreadKeysAtom).has(toastKey) ||
        isThreadPopoutFocused(threadRef)
      )
        return;
      const trimmedTitle = event.threadTitle.trim();
      const title = trimmedTitle.length > 0 ? trimmedTitle : m(msg("Agent notification"));
      if (document.visibilityState === "visible" && document.hasFocus()) {
        const active = activeThread();
        const onAnotherThread =
          active.environmentId !== environmentId ||
          active.threadId !== event.threadId ||
          isThreadPoppedOut(threadRef);
        const toastId: ToastId = toastManager.add({
          ...(onAnotherThread ? { onRemove: (): void => forgetToast(toastKey, toastId) } : {}),
          type: event.urgency === "attention" ? "warning" : "info",
          title,
          description: event.message,
          data: {
            hideCopyButton: true,
            leadingIcon: <BellRingIcon aria-hidden className="size-4 text-warning-foreground" />,
          },
          ...(onAnotherThread
            ? {
                actionProps: {
                  children: m(msg("Open thread")),
                  onClick: () => {
                    toastManager.close(toastId);
                    if (revealThreadPopout(threadRef)) return;
                    void router.navigate({
                      to: "/$environmentId/$threadId",
                      params: { environmentId, threadId: event.threadId },
                    });
                  },
                },
              }
            : {}),
        });
        if (onAnotherThread) {
          openToasts.set(toastKey, [...(openToasts.get(toastKey) ?? []), toastId]);
        }
        return;
      }

      const thread = watched.get(environmentId)?.previous.get(event.threadId)?.thread ?? {
        id: event.threadId,
        lastVisitedAt: null,
      };
      showDesktopNotification({
        environmentId,
        thread,
        title,
        body: event.message,
        requireWindowsInteraction: event.urgency === "attention",
      });
    });
  };

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) => {
    const previous = entry.previous;
    const next = new Map<ThreadId, NotificationState>();
    // A parent here also hears of what its tasks on linked environments ask.
    const subagentRequests = registry.get(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
    );
    const delegatedUnderParent = registry.get(environmentThreadShells.delegatedUnderParentAtom);
    const changed: Array<[NotificationState | undefined, NotificationState]> = [];
    for (const rawThread of threads) {
      if (
        isShownUnderParent(
          { environmentId, threadId: rawThread.id },
          rawThread.lineage,
          delegatedUnderParent,
        )
      ) {
        continue;
      }
      const prior = previous.get(rawThread.id);
      const subagentRequest = subagentRequests.get(rawThread.id) ?? null;
      if (
        !entry.reconnecting &&
        prior?.raw === rawThread &&
        prior.subagentRequest === subagentRequest
      ) {
        next.set(rawThread.id, prior);
        continue;
      }
      const thread = presentThreadShell(environmentId, rawThread, subagentRequest);
      let status = resolveThreadListStatus(thread);
      if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
      const needsAttention =
        status === "input" ||
        status === "action" ||
        status === "request" ||
        status === "approval" ||
        status === "failed" ||
        status === "limited";
      const requestId = needsAttention ? resolveBackgroundThreadRequest(thread).requestId : null;
      // Queued messages become the latest run while a request stays pending, so a request
      // with an id is keyed by that id alone and announces once.
      const attention = !needsAttention
        ? null
        : requestId !== null
          ? `${status}:${requestId}`
          : `${thread.latestRun?.runId ?? ""}:${status}`;
      const completed = status === "ready" && thread.latestRun?.status === "completed";
      const settled = completed && !monitorHoldsWakeCompletion(rawThread);
      const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completedAt = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : null;
      const state = {
        raw: rawThread,
        subagentRequest,
        thread,
        status,
        attention,
        requestId,
        settled,
        completedAt: settled ? completedAt : null,
        backgroundWake: rawThread.latestRunBackgroundWake === true,
      };
      next.set(thread.id, state);
      changed.push([prior, state]);
      closeVisitedPending(environmentId, thread);
    }
    entry.reconnecting = false;
    entry.previous = next;
    entry.gate.retain(new Set(next.keys()));
    const now = Date.now();
    for (const [prior, state] of changed) {
      entry.gate.observe(state.thread.id, prior, state, {
        archived: state.thread.archivedAt !== null,
        quiet:
          state.raw.latestRunStopRequested === true ||
          state.raw.latestRunQuiet === true ||
          !inProjectScope(environmentId, state.thread),
        snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
      });
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      reconnecting: false,
      unsubscribe: () => {},
      gate: createThreadNotificationGate<ThreadId>((threadId, kind) => {
        const state = entry.previous.get(threadId);
        if (!state) return;
        void getMessages().then((m) => {
          if (watched.get(environmentId) !== entry) return;
          const current = entry.previous.get(threadId);
          if (current && visitedAtMs(current.thread) <= visitedAtMs(state.thread)) {
            present(environmentId, state, kind, m);
          }
        });
      }),
    };
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const unsubscribeShell = registry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        threads =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (threads !== null) {
          observeThreads(environmentId, entry, threads);
          return;
        }
        entry.reconnecting = true;
        entry.gate.pause();
      },
      { immediate: true },
    );
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads);
    };
    const unsubscribeRequests = registry.subscribe(
      environmentThreadShells.pendingSubagentRequestsAtom(environmentId),
      reobserve,
    );
    const unsubscribeDelegated = registry.subscribe(
      environmentThreadShells.delegatedUnderParentAtom,
      reobserve,
    );
    entry.unsubscribe = () => {
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      entry.gate.clear();
    };
    return entry;
  };

  // Listeners that only exist while desktop alerts or sounds are active.
  let appliedDesktopNotifications: boolean | null = null;
  let appliedSound: boolean | null = null;
  let stopModeListeners = () => {};
  const applyMode = () => {
    const { notificationMode, flashTaskbarOnAttention } = getClientSettings();
    const anyPokeEnabled = [...pokeWatchers.values()].some((watcher) => watcher.enabled);
    const wantsDesktopNotifications =
      hasDesktopNotifications(notificationMode) ||
      Boolean(flashTaskbarOnAttention) ||
      anyPokeEnabled;
    const wantsSound =
      hasNotificationSound(notificationMode) || Boolean(flashTaskbarOnAttention) || anyPokeEnabled;
    if (wantsDesktopNotifications === appliedDesktopNotifications && wantsSound === appliedSound) {
      return;
    }
    appliedDesktopNotifications = wantsDesktopNotifications;
    appliedSound = wantsSound;
    stopModeListeners();
    const stops: Array<() => void> = [];
    if (wantsDesktopNotifications) {
      const unsubscribeBadgeClear = window.desktopBridge?.onNotificationBadgeClear(clearPending);
      window.addEventListener("focus", clearPending);
      stops.push(() => {
        unsubscribeBadgeClear?.();
        window.removeEventListener("focus", clearPending);
        if (!appliedDesktopNotifications) clearPending();
      });
    }
    if (wantsSound) {
      // Electron's default autoplay policy needs no gesture, unlike browsers.
      if (window.desktopBridge) unlockNotificationAudio();
      document.addEventListener("pointerdown", unlockNotificationAudio);
      document.addEventListener("keydown", unlockNotificationAudio);
      stops.push(() => {
        document.removeEventListener("pointerdown", unlockNotificationAudio);
        document.removeEventListener("keydown", unlockNotificationAudio);
      });
    }
    stopModeListeners = () => {
      for (const stop of stops) stop();
    };
  };

  // Subscribe to the poke stream only on environments where the user turned pokes on, so default
  // connections open zero extra RPC subscriptions.
  const watchEnvironmentPokes = (environmentId: EnvironmentId): WatchedPokeEnvironment => {
    let unsubscribeStream: (() => void) | null = null;
    const stopStream = () => {
      unsubscribeStream?.();
      unsubscribeStream = null;
    };
    const entry: WatchedPokeEnvironment = {
      enabled: false,
      unsubscribe: () => {},
    };
    const unsubscribeSettings = registry.subscribe(
      serverEnvironment.settingsValueAtom(environmentId),
      (settings) => {
        const nextEnabled = settings?.agentPokeEnabled === true;
        if (nextEnabled === entry.enabled) return;
        entry.enabled = nextEnabled;
        if (nextEnabled) {
          unsubscribeStream = registry.subscribe(
            serverEnvironment.agentPokes({ environmentId, input: {} }),
            (result) => {
              if (AsyncResult.isSuccess(result)) {
                presentPoke(environmentId, result.value);
              }
            },
            { immediate: true },
          );
        } else {
          stopStream();
        }
        applyMode();
      },
      { immediate: true },
    );
    entry.unsubscribe = () => {
      unsubscribeSettings();
      stopStream();
    };
    return entry;
  };

  const syncPokeWatchers = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    let changed = false;
    for (const [environmentId, entry] of pokeWatchers) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      pokeWatchers.delete(environmentId);
      changed = true;
    }
    for (const environmentId of activeIds) {
      if (!pokeWatchers.has(environmentId)) {
        pokeWatchers.set(environmentId, watchEnvironmentPokes(environmentId));
      }
    }
    if (changed) applyMode();
  };

  const syncEnvironments = () => {
    const { notificationMode, inAppNotificationsEnabled, flashTaskbarOnAttention } =
      getClientSettings();
    const enabled =
      notificationMode !== "off" || inAppNotificationsEnabled || Boolean(flashTaskbarOnAttention);
    if (!enabled) closeToasts(() => true);
    const environmentIds = enabled ? registry.get(environmentSummaries.environmentIdsAtom) : [];
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
  };

  const pruneRemovedEnvironments = () => {
    const activeIds = new Set(registry.get(environmentSummaries.environmentIdsAtom));
    closeToasts((key) => !activeIds.has(parseThreadKey(key).environmentId));
    const count = pending.size;
    for (const [tag, entry] of pending) {
      if (activeIds.has(entry.environmentId)) continue;
      entry.notification.close();
      pending.delete(tag);
    }
    if (count !== pending.size) setNotificationBadge(pending.size);
  };

  const syncProjectScope = () => {
    const settings = selectProjectGroupingSettings(getClientSettings());
    const groups = buildSidebarProjectSnapshots(
      {
        projects: registry.get(environmentProjects.projectsAtom),
        settings,
        groupScratchProjects: true,
        primaryEnvironmentId: registry.get(primaryEnvironmentIdAtom),
        resolveEnvironmentLabel: () => null,
      },
      mSource,
    );
    const scope = resolveSidebarProjectScope({
      groups,
      keys: useUiStateStore.getState().sidebarProjectScopeKeys,
      settings,
    });
    scopedProjectKeys = scope.scopedProjectKeys;
    closeHiddenPending();
  };
  const unsubscribeProjectScope = useUiStateStore.subscribe((state, previous) => {
    if (state.sidebarProjectScopeKeys !== previous.sidebarProjectScopeKeys) syncProjectScope();
  });
  const unsubscribeProjects = [
    registry.subscribe(environmentProjects.projectsAtom, syncProjectScope),
    registry.subscribe(primaryEnvironmentIdAtom, syncProjectScope),
  ];
  const onSettings = () => {
    syncProjectScope();
    syncPokeWatchers();
    applyMode();
    syncEnvironments();
  };
  const unsubscribeSettings = subscribeClientSettings(onSettings);
  const unsubscribeEnvironmentIds = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    () => {
      pruneRemovedEnvironments();
      syncPokeWatchers();
      syncEnvironments();
    },
  );
  const unsubscribeHidden = [
    registry.subscribe(environmentThreadShells.hiddenThreadKeysAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.anyEnvironmentHidingAtom, closeHiddenPending),
    registry.subscribe(environmentThreadShells.threadRefsAtom, closeHiddenPending),
  ];
  const unsubscribeRoute = router.subscribe("onResolved", closeOpenedThreadToasts);
  onSettings();

  return () => {
    unsubscribeSettings();
    unsubscribeProjectScope();
    for (const unsubscribe of unsubscribeProjects) unsubscribe();
    unsubscribeEnvironmentIds();
    for (const unsubscribe of unsubscribeHidden) unsubscribe();
    unsubscribeRoute();
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    for (const entry of pokeWatchers.values()) entry.unsubscribe();
    pokeWatchers.clear();
    appliedDesktopNotifications = false;
    stopModeListeners();
    closeToasts(() => true);
  };
}
