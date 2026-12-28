import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderMcpServerStatus } from "@t3tools/contracts/providerMcp";
import { part, plural, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentScope } from "../../state/session";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { McpServerActionMenu, McpServerRemoveDialog } from "./McpServerActionMenu";
import { MCP_STATE_BADGE, sortMcpServers, useProviderMcpStatus } from "./providerMcpStatus";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function ProviderMcpServersSection(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canCheck = useEnvironmentScope(props.environmentId, AuthProvidersManageScope);
  const { query, requested, check, signIn, signingIn, runAction, pendingAction } =
    useProviderMcpStatus(props);
  const [serverToRemove, setServerToRemove] = useState<ProviderMcpServerStatus | null>(null);
  const result = query.data;
  const busy = pendingAction !== null;
  const serverCount = result?.supported ? result.servers.length : 0;

  const confirmRemove = async (server: ProviderMcpServerStatus) => {
    const ok = await runAction(server.name, "remove", server.scope);
    if (ok) setServerToRemove(null);
  };

  return (
    <SettingsSection title={gt`MCP servers`}>
      <SettingsRow
        title={gt`MCP servers`}
        description={gt`User-level servers this provider loads, and whether each needs you to sign in. Projects can add more.`}
        status={
          serverCount > 0
            ? gt`${plural({ count: serverCount }, { one: part`${{ count: serverCount }} server`, other: part`${{ count: serverCount }} servers` })}`
            : undefined
        }
        control={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canCheck || query.isPending || busy}
            onClick={check}
          >
            {query.isPending
              ? gt`Checking`
              : requested
                ? gt`Check again`
                : gt({ context: "button that checks MCP server status" })`Check`}
          </Button>
        }
      >
        {query.error ? (
          <p className="pt-2 pb-2 text-xs text-destructive-foreground">{query.error}</p>
        ) : result === null ? null : !result.supported ? (
          <p className="pt-2 pb-2 text-xs text-muted-foreground">
            {gt`This provider does not report its MCP servers.`}
          </p>
        ) : result.servers.length === 0 ? (
          <p className="pt-2 pb-2 text-xs text-muted-foreground">
            {gt`This provider loads no MCP servers.`}
          </p>
        ) : (
          <div className="pt-2.5 pb-2">
            <ScrollArea scrollFade observeContent chainVerticalScroll className="h-auto max-h-72">
              <ul className="grid gap-1.5 py-0.5 pr-2" data-mcp-servers>
                {sortMcpServers(result.servers).map((server) => {
                  const badge = MCP_STATE_BADGE[server.state];
                  const isRowBusy = pendingAction?.server === server.name;
                  return (
                    <li
                      key={`${server.scope ?? ""}:${server.name}`}
                      className="flex min-w-0 items-start gap-2 rounded-md py-0.5 text-sm"
                    >
                      <span className="mt-0.5 shrink-0">
                        <Badge variant={badge.variant} size="sm">
                          {messages(badge.label)}
                        </Badge>
                      </span>
                      <div className="min-w-0 flex-1">
                        <span className="font-medium break-words">{server.name}</span>
                        {server.scope ? (
                          <span className="ml-1.5 text-xs text-muted-foreground">
                            {server.scope}
                          </span>
                        ) : null}
                        {server.detail ? (
                          <p className="text-xs break-words text-muted-foreground">
                            {server.detail}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {server.state === "needsAuth" ? (
                          <Button
                            type="button"
                            size="compact"
                            variant="outline"
                            disabled={!canCheck || busy}
                            onClick={() => void signIn(server.name)}
                          >
                            {signingIn === server.name ? gt`Signing in` : gt`Sign in`}
                          </Button>
                        ) : null}
                        {canCheck ? (
                          <McpServerActionMenu
                            server={server}
                            disabled={busy || query.isPending}
                            busy={isRowBusy}
                            onAction={(action) => void runAction(server.name, action, server.scope)}
                            onRequestRemove={() => setServerToRemove(server)}
                          />
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </ScrollArea>
          </div>
        )}
      </SettingsRow>
      <McpServerRemoveDialog
        server={serverToRemove}
        removing={
          serverToRemove !== null &&
          pendingAction?.server === serverToRemove.name &&
          pendingAction.action === "remove"
        }
        onClose={() => setServerToRemove(null)}
        onConfirm={(server) => void confirmRemove(server)}
      />
    </SettingsSection>
  );
}
