import { createContext, useContext, useMemo, type ReactNode } from "react";

type Person = { id: string; displayName: string };

/** The signed-in user among the reactors, as everywhere else in the suite. */
const youLabel = (name: string) => `${name} (you)`;

const ReactionNamesContext = createContext<ReadonlyMap<string, string> | null>(null);

/** Tells every reaction chip below it who an author id is, for the "who reacted" tooltip. */
export function ReactionNamesProvider({
  people,
  selfId,
  children,
}: {
  people: readonly Person[];
  /** The signed-in user's id: their own name shows as "Name (you)". */
  selfId?: string;
  children: ReactNode;
}) {
  const names = useMemo(
    () =>
      new Map(
        people.map(
          (person) =>
            [
              person.id,
              person.id === selfId ? youLabel(person.displayName) : person.displayName,
            ] as const,
        ),
      ),
    [people, selfId],
  );
  return <ReactionNamesContext.Provider value={names}>{children}</ReactionNamesContext.Provider>;
}

/** The display names of `ids`; an id nobody knows shows as itself. */
export function useReactionNames(ids: readonly string[]): string[] {
  const names = useContext(ReactionNamesContext);
  return ids.map((id) => names?.get(id)?.trim() || id);
}
