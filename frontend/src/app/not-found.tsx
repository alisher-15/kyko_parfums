import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Страница не найдена" };

/** An address the shop doesn't have (Next answers it with 404 and noindex). */
export default function NotFound() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-16 text-center">
      <h1 className="font-serif text-4xl font-bold">Страница не найдена</h1>
      <p className="mt-3 text-muted">Возможно, ссылка устарела или в адресе опечатка.</p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <Link href="/catalog" className="btn btn-primary">
          В каталог
        </Link>
        <Link href="/" className="btn btn-outline">
          На главную
        </Link>
      </div>
    </div>
  );
}
