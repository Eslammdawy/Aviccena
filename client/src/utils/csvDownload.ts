const SAFE_CSV_FILENAME_REGEX = /^[A-Za-z0-9._-]+$/;

/**
 * Extracts a safe `.csv` filename from a `Content-Disposition` header value.
 * Accepts only `filename=` parameters matching `^[A-Za-z0-9._-]+$` that end
 * with `.csv` (and contain no leading dot or `..` traversal); otherwise returns
 * the provided generic fallback. Never derives a filename from page text.
 */
export function parseSafeCsvFilename(
  contentDisposition: string | null,
  fallback: "bills.csv" | "payouts.csv",
): string {
  if (!contentDisposition) {
    return fallback;
  }

  const segments = contentDisposition.split(";");
  for (let i = 1; i < segments.length; i += 1) {
    const segment = segments[i]?.trim();
    if (!segment) {
      continue;
    }

    const eqIndex = segment.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }

    const paramName = segment.slice(0, eqIndex).trim().toLowerCase();
    if (paramName !== "filename") {
      continue;
    }

    let rawValue = segment.slice(eqIndex + 1).trim();
    if (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
      rawValue = rawValue.slice(1, -1);
    }

    if (
      rawValue.length > 4 &&
      rawValue.endsWith(".csv") &&
      !rawValue.startsWith(".") &&
      !rawValue.includes("..") &&
      SAFE_CSV_FILENAME_REGEX.test(rawValue)
    ) {
      return rawValue;
    }

    return fallback;
  }

  return fallback;
}

/**
 * Triggers a browser download using a temporary object URL and hidden anchor,
 * revoking the object URL and removing the anchor immediately on success,
 * error, or caller-driven cleanup (e.g. unmount). Never retains the `Blob`.
 */
export function triggerBlobDownload(
  blob: Blob,
  filename: string,
  registerCleanup?: (cleanup: () => void) => void,
): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  anchor.tabIndex = -1;
  anchor.setAttribute("aria-hidden", "true");

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
    URL.revokeObjectURL(objectUrl);
  };

  registerCleanup?.(cleanup);

  try {
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    cleanup();
    registerCleanup?.(() => {});
  }
}
