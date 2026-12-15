import { isTimelineScrollTarget } from "./timelineScrollTarget";

/**
 * The inverted timeline renders its scroller with `scale: 1 -1`, so a visual direction is the
 * opposite of the scrollTop direction. Input code multiplies by this to convert between them.
 */
export function timelineScrollSign(scroller: HTMLElement | null | undefined): -1 | 1 {
  return scroller?.dataset?.timelineInverted === "true" ? -1 : 1;
}

/** Converts a screen-space distance on the timeline into a scrollTop distance. */
export function toScrollDelta(
  scroller: HTMLElement | null | undefined,
  visualDelta: number,
): number {
  return visualDelta * timelineScrollSign(scroller);
}

/**
 * How far the scroller's leading (scrollTop) edge sits past a row's leading edge, in scrollTop
 * pixels. Inverted, both leading edges are the visual bottoms.
 */
export function leadingEdgeOffsetWithinRow(scroller: HTMLElement, row: Element): number {
  const viewport = scroller.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  return timelineScrollSign(scroller) === 1
    ? viewport.top - rect.top
    : rect.bottom - viewport.bottom;
}

/**
 * Reverses wheel input on the flipped scroller. Nested scrollers render upright, so input
 * they consume keeps its native direction. Non-passive, so it is attached only while inverted.
 */
export function attachInvertedWheel(scroller: HTMLElement): () => void {
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || !isTimelineScrollTarget(event.target, scroller, event.deltaY, event)) {
      return;
    }
    const unit =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? 40
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? scroller.clientHeight
          : 1;
    event.preventDefault();
    scroller.scrollTop -= event.deltaY * unit;
  };
  scroller.addEventListener("wheel", onWheel, { passive: false });
  return () => scroller.removeEventListener("wheel", onWheel);
}

const KEY_SCROLL_PX = 40;

/** Scrolls the flipped scroller for a key the timeline owns; returns false for other keys. */
export function scrollInvertedForKey(scroller: HTMLElement, event: KeyboardEvent): boolean {
  const page = scroller.clientHeight * 0.9;
  const visualDelta: Record<string, number> = {
    ArrowDown: KEY_SCROLL_PX,
    ArrowUp: -KEY_SCROLL_PX,
    PageDown: page,
    PageUp: -page,
    " ": event.shiftKey ? -page : page,
    Home: -scroller.scrollHeight,
    End: scroller.scrollHeight,
  };
  const delta = visualDelta[event.key];
  if (delta === undefined) return false;
  event.preventDefault();
  scroller.scrollTop -= delta;
  return true;
}
