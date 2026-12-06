import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiRequest, isAmbiguousTransactionError } from "./client";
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
