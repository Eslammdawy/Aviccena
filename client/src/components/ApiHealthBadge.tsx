import { useCallback, useEffect, useRef, useState } from "react";
import { getHealth } from "../api/auth";
import { messages } from "../i18n/messages";

type HealthState = "connected" | "disconnected";

const HEALTH_TIMEOUT_MS = 5000;

const HEALTH_STYLES: Record<HealthState, string> = {
  connected: "border-emerald-200 bg-emerald-50 text-emerald-800",
  disconnected: "border-rose-200 bg-rose-50 text-rose-800",
};

export function ApiHealthBadge() {
  const [health, setHealth] = useState<HealthState>("disconnected");
  const abortRef = useRef<AbortController | null>(null);

  const checkHealth = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const timeoutId = window.setTimeout(() => {
      controller.abort();
    }, HEALTH_TIMEOUT_MS);

    try {
      const data = await getHealth(controller.signal);
      if (abortRef.current !== controller || controller.signal.aborted) {
        return;
      }
      if (data.status === "ok" && data.database === "connected") {
        setHealth("connected");
      } else {
        setHealth("disconnected");
      }
    } catch {
      if (abortRef.current !== controller) {
        return;
      }
      setHealth("disconnected");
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
    <div className="flex items-center gap-1.5 text-start">
      <span className="text-xs text-slate-500">{messages.health.label}:</span>
      <span
        role="status"
        aria-live="polite"
        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${HEALTH_STYLES[health]}`}
      >
        {health === "connected"
          ? messages.health.connected
          : messages.health.disconnected}
      </span>
    </div>
  );
}
