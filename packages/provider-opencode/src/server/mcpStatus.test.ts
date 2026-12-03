import * as NodeAssert from "node:assert/strict";

import { describe, it } from "vite-plus/test";

import { toProviderMcpServerStatuses } from "./mcpStatus.ts";

describe("toProviderMcpServerStatuses", () => {
  // Fails if T3's own per-thread servers leak into the list, or a registration need reads as failed.
  it("drops t3-code servers, maps OpenCode states, and advertises runtime-supported actions", () => {
    NodeAssert.deepEqual(
      toProviderMcpServerStatuses(
        [
          ["t3-code", { status: "connected" }],
          ["t3-code-thread-1", { status: "connected" }],
          ["jira", { status: "connected" }],
          ["vice", { status: "needs_auth", error: "Sign in required" }],
          ["slack", { status: "needs_client_registration", error: "Register a client" }],
          ["bigquery", { status: "disabled" }],
          ["drawio", { status: "failed", error: "timeout" }],
          ["new", { status: "pending" }],
        ],
        { canRemove: true, reauthenticateServers: new Set(["vice"]) },
      ),
      [
        { name: "jira", state: "connected", actions: ["reload", "unload", "remove"] },
        {
          name: "vice",
          state: "needsAuth",
          detail: "Sign in required",
          actions: ["reauthenticate", "reload", "unload", "remove"],
        },
        {
          name: "slack",
          state: "needsAuth",
          detail: "Register a client",
          actions: ["reload", "unload", "remove"],
        },
        { name: "bigquery", state: "disabled", actions: ["reload", "remove"] },
        {
          name: "drawio",
          state: "failed",
          detail: "timeout",
          actions: ["reload", "unload", "remove"],
        },
        { name: "new", state: "pending", actions: ["reload", "unload", "remove"] },
      ],
    );
  });
});
