import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ProviderMcpServerAction,
  ProviderMcpServerState,
  ProviderMcpServerStatus,
} from "@t3tools/contracts/providerMcp";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg, useMessages, type Msg } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { MessageResolver } from "../../i18n/messages";
import { readLocalApi } from "../../localApi";
import { useAtomCommand } from "../../state/use-atom-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

export const MCP_STATE_BADGE: Record<
  ProviderMcpServerState,
  {
    readonly label: string | Msg;
    readonly variant: "success" | "warning" | "error" | "outline" | "info";
  }
> = {
  connected: { label: msg({ context: "MCP server state" })`Connected`, variant: "success" },
  needsAuth: { label: msg({ context: "MCP server state" })`Needs sign-in`, variant: "warning" },
  failed: { label: msg({ context: "MCP server state" })`Failed`, variant: "error" },
  disabled: { label: msg({ context: "MCP server state" })`Disabled`, variant: "outline" },
  pending: { label: msg({ context: "MCP server state" })`Connecting`, variant: "info" },
};

const STATE_ORDER: Record<ProviderMcpServerState, number> = {
  needsAuth: 0,
  failed: 1,
  pending: 2,
  connected: 3,
  disabled: 4,
};

/** Servers that need the user first, then by name. */
export function sortMcpServers(
  servers: ReadonlyArray<ProviderMcpServerStatus>,
): ReadonlyArray<ProviderMcpServerStatus> {
  return [...servers].sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || a.name.localeCompare(b.name),
  );
}

// A check can start the provider and every MCP server it loads, so it waits for a click. The
// click is remembered for the session, so the cached result shows again after navigating away.
const requested = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export interface ActiveMcpServerAction {
  readonly server: string;
  readonly action: "signIn" | ProviderMcpServerAction;
}

export function useProviderMcpStatus(target: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly cwd?: string | undefined;
}) {
  const key = JSON.stringify([target.environmentId, target.instanceId, target.cwd ?? null]);
  const isRequested = useSyncExternalStore(subscribe, () => requested.has(key));
  const query = useEnvironmentQuery(
    isRequested
      ? serverEnvironment.providerMcpStatus({
          environmentId: target.environmentId,
          input: {
            instanceId: target.instanceId,
            ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
          },
        })
      : null,
    useMessages(),
  );
  const check = () => {
    if (isRequested) return query.refresh();
    requested.add(key);
    for (const listener of listeners) listener();
  };
  const actions = useMcpActions(target, query.refresh);
  return { query, requested: isRequested, check, ...actions };
}

function actionFailureTitle(
  m: MessageResolver,
  server: string,
  action: ProviderMcpServerAction,
): string {
  switch (action) {
    case "reauthenticate":
      return m(msg`Could not reauthenticate ${{ server }}`);
    case "reload":
      return m(msg`Could not reload ${{ server }}`);
    case "unload":
      return m(msg`Could not unload ${{ server }}`);
    case "remove":
      return m(msg`Could not remove ${{ server }}`);
  }
}

/**
 * Runs MCP sign-in and lifecycle actions (`reauthenticate`, `reload`, `unload`, `remove`).
 * When an action opens an OAuth page, waits for the user to return to the window before refreshing.
 */
function useMcpActions(
  target: {
    readonly environmentId: EnvironmentId;
    readonly instanceId: ProviderInstanceId;
    readonly cwd?: string | undefined;
  },
  refresh: () => void,
) {
  const m = useMessages();
  const login = useAtomCommand(serverEnvironment.providerMcpLogin, { reportFailure: false });
  const invokeAction = useAtomCommand(serverEnvironment.providerMcpAction, {
    reportFailure: false,
  });
  // Held until an action settles or the user returns from OAuth so parallel clicks do not race.
  const [pendingAction, setPendingAction] = useState<ActiveMcpServerAction | null>(null);
  const awaitReturn = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drops the window focus listener of an attempt when the panel unmounts.
  useEffect(() => () => awaitReturn.current?.abort(), []);

  const openAuthorizationUrl = (server: string, url: string) => {
    const open = () => {
      const api = readLocalApi();
      if (api) void api.shell.openExternal(url);
      else window.open(url, "_blank", "noopener");
    };
    open();
    const controller = new AbortController();
    awaitReturn.current = controller;
    // A browser can block the tab opened after the request; the toast button is a fresh click,
    // and dismissing the toast clears the pending lock if the user cancels sign-in.
    const toastId = toastManager.add({
      ...stackedThreadToast({
        type: "info",
        title: m(msg`Finish signing in to ${{ server }} in your browser`),
        description: m(msg`T3 Code checks again when you come back.`),
        actionProps: {
          children: m(msg`Open sign-in page`),
          onClick: open,
        },
      }),
      onClose: () => {
        if (controller.signal.aborted) return;
        controller.abort();
        setPendingAction(null);
      },
    });
    window.addEventListener(
      "focus",
      () => {
        controller.abort();
        toastManager.close(toastId);
        setPendingAction(null);
        refresh();
      },
      { signal: controller.signal },
    );
  };

  const signIn = async (server: string) => {
    awaitReturn.current?.abort();
    setPendingAction({ server, action: "signIn" });
    const result = await login({
      environmentId: target.environmentId,
      input: {
        instanceId: target.instanceId,
        server,
        ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
      },
    });
    if (result._tag === "Failure") {
      setPendingAction(null);
      if (isAtomCommandInterrupted(result)) return;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg`Could not sign in to ${{ server }}`),
          description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "",
        }),
      );
      return;
    }
    const url = result.value.authorizationUrl;
    if (url === null) {
      setPendingAction(null);
      return refresh();
    }
    openAuthorizationUrl(server, url);
  };

  const runAction = async (
    server: string,
    action: ProviderMcpServerAction,
    scope?: string,
  ): Promise<boolean> => {
    awaitReturn.current?.abort();
    setPendingAction({ server, action });
    const result = await invokeAction({
      environmentId: target.environmentId,
      input: {
        instanceId: target.instanceId,
        server,
        action,
        ...(scope === undefined ? {} : { scope }),
        ...(target.cwd === undefined ? {} : { cwd: target.cwd }),
      },
    });
    if (result._tag === "Failure") {
      setPendingAction(null);
      if (isAtomCommandInterrupted(result)) return false;
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: actionFailureTitle(m, server, action),
          description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "",
        }),
      );
      return false;
    }
    const url = result.value.authorizationUrl;
    if (url !== null) {
      openAuthorizationUrl(server, url);
      return true;
    }
    setPendingAction(null);
    refresh();
    return true;
  };

  const signingIn =
    pendingAction?.action === "signIn" || pendingAction?.action === "reauthenticate"
      ? pendingAction.server
      : null;

  return { signIn, signingIn, runAction, pendingAction };
}
