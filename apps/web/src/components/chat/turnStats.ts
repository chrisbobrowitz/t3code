import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { formatModelSlugName } from "@t3tools/shared/model";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

type StatsRun = Pick<
  OrchestrationV2Run,
  "id" | "activeAttemptId" | "modelSelection" | "startedAt" | "completedAt"
>;
type StatsTurn = Pick<
  OrchestrationV2ProviderTurn,
  "runAttemptId" | "ordinal" | "model" | "turnTokenUsage" | "startedAt" | "completedAt"
>;

const spanMs = (start: DateTime.Utc | null, end: DateTime.Utc | null): number | null =>
  start === null || end === null
    ? null
    : Math.max(0, DateTime.toEpochMillis(end) - DateTime.toEpochMillis(start));

/**
 * One line per finished run, such as "Opus 5.5 · 42s · 87 tok/s". Tokens per second need every
 * provider turn of the run to report complete usage; otherwise the line stops at the duration.
 * shortcut: the rate divides by each provider turn's wall time, tool waits included; switch to
 * per-request timing if providers start reporting it.
 */
export function turnStatsByRun(
  runs: ReadonlyArray<StatsRun>,
  providerTurns: ReadonlyArray<StatsTurn>,
  resolve: MessageResolver,
): ReadonlyMap<RunId, string> {
  const turnsByAttempt = new Map<string, StatsTurn[]>();
  for (const turn of providerTurns) {
    if (turn.runAttemptId === null) continue;
    const list = turnsByAttempt.get(turn.runAttemptId) ?? [];
    list.push(turn);
    turnsByAttempt.set(turn.runAttemptId, list);
  }
  const stats = new Map<RunId, string>();
  for (const run of runs) {
    const durationMs = spanMs(run.startedAt, run.completedAt);
    if (durationMs === null) continue;
    const turns =
      run.activeAttemptId === null ? [] : (turnsByAttempt.get(run.activeAttemptId) ?? []);
    const latest = turns.reduce<StatsTurn | undefined>(
      (best, turn) => (best === undefined || turn.ordinal > best.ordinal ? turn : best),
      undefined,
    );
    const parts = [
      formatModelSlugName(latest?.model ?? run.modelSelection.model),
      formatDuration(durationMs, resolve),
    ];
    let outputTokens = 0;
    let generationMs = 0;
    const measurable =
      turns.length > 0 &&
      turns.every((turn) => {
        const usage = turn.turnTokenUsage;
        const turnMs = spanMs(turn.startedAt, turn.completedAt);
        if (usage?.usageStatus !== "complete" || usage.localCommand === true || turnMs === null) {
          return false;
        }
        outputTokens += usage.outputTokens;
        generationMs += turnMs;
        return true;
      });
    const rate =
      measurable && generationMs >= 1_000 ? Math.round(outputTokens / (generationMs / 1_000)) : 0;
    if (rate > 0) parts.push(resolve(msg`${{ rate }} tok/s`));
    stats.set(run.id, parts.join(" · "));
  }
  return stats;
}

/** Returns the previous map while every line is unchanged, so provider updates don't re-render rows. */
export function createTurnStatsProjector() {
  let previous: ReadonlyMap<RunId, string> = new Map();
  let inputs: readonly [unknown, unknown, unknown] | null = null;
  return (
    runs: ReadonlyArray<StatsRun>,
    providerTurns: ReadonlyArray<StatsTurn>,
    resolve: MessageResolver,
  ): ReadonlyMap<RunId, string> => {
    if (inputs?.[0] === runs && inputs[1] === providerTurns && inputs[2] === resolve) {
      return previous;
    }
    inputs = [runs, providerTurns, resolve];
    const next = turnStatsByRun(runs, providerTurns, resolve);
    const unchanged =
      next.size === previous.size && [...next].every(([id, line]) => previous.get(id) === line);
    if (!unchanged) previous = next;
    return previous;
  };
}
