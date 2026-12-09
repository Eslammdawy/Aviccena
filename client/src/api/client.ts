import type { ApiErrorInfo } from "../i18n/messages";
import type { StructuredErrorPayload } from "./types";

export interface ApiErrorOptions {
  status: number;
  code: string;
  serverMessage: string;
  retryAfterSeconds?: number;
  details?: unknown;
  isNetworkError?: boolean;
  isTimeout?: boolean;
  isAborted?: boolean;
}

export class ApiError extends Error implements ApiErrorInfo {
  readonly status: number;
  readonly code: string;
  readonly serverMessage: string;
  readonly retryAfterSeconds?: number;
  readonly details?: unknown;
  readonly isNetworkError: boolean;
  readonly isTimeout: boolean;
  readonly isAborted: boolean;

  constructor(options: ApiErrorOptions) {
    super(options.serverMessage);
    this.name = "ApiError";
    this.status = options.status;
    this.code = options.code;
    this.serverMessage = options.serverMessage;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.details = options.details;
    this.isNetworkError = options.isNetworkError === true;
    this.isTimeout = options.isTimeout === true;
    this.isAborted = options.isAborted === true;
  }
}

export function isAmbiguousTransactionError(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    !err.isAborted &&
    (err.isNetworkError ||
      err.isTimeout ||
      err.status === 408 ||
      err.status >= 500)
  );
}

export interface ApiAuthHandlers {
  onUnauthorized?: () => void;
  onPasswordChangeRequired?: () => void;
  onBranchForbidden?: (branchId?: number) => void;
}

let registeredAuthHandlers: ApiAuthHandlers = {};

let serverClockOffsetMs: number | null = null;

export function getServerCorrectedNowMs(): number | null {
  return serverClockOffsetMs === null ? null : Date.now() + serverClockOffsetMs;
}

export function resetServerClockOffset(): void {
  serverClockOffsetMs = null;
}

export function registerApiAuthHandlers(handlers: ApiAuthHandlers): () => void {
  registeredAuthHandlers = handlers;
  return () => {
    if (registeredAuthHandlers === handlers) {
      registeredAuthHandlers = {};
    }
  };
}

const activeRequestControllers = new Set<AbortController>();

export function abortAllInFlightRequests(): void {
  const controllers = Array.from(activeRequestControllers);
  activeRequestControllers.clear();
  for (const controller of controllers) {
    controller.abort();
  }
}

export interface ApiRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  /**
   * Set true only for login, logout, or public health calls where 401 should
   * not trigger session-expiry redirection.
   */
  skipAuthHandling?: boolean;
  /**
   * Explicit branch id associated with a branch-scoped request so 403 FORBIDDEN
   * responses can trigger branch access refresh.
   */
  scopedBranchId?: number;
  /**
   * Optional client-side timeout in milliseconds. When reached, the request is
   * aborted and throws `ApiError` with `code: "TIMEOUT"` and `isTimeout: true`.
   */
  timeoutMs?: number;
}

export interface ApiBlobRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  signal?: AbortSignal;
  skipAuthHandling?: boolean;
  scopedBranchId?: number;
  timeoutMs?: number;
  accept?: string;
  expectedContentTypePrefix?: string;
}

export interface ApiBlobResponse {
  readonly blob: Blob;
  readonly contentDisposition: string | null;
  readonly contentType: string;
}

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function isAbortLikeError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) {
    return true;
  }
  return err instanceof DOMException && err.name === "AbortError";
}

function syncServerClockFromResponse(response: Response): void {
  const serverDateHeader = response.headers.get("date");
  if (serverDateHeader !== null) {
    const parsedServerMs = Date.parse(serverDateHeader);
    if (Number.isFinite(parsedServerMs)) {
      serverClockOffsetMs = parsedServerMs - Date.now();
    }
  }
}

