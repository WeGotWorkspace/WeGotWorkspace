import { useLayoutEffect } from "react";

/** On `<html>` while a login-style screen is shown (login-screen.css gives the page its tone). */
export const LOGIN_SCREEN_ROOT_CLASS = "login-screen-root";

let shown = 0;

/**
 * Marks `<html>` while the calling screen is mounted. A class set here, not
 * `html:has(.login-screen)`: that selector made the browser search the whole page after every
 * DOM change in any app (about 5 ms a key press in a 1,000-page Doc, #3308).
 */
export function useLoginScreenRoot(): void {
  useLayoutEffect(() => {
    shown += 1;
    document.documentElement.classList.add(LOGIN_SCREEN_ROOT_CLASS);
    return () => {
      shown -= 1;
      if (shown === 0) document.documentElement.classList.remove(LOGIN_SCREEN_ROOT_CLASS);
    };
  }, []);
}
