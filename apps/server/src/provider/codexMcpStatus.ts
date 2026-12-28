import type {
  ProviderMcpServerAction,
  ProviderMcpServerState,
  ProviderMcpServerStatus,
} from "@t3tools/contracts/providerMcp";
import * as Predicate from "effect/Predicate";

/** The fields T3 reads from an app-server `mcpServerStatus/list` entry. */
export interface CodexMcpServerStatus {
  readonly name: string;
  readonly authStatus: string;
  readonly runtimeStatus?: string | null | undefined;
  readonly toolsError?: string | null | undefined;
  readonly pluginId?: string | null | undefined;
}

export interface CodexMcpServerConfigMeta {
  readonly disabled: boolean;
  readonly layerType?: "user" | "project" | "other" | undefined;
  readonly filePath?: string | undefined;
}

export interface CodexConfigReadLike {
  readonly config: Record<string, unknown>;
  readonly origins: Readonly<
    Record<
      string,
      {
        readonly name:
          | { readonly type: "user"; readonly file: string }
          | { readonly type: "project"; readonly dotCodexFolder: string }
          | { readonly type: string };
      }
    >
  >;
}

const CODEX_RUNTIME_STATE: Partial<Record<string, ProviderMcpServerState>> = {
  connected: "connected",
  starting: "pending",
  notStarted: "pending",
  authenticationRequired: "needsAuth",
  failed: "failed",
  cancelled: "failed",
  disabled: "disabled",
};

const BARE_TOML_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Formats a Codex `config/value/write` keyPath for `[mcp_servers.<name>].enabled`. */
export function codexMcpEnabledKeyPath(serverName: string): string {
  const segment = BARE_TOML_KEY_PATTERN.test(serverName) ? serverName : JSON.stringify(serverName);
  return `mcp_servers.${segment}.enabled`;
}

/**
 * Extracts per-server disabled state and writable config layer path from `config/read`.
 * Without a thread `mcpServerStatus/list` leaves `runtimeStatus` null, so `config/read` is the
 * authoritative source for whether a server is disabled and which `config.toml` owns it.
 */
export function extractCodexMcpServerConfigMeta(
  configRead: CodexConfigReadLike,
  joinPath: (...segments: ReadonlyArray<string>) => string,
): ReadonlyMap<string, CodexMcpServerConfigMeta> {
  const result = new Map<string, CodexMcpServerConfigMeta>();
  const rawServers = configRead.config.mcp_servers;
  if (!Predicate.isObject(rawServers) || Array.isArray(rawServers)) {
    return result;
  }

  for (const [name, rawEntry] of Object.entries(rawServers)) {
    if (!Predicate.isObject(rawEntry) || Array.isArray(rawEntry)) continue;
    const disabled = (rawEntry as Record<string, unknown>).enabled === false;
    const prefix = `mcp_servers.${name}.`;
    const exactKey = `mcp_servers.${name}`;
    let layerType: "user" | "project" | "other" | undefined;
    let filePath: string | undefined;
    for (const [originKey, origin] of Object.entries(configRead.origins)) {
      if (originKey !== exactKey && !originKey.startsWith(prefix)) continue;
      if (origin.name.type === "user" && "file" in origin.name) {
        layerType = "user";
        filePath = origin.name.file;
        break;
      }
      if (origin.name.type === "project" && "dotCodexFolder" in origin.name) {
        layerType = "project";
        filePath = joinPath(origin.name.dotCodexFolder, "config.toml");
        break;
      }
      layerType = "other";
    }
    result.set(name, {
      disabled,
      ...(layerType === undefined ? {} : { layerType }),
      ...(filePath === undefined ? {} : { filePath }),
    });
  }
  return result;
}

/** Without a thread `runtimeStatus` is null, so config, auth, and tool discovery decide the state. */
export function toCodexProviderMcpServerStatus(
  server: CodexMcpServerStatus,
  configMeta?: CodexMcpServerConfigMeta,
): ProviderMcpServerStatus {
  const state =
    (configMeta?.disabled ? "disabled" : undefined) ??
    (server.runtimeStatus ? CODEX_RUNTIME_STATE[server.runtimeStatus] : undefined) ??
    (server.authStatus === "notLoggedIn"
      ? "needsAuth"
      : server.toolsError
        ? "failed"
        : "connected");
  const canToggle =
    !server.pluginId &&
    (configMeta === undefined ||
      configMeta.layerType === "user" ||
      configMeta.layerType === "project");
  const canRemove =
    !server.pluginId && (configMeta === undefined || configMeta.layerType === "user");
  const actions: Array<ProviderMcpServerAction> = [];
  if (
    state !== "disabled" &&
    (server.authStatus === "oAuth" ||
      server.authStatus === "notLoggedIn" ||
      server.runtimeStatus === "authenticationRequired")
  ) {
    actions.push("reauthenticate");
  }
  if (state !== "disabled" || canToggle) {
    actions.push("reload");
  }
  if (state !== "disabled" && canToggle) {
    actions.push("unload");
  }
  if (canRemove) {
    actions.push("remove");
  }
  return {
    name: server.name,
    state,
    ...(server.pluginId ? { scope: server.pluginId } : {}),
    ...(server.toolsError ? { detail: server.toolsError } : {}),
    actions,
  };
}
