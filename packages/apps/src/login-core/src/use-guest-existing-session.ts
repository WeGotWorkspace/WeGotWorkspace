import { useEffect, useState } from "react";
import {
  wgwFetchPrincipal,
  wgwHasAuthenticatedSession,
  wgwLogout,
  wgwSignedInUsername,
} from "@/lib/api/wgw/http";
import { guestLabels as labels } from "@/login-core/src/guest-labels";

export type GuestExistingSession = {
  hasSession: () => boolean;
  username: () => string | null;
  /** The name the signed-in person goes by; null when it cannot be read. */
  displayName?: () => Promise<string | null>;
  signOut: () => Promise<void>;
};

export const liveGuestExistingSession: GuestExistingSession = {
  hasSession: wgwHasAuthenticatedSession,
  username: wgwSignedInUsername,
  displayName: async () => {
    try {
      const name = (await wgwFetchPrincipal()).user.displayName.trim();
      return name || null;
    } catch {
      return null;
    }
  },
  signOut: wgwLogout,
};

/** A guest's username is an internal id (`gst-…`): never shown as their name. */
function shownUsername(username: string | null): string | null {
  return username && !username.startsWith("gst-") ? username : null;
}

/**
 * A link must not replace a session that is already open in the browser: the token stays
 * unspent until the person signed out, on this page, so `#token` is kept.
 */
export function useGuestExistingSession(session: GuestExistingSession) {
  const [signedIn, setSignedIn] = useState(() => session.hasSession());
  const [signingOut, setSigningOut] = useState(false);
  const [username] = useState(() => (signedIn ? session.username() : null));
  const [who, setWho] = useState(() => shownUsername(username));

  useEffect(() => {
    if (!signedIn || username === null || !session.displayName) return;
    let live = true;
    void session.displayName().then((name) => {
      if (live && name) setWho(name);
    });
    return () => {
      live = false;
    };
  }, [session, signedIn, username]);

  const signOut = async () => {
    setSigningOut(true);
    try {
      await session.signOut();
      setSignedIn(false);
    } finally {
      setSigningOut(false);
    }
  };
  // No username is a share link; an account whose name is not read yet gets the general line.
  const notice =
    username === null
      ? labels.signedInAs(null)
      : who
        ? labels.signedInAs(who)
        : labels.signedInHere;
  return { signedIn, who, notice, signingOut, signOut };
}