async function parseJsonIfPresent(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.toLowerCase().includes("application/json");
  if (!isJson || response.status === 204) {
    return null;
  }
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function throwApiErrorForFailedResponse(
  response: Response,
  options: { skipAuthHandling?: boolean; scopedBranchId?: number },
): Promise<never> {
  const parsedBody = await parseJsonIfPresent(response);
  const errorObj = (parsedBody as StructuredErrorPayload | null)?.error;
  const code =
    typeof errorObj?.code === "string" && errorObj.code.length > 0
      ? errorObj.code
      : "UNKNOWN_ERROR";
  const serverMessage =
    typeof errorObj?.message === "string" && errorObj.message.length > 0
      ? errorObj.message
      : response.statusText || "Request failed";
  const retryAfterSeconds = parseRetryAfterSeconds(
    response.headers.get("retry-after"),
  );

  if (!options.skipAuthHandling) {
    if (response.status === 401) {
      registeredAuthHandlers.onUnauthorized?.();
    } else if (
      response.status === 403 &&
      code === "PASSWORD_CHANGE_REQUIRED"
    ) {
      registeredAuthHandlers.onPasswordChangeRequired?.();
    } else if (
      response.status === 403 &&
      code === "FORBIDDEN" &&
      options.scopedBranchId !== undefined
    ) {
      registeredAuthHandlers.onBranchForbidden?.(options.scopedBranchId);
    }
  }

  throw new ApiError({
    status: response.status,
    code,
    serverMessage,
    retryAfterSeconds,
    details: errorObj?.details,
  });
}

async function executeWithRequestLifecycle<T>(
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
  },
  run: (ctx: {
    signal: AbortSignal;
    isTimedOut: () => boolean;
  }) => Promise<T>,
  mapNonApiError?: (err: unknown, ctx: { signal: AbortSignal; timedOut: boolean }) => ApiError,
): Promise<T> {
  const requestController = new AbortController();
  activeRequestControllers.add(requestController);

  const externalSignal = options.signal;
  const onExternalAbort = (): void => {
    requestController.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      requestController.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  if (
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
  ) {
    timeoutId = setTimeout(() => {
      if (!externalSignal?.aborted) {
        timedOut = true;
        requestController.abort();
      }
    }, options.timeoutMs);
  }

  try {
    return await run({
      signal: requestController.signal,
      isTimedOut: () => timedOut,
    });
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }

    if (timedOut) {
      throw new ApiError({
        status: 0,
        code: "TIMEOUT",
        serverMessage: "Request timed out",
        isTimeout: true,
        isAborted: false,
        isNetworkError: false,
      });
    }

    if (isAbortLikeError(err, requestController.signal)) {
      throw new ApiError({
        status: 0,
        code: "ABORTED",
        serverMessage: "Request aborted",
        isAborted: true,
      });
    }

    if (mapNonApiError) {
      throw mapNonApiError(err, { signal: requestController.signal, timedOut });
    }

    throw new ApiError({
      status: 0,
      code: "NETWORK_ERROR",
      serverMessage: "Network error",
      isNetworkError: true,
    });
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    activeRequestControllers.delete(requestController);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const method = options.method ?? "GET";

  return await executeWithRequestLifecycle(options, async ({ signal }) => {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(options.body);
    }

    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers,
      body: serializedBody,
      signal,
    });

    syncServerClockFromResponse(response);

    if (!response.ok) {
      await throwApiErrorForFailedResponse(response, options);
    }

    const parsedBody = await parseJsonIfPresent(response);
    return parsedBody as T;
  });
}

export async function apiBlobRequest(
  path: string,
  options: ApiBlobRequestOptions = {},
): Promise<ApiBlobResponse> {
  const method = options.method ?? "GET";

  return await executeWithRequestLifecycle(
    options,
    async ({ signal, isTimedOut }) => {
      const response = await fetch(path, {
        method,
        credentials: "same-origin",
        headers: {
          Accept: options.accept ?? "text/csv, application/json",
        },
        signal,
      });

      syncServerClockFromResponse(response);

      if (!response.ok) {
        await throwApiErrorForFailedResponse(response, options);
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (
        options.expectedContentTypePrefix &&
        !contentType
          .toLowerCase()
          .startsWith(options.expectedContentTypePrefix.toLowerCase())
      ) {
        throw new ApiError({
          status: response.status,
          code: "TRANSFER_FAILED",
          serverMessage: "Unexpected content type",
        });
      }

      let blob: Blob;
      try {
        blob = await response.blob();
      } catch (err) {
        if (isTimedOut()) {
          throw new ApiError({
            status: 0,
            code: "TIMEOUT",
            serverMessage: "Request timed out",
            isTimeout: true,
            isAborted: false,
            isNetworkError: false,
          });
        }
        if (isAbortLikeError(err, signal)) {
          throw new ApiError({
            status: 0,
            code: "ABORTED",
            serverMessage: "Request aborted",
            isAborted: true,
          });
        }
        throw new ApiError({
          status: 0,
          code: "TRANSFER_FAILED",
          serverMessage: "Transfer failed",
          isNetworkError: false,
        });
      }

      if (isTimedOut()) {
        throw new ApiError({
          status: 0,
          code: "TIMEOUT",
          serverMessage: "Request timed out",
          isTimeout: true,
          isAborted: false,
          isNetworkError: false,
        });
      }

      if (signal.aborted) {
        throw new ApiError({
          status: 0,
          code: "ABORTED",
          serverMessage: "Request aborted",
          isAborted: true,
        });
      }

      return {
        blob,
        contentDisposition: response.headers.get("content-disposition"),
        contentType,
      };
    },
  );
}
