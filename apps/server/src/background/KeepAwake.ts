import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { DesktopHostTelemetrySnapshot } from "@t3tools/contracts/resourceTelemetry";
import type { KeepAwakeHold } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { PULL_REQUEST_WATCH_CANDIDATE_CONDITION } from "../orchestration-v2/pullRequestWatch.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import { forkParked } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import { holdWindowsSleepInhibitorNative } from "./windowsKeepAwake.ts";

// Bridges gaps between back-to-back runs, so a long-idle machine does not sleep mid-queue.
const RELEASE_GRACE = Duration.seconds(60);

export type KeepAwakeHoldMode = "none" | "system" | "display";
export type ActiveKeepAwakeHoldMode = Exclude<KeepAwakeHoldMode, "none">;

// ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001) [| ES_DISPLAY_REQUIRED (0x00000002)],
// held by the calling thread until the script ends. A zero return is a rejection, so the script
// exits before printing the held marker and the caller retries.
const WINDOWS_SYSTEM_EXECUTION_FLAGS = 2147483649;
const WINDOWS_DISPLAY_EXECUTION_FLAGS = 2147483651;

function windowsHoldScript(mode: ActiveKeepAwakeHoldMode): string {
  const flags =
    mode === "display" ? WINDOWS_DISPLAY_EXECUTION_FLAGS : WINDOWS_SYSTEM_EXECUTION_FLAGS;
  return `$t = Add-Type -Name Power -Namespace T3 -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; if ($t::SetThreadExecutionState([uint32]${flags}) -eq 0) { exit 1 }; [Console]::Out.WriteLine()`;
}

// Events that can change whether a run, native subagent, background task or watch is holding work.
const workEvents: ReadonlySet<OrchestrationV2DomainEvent["type"]> = new Set([
  "run.created",
  "run.updated",
  "provider-thread.updated",
  "subagent.updated",
  "thread.pull-request-synced",
  "thread.pull-request-link-updated",
  // Carries a pull request unlink made through `thread.metadata.update`.
  "thread.metadata-updated",
  "thread.archived",
  "thread.unarchived",
  "thread.settled",
  "thread.deleted",
]);

/**
 * Writes a line to stdout once held, holds until exit, and exits if the server dies.
 * `"display"` blocks sleep + idle lock via kernel assertions; `"system"` lets locked displays sleep.
 */
export function inhibitorCommand(
  platform: NodeJS.Platform,
  serverPid: number,
  isWsl: boolean,
  env: NodeJS.ProcessEnv,
  mode: ActiveKeepAwakeHoldMode = "display",
):
  | {
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly stdin: "ignore" | "pipe";
    }
  | undefined {
  // logind inside the WSL VM cannot block Windows sleep. Windows cannot wait on a Linux pid, so
  // the hold ends when its stdin pipe closes, which also happens if the server dies.
  if (isWsl) {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `${windowsHoldScript(mode)}; [void][Console]::In.ReadToEnd()`,
      ],
      stdin: "pipe",
    };
  }
  switch (platform) {
    case "darwin":
      return {
        command: "sh",
        args: [
          "-c",
          // -di holds PreventUserIdleDisplaySleep + PreventUserIdleSystemSleep (blocking idle
          // display sleep, screensaver, and automatic lock screen with zero polling). -i alone
          // keeps the system awake while allowing an already-locked display to turn off.
          mode === "display"
            ? 'echo && exec caffeinate -di -w "$0"'
            : 'echo && exec caffeinate -i -w "$0"',
          String(serverPid),
        ],
        stdin: "ignore",
      };
    case "linux":
      return {
        command: "systemd-inhibit",
        args: [
          mode === "display" ? "--what=sleep:idle" : "--what=sleep",
          "--who=T3 Code",
          "--why=Agents are working",
          "--mode=block",
          // systemd-inhibit starts this only after logind grants the lock.
          // Not `tail --pid -f /dev/null`: uutils tail (Ubuntu 25.10+) inotify-watches /dev/null
          // and wakes on every write to it by any process.
          "sh",
          "-c",
          'echo && while kill -0 "$0" 2>/dev/null; do sleep 5; done',
          String(serverPid),
        ],
        stdin: "ignore",
      };
    case "win32":
      return {
        command: windowsPowerShellPath(env),
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `${windowsHoldScript(mode)}; Wait-Process -Id ${serverPid}`,
        ],
        stdin: "ignore",
      };
    default:
      return undefined;
  }
}

