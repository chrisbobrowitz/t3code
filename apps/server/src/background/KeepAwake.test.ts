import {
  EventId,
  MessageId,
  NodeId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as FfiRs from "ffi-rs";

import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { traceSqlRouting } from "../persistence/testkit/SqliteRouting.ts";
import * as KeepAwake from "./KeepAwake.ts";
import {
  ES_CONTINUOUS,
  ES_CONTINUOUS_SYSTEM_REQUIRED,
  NativeBinding,
  holdWindowsSleepInhibitorNative,
} from "./windowsKeepAwake.ts";

describe("KeepAwake hold rules", () => {
  // Fails if a manual hold stops depending on the hold alone, or `agents` outlives the last run.
  it("holds for `on` while idle, and for `agents` only while a run is active", () => {
    expect(KeepAwake.wantsHold({ auto: false, hold: "on" }, false)).toBe(true);
    expect(KeepAwake.wantsHold({ auto: false, hold: "agents" }, true)).toBe(true);
    expect(KeepAwake.wantsHold({ auto: false, hold: "agents" }, false)).toBe(false);
    expect(KeepAwake.wantsHold({ auto: false, hold: "off" }, true)).toBe(false);
    expect(KeepAwake.wantsHold({ auto: true, hold: "off" }, true)).toBe(true);
    expect(KeepAwake.clearsAgentsHold({ auto: true, hold: "agents" }, false)).toBe(true);
    expect(KeepAwake.clearsAgentsHold({ auto: true, hold: "agents" }, true)).toBe(false);
    expect(KeepAwake.clearsAgentsHold({ auto: true, hold: "on" }, false)).toBe(false);
  });

  it("holds display while unlocked, steps down to system when manually locked, and drops when unwanted", () => {
    expect(
      KeepAwake.desiredHoldMode({
        settings: { auto: false, hold: "on" },
        busy: false,
        screenLocked: false,
      }),
    ).toBe("display");
    expect(
      KeepAwake.desiredHoldMode({
        settings: { auto: true, hold: "off" },
        busy: true,
        screenLocked: false,
      }),
    ).toBe("display");
    expect(
      KeepAwake.desiredHoldMode({
        settings: { auto: true, hold: "off" },
        busy: true,
        screenLocked: true,
      }),
    ).toBe("system");
    expect(
      KeepAwake.desiredHoldMode({
        settings: { auto: false, hold: "on" },
        busy: false,
        screenLocked: true,
      }),
    ).toBe("system");
    expect(
      KeepAwake.desiredHoldMode({
        settings: { auto: true, hold: "off" },
        busy: false,
        screenLocked: false,
      }),
    ).toBe("none");
  });

  it("releases immediately on explicit opt-out or screen lock, and uses grace when an agent finishes unlocked", () => {
    const manualOn: KeepAwake.KeepAwakeSnapshot = {
      settings: { auto: false, hold: "on" },
      busy: false,
      screenLocked: false,
    };
    const manualOff: KeepAwake.KeepAwakeSnapshot = {
      settings: { auto: false, hold: "off" },
      busy: false,
      screenLocked: false,
    };
    expect(KeepAwake.releasesImmediately(manualOn, manualOff)).toBe(true);

    const autoBusy: KeepAwake.KeepAwakeSnapshot = {
      settings: { auto: true, hold: "off" },
      busy: true,
      screenLocked: false,
    };
    const autoIdle: KeepAwake.KeepAwakeSnapshot = {
      settings: { auto: true, hold: "off" },
      busy: false,
      screenLocked: false,
    };
    const autoDisabledWhileBusy: KeepAwake.KeepAwakeSnapshot = {
      settings: { auto: false, hold: "off" },
      busy: true,
      screenLocked: false,
    };
    const autoIdleLocked: KeepAwake.KeepAwakeSnapshot = {
      settings: { auto: true, hold: "off" },
      busy: false,
      screenLocked: true,
    };
    expect(KeepAwake.releasesImmediately(autoBusy, autoIdle)).toBe(false);
    expect(KeepAwake.releasesImmediately(autoBusy, autoDisabledWhileBusy)).toBe(true);
    expect(KeepAwake.releasesImmediately(autoIdle, manualOff)).toBe(true);
    expect(KeepAwake.releasesImmediately(autoIdle, autoIdleLocked)).toBe(true);
    // A run ending on an already-locked screen keeps the grace for the next queued run.
    expect(KeepAwake.releasesImmediately({ ...autoIdleLocked, busy: true }, autoIdleLocked)).toBe(
      false,
    );

    // Server self-clearing an `agents` hold after busy -> false preserves release grace,
    // whereas explicitly canceling `agents` while busy releases immediately.
    const agentsBusy: KeepAwake.KeepAwakeSnapshot = {
      settings: { auto: false, hold: "agents" },
      busy: true,
      screenLocked: false,
    };
    const agentsIdle: KeepAwake.KeepAwakeSnapshot = {
      settings: { auto: false, hold: "agents" },
      busy: false,
      screenLocked: false,
    };
    expect(KeepAwake.releasesImmediately(agentsBusy, agentsIdle)).toBe(false);
    expect(KeepAwake.releasesImmediately(agentsIdle, manualOff)).toBe(false);
    expect(KeepAwake.releasesImmediately(agentsBusy, autoDisabledWhileBusy)).toBe(true);
  });
});

describe("KeepAwake.inhibitorCommand", () => {
  it("uses native zero-polling display+system assertions for display mode and system-only for locked screens", () => {
    const macDisplay = KeepAwake.inhibitorCommand("darwin", 4242, false, {}, "display");
    expect(macDisplay).toEqual({
      command: "sh",
      args: ["-c", 'echo && exec caffeinate -di -w "$0"', "4242"],
      stdin: "ignore",
    });

    const macSystem = KeepAwake.inhibitorCommand("darwin", 4242, false, {}, "system");
    expect(macSystem).toEqual({
      command: "sh",
      args: ["-c", 'echo && exec caffeinate -i -w "$0"', "4242"],
      stdin: "ignore",
    });

    const linuxDisplay = KeepAwake.inhibitorCommand("linux", 4242, false, {}, "display");
    expect(linuxDisplay?.args[0]).toBe("--what=sleep:idle");

    const linuxSystem = KeepAwake.inhibitorCommand("linux", 4242, false, {}, "system");
    expect(linuxSystem?.args[0]).toBe("--what=sleep");

    const winDisplay = KeepAwake.inhibitorCommand("win32", 4242, false, {}, "display");
    expect(winDisplay?.args.join(" ")).toContain("2147483651");

    const winSystem = KeepAwake.inhibitorCommand("win32", 4242, false, {}, "system");
    expect(winSystem?.args.join(" ")).toContain("2147483649");

    const wslDisplay = KeepAwake.inhibitorCommand("linux", 4242, true, {}, "display");
    expect(wslDisplay?.command).toBe("powershell.exe");
    expect(wslDisplay?.args.join(" ")).toContain("2147483651");
  });
});

describe("KeepAwake.holdWhileMode", () => {
  it.effect(
    "switches display <-> system on lock/unlock and releases immediately on manual opt-out",
    () =>
      Effect.gen(function* () {
        const targets = yield* Queue.unbounded<KeepAwake.KeepAwakeTarget>();
        const transitions = yield* Queue.unbounded<string>();
        const hold = (mode: KeepAwake.ActiveKeepAwakeHoldMode) =>
          Effect.acquireRelease(Queue.offer(transitions, `held:${mode}`), () =>
            Queue.offer(transitions, `released:${mode}`),
          ).pipe(Effect.andThen(Effect.never), Effect.scoped);
        yield* KeepAwake.holdWhileMode(Stream.fromQueue(targets), hold, "60 seconds").pipe(
          Effect.forkScoped,
        );

        yield* Queue.offer(targets, { mode: "display", immediateRelease: false });
        expect(yield* Queue.take(transitions)).toBe("held:display");

        // Screen locked while holding -> steps down to system-only immediately.
        yield* Queue.offer(targets, { mode: "system", immediateRelease: false });
        expect(yield* Queue.take(transitions)).toBe("released:display");
        expect(yield* Queue.take(transitions)).toBe("held:system");

        // Screen unlocked -> restores display+system hold immediately.
        yield* Queue.offer(targets, { mode: "display", immediateRelease: false });
        expect(yield* Queue.take(transitions)).toBe("released:system");
        expect(yield* Queue.take(transitions)).toBe("held:display");

        // Explicit opt-out releases immediately without waiting the 60s grace.
        yield* Queue.offer(targets, { mode: "none", immediateRelease: true });
        expect(yield* Queue.take(transitions)).toBe("released:display");
        expect(yield* Queue.size(transitions)).toBe(0);

        // Re-acquire, then enter grace release, then cancel grace via immediate opt-out.
        yield* Queue.offer(targets, { mode: "display", immediateRelease: false });
        expect(yield* Queue.take(transitions)).toBe("held:display");
        yield* Queue.offer(targets, { mode: "none", immediateRelease: false });
        yield* TestClock.adjust("10 seconds");
        expect(yield* Queue.size(transitions)).toBe(0);
        yield* Queue.offer(targets, { mode: "none", immediateRelease: true });
        expect(yield* Queue.take(transitions)).toBe("released:display");
      }),
  );
});

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

describe("holdWindowsSleepInhibitorNative", () => {
  const binding = (calls: Array<number>, result: (flags: number) => number) =>
    ({
      DataType: FfiRs.DataType,
      load: ({ paramsValue }: { readonly paramsValue: ReadonlyArray<number> }) => {
        calls.push(paramsValue[0]!);
        return result(paramsValue[0]!);
      },
    }) as unknown as typeof FfiRs;

  it.effect(
    "holds until interrupted, then clears it; a rejected hold falls back without clearing",
    () =>
      Effect.gen(function* () {
        const calls: Array<number> = [];
        const acquired = yield* Deferred.make<void>();
        const fiber = yield* holdWindowsSleepInhibitorNative().pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(
            NativeBinding,
            binding(calls, () => {
              Deferred.doneUnsafe(acquired, Effect.void);
              return ES_CONTINUOUS;
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(acquired);
        yield* Fiber.interrupt(fiber);
        expect(calls).toEqual([ES_CONTINUOUS_SYSTEM_REQUIRED, ES_CONTINUOUS]);

        const rejected: Array<number> = [];
        const held = yield* holdWindowsSleepInhibitorNative().pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(
            NativeBinding,
            binding(rejected, () => 0),
          ),
        );
        expect(held).toBe(false);
        expect(rejected).toEqual([ES_CONTINUOUS_SYSTEM_REQUIRED]);
      }),
  );
});

it.effect(
  "pull request watches keep the machine awake only while checks run on a live thread",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-09-01T00:00:00.000Z";
      const insertThread = (
        id: string,
        watch: object | undefined,
        options: { source?: string; archived?: boolean; deleted?: boolean } = {},
      ) =>
        sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, archived_at, deleted_at, payload_json
          ) VALUES (
            ${id}, 'project-1', ${id}, 'codex', 'full-access', 'default', ${at}, ${at},
            ${options.archived ? at : null}, ${options.deleted ? at : null},
            ${JSON.stringify({
              pullRequests: [
                {
                  host: "github.com",
                  repository: "acme/web",
                  number: 7,
                  source: options.source ?? "manual",
                  ...(watch === undefined ? {} : { watch }),
                },
              ],
            })}
          )
        `;

      yield* insertThread("unwatched", undefined);
      yield* insertThread("waiting-on-review", { checksPending: false });
      yield* insertThread("archived", { checksPending: true }, { archived: true });
      yield* insertThread("deleted", { checksPending: true }, { deleted: true });
      yield* insertThread("dismissed", { checksPending: true }, { source: "stack-dismissed" });
      yield* sql`INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES ('not-json', 'project-1', 'not-json', 'codex', 'full-access', 'default',
        ${at}, ${at}, 'not json')`;
      expect(yield* KeepAwake.hasActiveWork).toBe(false);

      yield* insertThread("checks-unread", {});
      expect(yield* KeepAwake.hasActiveWork).toBe(true);
      yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'checks-unread'`;

      yield* insertThread("checks-running", { checksPending: true });
      const { queries, trace } = traceSqlRouting();
      expect(yield* trace(KeepAwake.hasActiveWork)).toBe(true);
      // Idle checks visit only watch candidates, not every linked thread's payload.
      const [check] = queries;
      expect(check).toBeDefined();
      const plan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${check!.query}`,
      );
      expect(plan.map((row) => row.detail).join("\n")).toContain(
        "orchestration_v2_projection_threads_pull_request_watch_idx",
      );
      // A watched pull request runs no provider CLI, so it does not hold back provider updates.
      expect(yield* KeepAwake.hasProviderWork).toBe(false);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a provider thread with background tasks still running keeps the machine awake", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-09-01T00:00:00.000Z";
    const insertProviderThread = (id: string, pendingBackgroundTasks: ReadonlyArray<object>) =>
      sql`
        INSERT INTO orchestration_v2_projection_provider_threads (
          provider_thread_id, thread_id, provider, status, updated_at, payload_json
        ) VALUES (
          ${id}, ${`thread-${id}`}, 'claudeAgent', 'idle', ${at},
          ${JSON.stringify({ status: "idle", pendingBackgroundTasks })}
        )
      `;

    yield* insertProviderThread("finished", []);
    // A background command the agent does not wait on is usually a dev server.
    yield* insertProviderThread("dev-server", [
      { kind: "command", taskId: "task-0", command: "vp run dev" },
    ]);
    expect(yield* KeepAwake.hasActiveWork).toBe(false);

    yield* insertProviderThread("awaited-command", [
      { kind: "command", taskId: "task-2", command: "sleep 240", awaited: true },
    ]);
    expect(yield* KeepAwake.hasActiveWork).toBe(true);
    yield* sql`DELETE FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = 'awaited-command'`;
    expect(yield* KeepAwake.hasActiveWork).toBe(false);

    // A deleted thread's tasks are never cleared, since restart recovery skips deleted threads.
    yield* sql`INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, deleted_at, payload_json
    ) VALUES ('thread-deleted-owner', 'project-1', 'deleted', 'claudeAgent', 'full-access',
      'default', ${at}, ${at}, ${at}, '{}')`;
    yield* insertProviderThread("deleted-owner", [
      { kind: "subagent", taskId: "task-3", itemId: "item-3", runId: "run-3" },
    ]);
    expect(yield* KeepAwake.hasActiveWork).toBe(false);

    // Claude publishes a running Agent as a native subagent, with an empty task roster.
    yield* insertProviderThread("native", []);
    yield* sql`INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, payload_json
    ) VALUES ('thread-native', 'project-1', 'native', 'claudeAgent', 'full-access',
      'default', ${at}, ${at}, '{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_subagents (
      subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json
    ) VALUES ('agent', 'thread-native', 'parent', 'claudeAgent', 'provider_native', 'running', ${at}, '{}')`;
    expect(yield* KeepAwake.hasActiveWork).toBe(true);
    expect(yield* KeepAwake.hasProviderWork).toBe(true);
    yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'completed' WHERE subagent_id = 'agent'`;
    expect(yield* KeepAwake.hasActiveWork).toBe(false);

    yield* insertProviderThread("background-agent", [
      {
        kind: "subagent",
        taskId: "task-1",
        itemId: "item-1",
        runId: "run-1",
        description: "Background agent",
      },
    ]);
    expect(yield* KeepAwake.hasActiveWork).toBe(true);
    expect(yield* KeepAwake.hasProviderWork).toBe(true);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("only preparing, starting, and running runs keep the machine awake", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-09-01T00:00:00.000Z";
    const insertRun = (id: string, ordinal: number, status: string, payload = "{}") =>
      sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES (
          ${id}, 'thread-1', ${ordinal}, 'codex', ${status}, ${at}, ${payload}
        )
      `;

    yield* insertRun("run-completed", 1, "completed");
    yield* insertRun("run-queued", 2, "queued", '{"queueHeld":true}');
    // A held message can sit for days, so it must not hold back provider updates.
    expect(yield* KeepAwake.hasProviderWork).toBe(false);
    yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{"queueHeld":false}'
      WHERE run_id = 'run-queued'`;
    expect(yield* KeepAwake.hasProviderWork).toBe(true);

    yield* insertRun("run-waiting", 3, "waiting");
    expect(yield* KeepAwake.hasActiveWork).toBe(false);

    for (const [index, status] of (["preparing", "starting", "running"] as const).entries()) {
      const id = `run-${status}`;
      yield* insertRun(id, 4 + index, status);
      expect(yield* KeepAwake.hasActiveWork).toBe(true);
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${id}`;
      expect(yield* KeepAwake.hasActiveWork).toBe(false);
    }
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "the work stream survives a large unrelated event and follows a background agent to its end",
  () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore.OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const at = DateTime.formatIso(now);
      const threadId = ThreadId.make("thread-1");
      const streamFailed = yield* Deferred.make<void>();
      const signals = yield* Queue.unbounded<boolean>();
      yield* (yield* KeepAwake.activeWork(KeepAwake.hasActiveWork)).pipe(
        Stream.runForEach((busy) => Queue.offer(signals, busy)),
        Effect.provide(
          Logger.layer(
            [
              Logger.make(
                ({ logLevel }) =>
                  logLevel === "Warn" && Deferred.doneUnsafe(streamFailed, Effect.void),
              ),
            ],
            { mergeWithExisting: false },
          ),
        ),
        Effect.forkScoped,
      );
      expect(yield* Queue.take(signals)).toBe(false);

      // Over the live buffer's byte budget on its own.
      const [streaming] = yield* store.appendAgentEvents({
        events: [
          {
            id: EventId.make("event:large-tool-output"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("tool:large"),
              type: "command_execution",
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "running",
              title: "Large command",
              input: "x".repeat(9 * 1024 * 1024),
              startedAt: now,
              completedAt: null,
              updatedAt: now,
            },
          },
        ],
      });
      const runId = RunId.make("run-1");
      const [runCreated] = yield* store.appendAgentEvents({
        events: [
          {
            id: EventId.make("event:run-created"),
            type: "run.created",
            threadId,
            occurredAt: now,
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId: ProviderInstanceId.make("codex"),
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
              providerThreadId: null,
              userMessageId: MessageId.make("message-1"),
              rootNodeId: NodeId.make("node-1"),
              activeAttemptId: RunAttemptId.make("attempt-1"),
              status: "running",
              requestedAt: now,
              startedAt: now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });
      yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, payload_json
      ) VALUES (${runId}, ${threadId}, 1, 'codex', 'running', ${at}, '{}')
    `;
      yield* store.publishCommitted([streaming!, runCreated!]);

      const next = yield* Effect.raceFirst(
        Queue.take(signals),
        Deferred.await(streamFailed).pipe(Effect.as("stream failed" as const)),
      );
      expect(next).toBe(true);

      // The run ends with an agent still going: progress is not read again, its end is.
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${runId}`;
      const agentId = NodeId.make("agent-1");
      const publishAgent = (id: string, status: "running" | "completed") =>
        store
          .appendAgentEvents({
            events: [
              {
                id: EventId.make(`event:${id}`),
                type: "subagent.updated",
                threadId,
                occurredAt: now,
                payload: {
                  id: agentId,
                  threadId,
                  runId,
                  parentNodeId: NodeId.make("node-1"),
                  origin: "provider_native",
                  createdBy: "agent",
                  driver: ProviderDriverKind.make("claudeAgent"),
                  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                  providerThreadId: null,
                  childThreadId: null,
                  nativeTaskRef: null,
                  prompt: "",
                  title: null,
                  model: null,
                  status,
                  result: null,
                  startedAt: now,
                  completedAt: null,
                  updatedAt: now,
                },
              },
            ],
          })
          .pipe(Effect.flatMap(store.publishCommitted));
      yield* sql`INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, payload_json
    ) VALUES (${threadId}, 'project-1', 'agent', 'claudeAgent', 'full-access', 'default',
      ${at}, ${at}, '{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents (
      subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json
    ) VALUES (${agentId}, ${threadId}, 'node-1', 'claudeAgent', 'provider_native', 'running', ${at}, '{}')`;
      yield* publishAgent("agent-started", "running");
      expect(yield* Queue.take(signals)).toBe(true);
      yield* publishAgent("agent-progress", "running");
      yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'completed'
      WHERE subagent_id = ${agentId}`;
      yield* publishAgent("agent-ended", "completed");
      expect(yield* Queue.take(signals)).toBe(false);
      // A read for the progress note would have queued a second false before this.
      yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'running'
      WHERE subagent_id = ${agentId}`;
      yield* publishAgent("agent-resumed", "running");
      expect(yield* Queue.take(signals)).toBe(true);
    }).pipe(
      Effect.provide(
        OrchestrationEventStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
      ),
    ),
);
