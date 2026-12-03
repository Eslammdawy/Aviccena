export type SessionEndedReason = "logout" | "expired";

export interface SessionSyncMessage {
  type: "session-ended";
  reason: SessionEndedReason;
}

const CHANNEL_NAME = "avicenna-auth-session";

function isSessionSyncMessage(value: unknown): value is SessionSyncMessage {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    candidate.type === "session-ended" &&
    (candidate.reason === "logout" || candidate.reason === "expired")
  );
}

export function broadcastSessionEnded(reason: SessionEndedReason): void {
  if (typeof BroadcastChannel === "undefined") {
    return;
  }

  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    const payload: SessionSyncMessage = { type: "session-ended", reason };
    channel.postMessage(payload);
  } catch {
    // Ignore BroadcastChannel errors in restricted browser contexts.
  } finally {
    channel?.close();
  }
}

export function subscribeSessionSync(
  onMessage: (message: SessionSyncMessage) => void,
): () => void {
  if (typeof BroadcastChannel === "undefined") {
    return () => {};
  }

  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
    const listener = (event: MessageEvent<unknown>): void => {
      if (isSessionSyncMessage(event.data)) {
        onMessage(event.data);
      }
    };
    channel.addEventListener("message", listener);
    return () => {
      channel?.removeEventListener("message", listener);
      channel?.close();
    };
  } catch {
    channel?.close();
    return () => {};
  }
}
