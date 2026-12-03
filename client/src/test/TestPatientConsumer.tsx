import { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import {
  useWorkspaceData,
  useWorkspaceSlice,
} from "../workspace/WorkspaceDataContext";

export interface TestPatientConsumerProps {
  onCleanup?: (info: { userId: number; branchId: number }) => void;
}

export function TestPatientConsumer({ onCleanup }: TestPatientConsumerProps) {
  const { userId, branchId, registerCleanup, runScopedRequest } =
    useWorkspaceData();
  const [patientNote, setPatientNote] = useWorkspaceSlice<string>(
    "patientNote",
    "",
  );
  const [branchPayload, setBranchPayload] = useWorkspaceSlice<string>(
    "branchPayload",
    "",
  );
  const [requestStatus, setRequestStatus] = useState<string>("idle");

  useEffect(() => {
    return registerCleanup(() => {
      onCleanup?.({ userId, branchId });
    });
  }, [branchId, onCleanup, registerCleanup, userId]);

  const handleLoadBranchData = async (): Promise<void> => {
    setRequestStatus("loading");
    try {
      const result = await runScopedRequest(async (signal) => {
        return await apiRequest<{ label: string }>(
          `/api/test-branch-data?branchId=${branchId}`,
          {
            method: "GET",
            signal,
            scopedBranchId: branchId,
          },
        );
      });

      if (result.ok) {
        setBranchPayload(result.data.label);
        setRequestStatus("loaded");
      } else {
        setRequestStatus("stale-ignored");
      }
    } catch {
      setRequestStatus("error");
    }
  };

  const handleProtectedCall = async (): Promise<void> => {
    try {
      await apiRequest("/api/test-protected", {
        method: "GET",
        scopedBranchId: branchId,
      });
    } catch {
      // Handled by global API auth/branch interceptors.
    }
  };

  return (
    <section
      data-testid="test-patient-consumer"
      className="rounded-xl border border-slate-200 bg-white p-4 text-start"
    >
      <div data-testid="workspace-ids">
        user:{userId}-branch:{branchId}
      </div>

      <div className="mt-2">
        <bdi data-testid="mixed-patient-name">أحمد Mohamed</bdi>
        <span dir="ltr" data-testid="patient-phone" className="ms-2">
          01012345678
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label htmlFor="test-patient-note" className="text-xs font-medium">
          Patient note
        </label>
        <input
          id="test-patient-note"
          dir="auto"
          value={patientNote}
          onChange={(event) => setPatientNote(event.target.value)}
          className="rounded border border-slate-300 px-2 py-1 text-sm"
        />
        <span data-testid="stored-patient-note">{patientNote}</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleLoadBranchData()}
          className="rounded border border-slate-300 px-2 py-1 text-xs"
        >
          Fetch Branch Data
        </button>
        <button
          type="button"
          onClick={() => void handleProtectedCall()}
          className="rounded border border-slate-300 px-2 py-1 text-xs"
        >
          Trigger Protected Call
        </button>
        <span data-testid="branch-payload">{branchPayload}</span>
        <span data-testid="request-status">{requestStatus}</span>
      </div>
    </section>
  );
}
