import type {
  ProviderMcpServerAction,
  ProviderMcpServerState,
  ProviderMcpServerStatus,
} from "@t3tools/contracts/providerMcp";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const mcpConfigWriteSemaphore = Semaphore.makeUnsafe(1);

const MAX_MCP_CONFIG_BYTES = 1_000_000n;
const CONNECTED_DETAIL = "Configured in mcp_config.json. Antigravity does not report live status.";
const PENDING_DETAIL = "Configured in mcp_config.json. Loads when an Antigravity session starts.";

export class AntigravityMcpActionError extends Schema.TaggedError<AntigravityMcpActionError>()(
  "AntigravityMcpActionError",
  {
    action: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const AntigravityMcpConfigFile = Schema.Struct({
  mcpServers: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeMcpConfig = Schema.decodeUnknownEffect(fromLenientJson(AntigravityMcpConfigFile));
const decodeMcpConfigObject = Schema.decodeUnknownEffect(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeMcpConfigObject = Schema.encodeEffect(
  fromJsonStringPretty(Schema.Record(Schema.String, Schema.Unknown)),
);

function isSafeCacheName(path: Path.Path, cacheRoot: string, name: string): boolean {
  if (
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\")
  ) {
    return false;
  }
  const root = path.resolve(cacheRoot);
  const candidate = path.resolve(root, name);
  return candidate.startsWith(`${root}${path.sep}`);
}

/** Reads `mcp_config.json` (JSONC) without exposing command, URL, header, or env fields. */
export const readAntigravityMcpStatus = Effect.fn("readAntigravityMcpStatus")(function* (input: {
  readonly profileDirectory: string;
  readonly userHome?: string;
}): Effect.fn.Return<
  ReadonlyArray<ProviderMcpServerStatus>,
  never,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const readConfigText = (filePath: string) =>
    fs.stat(filePath).pipe(
      Effect.flatMap((info) =>
        info.type === "File" && info.size <= MAX_MCP_CONFIG_BYTES
          ? fs.readFileString(filePath)
          : Effect.undefined,
      ),
      Effect.orElseSucceed((): string | undefined => undefined),
    );

  const profileConfigPath = path.join(input.profileDirectory, "config", "mcp_config.json");
  let raw = yield* readConfigText(profileConfigPath);
  // Before the first launch links ~/.gemini/config/mcp_config.json (or while agy holds a 0-byte
  // placeholder), fall back to the user config so Settings shows configured servers immediately.
  if ((raw === undefined || raw.length === 0) && input.userHome !== undefined) {
    raw = yield* readConfigText(path.join(input.userHome, ".gemini", "config", "mcp_config.json"));
  }
  if (raw === undefined || raw.trim().length === 0) {
    return [];
  }

  const parsed = yield* decodeMcpConfig(raw).pipe(Effect.orElseSucceed(() => undefined));
  const mcpServers = parsed?.mcpServers;
  if (mcpServers === undefined) {
    return [];
  }

  const cacheRoot = path.join(input.profileDirectory, "antigravity-acp", "mcp");
  const servers: Array<ProviderMcpServerStatus> = [];

  for (const [name, entry] of Object.entries(mcpServers)) {
    if (name.trim().length === 0 || !Predicate.isObject(entry) || Array.isArray(entry)) {
      continue;
    }
    const disabled = entry.disabled === true;
    let state: ProviderMcpServerState;
    let detail: string | undefined;
    if (disabled) {
      state = "disabled";
    } else {
      const hasToolCache = isSafeCacheName(path, cacheRoot, name)
        ? yield* fs.stat(path.join(cacheRoot, name)).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false),
          )
        : false;
      state = hasToolCache ? "connected" : "pending";
      detail = hasToolCache ? CONNECTED_DETAIL : PENDING_DETAIL;
    }
    const actions: Array<ProviderMcpServerAction> = disabled
      ? ["reload", "remove"]
      : ["unload", "remove"];
    servers.push({
      name,
      state,
      scope: "user",
      ...(detail === undefined ? {} : { detail }),
      actions,
    });
  }

  return servers;
});

/** Updates `mcp_config.json` atomically for `unload`, `reload` (re-enable), or `remove`. */
export const mutateAntigravityMcpConfig = Effect.fn("mutateAntigravityMcpConfig")(
  function* (input: {
    readonly profileDirectory: string;
    readonly userHome?: string;
    readonly server: string;
    readonly action: ProviderMcpServerAction;
  }): Effect.fn.Return<void, AntigravityMcpActionError, FileSystem.FileSystem | Path.Path> {
    if (input.action === "reauthenticate") {
      return yield* new AntigravityMcpActionError({
        action: input.action,
        detail: "Antigravity does not support reauthenticating MCP servers from T3 Code.",
      });
    }

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const readConfigText = (filePath: string) =>
      fs.stat(filePath).pipe(
        Effect.flatMap((info) =>
          info.type === "File" && info.size <= MAX_MCP_CONFIG_BYTES
            ? fs.readFileString(filePath)
            : Effect.undefined,
        ),
        Effect.orElseSucceed((): string | undefined => undefined),
      );

    const profileConfigPath = path.join(input.profileDirectory, "config", "mcp_config.json");
    let targetPath = profileConfigPath;
    let raw = yield* readConfigText(profileConfigPath);
    if ((raw === undefined || raw.length === 0) && input.userHome !== undefined) {
      const userConfigPath = path.join(input.userHome, ".gemini", "config", "mcp_config.json");
      const userRaw = yield* readConfigText(userConfigPath);
      if (userRaw !== undefined && userRaw.length > 0) {
        targetPath = userConfigPath;
        raw = userRaw;
      }
    }
    if (raw === undefined || raw.trim().length === 0) {
      return yield* new AntigravityMcpActionError({
        action: input.action,
        detail: "Antigravity mcp_config.json could not be found.",
      });
    }

    const parsed = yield* decodeMcpConfigObject(raw).pipe(
      Effect.mapError(
        (cause) =>
          new AntigravityMcpActionError({
            action: input.action,
            detail: "Antigravity mcp_config.json could not be parsed.",
            cause,
          }),
      ),
    );
    const rawServers = parsed.mcpServers;
    if (!Predicate.isObject(rawServers) || Array.isArray(rawServers)) {
      return yield* new AntigravityMcpActionError({
        action: input.action,
        detail: `MCP server '${input.server}' was not found in mcp_config.json.`,
      });
    }
    const existing = (rawServers as Record<string, unknown>)[input.server];
    if (!Predicate.isObject(existing) || Array.isArray(existing)) {
      return yield* new AntigravityMcpActionError({
        action: input.action,
        detail: `MCP server '${input.server}' was not found in mcp_config.json.`,
      });
    }

    const nextServers: Record<string, unknown> = { ...(rawServers as Record<string, unknown>) };
    if (input.action === "remove") {
      delete nextServers[input.server];
    } else if (input.action === "unload") {
      nextServers[input.server] = { ...(existing as Record<string, unknown>), disabled: true };
    } else {
      const nextEntry: Record<string, unknown> = { ...(existing as Record<string, unknown>) };
      delete nextEntry.disabled;
      nextServers[input.server] = nextEntry;
    }

    const resolvedPath = yield* fs
      .realPath(targetPath)
      .pipe(Effect.orElseSucceed(() => targetPath));
    const updated = { ...parsed, mcpServers: nextServers };
    const serialized = yield* encodeMcpConfigObject(updated).pipe(
      Effect.mapError(
        (cause) =>
          new AntigravityMcpActionError({
            action: input.action,
            detail: "Could not encode Antigravity mcp_config.json.",
            cause,
          }),
      ),
    );
    const tempPath = yield* fs
      .makeTempFile({
        directory: path.dirname(resolvedPath),
        prefix: `.${path.basename(resolvedPath)}.`,
        suffix: ".tmp",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AntigravityMcpActionError({
              action: input.action,
              detail: "Could not write Antigravity mcp_config.json.",
              cause,
            }),
        ),
      );
    yield* fs.writeFileString(tempPath, `${serialized}\n`).pipe(
      Effect.andThen(fs.rename(tempPath, resolvedPath)),
      Effect.onError(() => fs.remove(tempPath).pipe(Effect.ignore)),
      Effect.mapError(
        (cause) =>
          new AntigravityMcpActionError({
            action: input.action,
            detail: "Could not write Antigravity mcp_config.json.",
            cause,
          }),
      ),
    );
  },
  (effect) => mcpConfigWriteSemaphore.withPermits(1)(effect),
);
