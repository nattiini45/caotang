import { useEffect, type RefObject } from 'react';

/**
 * Puts a scroll box back where it was each time it is drawn again after being hidden. A hidden element has no scroll box, so
 * Firefox starts it at the top and no browser applies a scroll set while it was hidden.
 */
export function useRestoredScroll(
  box: RefObject<HTMLElement | null> | null,
  stuckToEnd: RefObject<boolean>,
  top: RefObject<number>,
  key: string,
): void {
  useEffect(() => {
    const element = box?.current;
    if (element === null || element === undefined || typeof ResizeObserver === 'undefined') return;
    let drawn = element.clientHeight > 0;
    let hidden = false;
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === 0) {
        hidden = drawn;
        return;
      }
      drawn = true;
      if (!hidden) return;
      hidden = false;
      element.scrollTop = stuckToEnd.current ? element.scrollHeight : top.current;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [box, stuckToEnd, top, key]);
}
