// The Teams a live test creates, so the live fixture can delete them afterwards.
//
// The tier runs every spec as the same two seeded accounts. Each Team a spec
// leaves behind is one more presence room both accounts join and poll, so by
// the tenth Meet spec of a shard a page load of `admin` fires a dozen room
// joins and polls at the API and the first UI wait times out. A real person is
// in a handful of Teams; the specs must not turn the seeded accounts into a
// person in dozens.

const created = new Set<string>();

export function noteTeamCreated(slug: string): void {
  created.add(slug);
}

export function noteTeamDeleted(slug: string): void {
  created.delete(slug);
}

/** The slugs recorded since the last call, and forgets them. */
export function takeCreatedTeams(): string[] {
  const slugs = [...created];
  created.clear();
  return slugs;
}
