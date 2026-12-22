// Page cursors. A cursor is an opaque string to callers; inside it is base64url JSON.
import { ApiError } from "./errors";

const toBase64Url = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const fromBase64Url = (s: string): string =>
  new TextDecoder().decode(
    Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)),
  );

export const encodeCursor = (value: unknown): string => toBase64Url(JSON.stringify(value));

/** Reads a cursor this API wrote. A broken or foreign cursor is invalid_request */
export const decodeCursor = <T>(cursor: string, valid: (v: unknown) => v is T): T => {
  const value = (() => {
    try {
      return JSON.parse(fromBase64Url(cursor)) as unknown;
    } catch {
      return undefined;
    }
  })();
  if (!valid(value)) throw new ApiError("invalid_request", "cursor is not one this API returned");
  return value;
};
