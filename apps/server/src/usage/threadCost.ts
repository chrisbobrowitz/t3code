import {
  OrchestrationV2GetThreadCostError,
  type OrchestrationV2GetThreadCostResult,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import type { UsageTokenTotals } from "@t3tools/contracts/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as UsageService from "./UsageService.ts";

const decodeTurnCostFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      model: Schema.optional(Schema.String),
      turnTokenUsage: Schema.optional(TurnTokenUsage),
      promptDropped: Schema.optional(Schema.Boolean),
    }),
  ),
);

/** Main-agent tokens: input counts cache reads and writes, which the rate table prices apart. */
function mainAgentTotals(usage: TurnTokenUsage): UsageTokenTotals {
  const cached = usage.cachedInputTokens ?? 0;
  const created = usage.cacheCreationTokens ?? 0;
  return {
    uncachedInputTokens: Math.max(0, (usage.inputTokens ?? 0) - cached - created),
    cachedInputTokens: cached,
    cacheCreationTokens: created,
    outputTokens: usage.outputTokens ?? 0,
    reasoningTokens: usage.reasoningTokens ?? 0,
  };
}

/**
 * The list-price cost of a thread and every thread under it: subagents, delegated tasks and side
 * chats, followed through `lineage.parentThreadId`. Forks are their own conversations and stay out.
 * Provider-native subagents have no provider turns of their own; their tokens arrive as the parent
 * turn's `otherUsage`, priced at the parent turn's model.
 */
export const readThreadCost = Effect.fn("threadCost.read")(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const usage = yield* UsageService.UsageService;
  const fail = (cause: unknown) => new OrchestrationV2GetThreadCostError({ threadId, cause });

  // Seeded from an existing row, so an unknown id reads as no threads. Children share their
  // parent's root, so the walk reads only that root's rows through its index.
  const familyCte = sql`
    WITH RECURSIVE
    seed AS (
      SELECT thread_id,
             CASE WHEN json_valid(payload_json)
                  THEN json_extract(payload_json, '$.lineage.rootThreadId') END AS root
        FROM orchestration_v2_projection_threads
       WHERE thread_id = ${threadId}
    ),
    candidates AS (
      SELECT thread.thread_id,
             json_extract(thread.payload_json, '$.lineage.parentThreadId') AS parent,
             json_extract(thread.payload_json, '$.lineage.relationshipToParent') AS relationship,
             json_extract(thread.payload_json, '$.lineage.sideChat') AS side_chat
        FROM orchestration_v2_projection_threads AS thread, seed
       WHERE CASE WHEN json_valid(thread.payload_json)
                  THEN json_extract(thread.payload_json, '$.lineage.rootThreadId') END = seed.root
    ),
    family(thread_id) AS (
      SELECT thread_id FROM seed
      UNION
      SELECT candidates.thread_id
        FROM candidates
        JOIN family ON candidates.parent = family.thread_id
       -- Side chats are stored as forks; a fork proper is its own conversation.
       WHERE coalesce(candidates.relationship, '') <> 'fork' OR candidates.side_chat = 1
    )
  `;
  const family = yield* sql<{
    readonly threadId: string;
    readonly payload: string | null;
    readonly runModel: string | null;
    readonly driver: string | null;
  }>`
    ${familyCte}
    SELECT family.thread_id AS "threadId",
           turn.payload_json AS "payload",
           CASE WHEN json_valid(run.payload_json)
                THEN json_extract(run.payload_json, '$.modelSelection.model') END AS "runModel",
           provider_thread.driver AS "driver"
      FROM family
      LEFT JOIN orchestration_v2_projection_provider_turns AS turn
        ON turn.thread_id = family.thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts AS attempt
        ON attempt.attempt_id = turn.run_attempt_id
      LEFT JOIN orchestration_v2_projection_runs AS run
        ON run.run_id = attempt.run_id
      LEFT JOIN orchestration_v2_projection_provider_threads AS provider_thread
        ON provider_thread.provider_thread_id = turn.provider_thread_id
  `.pipe(NodeSqliteClient.readOnly, Effect.mapError(fail));
  const remote = yield* sql<{ readonly count: number }>`
    ${familyCte}
    SELECT count(*) AS "count"
      FROM orchestration_v2_projection_subagents AS subagent
      JOIN family ON subagent.thread_id = family.thread_id
     WHERE json_valid(subagent.payload_json)
       AND json_extract(subagent.payload_json, '$.remoteChild') IS NOT NULL
  `.pipe(NodeSqliteClient.readOnly, Effect.mapError(fail));
  const remoteTaskCount = remote[0]?.count ?? 0;

  const threads = new Set<string>();
  const priced: Array<UsageService.TurnPriceInput> = [];
  let partial = false;
  let approximate = false;
  for (const row of family) {
    threads.add(row.threadId);
    if (row.payload === null) continue;
    const turn = Option.getOrNull(decodeTurnCostFields(row.payload));
    // A dropped prompt never reached the provider, so it cost nothing.
    if (turn?.promptDropped === true) continue;
    const tokens = turn?.turnTokenUsage;
    if (tokens === undefined) {
      partial = true;
      continue;
    }
    if (tokens.localCommand === true) continue;
    if (tokens.usageStatus !== "complete") partial = true;
    if ((tokens.models?.length ?? 0) > 1) approximate = true;
    const model = turn?.model ?? tokens.models?.[0] ?? row.runModel ?? undefined;
    if (model === undefined) {
      partial = true;
      continue;
    }
    const provider = row.driver ?? undefined;
    priced.push({ model, provider, totals: mainAgentTotals(tokens) });
    const other = tokens.otherUsage;
    if (other !== undefined && other.inputTokens + other.outputTokens > 0) {
      approximate = true;
      priced.push({
        model,
        provider,
        totals: {
          uncachedInputTokens: other.inputTokens,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: other.outputTokens,
          reasoningTokens: 0,
        },
      });
    } else if (other === undefined && tokens.hasSubagents) {
      partial = true;
    }
  }

  const { costUsd, unpriced } = yield* usage.priceTurns(priced).pipe(Effect.mapError(fail));
  return {
    costUsd,
    threadCount: threads.size,
    partial: partial || unpriced > 0,
    approximate,
    remoteTaskCount,
  } satisfies OrchestrationV2GetThreadCostResult;
});
