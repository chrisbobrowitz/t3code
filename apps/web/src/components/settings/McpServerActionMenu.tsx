import type { ProviderMcpServerAction, ProviderMcpServerStatus } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  KeyRoundIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  Trash2Icon,
  UnplugIcon,
} from "lucide-react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";

export function McpServerActionMenu(props: {
  readonly server: ProviderMcpServerStatus;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onAction: (action: Exclude<ProviderMcpServerAction, "remove">) => void;
  readonly onRequestRemove: () => void;
}) {
  const gt = useGT();
  const actions = props.server.actions ?? [];
  if (actions.length === 0) return null;

  const nonDestructive = actions.filter(
    (action): action is Exclude<ProviderMcpServerAction, "remove"> => action !== "remove",
  );
  const canRemove = actions.includes("remove");

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Actions for {server}", { server: props.server.name })}
            disabled={props.disabled}
          >
            {props.busy ? (
              <Spinner size="sm" />
            ) : (
              <MoreHorizontalIcon aria-hidden className="size-3.5" />
            )}
          </Button>
        }
      />
      <MenuPopup align="end">
        {nonDestructive.includes("reload") ? (
          <MenuItem onClick={() => props.onAction("reload")}>
            <RefreshCwIcon aria-hidden />
            {gt("Reload", { $context: "MCP server action" })}
          </MenuItem>
        ) : null}
        {nonDestructive.includes("unload") ? (
          <MenuItem onClick={() => props.onAction("unload")}>
            <UnplugIcon aria-hidden />
            {gt("Unload", { $context: "MCP server action" })}
          </MenuItem>
        ) : null}
        {nonDestructive.includes("reauthenticate") ? (
          <MenuItem onClick={() => props.onAction("reauthenticate")}>
            <KeyRoundIcon aria-hidden />
            {gt("Reauthenticate", { $context: "MCP server action" })}
          </MenuItem>
        ) : null}
        {canRemove && nonDestructive.length > 0 ? <MenuSeparator /> : null}
        {canRemove ? (
          <MenuItem variant="destructive" onClick={props.onRequestRemove}>
            <Trash2Icon aria-hidden />
            {gt("Remove", { $context: "MCP server action" })}
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export function McpServerRemoveDialog(props: {
  readonly server: ProviderMcpServerStatus | null;
  readonly removing: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (server: ProviderMcpServerStatus) => void;
}) {
  const gt = useGT();
  const server = props.server;

  return (
    <AlertDialog
      open={server !== null}
      onOpenChange={(open) => {
        if (!open && !props.removing) props.onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {server ? gt("Remove {server}?", { server: server.name }) : gt("Remove MCP server?")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {server?.scope
              ? gt(
                  "This removes {server} from the provider''s {scope} configuration. You can add it again later.",
                  { server: server.name, scope: server.scope },
                )
              : server
                ? gt(
                    "This removes {server} from the provider''s configuration. You can add it again later.",
                    { server: server.name },
                  )
                : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose
            disabled={props.removing}
            render={<Button variant="outline" disabled={props.removing} />}
          >
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            type="button"
            variant="destructive"
            disabled={server === null || props.removing}
            onClick={() => {
              if (server) props.onConfirm(server);
            }}
          >
            {props.removing ? <Spinner size="sm" /> : null}
            {props.removing
              ? gt("Removing…")
              : gt("Remove", { $context: "confirm removing MCP server" })}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