export interface KeepAwakeTarget {
  readonly mode: KeepAwakeHoldMode;
  /** True when transitioning to `"none"` should release immediately without `RELEASE_GRACE`. */
  readonly immediateRelease: boolean;
}

/**
 * Holds the OS inhibitor matching the active mode (`"display"` or `"system"`), switching
 * immediately between active modes, releasing immediately when `immediateRelease` is true, and
 * waiting `grace` on non-immediate releases to bridge short gaps between back-to-back runs.
 */
export const holdWhileMode = <E, R>(
  targets: Stream.Stream<KeepAwakeTarget, E, R>,
  hold: (mode: ActiveKeepAwakeHoldMode) => Effect.Effect<void>,
  grace: Duration.Input = RELEASE_GRACE,
) =>
  targets.pipe(
    Stream.changesWith(
      (previous, next) =>
        previous.mode === next.mode && previous.immediateRelease === next.immediateRelease,
    ),
    Stream.switchMap((target) =>
      target.mode !== "none" || target.immediateRelease
        ? Stream.succeed(target.mode)
        : Stream.fromEffect(Effect.as(Effect.sleep(grace), "none" as const)),
    ),
    Stream.changes,
    Stream.switchMap((mode) => (mode === "none" ? Stream.empty : Stream.fromEffect(hold(mode)))),
    Stream.runDrain,
  );

/**
 * Runs `hold` while `wanted` is true and for `grace` after it turns false; a true inside the
 * grace keeps the same hold. `hold` runs until interrupted.
 */
export const holdWhileWanted = <E, R>(
  wanted: Stream.Stream<boolean, E, R>,
  hold: Effect.Effect<void>,
  grace: Duration.Input = RELEASE_GRACE,
) =>
  holdWhileMode(
    wanted.pipe(
      Stream.map((on): KeepAwakeTarget => ({
        mode: on ? "display" : "none",
        immediateRelease: false,
      })),
    ),
    () => hold,
    grace,
  );

export interface KeepAwakeSettings {
  readonly auto: boolean;
  readonly hold: KeepAwakeHold;
}

export interface KeepAwakeSnapshot {
  readonly settings: KeepAwakeSettings;
  readonly busy: boolean;
  readonly screenLocked: boolean;
}

export const wantsHold = ({ auto, hold }: KeepAwakeSettings, busy: boolean): boolean =>
  hold === "on" || (busy && (auto || hold === "agents"));

/**
 * Keeps both system and display awake (preventing idle screensaver and lock screen) whenever a
 * hold is active and the screen is unlocked. If the user manually locks the screen while a hold is
 * active, steps down to `"system"` so the display backlight can turn off and save battery while
 * agents keep running.
 */
export const desiredHoldMode = (snapshot: KeepAwakeSnapshot): KeepAwakeHoldMode => {
  if (!wantsHold(snapshot.settings, snapshot.busy)) return "none";
  return snapshot.screenLocked ? "system" : "display";
};

/**
 * Releases immediately (0ms) instead of waiting `RELEASE_GRACE` when the user explicitly turns
 * Keep Awake off or locks the screen while idle, avoiding unnecessary display-on battery drain.
 */
export const releasesImmediately = (
  previous: KeepAwakeSnapshot | undefined,
  next: KeepAwakeSnapshot,
): boolean => {
  if (desiredHoldMode(next) !== "none") return false;
  if (previous === undefined) return true;
  // Locking ends a display hold's grace; a system hold on a locked screen keeps it between runs.
  if (next.screenLocked && !previous.screenLocked) return true;
  const turnedManualOff = previous.settings.hold === "on" && next.settings.hold === "off";
  const canceledAgentsWhileBusy =
    previous.settings.hold === "agents" && next.settings.hold === "off" && next.busy;
  const disabledAuto = previous.settings.auto && !next.settings.auto;
  return turnedManualOff || canceledAgentsWhileBusy || disabledAuto;
};

