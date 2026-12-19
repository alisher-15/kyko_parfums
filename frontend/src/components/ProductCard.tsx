"use client";

import Link from "next/link";
import { useCurrency } from "@/lib/currency";
import { GENDER_LABELS, decantsLine, percentOff, variantsLine, volumeLabel } from "@/lib/format";
import type { ProductListItem } from "@/lib/types";
import { ProductImage } from "./ui";

/** The studio's backdrops: soft jewel tones a bottle stands on (by product, so a card keeps its
 *  colour); the photo's white is multiplied away. The app has the same (theme.studioTints). */
const STUDIO = ["#efe1d8", "#ebe3d3", "#e2e6dc", "#e0e5eb", "#e9e0e8", "#f1dfd9"];

/** `compact`: the smaller card of the home page rails (smaller type, no gender line, volumes
 *  under the price). `note`: one more badge («Купили 41 раз»). `tester`: the card of the home
 *  page's «Тестеры»: the tester's price next to the bottle's, struck through. `decant`: the card
 *  of «Распивы» (the home page, the catalog's filter): the cheapest decant's price and the sizes
 *  on sale. `dark`: the words
 *  on a velvet band. No frame: the bottle in a studio window, the words under it. */
export function ProductCard({
  product,
  compact = false,
  note,
  tester = false,
  decant = false,
  dark = false,
}: {
  product: ProductListItem;
  compact?: boolean;
  note?: string;
  tester?: boolean;
  decant?: boolean;
  dark?: boolean;
}) {
  const { money } = useCurrency();
  const offer = tester ? product.tester : null;
  const pour = decant && !offer ? product.decant : null;
  // The «от» price and the line under it: a decant's in «Распивы», else the card's own.
  const from = pour ? pour.price : product.min_price;
  const line = pour ? decantsLine(pour.sizes) : variantsLine(product);
  // 11px is the smallest text on the site; Montserrat's capitals are wide, so small cards track less.
  const badge = `rounded-sm uppercase text-[11px] ${compact ? "px-1.5 py-0.5 tracking-wide" : "px-2 py-0.5 tracking-wider"}`;
  const text = dark ? "text-pearl" : "";
  const soft = dark ? "text-nacre-muted" : "text-muted";
  return (
    <Link href={`/products/${product.id}`} className={`group flex min-w-0 flex-col ${text}`}>
      {/* The photo is positioned absolutely: a tall portrait photo must not stretch the window. */}
      <div
        className="relative aspect-[4/5] overflow-hidden rounded-lg transition duration-200 ease-out motion-safe:group-hover:-translate-y-0.5 group-hover:shadow-lg group-hover:shadow-stone-300/40"
        style={{ background: `linear-gradient(#fff 5%, ${STUDIO[product.id % STUDIO.length]})` }}
      >
        <div className={`absolute mix-blend-multiply ${compact ? "inset-3" : "inset-5"}`}>
          <ProductImage
            src={product.image_url}
            alt={product.name}
            seed={product.id}
            sizes={compact ? "(min-width: 768px) 16vw, (min-width: 640px) 22vw, 30vw" : "(min-width: 768px) 25vw, 50vw"}
          />
        </div>
        {product.type && !(compact && (product.deal || product.is_new || note || offer || pour)) && (
          <span className={`absolute chip ${compact ? "top-1.5 right-1.5 px-1.5 py-0 text-[11px]" : "top-3 right-3"}`}>
            {product.type}
          </span>
        )}
        {(product.deal || product.is_new || note || offer || pour) && (
          <div className={`absolute flex flex-col items-start gap-1 ${compact ? "top-1.5 left-1.5" : "top-3 left-3"}`}>
            {note && <span className={`bg-white font-semibold text-ink ${badge}`}>{note}</span>}
            {offer && (
              <span className={`bg-cherry font-bold text-pearl ${badge}`}>
                −{Math.round((1 - offer.price / offer.bottle_price) * 100)}%
              </span>
            )}
            {product.deal && !offer && (
              <span className={`bg-cherry font-bold text-pearl ${badge}`}>
                {percentOff(product.deal.discount_percent)}
              </span>
            )}
            {pour && <span className={`bg-white font-semibold text-ink ${badge}`}>Распив</span>}
            {product.is_new && !note && !offer && !pour && (
              <span className={`bg-white font-semibold text-ink ${badge}`}>
                Выбор Kyko
              </span>
            )}
          </div>
        )}
      </div>
      {compact ? (
        <div className="flex flex-1 flex-col gap-0.5 px-0.5 pt-2.5">
          <div className={`truncate text-[11px] font-semibold tracking-wide uppercase ${soft}`}>
            {product.brand.name}
          </div>
          <div className="line-clamp-2 font-serif text-base leading-tight font-semibold break-words sm:text-lg">
            {product.name}
          </div>
          <div className="mt-auto pt-1.5 text-xs">
            {offer ? (
              <>
                <s className={soft}>{money(offer.bottle_price)}</s>{" "}
                <span className="font-semibold">{money(offer.price)}</span>
              </>
            ) : from !== null ? (
              <>
                <span className={soft}>от </span>
                <span className="font-semibold">{money(from)}</span>
              </>
            ) : (
              <span className={soft}>Цена по запросу</span>
            )}
          </div>
          {offer ? (
            <div className={`truncate text-[11px] ${soft}`}>
              тестер {volumeLabel(offer.volume_ml, false, offer.option)}
            </div>
          ) : (
            line && <div className={`truncate text-[11px] ${soft}`}>{line}</div>
          )}
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-1 px-0.5 pt-3">
          <div className={`text-[11px] font-semibold tracking-widest uppercase ${soft}`}>
            {product.brand.name}
          </div>
          <div className="font-serif text-xl leading-tight font-semibold break-words group-hover:text-cherry">
            {product.name}
          </div>
          <div className="text-xs text-muted">
            {[product.gender && GENDER_LABELS[product.gender], product.category]
              .filter(Boolean)
              .join(" · ")}
          </div>
          <div className="mt-auto flex items-end justify-between pt-2">
            <div className="text-sm">
              {from !== null ? (
                <>
                  <span className="text-muted">от </span>
                  <span className="font-semibold">{money(from)}</span>
                </>
              ) : (
                <span className="text-muted">Цена по запросу</span>
              )}
            </div>
            {line && <div className="truncate text-xs text-muted">{line}</div>}
          </div>
        </div>
      )}
    </Link>
  );
}
