/**
 * The type list to hand `useJmapStateChange` while a hook has nothing to
 * subscribe to yet (signed out, adapter or owner missing). One frozen array,
 * so the subscription key stays the same between renders.
 */
export const NO_PUSH_TYPES: readonly string[] = Object.freeze([]);
