import { useRef, type MutableRefObject } from "react";
import { useShowAdminApp } from "@/app-switch-button/src/use-show-admin-app";

/**
 * Whether this user is an admin, as a ref the relay outcome reads: an admin
 * also reads where to set up a TURN server when the relay is unavailable. A
 * guest is never one.
 */
export function useMeetRelayAdminRef(isGuestSession: boolean): MutableRefObject<boolean> {
  const showAdmin = useShowAdminApp();
  const adminRef = useRef(false);
  adminRef.current = showAdmin && !isGuestSession;
  return adminRef;
}