/** An `agents` hold ends itself once no run is active, so the setting reads `off` again. */
export const clearsAgentsHold = ({ hold }: KeepAwakeSettings, busy: boolean): boolean =>
  hold === "agents" && !busy;

// Reads, the event subscription and the inhibitor retry until they succeed; the cap keeps a
// host without an inhibitor (e.g. no logind) from retrying and warning constantly.
const backoff = Schedule.exponential("5 seconds").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(10))),
  ),
);
const retryWithBackoff =
  (message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapCause((cause) => Effect.logWarning(message, { cause })),
      // oxlint-disable-next-line t3code/no-unbounded-retry -- background supervisor: reads, the event subscription and the inhibitor must come back; the capped backoff runs until the service's fiber is interrupted
      Effect.retry(backoff),
    );

class KeepAwakeInhibitorExited extends Schema.TaggedError<KeepAwakeInhibitorExited>()(
  "KeepAwakeInhibitorExited",
  { exitCode: Schema.Number, stderr: Schema.String },
) {
  override get message(): string {
    return `sleep inhibitor exited with code ${this.exitCode}${this.stderr ? `: ${this.stderr}` : ""}`;
  }
}

// Background work `backgroundWorkHoldsCompletion` holds a thread for, or a running native subagent.
const backgroundWork = (sql: SqlClient.SqlClient) => sql`
      EXISTS (
        SELECT 1 FROM orchestration_v2_projection_provider_threads AS provider_thread
          INDEXED BY orchestration_v2_projection_provider_threads_pending_tasks_idx
        WHERE (CASE WHEN json_valid(provider_thread.payload_json)
               THEN json_array_length(provider_thread.payload_json, '$.pendingBackgroundTasks') > 0
               ELSE 0 END)
          -- Recovery skips deleted threads, so their pending tasks are never cleared.
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_threads AS owner
            WHERE owner.thread_id = provider_thread.thread_id AND owner.deleted_at IS NOT NULL
          )
          AND EXISTS (
            SELECT 1 FROM json_each(
              CASE WHEN json_valid(provider_thread.payload_json)
              THEN provider_thread.payload_json ELSE '{}' END,
              '$.pendingBackgroundTasks'
            ) AS task
            WHERE json_extract(task.value, '$.awaited') = 1
              OR json_extract(task.value, '$.kind') IN ('subagent', 'background_task')
          )
      )
      -- Claude's background agents outlive their run without appearing in pendingBackgroundTasks.
      OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_subagents AS agent
          INDEXED BY orchestration_v2_projection_subagents_running_native_idx
        JOIN orchestration_v2_projection_threads AS owner ON owner.thread_id = agent.thread_id
        WHERE agent.origin = 'provider_native' AND agent.status = 'running'
          AND owner.deleted_at IS NULL AND owner.archived_at IS NULL
      )
`;

// An active run, background work, or a pull request watch with checks running (or unanswered
// after a push). One waiting on a person must not hold: it can stay open for days. Payload filters
// match their partial indexes; json_each throws on a payload that is not JSON, which would stop run
// detection too.
export const hasActiveWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly active: number }>`
    SELECT (
      EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs
          INDEXED BY orchestration_v2_projection_runs_recovery_idx
        -- SQLite needs the index's own WHERE term to pick a partial index; the narrower IN does not count.
        WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          AND status IN ('preparing', 'starting', 'running')
      )
      OR ${backgroundWork(sql)}
      OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads AS thread
          INDEXED BY orchestration_v2_projection_threads_pull_request_watch_idx
        WHERE ${sql.literal(PULL_REQUEST_WATCH_CANDIDATE_CONDITION)}
          AND (CASE WHEN json_valid(thread.payload_json)
               THEN json_type(thread.payload_json, '$.pullRequests[0]')
               END) IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM json_each(
              CASE WHEN json_valid(thread.payload_json) THEN thread.payload_json ELSE '{}' END,
              '$.pullRequests'
            ) AS link
            WHERE json_type(link.value, '$.watch') = 'object'
              AND json_extract(link.value, '$.source') IS NOT 'stack-dismissed'
              AND IFNULL(json_extract(link.value, '$.watch.checksPending'), 1) = 1
          )
      )
    ) AS active
  `.pipe(NodeSqliteClient.readOnly);
  return rows[0]?.active === 1;
});

