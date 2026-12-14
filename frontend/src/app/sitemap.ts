import type { MetadataRoute } from "next";
import { SITE_URL, publicApi, publicCategories } from "@/lib/site";

// Made on each request from the catalog (the API isn't there when the site is built).
export const dynamic = "force-dynamic";

interface SitemapData {
  products: { id: number; updated_at: string }[];
  brand_ids: number[];
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [data, sections] = await Promise.all([publicApi<SitemapData>("/sitemap"), publicCategories()]);
  return [
    { url: `${SITE_URL}/`, changeFrequency: "daily", priority: 1 },
    { url: `${SITE_URL}/catalog`, changeFrequency: "daily", priority: 0.9 },
    { url: `${SITE_URL}/categories`, changeFrequency: "weekly", priority: 0.7 },
    { url: `${SITE_URL}/brands`, changeFrequency: "weekly", priority: 0.6 },
    { url: `${SITE_URL}/app`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${SITE_URL}/contacts`, changeFrequency: "monthly", priority: 0.3 },
    { url: `${SITE_URL}/offer`, changeFrequency: "yearly", priority: 0.2 },
    { url: `${SITE_URL}/privacy`, changeFrequency: "yearly", priority: 0.2 },
    // Every node of the catalog tree with products on sale: its products in the catalog.
    ...(sections ?? []).map((c) => ({
      url: `${SITE_URL}/catalog?category_id=${c.id}`,
      changeFrequency: "daily" as const,
      priority: c.parent_id === null ? 0.8 : 0.7,
    })),
    ...(data?.brand_ids ?? []).map((id) => ({
      url: `${SITE_URL}/catalog?brand_id=${id}`,
      changeFrequency: "weekly" as const,
      priority: 0.6,
    })),
    ...(data?.products ?? []).map((p) => ({
      url: `${SITE_URL}/products/${p.id}`,
      lastModified: new Date(p.updated_at),
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
  ];
}
