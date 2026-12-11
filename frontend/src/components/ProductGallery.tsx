"use client";

import { useEffect, useRef, useState } from "react";
import { ProductImage } from "@/components/ui";
import { DECANT_ZOOM, type Slide } from "@/lib/gallery";

/**
 * Sideways photos with dots. `index` is the slide the page wants shown (the selected size): when
 * it changes the gallery scrolls there. Swiping or tapping a dot moves the gallery only; the
 * parent is not told, so the selected size stays what the customer chose.
 */
export function ProductGallery({
  slides,
  index,
  seed,
}: {
  slides: Slide[];
  index: number;
  seed: number;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(index);

  const scrollTo = (i: number, smooth = true) => {
    const el = track.current;
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: smooth ? "smooth" : "auto" });
  };
  // The page chose another size: go to its slide (without animation the first time).
  const first = useRef(true);
  useEffect(() => {
    scrollTo(index, !first.current);
    first.current = false;
  }, [index]);

  const onScroll = () => {
    const el = track.current;
    if (el && el.clientWidth) setShown(Math.round(el.scrollLeft / el.clientWidth));
  };

  return (
    <div>
      <div
        className="aspect-square overflow-hidden rounded-xl"
        style={{ background: "linear-gradient(#fff 5%, #f1dfd9)" }}
      >
        <div
          ref={track}
          onScroll={onScroll}
          data-testid="gallery"
          className="flex h-full snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {slides.map((s, i) => (
            <div
              key={s.key}
              className={`h-full w-full shrink-0 snap-center ${s.zoom ? "overflow-hidden" : "p-6"}`}
              data-slide={i}
            >
              <div
                className="h-full w-full mix-blend-multiply"
                style={s.zoom ? { transform: `scale(${DECANT_ZOOM})` } : undefined}
              >
                <ProductImage
                  src={s.src}
                  alt={s.alt}
                  seed={seed}
                  sizes="(min-width: 768px) 45vw, 90vw"
                  eager={i === index}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-3 flex justify-center gap-2" role="tablist" aria-label="Фото">
        {slides.map((s, i) => (
          <button
            key={s.key}
            type="button"
            role="tab"
            aria-label={`Фото ${i + 1}: ${s.alt}`}
            aria-selected={i === shown}
            onClick={() => scrollTo(i)}
            className={`h-2.5 w-2.5 rounded-full transition ${i === shown ? "bg-cherry" : "bg-line"}`}
          />
        ))}
      </div>
    </div>
  );
}