/**
 * Whether a provider CLI may be in use: a run, including one waiting on a person, or background
 * work. Unlike keep-awake, a pull request watch does not count.
 */
export const hasProviderWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly active: number }>`
    SELECT (
      EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs
        WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          -- A held message waits until the queue resumes.
          AND NOT (status = 'queued' AND json_valid(payload_json)
            AND json_extract(payload_json, '$.queueHeld') IS 1)
      )
      OR ${backgroundWork(sql)}
    ) AS active
  `.pipe(NodeSqliteClient.readOnly);
  return rows[0]?.active === 1;
});

/** Whether this server has active work, read again on every event that can change it. */
export const activeWork = Effect.fn("KeepAwake.activeWork")(function* (
  check: typeof hasActiveWork,
) {
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  const sql = yield* SqlClient.SqlClient;
  const hasWork = check.pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    retryWithBackoff("keep-awake could not read active work"),
  );
  // Read the cursor before the snapshot so a run changing in between is replayed, not missed.
  return Stream.unwrap(
    events.latestApplicationSequence.pipe(
      retryWithBackoff("keep-awake could not read the event cursor"),
      Effect.map((afterSequence) => {
        const runningAgents = new Set<string>();
        return Stream.concat(
          Stream.succeed(undefined),
          // Filter before the live buffer so streaming message updates are never queued or sized.
          events
            .streamProjectedApplicationEvents({
              afterSequence,
              filter: (stored) => "event" in stored && workEvents.has(stored.event.type),
              project: (stored) => ({
                sequence: stored.sequence,
                agent:
                  "event" in stored && stored.event.type === "subagent.updated"
                    ? {
                        id: stored.event.payload.id,
                        running: stored.event.payload.status === "running",
                      }
                    : undefined,
              }),
            })
            .pipe(
              // An agent also updates on every progress note; only starting or ending changes work.
              Stream.filter(({ agent }) => {
                if (agent === undefined) return true;
                if (!agent.running) {
                  runningAgents.delete(agent.id);
                  return true;
                }
                const started = !runningAgents.has(agent.id);
                runningAgents.add(agent.id);
                return started;
              }),
            ),
        );
      }),
    ),
  ).pipe(
    Stream.mapEffect(() => hasWork),
    // A failed subscription resubscribes, which re-reads the cursor and the snapshot.
    Stream.tapCause((cause) => Effect.logWarning("keep-awake event stream failed", { cause })),
    Stream.retry(backoff),
  );
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    const fileSystem = yield* FileSystem.FileSystem;
    // Services started by systemd lack WSL_DISTRO_NAME and WSL_INTEROP; the kernel release does not.
    const isWsl =
      platform === "linux" &&
      (yield* fileSystem.readFileString("/proc/sys/kernel/osrelease").pipe(
        Effect.map((release) => release.toLowerCase().includes("microsoft")),
        Effect.orElseSucceed(() => false),
      ));
    const env = yield* HostProcess.Environment;
    const displayCommand = inhibitorCommand(platform, process.pid, isWsl, env, "display");
    const systemCommand = inhibitorCommand(platform, process.pid, isWsl, env, "system");
    if (displayCommand === undefined || systemCommand === undefined) return;
    const settings = yield* Settings.ServerSettingsService;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const desktopTelemetry = yield* Effect.serviceOption(
      DesktopTelemetryReceiver.DesktopTelemetryReceiver,
    );

    const isSnapshotLocked = (snapshot: DesktopHostTelemetrySnapshot): boolean =>
      !snapshot.power.stale && snapshot.power.locked === "true";

    const screenLocked: Stream.Stream<boolean> = Option.isSome(desktopTelemetry)
      ? yield* desktopTelemetry.value.subscribe.pipe(
          Effect.map(({ latest, changes }) =>
            Stream.concat(
              Stream.succeed(
                Option.match(latest, {
                  onNone: () => false,
                  onSome: isSnapshotLocked,
                }),
              ),
              Stream.concat(Stream.map(changes, isSnapshotLocked), Stream.never),
            ).pipe(Stream.changes),
          ),
        )
      : Stream.concat(Stream.succeed(false), Stream.never);

    const active = yield* activeWork(hasActiveWork);
    const pick = (value: {
      readonly keepAwakeWhileAgentsWork: boolean;
      readonly keepAwakeHold: KeepAwakeHold;
    }): KeepAwakeSettings => ({
      auto: value.keepAwakeWhileAgentsWork,
      hold: value.keepAwakeHold,
    });
    const configured = Stream.unwrap(
      Effect.gen(function* () {
        const changes = yield* settings.subscribeChanges;
        const current = yield* settings.getSettings.pipe(
          Effect.map(pick),
          Effect.orElseSucceed((): KeepAwakeSettings => ({ auto: true, hold: "off" })),
        );
        return Stream.concat(Stream.succeed(current), Stream.map(changes, pick));
      }),
    );
    const clearAgentsHold = settings.updateSettings({ keepAwakeHold: "off" }).pipe(
      Effect.tapCause((cause) =>
        Effect.logWarning("keep-awake could not end the hold for agents", { cause }),
      ),
      Effect.ignore,
    );

    const holdSubprocess = (mode: ActiveKeepAwakeHoldMode) => {
      const command = mode === "display" ? displayCommand : systemCommand;
      return Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(command.command, command.args, {
            detached: false,
            shell: false,
            stdin: command.stdin,
            stdout: "pipe",
            stderr: "pipe",
          }),
        );
        const stderr = yield* child.stderr.pipe(
          Stream.decodeText(),
          Stream.mkString,
          Effect.forkScoped,
        );
        const held = yield* Ref.make(false);
        yield* Effect.addFinalizer(() =>
          Effect.when(
            Effect.logInfo("keep-awake released sleep inhibitor", { mode }),
            Ref.get(held),
          ),
        );
        yield* child.stdout.pipe(
          Stream.take(1),
          Stream.runForEach(() =>
            Ref.set(held, true).pipe(
              Effect.andThen(
                Effect.logInfo("keep-awake holding sleep inhibitor", {
                  mode,
                  pid: Number(child.pid),
                }),
              ),
            ),
          ),
          Effect.forkScoped,
        );
        const exitCode = yield* child.exitCode;
        return yield* new KeepAwakeInhibitorExited({
          exitCode: Number(exitCode),
          stderr: (yield* Fiber.join(stderr)).trim(),
        });
      }).pipe(Effect.scoped);
    };
    const holdOnce = Effect.fn("KeepAwake.holdOnce")(function* (mode: ActiveKeepAwakeHoldMode) {
      // The native call sets only ES_SYSTEM_REQUIRED, so the display mode keeps the script.
      if (platform === "win32" && mode === "system") {
        // Holds until interrupted on success; returns false when FFI is unavailable or rejected.
        yield* holdWindowsSleepInhibitorNative();
      }
      return yield* holdSubprocess(mode);
    });
    const hold = (mode: ActiveKeepAwakeHoldMode) =>
      holdOnce(mode).pipe(retryWithBackoff("keep-awake sleep inhibitor stopped"), Effect.ignore);

    yield* forkParked(
      holdWhileMode(
        Stream.zipLatestWith(
          Stream.zipLatestWith(configured, active, (value, busy) => ({ settings: value, busy })),
          screenLocked,
          ({ settings: value, busy }, locked): KeepAwakeSnapshot => ({
            settings: value,
            busy,
            screenLocked: locked,
          }),
        ).pipe(
          Stream.tap(({ settings: value, busy }) =>
            clearsAgentsHold(value, busy) ? clearAgentsHold : Effect.void,
          ),
          Stream.mapAccum(
            (): KeepAwakeSnapshot | undefined => undefined,
            (previous, next) => {
              const target: KeepAwakeTarget = {
                mode: desiredHoldMode(next),
                immediateRelease: releasesImmediately(previous, next),
              };
              return [next, [target]] as const;
            },
          ),
        ),
        hold,
      ).pipe(Effect.catchCause((cause) => Effect.logWarning("keep-awake stopped", { cause }))),
    );
  }),
);
