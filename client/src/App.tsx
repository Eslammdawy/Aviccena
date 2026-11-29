import { useCallback, useEffect, useRef, useState } from "react";

type ConnectionStatus = "loading" | "connected" | "disconnected";

interface HealthResponse {
  status?: unknown;
  database?: unknown;
}

const HEALTH_TIMEOUT_MS = 5000;

const STATUS_LABELS: Record<ConnectionStatus, string> = {
  loading: "Loading",
  connected: "Connected",
  disconnected: "Disconnected",
};

const STATUS_STYLES: Record<ConnectionStatus, string> = {
  loading: "border-amber-200 bg-amber-50 text-amber-800",
  connected: "border-emerald-200 bg-emerald-50 text-emerald-800",
  disconnected: "border-rose-200 bg-rose-50 text-rose-800",
};

export function App() {
  const [status, setStatus] = useState<ConnectionStatus>("loading");
  const abortRef = useRef<AbortController | null>(null);

  const checkHealth = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    let didTimeout = false;
    const timeoutId = window.setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, HEALTH_TIMEOUT_MS);

    setStatus("loading");

    try {
      const response = await fetch("/api/health", {
        signal: controller.signal,
      });

      if (abortRef.current !== controller) {
        return;
      }

      if (!response.ok) {
        setStatus("disconnected");
        return;
      }

      const data = (await response.json()) as HealthResponse;
      if (abortRef.current !== controller) {
        return;
      }

      if (data.status === "ok" && data.database === "connected") {
        setStatus("connected");
      } else {
        setStatus("disconnected");
      }
    } catch {
      if (abortRef.current !== controller) {
        return;
      }
      if (!didTimeout && controller.signal.aborted) {
        return;
      }
      setStatus("disconnected");
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, []);

  useEffect(() => {
    void checkHealth();
    return () => {
      abortRef.current?.abort();
    };
  }, [checkHealth]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
      <section className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm text-start">
        <h1 className="text-xl font-semibold text-slate-900">
          Avicenna Polyclinics
        </h1>
        <div className="mt-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-600">API Status:</span>
            <span
              role="status"
              aria-live="polite"
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}
            >
              {STATUS_LABELS[status]}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void checkHealth()}
            disabled={status === "loading"}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Retry
          </button>
        </div>
      </section>
    </main>
  );
}
