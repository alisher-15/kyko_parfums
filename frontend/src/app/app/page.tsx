import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { APP_STORE_URL } from "@/lib/apps";
import { SITE_OPEN_GRAPH, SITE_URL, absoluteUrl } from "@/lib/site";

const TITLE = "Приложение Kyko";
const DESCRIPTION = "Оригинальная парфюмерия в приложении для iPhone: каталог, цены и заказ в пару касаний.";

/** The link preview is ours: Apple's own (the icon, cut to a corner in WhatsApp) never shows. */
export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `${SITE_URL}/app` },
  openGraph: {
    ...SITE_OPEN_GRAPH,
    url: `${SITE_URL}/app`,
    title: TITLE,
    description: DESCRIPTION,
    images: [{ url: absoluteUrl("/og-app.png"), width: 1200, height: 630, alt: "Kyko" }],
  },
};

/** Link preview robots read the page; they are never sent on (WhatsApp's own says "WhatsApp/…"). */
const PREVIEW_BOT = /bot|crawler|spider|facebookexternalhit|whatsapp|telegram|slack|discord|vkshare/i;

/**
 * «Приложение Kyko» (kyko.kz/app): the link to share. An iPhone or iPad goes straight on to the
 * App Store; Android and computers see where to get the app.
 */
export default async function AppPage() {
  const ua = (await headers()).get("user-agent") ?? "";
  if (/iPhone|iPad|iPod/.test(ua) && !PREVIEW_BOT.test(ua)) redirect(APP_STORE_URL);

  return (
    <section className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
      <h1 className="font-serif text-4xl font-bold">Приложение Kyko</h1>
      <p className="mt-3 text-muted">{DESCRIPTION}</p>
      <a href={APP_STORE_URL} className="btn btn-primary mt-8">
        Скачать в App Store
      </a>
      <p className="mt-8 text-sm text-muted">
        Для Android приложение скоро появится в Google Play. А пока заказывайте{" "}
        <Link href="/" className="underline">
          на сайте
        </Link>
        .
      </p>
    </section>
  );
}
