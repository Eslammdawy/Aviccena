// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSafeCsvFilename, triggerBlobDownload } from "./csvDownload";

function mockObjectUrlMethods(
  createImpl: (blob: Blob | MediaSource) => string = () =>
    "blob:http://localhost/csv-test",
) {
  const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

  const createSpy = vi.fn(createImpl);
  const revokeSpy = vi.fn();

  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createSpy,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeSpy,
  });

  const restore = (): void => {
    if (originalCreate) {
      Object.defineProperty(URL, "createObjectURL", originalCreate);
    } else {
      delete (URL as unknown as Record<string, unknown>).createObjectURL;
    }
    if (originalRevoke) {
      Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
    } else {
      delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    }
  };

  return { createSpy, revokeSpy, restore };
}

describe("parseSafeCsvFilename", () => {
  it("accepts safe ASCII filenames ending in .csv", () => {
    expect(
      parseSafeCsvFilename(
        'attachment; filename="bills_all_2026-12-01_2026-12-09.csv"',
        "bills.csv",
      ),
    ).toBe("bills_all_2026-12-01_2026-12-09.csv");

    expect(
      parseSafeCsvFilename(
        "attachment; Filename=payouts_BR1_2026-12-01_2026-12-09.csv",
        "payouts.csv",
      ),
    ).toBe("payouts_BR1_2026-12-01_2026-12-09.csv");
  });

  it("falls back to generic filename when header is missing, unsafe, or non-csv", () => {
    for (const badHeader of [
      null,
      "",
      "attachment",
      'attachment; filename=""',
      'attachment; filename=".csv"',
      'attachment; filename=".hidden.csv"',
      'attachment; filename="../evil.csv"',
      'attachment; filename="sub/evil.csv"',
      'attachment; filename="sub\\evil.csv"',
      'attachment; filename="bills..csv"',
      'attachment; filename="bills 2026.csv"',
      'attachment; filename="bills_عربي.csv"',
      'attachment; filename="bills.txt"',
      'attachment; filename="bills.csv.exe"',
      "attachment; filename*=UTF-8''bills_all_2026-12-01.csv",
    ]) {
      expect(parseSafeCsvFilename(badHeader, "bills.csv")).toBe("bills.csv");
      expect(parseSafeCsvFilename(badHeader, "payouts.csv")).toBe(
        "payouts.csv",
      );
    }
  });
});

describe("triggerBlobDownload", () => {
  let restoreObjectUrls: (() => void) | null = null;

  afterEach(() => {
    restoreObjectUrls?.();
    restoreObjectUrls = null;
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("creates an object URL, clicks a hidden anchor, revokes the URL, and removes the anchor", () => {
    const { createSpy, revokeSpy, restore } = mockObjectUrlMethods(
      () => "blob:http://localhost/csv-1",
    );
    restoreObjectUrls = restore;

    let clickedHref = "";
    let clickedDownload = "";
    let wasConnectedDuringClick = false;
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedHref = this.getAttribute("href") ?? "";
        clickedDownload = this.getAttribute("download") ?? "";
        wasConnectedDuringClick = this.isConnected;
      });

    const blob = new Blob(["Reference\r\n"], {
      type: "text/csv; charset=utf-8",
    });

    triggerBlobDownload(blob, "bills_all_2026-12-01_2026-12-09.csv");

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(blob);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(wasConnectedDuringClick).toBe(true);
    expect(clickedHref).toBe("blob:http://localhost/csv-1");
    expect(clickedDownload).toBe("bills_all_2026-12-01_2026-12-09.csv");
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/csv-1");
    expect(document.body.querySelectorAll("a")).toHaveLength(0);
  });

  it("revokes the object URL and removes the anchor even when click throws", () => {
    const { revokeSpy, restore } = mockObjectUrlMethods(
      () => "blob:http://localhost/csv-err",
    );
    restoreObjectUrls = restore;

    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
      throw new Error("Click blocked");
    });

    const blob = new Blob(["Reference\r\n"], {
      type: "text/csv; charset=utf-8",
    });

    expect(() => triggerBlobDownload(blob, "bills.csv")).toThrow("Click blocked");
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/csv-err");
    expect(document.body.querySelectorAll("a")).toHaveLength(0);
  });

  it("runs registered cleanup idempotently if invoked before completion", () => {
    const { revokeSpy, restore } = mockObjectUrlMethods(
      () => "blob:http://localhost/csv-unmount",
    );
    restoreObjectUrls = restore;

    let capturedCleanup: (() => void) | null = null;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
      capturedCleanup?.();
    });

    const blob = new Blob(["Reference\r\n"], {
      type: "text/csv; charset=utf-8",
    });

    triggerBlobDownload(blob, "payouts.csv", (cleanup) => {
      capturedCleanup = cleanup;
    });

    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(document.body.querySelectorAll("a")).toHaveLength(0);
  });
});
