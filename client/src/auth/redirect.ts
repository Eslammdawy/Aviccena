const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/;

/**
 * Validates that a post-login redirect target is an internal path starting with
 * a single "/". Rejects external URLs, protocol-relative ("//"), backslash
 * ("/\"), control characters, and "/login" targets.
 */
export function sanitizeRedirectPath(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0) {
    return "/";
  }

  if (CONTROL_CHARS_REGEX.test(raw) || raw.includes("\\")) {
    return "/";
  }

  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return "/";
  }

  let parsed: URL;
  try {
    parsed = new URL(raw, "https://avicenna.local");
  } catch {
    return "/";
  }

  if (parsed.origin !== "https://avicenna.local") {
    return "/";
  }

  if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) {
    return "/";
  }

  if (
    parsed.pathname === "/login" ||
    parsed.pathname.startsWith("/login/")
  ) {
    return "/";
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}
