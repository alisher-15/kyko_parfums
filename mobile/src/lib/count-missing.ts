/**
 * «Что не отсканировано»: a section with its parents («Женское › Тестеры»), so two «Тестеры» of
 * different sections are told apart (the site's count view does the same). Plain logic, so
 * tests/count-missing.test.mjs runs it in Node.
 */
export interface ScopeSection {
  id: number;
  name: string;
  parent_id?: number | null;
}

export function sectionPaths(sections: ScopeSection[]): (c: ScopeSection) => string {
  const byId = new Map(sections.map((c) => [c.id, c]));
  return (c) => {
    const names = [c.name];
    let parent = c.parent_id != null ? byId.get(c.parent_id) : undefined;
    for (let depth = 0; parent && depth < 10; depth++) {
      names.unshift(parent.name);
      parent = parent.parent_id != null ? byId.get(parent.parent_id) : undefined;
    }
    return names.join(" › ");
  };
}
