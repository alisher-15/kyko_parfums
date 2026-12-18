import { jsonLdHtml } from "@/lib/site";
import { organizationJsonLd } from "@/lib/structured-data";
import { HomeBlocks, HomeSearch } from "./home-sections";

export default function Home() {
  return (
    <>
      {/* The shop for search engines: name, logo, where to reach it (lib/structured-data.ts). */}
      <script type="application/ld+json" dangerouslySetInnerHTML={jsonLdHtml(organizationJsonLd())} />
      {/* The shop's name for search engines and screen readers; the page opens with its goods. */}
      <h1 className="sr-only">Kyko — парфюмерия в розницу и оптом</h1>
      <HomeSearch />
      {/* The blocks in the order the owner set in «Главная страница». */}
      <HomeBlocks />
    </>
  );
}
