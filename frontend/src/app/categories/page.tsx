import type { Metadata } from "next";
import { Suspense } from "react";
import { Spinner } from "@/components/ui";
import { catalogDescription } from "@/lib/catalog-heading";
import { SITE_URL, publicCategories } from "@/lib/site";
import { CategoriesView } from "./categories-view";

/** «Каталог», or a section's groups (`?parent=`) under the section's own name. */
export async function generateMetadata(props: PageProps<"/categories">): Promise<Metadata> {
  const { parent } = await props.searchParams;
  const id = Number(Array.isArray(parent) ? parent[0] : parent);
  const node = id ? (await publicCategories())?.find((c) => c.id === id) : undefined;
  if (!node) return { title: "Каталог", alternates: { canonical: `${SITE_URL}/categories` } };
  return {
    title: `${node.name}: разделы`,
    description: catalogDescription(node.name, node.product_count),
    alternates: { canonical: `${SITE_URL}/categories?parent=${node.id}` },
  };
}

export default function CategoriesPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <CategoriesView />
    </Suspense>
  );
}
