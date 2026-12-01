import type { Metadata } from "next";
import { SearchScreen } from "./search-screen";

export const metadata: Metadata = { title: "Поиск", robots: { index: false, follow: true } };

/** The search screen on phones: the home page's field opens it (components/SearchPanel.tsx). */
export default function SearchPage() {
  return <SearchScreen />;
}
