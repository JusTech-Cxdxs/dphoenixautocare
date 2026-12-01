'use client';

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';

/**
 * The one wrapper every staff-portal table sits in, so nothing collides on a
 * phone (styles in app/globals.css).
 *
 *  layout "stack"  — everyday lists. Where the box is narrow (phones, and
 *                    side columns on laptops) each row becomes a small card;
 *                    give every <td> a data-label with its column name. A
 *                    <td> without data-label spans the card (the main line,
 *                    an empty-state row), data-actions lays out its buttons as
 *                    touch targets, data-hide-stacked hides a cell on a card.
 *                    Wider boxes show the table; a table that still does not
 *                    fit its box (it measures itself) becomes cards too, so
 *                    a list never scrolls sideways.
 *  layout "scroll" — wide admin and analytics tables: always a table, which
 *                    scrolls sideways inside the box with a soft edge shadow.
 *
 * flush: the table already sits inside a padded card, so stacked rows add
 * no side padding of their own.
 * minWidth is the narrowest the table may get before it scrolls (default 40rem).
 * fadeBg is the colour behind the table, so the edge shadow blends in
 * (default the card surface).
 */
export function ResponsiveTable({
  layout = 'stack',
  minWidth,
  fadeBg,
  label,
  flush = false,
  className = '',
  children,
}: {
  layout?: 'stack' | 'scroll';
  minWidth?: string;
  fadeBg?: string;
  /** Names the box for keyboard and screen-reader users (default "Table"). */
  label?: string;
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const style = {
    ...(minWidth ? { '--ejo-table-min': minWidth } : {}),
    ...(fadeBg ? { '--ejo-fade-bg': fadeBg } : {}),
  } as CSSProperties;
  const scrollOnly = layout === 'scroll';
  const box = useRef<HTMLDivElement>(null);
  // Cards whenever the table is wider than its box; back to a table once the
  // box is as wide as the table needs (its width measured before it stacked).
  useEffect(() => {
    const el = box.current;
    if (scrollOnly || !el || typeof ResizeObserver === 'undefined') return;
    let needs = 0;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const table = el.querySelector(':scope > table');
        if (!table) return;
        if (el.hasAttribute('data-stacked')) {
          if (needs && el.clientWidth >= needs) { el.removeAttribute('data-stacked'); check(); }
          return;
        }
        needs = table.scrollWidth;
        if (needs > el.clientWidth + 1) el.setAttribute('data-stacked', '');
      });
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    // New rows (filters, live updates) can make the table wider: measure again from a table.
    const mo = new MutationObserver(() => { if (el.hasAttribute('data-stacked')) { el.removeAttribute('data-stacked'); } check(); });
    mo.observe(el, { childList: true, subtree: true });
    return () => { cancelAnimationFrame(frame); ro.disconnect(); mo.disconnect(); };
  }, [scrollOnly]);
  return (
    <div
      ref={box}
      className={`${scrollOnly ? '' : 'ejo-stack '}${flush ? 'ejo-stack-flush ' : ''}ejo-scroll-x ${className}`}
      style={style}
      // Any box can end up scrolling sideways (a narrow column, zoomed text),
      // so keyboard users can always focus it and scroll with the arrow keys.
      tabIndex={0}
      role="region"
      aria-label={label ?? 'Table'}
    >
      {children}
    </div>
  );
}
