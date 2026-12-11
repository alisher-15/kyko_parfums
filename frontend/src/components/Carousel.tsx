"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons";

const ARROW =
  "absolute top-1/2 z-10 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-line bg-white shadow-md hover:border-ink md:flex";

/** A row of cards that scrolls sideways: swipe on phones, arrows on computers. */
export function Rail({ label, children }: { label: string; children: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);

  const measure = () => {
    const el = track.current;
    if (!el) return;
    setAtStart(el.scrollLeft <= 4);
    setAtEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 4);
  };

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const page = (direction: number) => {
    const el = track.current;
    if (el) el.scrollBy({ left: direction * el.clientWidth * 0.9, behavior: "smooth" });
  };

  return (
    <div className="relative">
      <div
        ref={track}
        onScroll={measure}
        role="region"
        aria-label={label}
        className="rail -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:scroll-px-6 sm:px-6"
      >
        {children}
      </div>
      {!atStart && (
        <button type="button" className={`${ARROW} -left-3`} onClick={() => page(-1)} aria-label="Назад">
          <ChevronLeftIcon />
        </button>
      )}
      {!atEnd && (
        <button type="button" className={`${ARROW} -right-3`} onClick={() => page(1)} aria-label="Дальше">
          <ChevronRightIcon />
        </button>
      )}
    </div>
  );
}

/** Width of one card in a Rail: 2 and a bit on phones, 3 on tablets, 4 on computers. */
export const RAIL_ITEM = "w-[44%] shrink-0 snap-start sm:w-[31%] md:w-[calc((100%-3rem)/4)]";

/** A product card in a Rail, a third smaller: 3 on phones, 4 and a bit on tablets, 6 on computers.
 *  A card's wrapper (PRODUCT_RAIL_CELL) is `grid grid-cols-1` (one minmax(0, 1fr) column), never a bare `grid`: a bare
 *  grid's column grows to the card's longest unbroken line (a brand like MARC-ANTOINE BARROIS), so
 *  that card came out wider than the others, its photo taller, and it ran into the next card. */
export const PRODUCT_RAIL_ITEM = "w-[29%] shrink-0 snap-start sm:w-[22%] md:w-[calc((100%-5rem)/6)]";

/** The wrapper of one product card in a Rail. */
export const PRODUCT_RAIL_CELL = `${PRODUCT_RAIL_ITEM} grid grid-cols-1`;
