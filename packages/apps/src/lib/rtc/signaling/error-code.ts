/**
 * Whether a refused signaling request carries this server code. The code sits
 * on `HttpSignalingError.code` when the body had one; otherwise it is matched in
 * the message, which older bodies and other error types still use (#3142).
 */
export function hasSignalErrorCode(error: unknown, code: string): boolean {
  if (!(error instanceof Error)) return false;
  const own = (error as { code?: unknown }).code;
  if (typeof own === "string" && own !== "") return own === code;
  return error.message.includes(code);
}
