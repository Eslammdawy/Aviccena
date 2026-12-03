import { vi } from "vitest";
import type { AuthBranch, AuthenticatedUser } from "../api/types";

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

export interface RecordedFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyText: string | null;
  signal?: AbortSignal;
}

export function makeBranch(id: number, code: string, name: string): AuthBranch {
  return { id, code, name };
}

export function makeUser(
  overrides: Partial<AuthenticatedUser> = {},
): AuthenticatedUser {
  const defaultBranches = [makeBranch(1, "BR1", "Downtown")];
  return {
    id: 1,
    username: "rec1",
    fullName: "Sara Reception",
    role: "receptionist",
    defaultBranchId: 1,
    mustChangePassword: false,
    branches: defaultBranches,
    ...overrides,
  };
}

export type FetchRouteHandler = (
  call: RecordedFetchCall,
) => Promise<Response> | Response;

export function installFetchMock(handler: FetchRouteHandler) {
  const calls: RecordedFetchCall[] = [];

  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      const headers: Record<string, string> = {};
      if (init?.headers) {
        if (init.headers instanceof Headers) {
          init.headers.forEach((value, key) => {
            headers[key.toLowerCase()] = value;
          });
        } else if (Array.isArray(init.headers)) {
          for (const [key, value] of init.headers) {
            headers[key.toLowerCase()] = value;
          }
        } else {
          for (const [key, value] of Object.entries(init.headers)) {
            if (value !== undefined) {
              headers[key.toLowerCase()] = value;
            }
          }
        }
      }

      const bodyText =
        typeof init?.body === "string" ? init.body : null;

      const recorded: RecordedFetchCall = {
        url,
        method,
        headers,
        bodyText,
        signal: init?.signal ?? undefined,
      };
      calls.push(recorded);

      if (init?.signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }

      return await handler(recorded);
    });

  return { calls, mock };
}
