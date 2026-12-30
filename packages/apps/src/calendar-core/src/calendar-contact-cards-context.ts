import { createContext, useContext } from "react";
import type { AddressBook, ContactCard } from "@/lib/models/contacts-types";
import {
  createSharedStore,
  useStoreSelector,
  type SharedStore,
} from "@/lib/offline/core/shared-store";

// The snapshot lives here, not in the contacts hook: the invitee picker (also in Meet)
// imports this file, and must not pull in the contacts download with it.
export type CalendarContactsSnapshot = {
  cards: ContactCard[];
  /** The cached address books: Birthdays names a card's book and follows the Project filter. */
  addressBooks: AddressBook[];
  /** The Contacts first download in this browser is finished. */
  cacheComplete: boolean;
};

/** The cached contacts, outside React state: readers select what they show (#3270). */
export type CalendarContactsStore = SharedStore<CalendarContactsSnapshot>;

export const EMPTY_CALENDAR_CONTACTS: CalendarContactsSnapshot = {
  cards: [],
  addressBooks: [],
  cacheComplete: false,
};

export type CalendarContactCardsSource = {
  store: CalendarContactsStore;
  refreshCards: () => void;
};

/**
 * The cached contacts for the invitee picker, handed down without passing the cards
 * through the Calendar root: only a mounted picker subscribes to them (#3270). Both
 * members are stable, so a sync page does not re-render the context's consumers.
 */
export const CalendarContactCardsContext = createContext<CalendarContactCardsSource | null>(null);

const NO_CONTACTS: CalendarContactsStore = createSharedStore(EMPTY_CALENDAR_CONTACTS);
const selectCards = (snapshot: CalendarContactsSnapshot) => snapshot.cards;

/**
 * The invitee picker's cards and refresh: explicit props win (stories, Meet), else the
 * Calendar's cached contacts from {@link CalendarContactCardsContext}, else none.
 */
export function useCalendarContactCards(
  cards: ContactCard[] | undefined,
  onRefresh: (() => void) | undefined,
): { cards: ContactCard[]; refresh: (() => void) | undefined } {
  const source = useContext(CalendarContactCardsContext);
  // With cards passed in, follow no store: a sync page then renders nothing here.
  const cached = useStoreSelector(cards || !source ? NO_CONTACTS : source.store, selectCards);
  return { cards: cards ?? cached, refresh: onRefresh ?? source?.refreshCards };
}
