// Failure modes covered: an unfinished run shows a line; a rate is made up from partial or
// local-command usage; turns from a superseded attempt count toward the rate or the model.
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { turnStatsByRun } from "./turnStats";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const usage = (outputTokens: number, extra: Partial<TurnTokenUsage> = {}): TurnTokenUsage =>
  ({
    usageScope: "main_agent",
    hasSubagents: false,
    usageStatus: "complete",
    inputTokens: 10,
    outputTokens,
    ...extra,
  }) as TurnTokenUsage;
const run = (id: string, attempt: string, completedAt: string | null) => ({
  id: RunId.make(id),
  activeAttemptId: RunAttemptId.make(attempt),
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "requested-model" },
  startedAt: at("2026-12-15T10:00:00Z"),
  completedAt: completedAt === null ? null : at(completedAt),
});
const turn = (attempt: string, ordinal: number, outputTokens: number, model?: string) => ({
  runAttemptId: RunAttemptId.make(attempt),
  ordinal,
  ...(model === undefined ? {} : { model }),
  turnTokenUsage: usage(outputTokens),
  startedAt: at("2026-12-15T10:00:00Z"),
  completedAt: at("2026-12-15T10:00:10Z"),
});

describe("turnStatsByRun", () => {
  it("skips a run that has not finished", () => {
    const stats = turnStatsByRun([run("r1", "a1", null)], [turn("a1", 1, 500)], mSource);
    expect(stats.has(RunId.make("r1"))).toBe(false);
  });

  it("counts only the active attempt and names the model it reported", () => {
    const stats = turnStatsByRun(
      [run("r1", "a2", "2026-12-15T10:00:42Z")],
      [turn("a1", 1, 9_000, "stale-model"), turn("a2", 1, 870, "claude-opus-5-5")],
      mSource,
    );
    const line = stats.get(RunId.make("r1")) ?? "";
    expect(line).toContain("87 tok/s");
    expect(line).toContain("42s");
    expect(line).not.toMatch(/stale/i);
  });

  it("drops the rate when any turn's usage is partial or a local command", () => {
    const partial = {
      ...turn("a1", 1, 500),
      turnTokenUsage: usage(500, { usageStatus: "partial" }),
    };
    const local = { ...turn("a2", 1, 500), turnTokenUsage: usage(500, { localCommand: true }) };
    const stats = turnStatsByRun(
      [run("r1", "a1", "2026-12-15T10:00:20Z"), run("r2", "a2", "2026-12-15T10:00:20Z")],
      [partial, local],
      mSource,
    );
    expect(stats.get(RunId.make("r1"))).not.toContain("tok/s");
    expect(stats.get(RunId.make("r2"))).not.toContain("tok/s");
  });
});
