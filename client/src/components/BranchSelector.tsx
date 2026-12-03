import { useBranch } from "../branch/BranchContext";
import { messages } from "../i18n/messages";

export function BranchSelector() {
  const { branches, selectedBranchId, isLoading, selectBranch } = useBranch();

  if (branches.length === 0) {
    return null;
  }

  if (branches.length === 1) {
    const onlyBranch = branches[0];
    if (!onlyBranch) {
      return null;
    }

    return (
      <div className="flex items-center gap-2 text-start">
        <span className="text-xs font-medium text-slate-500">
          {messages.branchSelector.label}
        </span>
        <span
          aria-label={messages.branchSelector.singleBranchAriaLabel}
          data-testid="branch-pill"
          className="inline-flex items-center rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-900"
        >
          <bdi>{onlyBranch.name}</bdi>
        </span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 text-start">
      <label
        htmlFor="branch-selector"
        className="text-xs font-medium text-slate-600"
      >
        {messages.branchSelector.label}
      </label>
      <select
        id="branch-selector"
        value={selectedBranchId === null ? "" : String(selectedBranchId)}
        disabled={isLoading}
        onChange={(event) => {
          const parsed = Number(event.target.value);
          if (Number.isInteger(parsed) && parsed > 0) {
            selectBranch(parsed);
          }
        }}
        className="rounded-lg border border-slate-300 bg-white py-1.5 ps-3 pe-8 text-sm font-medium text-slate-900 shadow-xs outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-200 disabled:cursor-not-allowed disabled:bg-slate-100"
      >
        {selectedBranchId === null ? (
          <option value="">{messages.branchSelector.placeholder}</option>
        ) : null}
        {branches.map((branch) => (
          <option key={branch.id} value={String(branch.id)}>
            {branch.name}
          </option>
        ))}
      </select>
    </div>
  );
}
