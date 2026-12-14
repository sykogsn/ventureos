import { isFrigoraPwaPublicPath } from "@/modules/frigora/app/pwa/paths";

const DEFAULT_AFTER_AUTH = "/dashboard";

function pathOnly(value: string) {
  return value.split(/[?#]/, 1)[0] ?? "";
}

function isAcceptableInternalPath(next: string) {
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return false;
  if (next.includes("\\") || next.includes("://")) return false;
  const path = pathOnly(next);
  if (path.split("/").includes("..")) return false;
  if (path === "/login" || path === "/signup" || path.startsWith("/login/") || path.startsWith("/signup/")) {
    return false;
  }
  return !isFrigoraPwaPublicPath(path);
}

/**
 * Returns a caller-supplied internal continuation path only when it is acceptable.
 * Unlike safeInternalPath, missing or unsafe values yield null (no dashboard default).
 */
export function safeContinuationPath(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }

  const next = raw.trim();
  if (next.length === 0 || next.length > 2048) {
    return null;
  }

  if (!isAcceptableInternalPath(next)) {
    return null;
  }

  try {
    const decoded = decodeURIComponent(next);
    if (decoded !== next && !isAcceptableInternalPath(decoded)) {
      return null;
    }
  } catch {
    return null;
  }

  return next;
}

export function safeInternalPath(raw: unknown): string {
  return safeContinuationPath(raw) ?? DEFAULT_AFTER_AUTH;
}

/** Append a safe post-auth continuation onto an internal path that already has a query string. */
export function withSafeContinuation(pathWithQuery: string, next: string | null | undefined): string {
  const continued = safeContinuationPath(next);
  if (!continued) {
    return pathWithQuery;
  }
  const joiner = pathWithQuery.includes("?") ? "&" : "?";
  return `${pathWithQuery}${joiner}next=${encodeURIComponent(continued)}`;
}
