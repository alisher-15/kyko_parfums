import Link from "next/link";

/** A hidden, deleted or unknown product (page.tsx calls notFound(): a 404 with noindex). */
export default function ProductNotFound() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-16 text-center">
      <h1 className="font-serif text-4xl font-bold">Товар не найден</h1>
      <p className="mt-3 text-muted">Его сняли с продажи или ссылка устарела.</p>
      <Link href="/catalog" className="btn btn-primary mt-6">
        В каталог
      </Link>
    </div>
  );
}
