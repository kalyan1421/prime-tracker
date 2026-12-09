import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { FiChevronLeft, FiChevronRight } from 'react-icons/fi';

/**
 * A horizontal tab row that says when it has more to show.
 *
 * The project page has 14 tabs; on a laptop the last ones (Activity Log) sat past the
 * right edge with no hint they existed (UI audit, 8 Dec 2026). The only cue was a fade on
 * phones. This adds an arrow at whichever end has hidden tabs, and scrolls the active tab
 * into view when it changes — so a deep link to /activity doesn't open on an invisible tab.
 */
export function ScrollableTabStrip({ children, activeKey, className = '' }: {
  children: ReactNode;
  /** Changes when the active tab changes; the strip scrolls it into view. */
  activeKey: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setEdges({
      left: el.scrollLeft > 2,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2,
    });
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  useEffect(() => {
    const el = ref.current;
    const active = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el && active) {
      // Leave room for the arrow and its fade at each end. scrollIntoView('nearest') put
      // the tab flush with the edge, under the arrow, so a phone read "Budge" and
      // "Revenu" (audit, 9 Dec 2026). Setting scrollLeft also keeps the page itself
      // from scrolling, which scrollIntoView can do.
      const pad = 44;
      const box = el.getBoundingClientRect();
      const tab = active.getBoundingClientRect();
      if (tab.left < box.left + pad) el.scrollLeft += tab.left - box.left - pad;
      else if (tab.right > box.right - pad) el.scrollLeft += tab.right - box.right + pad;
    }
    measure();
  }, [activeKey, measure]);

  const nudge = (dir: -1 | 1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * Math.max(160, el.clientWidth * 0.6), behavior: 'smooth' });
  };

  const arrow = 'absolute top-0 bottom-0 z-10 flex items-center px-1 text-gray-500 hover:text-gray-800';
  return (
    <div className={`relative min-w-0 ${className}`}>
      {edges.left && (
        <button type="button" aria-label="Show earlier tabs" onClick={() => nudge(-1)}
          className={`${arrow} left-0 bg-gradient-to-r from-gray-50 via-gray-50 to-transparent pr-4`}>
          <FiChevronLeft aria-hidden />
        </button>
      )}
      <div ref={ref} onScroll={measure} role="tablist" className="flex overflow-x-auto scrollbar-none">
        {children}
      </div>
      {edges.right && (
        <button type="button" aria-label="Show more tabs" onClick={() => nudge(1)}
          className={`${arrow} right-0 bg-gradient-to-l from-gray-50 via-gray-50 to-transparent pl-4`}>
          <FiChevronRight aria-hidden />
        </button>
      )}
    </div>
  );
}
