import { useCallback, useState } from 'react';

/** One choice of a list filter: its label and which items it keeps. */
export interface FilterChoice<T> {
  id: string;
  label: string;
  keep: (item: T) => boolean;
}

/**
 * A long list's filter: a choice of subset (with its count) and a text search, plus how many are shown at once.
 * Used where a full run gives hundreds of items (recommendations, findings).
 */
export function useListFilter<T>(items: T[], choices: FilterChoice<T>[], text: (item: T) => string, pageSize = Infinity) {
  const [choice, setChoice] = useState(choices[0]!.id);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const keep = choices.find((c) => c.id === choice)?.keep ?? (() => true);
  const words = query.trim().toLowerCase();
  const matching = items.filter((x) => keep(x) && (!words || text(x).toLowerCase().includes(words)));
  const pickChoice = useCallback((id: string) => {
    setChoice(id);
    setLimit(pageSize);
  }, [pageSize]);
  const search = useCallback((q: string) => {
    setQuery(q);
    setLimit(pageSize);
  }, [pageSize]);
  const reveal = useCallback((index: number) => setLimit((n) => (index < n ? n : index + 1)), []);
  return {
    choice,
    setChoice: pickChoice,
    query,
    setQuery: search,
    matching,
    shown: matching.slice(0, limit),
    more: Math.max(0, matching.length - limit),
    showMore: () => setLimit((n) => n + pageSize),
    /** Make sure the item at this index of `matching` is shown (a deep link to it). */
    reveal,
    count: (c: FilterChoice<T>) => items.filter(c.keep).length,
    choices,
    pageSize,
  };
}

export type ListFilterState<T> = ReturnType<typeof useListFilter<T>>;

export function ListFilterBar<T>({ f, label, placeholder }: { f: ListFilterState<T>; label: string; placeholder: string }) {
  return (
    <div className="list-filter">
      <div className="segmented" role="group" aria-label={`Show ${label}`}>
        {f.choices.map((c) => (
          <button key={c.id} type="button" aria-pressed={f.choice === c.id} onClick={() => f.setChoice(c.id)}>
            {`${c.label} (${f.count(c)})`}
          </button>
        ))}
      </div>
      <input type="search" aria-label={`Search ${label}`} placeholder={placeholder} value={f.query} onChange={(e) => f.setQuery(e.currentTarget.value)} />
    </div>
  );
}

/** The foot of a paged list: how many more there are, and the button that shows them. */
export function ShowMore<T>({ f, noun }: { f: ListFilterState<T>; noun: string }) {
  if (f.matching.length === 0) return <p className="muted small">{`No ${noun} matches. Clear the search or pick another filter.`}</p>;
  if (!f.more) return null;
  return (
    <div className="show-more">
      <span className="muted small">{`Showing ${f.shown.length} of ${f.matching.length}.`}</span>
      <button type="button" onClick={f.showMore}>
        {`Show ${Math.min(f.more, f.pageSize)} more`}
      </button>
    </div>
  );
}
