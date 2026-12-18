"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { SearchIcon } from "@/components/icons";
import { SearchPanel, catalogSearch } from "@/components/SearchPanel";
import { commitSearch, useCommitOnPause, useSuggestions } from "@/lib/search";

/**
 * The search screen, as in Kaspi: the field takes the keyboard at once, «Вы искали» and the
 * top brands show before typing, the brands and products it finds while typing, and «Найти»
 * opens the whole list in the catalog.
 */
export function SearchScreen({ initialQuery = "" }: { initialQuery?: string }) {
  const router = useRouter();
  const fromUrl = initialQuery.slice(0, 100);
  const [text, setText] = useState(fromUrl);
  // The query of the address, until the shopper changes it: not sent to the statistics by itself.
  const [opened, setOpened] = useState<string | null>(fromUrl || null);
  // Another ?q= on the same screen (a link, the browser's back) types its query in.
  const [shownUrl, setShownUrl] = useState(fromUrl);
  if (fromUrl !== shownUrl) {
    setShownUrl(fromUrl);
    setText(fromUrl);
    setOpened(fromUrl || null);
  }
  const type = (value: string) => {
    setText(value);
    setOpened(null);
  };
  const suggestions = useSuggestions(text);
  useCommitOnPause(suggestions, opened);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) commitSearch(text, null);
    router.push(catalogSearch(text));
  };
  return (
    <div className="mx-auto max-w-2xl pb-10">
      <form onSubmit={submit} role="search" className="sticky top-0 z-10 flex items-center gap-2 bg-cream px-4 pt-3 pb-2">
        <button type="button" onClick={() => router.back()} className="px-1 py-2 text-sm text-muted" aria-label="Назад">
          ←
        </button>
        <label className="flex h-11 flex-1 items-center gap-2 rounded-md border border-line bg-white px-4">
          <SearchIcon width={18} height={18} className="shrink-0 text-muted" />
          <input
            value={text}
            onChange={(e) => type(e.target.value)}
            placeholder="Аромат, бренд или нота"
            aria-label="Поиск по аромату или бренду"
            className="w-full bg-transparent outline-none placeholder:text-stone-400"
            enterKeyHint="search"
            autoFocus
            autoComplete="off"
          />
        </label>
      </form>
      <SearchPanel text={text} suggestions={suggestions} onPickQuery={type} />
    </div>
  );
}
