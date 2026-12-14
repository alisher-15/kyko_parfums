import type { Metadata } from "next";
import { SearchScreen } from "./search-screen";

export const metadata: Metadata = { title: "Поиск", robots: { index: false, follow: true } };

/** The search screen on phones: the home page's field opens it (components/SearchPanel.tsx).
 *  `/search?q=…` opens it with that query typed in. */
export default async function SearchPage(props: PageProps<"/search">) {
  const { q } = await props.searchParams;
  return <SearchScreen initialQuery={(Array.isArray(q) ? q[0] : q) ?? ""} />;
}
