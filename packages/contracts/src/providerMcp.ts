import * as Schema from "effect/Schema";

import { ProviderInstanceId } from "./providerInstance.ts";

export const ProviderMcpServerState = Schema.Literals([
  "connected",
  "needsAuth",
  "failed",
  "disabled",
  "pending",
]);
export type ProviderMcpServerState = typeof ProviderMcpServerState.Type;

export const ProviderMcpServerAction = Schema.Literals([
  "reauthenticate",
  "reload",
  "unload",
  "remove",
]);
export type ProviderMcpServerAction = typeof ProviderMcpServerAction.Type;

/** Never carries the server's config: it can hold headers and environment secrets. */
export const ProviderMcpServerStatus = Schema.Struct({
  name: Schema.String,
  state: ProviderMcpServerState,
  scope: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
  actions: Schema.optional(Schema.Array(ProviderMcpServerAction)),
});
export type ProviderMcpServerStatus = typeof ProviderMcpServerStatus.Type;

export const ProviderMcpStatusInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  /** A project folder adds its project-level servers; without one only user-level servers show. */
  cwd: Schema.optional(Schema.String),
});
export type ProviderMcpStatusInput = typeof ProviderMcpStatusInput.Type;

export const ProviderMcpStatusResult = Schema.Union([
  Schema.Struct({
    supported: Schema.Literal(true),
    servers: Schema.Array(ProviderMcpServerStatus),
  }),
  Schema.Struct({ supported: Schema.Literal(false) }),
]);
export type ProviderMcpStatusResult = typeof ProviderMcpStatusResult.Type;

export const ProviderMcpLoginInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  server: Schema.String,
  cwd: Schema.optional(Schema.String),
});
export type ProviderMcpLoginInput = typeof ProviderMcpLoginInput.Type;

/** `authorizationUrl` is null when the provider signed in without the user, or needs none. */
export const ProviderMcpLoginResult = Schema.Struct({
  authorizationUrl: Schema.NullOr(Schema.String),
});
export type ProviderMcpLoginResult = typeof ProviderMcpLoginResult.Type;

export const ProviderMcpActionInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  server: Schema.String,
  action: ProviderMcpServerAction,
  scope: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
});
export type ProviderMcpActionInput = typeof ProviderMcpActionInput.Type;

/** `authorizationUrl` is set when `reauthenticate` requires browser sign-in; null otherwise. */
export const ProviderMcpActionResult = Schema.Struct({
  authorizationUrl: Schema.NullOr(Schema.String),
});
export type ProviderMcpActionResult = typeof ProviderMcpActionResult.Type;
