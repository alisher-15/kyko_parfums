import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

// Made on each request, like the sitemap: the address is the running site's.
export const dynamic = "force-dynamic";

/**
 * The public catalog API the shop's pages read in the browser. Pages are client-rendered (prices
 * depend on the role), so a search engine that renders them must be let in here, or it sees
 * empty pages. Everything else under /api (admin, auth, orders, cart, the account, events) stays
 * closed; a longer Allow wins over the shorter «Disallow: /api/».
 */
const PUBLIC_API = [
  "/api/products",
  "/api/categories",
  "/api/brands",
  "/api/filters",
  "/api/home",
  "/api/promotions",
  "/api/pricing/rules",
  "/api/currency",
];

/** Search engines index the shop, not the admin panel, accounts, checkout or the private API. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", ...PUBLIC_API],
      disallow: [
        "/admin",
        "/account",
        "/cart",
        "/checkout",
        "/orders",
        "/login",
        "/register",
        "/forgot-password",
        "/reset-password",
        "/api/",
      ],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
