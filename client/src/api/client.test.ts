import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  abortAllInFlightRequests,
  apiBlobRequest,
  apiRequest,
  isAmbiguousTransactionError,
  registerApiAuthHandlers,
} from "./client";
import { CSV_EXPORT_TIMEOUT_MS } from "./reports";
import { CREATE_TRANSACTION_TIMEOUT_MS } from "./transactions";

describe("apiRequest timeout and abort handling", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("aborts and throws TIMEOUT ApiError at 30 seconds and cleans up the timer", async () => {
    vi.useFakeTimers();

    let capturedSignal: AbortSignal | undefined;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
      });

    const promise = apiRequest("/api/transactions", {
      method: "POST",
      body: { test: true },
      timeoutMs: CREATE_TRANSACTION_TIMEOUT_MS,
    });
    // Attach rejection handler before advancing timers so Node/Vitest doesn't flag an unhandled rejection
    const caughtPromise = promise.catch((err: unknown) => err);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(CREATE_TRANSACTION_TIMEOUT_MS - 1);
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(capturedSignal?.aborted).toBe(true);

    const err = await caughtPromise;
    expect(err).toBeInstanceOf(ApiError);
    const apiErr = err as ApiError;
    expect(apiErr.code).toBe("TIMEOUT");
    expect(apiErr.isTimeout).toBe(true);
    expect(apiErr.isAborted).toBe(false);
    expect(apiErr.isNetworkError).toBe(false);
    expect(isAmbiguousTransactionError(apiErr)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears timeout timer on success and on server error", async () => {
    vi.useFakeTimers();

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "Bad" } }),
          {
            status: 400,
            headers: { "content-type": "application/json" },
          },
        ),
      );

    const okResult = await apiRequest<{ ok: boolean }>("/api/transactions", {
      method: "POST",
      timeoutMs: CREATE_TRANSACTION_TIMEOUT_MS,
    });
    expect(okResult).toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);

    const err = await apiRequest("/api/transactions", {
      method: "POST",
      timeoutMs: CREATE_TRANSACTION_TIMEOUT_MS,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).isTimeout).toBe(false);
    expect(isAmbiguousTransactionError(err)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("treats external abort as isAborted=true (not timeout or ambiguous failure) and clears timer", async () => {
    vi.useFakeTimers();

    const externalController = new AbortController();
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    });

    const caughtPromise = apiRequest("/api/transactions", {
      method: "POST",
      signal: externalController.signal,
      timeoutMs: CREATE_TRANSACTION_TIMEOUT_MS,
    }).catch((e: unknown) => e);

    expect(vi.getTimerCount()).toBe(1);
    externalController.abort();

    const err = await caughtPromise;
    expect(err).toBeInstanceOf(ApiError);
    const apiErr = err as ApiError;
    expect(apiErr.code).toBe("ABORTED");
    expect(apiErr.isAborted).toBe(true);
    expect(apiErr.isTimeout).toBe(false);
    expect(apiErr.isNetworkError).toBe(false);
    expect(isAmbiguousTransactionError(apiErr)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("apiBlobRequest timeout, abort, error, and transfer-failure handling", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    registerApiAuthHandlers({});
  });

  it("aborts and throws TIMEOUT ApiError at 90 seconds (CSV_EXPORT_TIMEOUT_MS) and cleans up the timer", async () => {
    expect(CSV_EXPORT_TIMEOUT_MS).toBe(90_000);
    vi.useFakeTimers();

    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    });

    const caughtPromise = apiBlobRequest(
      "/api/reports/bills.csv?scope=all&fromDate=2026-12-01&toDate=2026-12-07",
      {
        timeoutMs: CSV_EXPORT_TIMEOUT_MS,
      },
    ).catch((e: unknown) => e);

    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(CSV_EXPORT_TIMEOUT_MS - 1);
    expect(capturedSignal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(capturedSignal?.aborted).toBe(true);

    const err = await caughtPromise;
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("TIMEOUT");
    expect((err as ApiError).isTimeout).toBe(true);
    expect((err as ApiError).isAborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not read blob on non-OK JSON responses and triggers onUnauthorized on 401", async () => {
    const onUnauthorized = vi.fn();
    const onBranchForbidden = vi.fn();
    registerApiAuthHandlers({ onUnauthorized, onBranchForbidden });

    const unauthorizedResponse = new Response(
      JSON.stringify({
        error: { code: "UNAUTHENTICATED", message: "Auth required" },
      }),
      {
        status: 401,
        headers: { "content-type": "application/json" },
      },
    );
    const blobSpy = vi.spyOn(unauthorizedResponse, "blob");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(unauthorizedResponse);

    const err = await apiBlobRequest("/api/reports/bills.csv", {
      timeoutMs: CSV_EXPORT_TIMEOUT_MS,
    }).catch((e: unknown) => e);

    expect(blobSpy).not.toHaveBeenCalled();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(onBranchForbidden).not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(401);
    expect((err as ApiError).code).toBe("UNAUTHENTICATED");
  });

  it("throws TRANSFER_FAILED when response.blob() rejects midway or content-type is not CSV", async () => {
    const brokenResponse = {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers({
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="bills.csv"',
      }),
      blob: vi.fn().mockRejectedValue(new TypeError("Stream aborted")),
    } as unknown as Response;

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(brokenResponse);

    const streamErr = await apiBlobRequest("/api/reports/bills.csv", {
      timeoutMs: CSV_EXPORT_TIMEOUT_MS,
      expectedContentTypePrefix: "text/csv",
    }).catch((e: unknown) => e);

    expect(streamErr).toBeInstanceOf(ApiError);
    expect((streamErr as ApiError).code).toBe("TRANSFER_FAILED");
    expect((streamErr as ApiError).isAborted).toBe(false);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<html>unexpected</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );

    const typeErr = await apiBlobRequest("/api/reports/bills.csv", {
      timeoutMs: CSV_EXPORT_TIMEOUT_MS,
      expectedContentTypePrefix: "text/csv",
    }).catch((e: unknown) => e);

    expect(typeErr).toBeInstanceOf(ApiError);
    expect((typeErr as ApiError).code).toBe("TRANSFER_FAILED");
  });

  it("aborts in-flight blob requests via external AbortSignal and abortAllInFlightRequests()", async () => {
    const controller = new AbortController();
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      });
    });

    const firstPromise = apiBlobRequest("/api/reports/bills.csv", {
      signal: controller.signal,
      timeoutMs: CSV_EXPORT_TIMEOUT_MS,
    }).catch((e: unknown) => e);

    controller.abort();
    const firstErr = await firstPromise;
    expect(firstErr).toBeInstanceOf(ApiError);
    expect((firstErr as ApiError).isAborted).toBe(true);

    const secondPromise = apiBlobRequest("/api/reports/payouts.csv", {
      timeoutMs: CSV_EXPORT_TIMEOUT_MS,
    }).catch((e: unknown) => e);

    abortAllInFlightRequests();
    const secondErr = await secondPromise;
    expect(secondErr).toBeInstanceOf(ApiError);
    expect((secondErr as ApiError).isAborted).toBe(true);
  });
});
