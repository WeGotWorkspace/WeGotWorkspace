import { useState } from "react";
import { wgwHasAuthenticatedSession, wgwLogout, wgwSignedInUsername } from "@/lib/api/wgw/http";

export type GuestExistingSession = {
  hasSession: () => boolean;
  username: () => string | null;
  signOut: () => Promise<void>;
};

export const liveGuestExistingSession: GuestExistingSession = {
  hasSession: wgwHasAuthenticatedSession,
  username: wgwSignedInUsername,
  signOut: wgwLogout,
};

/**
 * A link must not replace a session that is already open in the browser: the token stays
 * unspent until the person signed out, on this page, so `#token` is kept.
 */
export function useGuestExistingSession(session: GuestExistingSession) {
  const [signedIn, setSignedIn] = useState(() => session.hasSession());
  const [signingOut, setSigningOut] = useState(false);
  const [who] = useState(() => (signedIn ? session.username() : null));
  const signOut = async () => {
    setSigningOut(true);
    try {
      await session.signOut();
      setSignedIn(false);
    } finally {
      setSigningOut(false);
    }
  };
  return { signedIn, who, signingOut, signOut };
}
