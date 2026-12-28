import type { ThreadFindStart } from "./threadFind";
import { collectThreadFindRanges, findMatchRect } from "./threadFindHighlights";

export function readThreadFindPosition(
  container: HTMLElement,
  query: string,
  resolveEntry: (rowId: string) => string | undefined,
  contentInsetEndAdjustment: number,
): ThreadFindStart | undefined {
  const viewport = container.getBoundingClientRect();
  // The composer covers the timeline's end, which the inverted list draws at the top.
  const inverted = container.querySelector("[data-timeline-inverted]") !== null;
  const visibleTop = viewport.top + (inverted ? contentInsetEndAdjustment : 0);
  const visibleBottom = viewport.bottom - (inverted ? 0 : contentInsetEndAdjustment);
  for (const row of container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= visibleTop || rect.top >= visibleBottom) continue;
    const rowId = row.dataset.timelineRowId;
    const entryId = rowId ? resolveEntry(rowId) : undefined;
    if (!entryId) continue;
    if (entryId !== rowId) return { entryId, occurrence: 0 };
    const matches = collectThreadFindRanges(row, query);
    const next = matches.find((match) => findMatchRect(match.range, row).bottom > viewport.top);
    return { entryId, occurrence: next?.occurrence ?? matches.length };
  }
  return undefined;
}
