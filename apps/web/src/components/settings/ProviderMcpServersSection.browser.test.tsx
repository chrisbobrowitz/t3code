import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ProviderMcpServerStatus,
  ProviderMcpStatusResult,
} from "@t3tools/contracts/providerMcp";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  data: null as ProviderMcpStatusResult | null,
  refresh: vi.fn(),
  login: vi.fn(),
  action: vi.fn(),
  canManage: true,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: ((_id: unknown, scope: string) =>
    scope === AuthProvidersManageScope && state.canManage) as never,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) => ({
    data: atom === null ? null : state.data,
    error: null,
    isPending: false,
    refresh: state.refresh,
  })) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (original) => {
  const { serverEnvironment } = await import("../../state/server");
  const byAtom = new Map<unknown, unknown>([
    [serverEnvironment.providerMcpLogin, state.login],
    [serverEnvironment.providerMcpAction, state.action],
  ]);
  return {
    ...(await original()),
    useAtomCommand: ((atom: unknown) => byAtom.get(atom)) as never,
  };
});

import { ProviderMcpServersSection } from "./ProviderMcpServersSection";

const environmentId = EnvironmentId.make("local-device");
const instanceId = ProviderInstanceId.make("claudeAgent");

function setup(servers: ReadonlyArray<ProviderMcpServerStatus>) {
  state.data = { supported: true, servers };
  state.canManage = true;
  state.refresh.mockReset();
  state.login.mockReset().mockResolvedValue({ _tag: "Success", value: { authorizationUrl: null } });
  state.action
    .mockReset()
    .mockResolvedValue({ _tag: "Success", value: { authorizationUrl: null } });
}

it("scrolls long MCP server lists instead of clipping servers past the fold", async () => {
  const servers: Array<ProviderMcpServerStatus> = Array.from({ length: 18 }, (_, index) => ({
    name: `server-${String(index + 1).padStart(2, "0")}`,
    state: "connected",
    scope: "user",
    actions: ["reload", "unload", "remove"],
  }));
  setup(servers);

  await using screen = await render(
    <ProviderMcpServersSection environmentId={environmentId} instanceId={instanceId} />,
  );

  await userEvent.click(screen.getByRole("button", { name: /^Check/ }));

  const list = screen.container.querySelector("[data-mcp-servers]");
  expect(list).not.toBeNull();
  expect(screen.getByText("server-18").element()).toBeVisible();

  const viewport = list?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  expect(viewport).not.toBeNull();
  expect(viewport!.scrollHeight).toBeGreaterThan(viewport!.clientHeight);
});

it("dispatches reload, unload, reauthenticate, and confirmed remove from the row action menu", async () => {
  setup([
    {
      name: "jira",
      state: "connected",
      scope: "user",
      actions: ["reauthenticate", "reload", "unload", "remove"],
    },
  ]);

  await using screen = await render(
    <ProviderMcpServersSection environmentId={environmentId} instanceId={instanceId} />,
  );

  await userEvent.click(screen.getByRole("button", { name: /^Check/ }));

  const openMenu = () => userEvent.click(screen.getByRole("button", { name: "Actions for jira" }));

  await openMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Reload" }));
  expect(state.action).toHaveBeenLastCalledWith({
    environmentId,
    input: { instanceId, server: "jira", action: "reload", scope: "user" },
  });

  await openMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Unload" }));
  expect(state.action).toHaveBeenLastCalledWith({
    environmentId,
    input: { instanceId, server: "jira", action: "unload", scope: "user" },
  });

  await openMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Reauthenticate" }));
  expect(state.action).toHaveBeenLastCalledWith({
    environmentId,
    input: { instanceId, server: "jira", action: "reauthenticate", scope: "user" },
  });

  // Remove requires confirmation in the AlertDialog before invoking the RPC.
  state.action.mockClear();
  await openMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Remove" }));
  expect(state.action).not.toHaveBeenCalled();

  await expect.element(page.getByText("Remove jira?")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Remove" }));
  expect(state.action).toHaveBeenCalledWith({
    environmentId,
    input: { instanceId, server: "jira", action: "remove", scope: "user" },
  });
  expect(state.refresh).toHaveBeenCalled();
});
