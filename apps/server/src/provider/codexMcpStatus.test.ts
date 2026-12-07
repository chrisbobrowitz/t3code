import { describe, expect, it } from "vite-plus/test";

import {
  codexMcpEnabledKeyPath,
  extractCodexMcpServerConfigMeta,
  toCodexProviderMcpServerStatus,
} from "./codexMcpStatus.ts";

describe("toCodexProviderMcpServerStatus", () => {
  // Fails if a server that needs sign-in or failed discovery shows as connected without a thread.
  it.each([
    [{ name: "a", authStatus: "oAuth", runtimeStatus: null }, "connected"],
    [{ name: "a", authStatus: "notLoggedIn", runtimeStatus: null }, "needsAuth"],
    [{ name: "a", authStatus: "unsupported", toolsError: "spawn ENOENT" }, "failed"],
    [{ name: "a", authStatus: "oAuth", runtimeStatus: "authenticationRequired" }, "needsAuth"],
    [{ name: "a", authStatus: "unsupported", runtimeStatus: "disabled" }, "disabled"],
    [{ name: "a", authStatus: "unsupported", runtimeStatus: "starting" }, "pending"],
  ] as const)("%o is %s", (server, state) => {
    expect(toCodexProviderMcpServerStatus(server).state).toBe(state);
  });

  it("keeps the discovery error as detail, plugin as scope, and advertises only supported actions", () => {
    expect(
      toCodexProviderMcpServerStatus({
        name: "jira",
        authStatus: "unsupported",
        toolsError: "spawn ENOENT",
        pluginId: "atlassian",
      }),
    ).toEqual({
      name: "jira",
      state: "failed",
      scope: "atlassian",
      detail: "spawn ENOENT",
      actions: ["reload"],
    });

    expect(
      toCodexProviderMcpServerStatus({
        name: "figma",
        authStatus: "oAuth",
        runtimeStatus: "connected",
      }).actions,
    ).toEqual(["reauthenticate", "reload", "unload", "remove"]);

    // Without a thread runtimeStatus is null; configMeta marks enabled=false servers disabled.
    const meta = extractCodexMcpServerConfigMeta(
      {
        config: {
          mcp_servers: {
            offline: { command: "node", enabled: false },
            repoServer: { command: "node", enabled: true },
          },
        },
        origins: {
          "mcp_servers.offline.enabled": {
            name: { type: "user", file: "/home/dev/.codex/config.toml" },
          },
          "mcp_servers.repoServer.command": {
            name: { type: "project", dotCodexFolder: "/repo/.codex" },
          },
        },
      },
      (...segments) => segments.join("/"),
    );

    expect(
      toCodexProviderMcpServerStatus(
        { name: "offline", authStatus: "oAuth", runtimeStatus: null },
        meta.get("offline"),
      ),
    ).toEqual({
      name: "offline",
      state: "disabled",
      actions: ["reload", "remove"],
    });

    expect(
      toCodexProviderMcpServerStatus(
        { name: "repoServer", authStatus: "unsupported", runtimeStatus: null },
        meta.get("repoServer"),
      ).actions,
    ).toEqual(["reload", "unload"]);
    expect(meta.get("repoServer")?.filePath).toBe("/repo/.codex/config.toml");
  });
});

describe("codexMcpEnabledKeyPath", () => {
  it("quotes non-bare TOML keys so dotted or spaced server names stay valid", () => {
    expect(codexMcpEnabledKeyPath("jira-cloud")).toBe("mcp_servers.jira-cloud.enabled");
    expect(codexMcpEnabledKeyPath("claude.ai Figma")).toBe('mcp_servers."claude.ai Figma".enabled');
  });
});
