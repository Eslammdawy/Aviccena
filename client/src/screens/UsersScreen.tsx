import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import type {
  AuthBranch,
  ManagedUser,
  UserDetailResponse,
  UserRole,
} from "../api/types";
import {
  createUserRequest,
  deactivateUserRequest,
  getUserForEdit,
  listUsers,
  reactivateUserRequest,
  resetUserPasswordRequest,
  updateUserRequest,
} from "../api/users";
import { useAuth } from "../auth/AuthContext";
import { useBranch } from "../branch/BranchContext";
import { ModalDialog } from "../components/ModalDialog";
import { TemporaryPasswordDialog } from "../components/TemporaryPasswordDialog";
import { mapApiErrorToMessage, messages } from "../i18n/messages";

type RoleFilter = "all" | UserRole;
type StatusFilter = "all" | "active" | "inactive";

interface PageBanner {
  tone: "success" | "neutral" | "error";
  text: string;
}

interface TempPasswordState {
  username: string;
  temporaryPassword: string;
}

type ConfirmActionState =
  | { kind: "deactivate"; user: ManagedUser }
  | { kind: "reactivate"; user: ManagedUser }
  | null;

function resolveBranchName(
  branchId: number | null,
  branches: readonly AuthBranch[],
): string | null {
  if (branchId === null) {
    return null;
  }
  return branches.find((branch) => branch.id === branchId)?.name ?? null;
}

function toggleBranchInList(
  list: readonly number[],
  branchId: number,
  checked: boolean,
): number[] {
  const next = new Set(list);
  if (checked) {
    next.add(branchId);
  } else {
    next.delete(branchId);
  }
  return Array.from(next).sort((a, b) => a - b);
}

export function UsersScreen() {
  const { user: currentUser, checkSessionNow } = useAuth();
  const { branches } = useBranch();

  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [isLoadingUsers, setIsLoadingUsers] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<PageBanner | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  // Create modal state
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createUsername, setCreateUsername] = useState("");
  const [createFullName, setCreateFullName] = useState("");
  const [createRole, setCreateRole] = useState<UserRole>("receptionist");
  const [createDefaultBranchId, setCreateDefaultBranchId] = useState<
    number | null
  >(null);
  const [createBranchIds, setCreateBranchIds] = useState<number[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreateSubmitting, setIsCreateSubmitting] = useState(false);

  // Edit modal state
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [editDetail, setEditDetail] = useState<UserDetailResponse | null>(null);
  const [isEditLoading, setIsEditLoading] = useState(false);
  const [editLoadError, setEditLoadError] = useState<string | null>(null);
  const [editFullName, setEditFullName] = useState("");
  const [editRole, setEditRole] = useState<UserRole>("receptionist");
  const [editDefaultBranchId, setEditDefaultBranchId] = useState<number | null>(
    null,
  );
  const [editBranchIds, setEditBranchIds] = useState<number[]>([]);
  const [confirmMembershipReview, setConfirmMembershipReview] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [isEditSubmitting, setIsEditSubmitting] = useState(false);

  // Confirm deactivate/reactivate modal state
  const [confirmAction, setConfirmAction] = useState<ConfirmActionState>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [isConfirmSubmitting, setIsConfirmSubmitting] = useState(false);

  // Reset password action state
  const [resettingUserId, setResettingUserId] = useState<number | null>(null);

  // One-time temporary password dialog state
  const [tempPasswordState, setTempPasswordState] =
    useState<TempPasswordState | null>(null);

  const loadUsersList = useCallback(async (signal?: AbortSignal) => {
    setIsLoadingUsers(true);
    setLoadError(null);
    try {
      const list = await listUsers(signal);
      if (signal?.aborted) {
        return;
      }
      setUsers(list);
      setIsLoadingUsers(false);
    } catch (err) {
      if (signal?.aborted || (err instanceof ApiError && err.isAborted)) {
        return;
      }
      setIsLoadingUsers(false);
      setLoadError(
        err instanceof ApiError
          ? mapApiErrorToMessage(err)
          : messages.errors.UNKNOWN_ERROR,
      );
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadUsersList(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadUsersList]);

  const activeManagerCount = useMemo(
    () =>
      users.filter((item) => item.role === "manager" && item.active).length,
    [users],
  );

  const filteredUsers = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    return users.filter((item) => {
      if (roleFilter !== "all" && item.role !== roleFilter) {
        return false;
      }
      if (statusFilter === "active" && !item.active) {
        return false;
      }
      if (statusFilter === "inactive" && item.active) {
        return false;
      }
      if (needle.length > 0) {
        const matchesName = item.fullName.toLowerCase().includes(needle);
        const matchesUsername = item.username.toLowerCase().includes(needle);
        if (!matchesName && !matchesUsername) {
          return false;
        }
      }
      return true;
    });
  }, [roleFilter, searchQuery, statusFilter, users]);

  const openCreateModal = (): void => {
    const initialBranchId = branches[0]?.id ?? null;
    setCreateUsername("");
    setCreateFullName("");
    setCreateRole("receptionist");
    setCreateDefaultBranchId(initialBranchId);
    setCreateBranchIds(initialBranchId !== null ? [initialBranchId] : []);
    setCreateError(null);
    setIsCreateOpen(true);
  };

  const closeCreateModal = (): void => {
    if (isCreateSubmitting) {
      return;
    }
    setIsCreateOpen(false);
    setCreateError(null);
  };

  const handleCreateRoleChange = (nextRole: UserRole): void => {
    setCreateRole(nextRole);
    setCreateError(null);
    if (nextRole === "manager") {
      setCreateDefaultBranchId(null);
      setCreateBranchIds([]);
    } else {
      const fallbackBranchId = branches[0]?.id ?? null;
      setCreateDefaultBranchId(fallbackBranchId);
      setCreateBranchIds(fallbackBranchId !== null ? [fallbackBranchId] : []);
    }
  };

  const handleCreateDefaultBranchChange = (nextId: number | null): void => {
    setCreateDefaultBranchId(nextId);
    if (createRole === "receptionist" && nextId !== null) {
      setCreateBranchIds((prev) => toggleBranchInList(prev, nextId, true));
    }
  };

  const handleCreateSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (isCreateSubmitting) {
      return;
    }

    const trimmedUsername = createUsername.trim();
    const trimmedFullName = createFullName.trim();
    if (trimmedUsername.length === 0) {
      setCreateError(messages.users.validation.usernameRequired);
      return;
    }
    if (trimmedFullName.length === 0) {
      setCreateError(messages.users.validation.fullNameRequired);
      return;
    }
    if (createRole === "receptionist") {
      if (createDefaultBranchId === null) {
        setCreateError(messages.users.validation.defaultBranchRequired);
        return;
      }
      if (createBranchIds.length === 0) {
        setCreateError(messages.users.validation.branchMembershipsRequired);
        return;
      }
      if (!createBranchIds.includes(createDefaultBranchId)) {
        setCreateError(messages.users.validation.defaultBranchMustBeMember);
        return;
      }
    }

    setIsCreateSubmitting(true);
    setCreateError(null);
    try {
      const result = await createUserRequest({
        username: trimmedUsername,
        fullName: trimmedFullName,
        role: createRole,
        defaultBranchId: createDefaultBranchId,
        ...(createRole === "receptionist"
          ? { branchIds: createBranchIds }
          : {}),
      });
      setIsCreateOpen(false);
      setBanner({
        tone: "success",
        text: messages.users.notices.userCreated,
      });
      setTempPasswordState({
        username: result.user.username,
        temporaryPassword: result.temporaryPassword,
      });
      await loadUsersList();
    } catch (err) {
      if (err instanceof ApiError) {
        setCreateError(mapApiErrorToMessage(err));
        if (err.status === 409) {
          void loadUsersList();
        }
      } else {
        setCreateError(messages.errors.UNKNOWN_ERROR);
      }
    } finally {
      setIsCreateSubmitting(false);
    }
  };

  const hydrateEditFormFromDetail = useCallback((detail: UserDetailResponse) => {
    setEditDetail(detail);
    setEditFullName(detail.user.fullName);
    setEditRole(detail.user.role);
    setEditDefaultBranchId(detail.user.defaultBranchId);
    setEditBranchIds(detail.user.branches.map((branch) => branch.id));
    setConfirmMembershipReview(false);
  }, []);

  const fetchEditDetail = useCallback(
    async (userId: number) => {
      setIsEditLoading(true);
      setEditLoadError(null);
      try {
        const detail = await getUserForEdit(userId);
        hydrateEditFormFromDetail(detail);
      } catch (err) {
        setEditLoadError(
          err instanceof ApiError
            ? mapApiErrorToMessage(err)
            : messages.errors.UNKNOWN_ERROR,
        );
      } finally {
        setIsEditLoading(false);
      }
    },
    [hydrateEditFormFromDetail],
  );

  const openEditModal = (targetUser: ManagedUser): void => {
    setEditingUserId(targetUser.id);
    setEditDetail(null);
    setEditError(null);
    setEditLoadError(null);
    setEditFullName(targetUser.fullName);
    setEditRole(targetUser.role);
    setEditDefaultBranchId(targetUser.defaultBranchId);
    setEditBranchIds(targetUser.branches.map((branch) => branch.id));
    setConfirmMembershipReview(false);
    void fetchEditDetail(targetUser.id);
  };

  const closeEditModal = (): void => {
    if (isEditSubmitting) {
      return;
    }
    setEditingUserId(null);
    setEditDetail(null);
    setEditError(null);
    setEditLoadError(null);
    setConfirmMembershipReview(false);
  };

  const handleEditRoleChange = (nextRole: UserRole): void => {
    setEditRole(nextRole);
    setEditError(null);
    setConfirmMembershipReview(false);
    if (!editDetail) {
      return;
    }

    if (nextRole === "receptionist") {
      if (editDetail.user.role === "manager") {
        const preservedIds = editDetail.review.preservedBranches.map(
          (branch) => branch.id,
        );
        const initialChecked =
          preservedIds.length > 0
            ? preservedIds
            : editDetail.user.defaultBranchId !== null
              ? [editDetail.user.defaultBranchId]
              : [];
        setEditBranchIds(initialChecked);
        if (
          editDetail.user.defaultBranchId !== null &&
          initialChecked.includes(editDetail.user.defaultBranchId)
        ) {
          setEditDefaultBranchId(editDetail.user.defaultBranchId);
        } else {
          setEditDefaultBranchId(initialChecked[0] ?? null);
        }
      } else {
        const currentIds = editDetail.user.branches.map((branch) => branch.id);
        setEditBranchIds(currentIds);
        setEditDefaultBranchId(editDetail.user.defaultBranchId);
      }
    } else {
      setEditBranchIds([]);
    }
  };

  const handleEditBranchCheckboxToggle = (
    branchId: number,
    checked: boolean,
  ): void => {
    setEditError(null);
    const isDemotion =
      editDetail?.user.role === "manager" && editRole === "receptionist";

    if (!isDemotion && !checked && branchId === editDefaultBranchId) {
      return;
    }

    const nextIds = toggleBranchInList(editBranchIds, branchId, checked);
    setEditBranchIds(nextIds);

    if (isDemotion) {
      if (!checked && editDefaultBranchId === branchId) {
        setEditDefaultBranchId(nextIds[0] ?? null);
      } else if (checked && editDefaultBranchId === null) {
        setEditDefaultBranchId(branchId);
      }
    }
  };

  const handleEditDefaultBranchChange = (nextId: number | null): void => {
    setEditDefaultBranchId(nextId);
    setEditError(null);
    if (editRole === "receptionist" && nextId !== null) {
      setEditBranchIds((prev) => toggleBranchInList(prev, nextId, true));
    }
  };

  const handleEditSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (isEditSubmitting || !editDetail || editingUserId === null) {
      return;
    }

    const isSelf = currentUser?.id === editDetail.user.id;
    const isDemotion =
      editDetail.user.role === "manager" && editRole === "receptionist";
    const trimmedName = editFullName.trim();

    if (trimmedName.length === 0) {
      setEditError(messages.users.validation.fullNameRequired);
      return;
    }

    if (editRole === "receptionist") {
      if (editDefaultBranchId === null) {
        setEditError(messages.users.validation.defaultBranchRequired);
        return;
      }
      if (editBranchIds.length === 0) {
        setEditError(messages.users.validation.branchMembershipsRequired);
        return;
      }
      if (!editBranchIds.includes(editDefaultBranchId)) {
        setEditError(messages.users.validation.defaultBranchMustBeMember);
        return;
      }
      if (isDemotion && !confirmMembershipReview) {
        setEditError(messages.users.editModal.confirmReviewRequiredError);
        return;
      }
    }

    setIsEditSubmitting(true);
    setEditError(null);

    try {
      await updateUserRequest(editingUserId, {
        fullName: trimmedName,
        defaultBranchId: editDefaultBranchId,
        ...(!isSelf ? { role: editRole } : {}),
        ...(!isSelf && editRole === "receptionist"
          ? { branchIds: editBranchIds }
          : {}),
        ...(isDemotion
          ? {
              confirmMembershipReview: true,
              reviewVersion: editDetail.review.reviewVersion,
            }
          : {}),
      });

      setEditingUserId(null);
      setEditDetail(null);
      setConfirmMembershipReview(false);
      setBanner({
        tone: "success",
        text: messages.users.notices.userUpdated,
      });

      if (isSelf) {
        await checkSessionNow();
      }
      await loadUsersList();
    } catch (err) {
      if (err instanceof ApiError) {
        setEditError(mapApiErrorToMessage(err));
        if (err.status === 409) {
          void loadUsersList();
          if (err.code === "STALE_REVIEW") {
            setConfirmMembershipReview(false);
            try {
              const refreshedDetail = await getUserForEdit(editingUserId);
              setEditDetail(refreshedDetail);
              if (editRole === "receptionist") {
                const preservedIds = refreshedDetail.review.preservedBranches.map(
                  (branch) => branch.id,
                );
                setEditBranchIds(preservedIds);
                setEditDefaultBranchId(
                  refreshedDetail.user.defaultBranchId !== null &&
                    preservedIds.includes(refreshedDetail.user.defaultBranchId)
                    ? refreshedDetail.user.defaultBranchId
                    : (preservedIds[0] ?? null),
                );
              }
            } catch {
              // Keep existing error message visible if detail refresh fails.
            }
          }
        }
      } else {
        setEditError(messages.errors.UNKNOWN_ERROR);
      }
    } finally {
      setIsEditSubmitting(false);
    }
  };

  const handleResetPassword = async (targetUser: ManagedUser): Promise<void> => {
    if (resettingUserId !== null) {
      return;
    }
    setResettingUserId(targetUser.id);
    setBanner(null);

    try {
      const result = await resetUserPasswordRequest(targetUser.id);
      setBanner({
        tone: "success",
        text: messages.users.notices.passwordReset,
      });
      setTempPasswordState({
        username: result.user.username,
        temporaryPassword: result.temporaryPassword,
      });
      await loadUsersList();
    } catch (err) {
      if (err instanceof ApiError) {
        setBanner({
          tone: "error",
          text: mapApiErrorToMessage(err),
        });
        if (err.status === 409) {
          void loadUsersList();
        }
      } else {
        setBanner({
          tone: "error",
          text: messages.errors.UNKNOWN_ERROR,
        });
      }
    } finally {
      setResettingUserId(null);
    }
  };

  const openConfirmModal = (
    kind: "deactivate" | "reactivate",
    targetUser: ManagedUser,
  ): void => {
    setConfirmAction({ kind, user: targetUser });
    setConfirmError(null);
  };

  const closeConfirmModal = (): void => {
    if (isConfirmSubmitting) {
      return;
    }
    setConfirmAction(null);
    setConfirmError(null);
  };

  const handleConfirmSubmit = async (): Promise<void> => {
    if (!confirmAction || isConfirmSubmitting) {
      return;
    }

    setIsConfirmSubmitting(true);
    setConfirmError(null);

    try {
      if (confirmAction.kind === "deactivate") {
        await deactivateUserRequest(confirmAction.user.id);
        setConfirmAction(null);
        setBanner({
          tone: "success",
          text: messages.users.notices.userDeactivated,
        });
        await loadUsersList();
      } else {
        const result = await reactivateUserRequest(confirmAction.user.id);
        setConfirmAction(null);
        setBanner({
          tone: "success",
          text: messages.users.notices.userReactivated,
        });
        setTempPasswordState({
          username: result.user.username,
          temporaryPassword: result.temporaryPassword,
        });
        await loadUsersList();
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (
          err.code === "ALREADY_INACTIVE" ||
          err.code === "ALREADY_ACTIVE"
        ) {
          setConfirmAction(null);
          setConfirmError(null);
          setBanner({
            tone: "neutral",
            text: mapApiErrorToMessage(err),
          });
          await loadUsersList();
        } else {
          setConfirmError(mapApiErrorToMessage(err));
          if (err.status === 409) {
            void loadUsersList();
          }
        }
      } else {
        setConfirmError(messages.errors.UNKNOWN_ERROR);
      }
    } finally {
      setIsConfirmSubmitting(false);
    }
  };

  const handleAcknowledgeTempPassword = (): void => {
    setTempPasswordState(null);
  };

  const isEditingSelf =
    editDetail !== null && currentUser?.id === editDetail.user.id;
  const isEditDemotion =
    editDetail !== null &&
    editDetail.user.role === "manager" &&
    editRole === "receptionist";

  const demotionDefaultOptions = useMemo(
    () => branches.filter((branch) => editBranchIds.includes(branch.id)),
    [branches, editBranchIds],
  );

  return (
    <section className="space-y-4 text-start">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {messages.users.pageTitle}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {messages.users.pageSubtitle}
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
        >
          {messages.users.createButton}
        </button>
      </div>

      {banner ? (
        <div
          role={banner.tone === "error" ? "alert" : "status"}
          aria-live="polite"
          className={
            banner.tone === "success"
              ? "flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
              : banner.tone === "neutral"
                ? "flex items-center justify-between gap-3 rounded-lg border border-slate-300 bg-slate-100 px-4 py-3 text-sm text-slate-800"
                : "flex items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
          }
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="shrink-0 rounded-md border border-current/20 bg-white px-2.5 py-1 text-xs font-medium hover:bg-slate-50"
          >
            {messages.app.dismiss}
          </button>
        </div>
      ) : null}

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label
              htmlFor="users-search"
              className="block text-xs font-medium text-slate-600"
            >
              {messages.users.searchLabel}
            </label>
            <input
              id="users-search"
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={messages.users.searchPlaceholder}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="users-role-filter"
              className="block text-xs font-medium text-slate-600"
            >
              {messages.users.roleFilterLabel}
            </label>
            <select
              id="users-role-filter"
              value={roleFilter}
              onChange={(event) =>
                setRoleFilter(event.target.value as RoleFilter)
              }
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            >
              <option value="all">{messages.users.filterAll}</option>
              <option value="manager">{messages.roles.manager}</option>
              <option value="receptionist">
                {messages.roles.receptionist}
              </option>
            </select>
          </div>

          <div>
            <label
              htmlFor="users-status-filter"
              className="block text-xs font-medium text-slate-600"
            >
              {messages.users.statusFilterLabel}
            </label>
            <select
              id="users-status-filter"
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as StatusFilter)
              }
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            >
              <option value="all">{messages.users.filterAll}</option>
              <option value="active">{messages.users.statusActive}</option>
              <option value="inactive">{messages.users.statusInactive}</option>
            </select>
          </div>
        </div>
      </div>

      {loadError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"
        >
          <span>
            {messages.users.loadError} {loadError}
          </span>
          <button
            type="button"
            onClick={() => void loadUsersList()}
            className="shrink-0 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100"
          >
            {messages.app.retry}
          </button>
        </div>
      ) : isLoadingUsers && users.length === 0 ? (
        <div
          role="status"
          className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-xs"
        >
          {messages.users.loadingUsers}
        </div>
      ) : filteredUsers.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-xs">
          {messages.users.emptyState}
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs md:block">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th scope="col" className="px-4 py-3 text-start">
                    {messages.users.columns.fullName}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {messages.users.columns.username}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {messages.users.columns.role}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {messages.users.columns.defaultBranch}
                  </th>
                  <th scope="col" className="px-4 py-3 text-start">
                    {messages.users.columns.status}
                  </th>
                  <th scope="col" className="px-4 py-3 text-end">
                    {messages.users.columns.actions}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredUsers.map((item) => {
                  const isSelf = currentUser?.id === item.id;
                  const isSoleActiveManager =
                    item.role === "manager" &&
                    item.active &&
                    activeManagerCount <= 1;
                  const resetDisabled =
                    isSelf || !item.active || resettingUserId === item.id;
                  const deactivateDisabled = isSelf || isSoleActiveManager;
                  const defaultBranchName = resolveBranchName(
                    item.defaultBranchId,
                    branches,
                  );

                  const rowHint = isSelf
                    ? messages.users.hints.selfAction
                    : !item.active
                      ? messages.users.hints.inactiveReset
                      : isSoleActiveManager
                        ? messages.users.hints.lastManager
                        : null;

                  return (
                    <tr
                      key={item.id}
                      data-testid={`user-row-${item.id}`}
                      className="align-top"
                    >
                      <td className="px-4 py-3 font-medium text-slate-900">
                        <div className="flex flex-wrap items-center gap-2">
                          <bdi dir="auto">{item.fullName}</bdi>
                          {isSelf ? (
                            <span className="rounded-full bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800">
                              {messages.users.youBadge}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <span dir="ltr">{item.username}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                          {messages.roles[item.role]}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {defaultBranchName ? (
                          <bdi dir="auto">{defaultBranchName}</bdi>
                        ) : (
                          <span className="text-slate-500">
                            {messages.users.noDefaultBranch}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          <span
                            className={
                              item.active
                                ? "rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800"
                                : "rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600"
                            }
                          >
                            {item.active
                              ? messages.users.statusActive
                              : messages.users.statusInactive}
                          </span>
                          {item.mustChangePassword ? (
                            <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                              {messages.users.mustChangePasswordBadge}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-end">
                        <div className="flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => openEditModal(item)}
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            {messages.users.actions.edit}
                          </button>
                          <button
                            type="button"
                            disabled={resetDisabled}
                            title={
                              isSelf
                                ? messages.users.hints.selfPasswordHint
                                : !item.active
                                  ? messages.users.hints.inactiveReset
                                  : undefined
                            }
                            onClick={() => void handleResetPassword(item)}
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {messages.users.actions.resetPassword}
                          </button>
                          {item.active ? (
                            <button
                              type="button"
                              disabled={deactivateDisabled}
                              title={
                                isSelf
                                  ? messages.users.hints.selfAction
                                  : isSoleActiveManager
                                    ? messages.users.hints.lastManager
                                    : undefined
                              }
                              onClick={() =>
                                openConfirmModal("deactivate", item)
                              }
                              className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {messages.users.actions.deactivate}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                openConfirmModal("reactivate", item)
                              }
                              className="rounded-md border border-teal-300 bg-white px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-teal-50"
                            >
                              {messages.users.actions.reactivate}
                            </button>
                          )}
                        </div>
                        {rowHint ? (
                          <p className="mt-1 text-xs text-slate-500">
                            {rowHint}
                          </p>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="space-y-3 md:hidden">
            {filteredUsers.map((item) => {
              const isSelf = currentUser?.id === item.id;
              const isSoleActiveManager =
                item.role === "manager" &&
                item.active &&
                activeManagerCount <= 1;
              const resetDisabled =
                isSelf || !item.active || resettingUserId === item.id;
              const deactivateDisabled = isSelf || isSoleActiveManager;
              const defaultBranchName = resolveBranchName(
                item.defaultBranchId,
                branches,
              );
              const rowHint = isSelf
                ? messages.users.hints.selfAction
                : !item.active
                  ? messages.users.hints.inactiveReset
                  : isSoleActiveManager
                    ? messages.users.hints.lastManager
                    : null;

              return (
                <article
                  key={item.id}
                  data-testid={`user-card-${item.id}`}
                  className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                        <bdi dir="auto">{item.fullName}</bdi>
                        {isSelf ? (
                          <span className="rounded-full bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800">
                            {messages.users.youBadge}
                          </span>
                        ) : null}
                      </div>
                      <div dir="ltr" className="text-xs text-slate-600">
                        {item.username}
                      </div>
                    </div>
                    <span
                      className={
                        item.active
                          ? "rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800"
                          : "rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600"
                      }
                    >
                      {item.active
                        ? messages.users.statusActive
                        : messages.users.statusInactive}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2 text-xs text-slate-700">
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium">
                      {messages.roles[item.role]}
                    </span>
                    <span>
                      {defaultBranchName ? (
                        <bdi dir="auto">{defaultBranchName}</bdi>
                      ) : (
                        messages.users.noDefaultBranch
                      )}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      {messages.users.actions.edit}
                    </button>
                    <button
                      type="button"
                      disabled={resetDisabled}
                      onClick={() => void handleResetPassword(item)}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {messages.users.actions.resetPassword}
                    </button>
                    {item.active ? (
                      <button
                        type="button"
                        disabled={deactivateDisabled}
                        onClick={() => openConfirmModal("deactivate", item)}
                        className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {messages.users.actions.deactivate}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openConfirmModal("reactivate", item)}
                        className="rounded-md border border-teal-300 bg-white px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-teal-50"
                      >
                        {messages.users.actions.reactivate}
                      </button>
                    )}
                  </div>

                  {rowHint ? (
                    <p className="text-xs text-slate-500">{rowHint}</p>
                  ) : null}
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* Create User Modal */}
      <ModalDialog
        isOpen={isCreateOpen}
        title={messages.users.createModal.title}
        titleId="create-user-modal-title"
        onClose={closeCreateModal}
        isBusy={isCreateSubmitting}
      >
        <form onSubmit={(event) => void handleCreateSubmit(event)} className="space-y-4">
          {createError ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
            >
              {createError}
            </div>
          ) : null}

          <div>
            <label
              htmlFor="create-username"
              className="block text-sm font-medium text-slate-700"
            >
              {messages.users.fields.username}
            </label>
            <input
              id="create-username"
              type="text"
              dir="ltr"
              value={createUsername}
              onChange={(event) => setCreateUsername(event.target.value)}
              disabled={isCreateSubmitting}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="create-fullname"
              className="block text-sm font-medium text-slate-700"
            >
              {messages.users.fields.fullName}
            </label>
            <input
              id="create-fullname"
              type="text"
              dir="auto"
              value={createFullName}
              onChange={(event) => setCreateFullName(event.target.value)}
              disabled={isCreateSubmitting}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="create-role"
              className="block text-sm font-medium text-slate-700"
            >
              {messages.users.fields.role}
            </label>
            <select
              id="create-role"
              value={createRole}
              onChange={(event) =>
                handleCreateRoleChange(event.target.value as UserRole)
              }
              disabled={isCreateSubmitting}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            >
              <option value="receptionist">
                {messages.roles.receptionist}
              </option>
              <option value="manager">{messages.roles.manager}</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="create-default-branch"
              className="block text-sm font-medium text-slate-700"
            >
              {messages.users.fields.defaultBranch}
            </label>
            <select
              id="create-default-branch"
              value={createDefaultBranchId ?? ""}
              onChange={(event) => {
                const raw = event.target.value;
                handleCreateDefaultBranchChange(raw === "" ? null : Number(raw));
              }}
              disabled={isCreateSubmitting}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            >
              {createRole === "manager" ? (
                <option value="">{messages.users.fields.noneBranchOption}</option>
              ) : (
                <option value="">
                  {messages.users.fields.selectBranchPlaceholder}
                </option>
              )}
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}
                </option>
              ))}
            </select>
          </div>

          {createRole === "receptionist" ? (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-slate-700">
                {messages.users.fields.branchMemberships}
              </legend>
              <div className="space-y-1.5 rounded-lg border border-slate-200 p-3">
                {branches.map((branch) => {
                  const checked = createBranchIds.includes(branch.id);
                  const isDefault = createDefaultBranchId === branch.id;
                  return (
                    <label
                      key={branch.id}
                      className="flex items-center gap-2 text-sm text-slate-700"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isCreateSubmitting || isDefault}
                        onChange={(event) =>
                          setCreateBranchIds((prev) =>
                            toggleBranchInList(
                              prev,
                              branch.id,
                              event.target.checked,
                            ),
                          )
                        }
                        className="rounded border-slate-300 text-teal-700"
                      />
                      <bdi dir="auto">{branch.name}</bdi>
                      {isDefault ? (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                          {messages.users.fields.defaultBranchTag}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={isCreateSubmitting}
              onClick={closeCreateModal}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {messages.app.cancel}
            </button>
            <button
              type="submit"
              disabled={isCreateSubmitting}
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isCreateSubmitting
                ? messages.users.createModal.submitting
                : messages.users.createModal.submit}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Edit User Modal */}
      <ModalDialog
        isOpen={editingUserId !== null}
        title={messages.users.editModal.title}
        titleId="edit-user-modal-title"
        onClose={closeEditModal}
        isBusy={isEditSubmitting}
      >
        {isEditLoading && !editDetail ? (
          <p role="status" className="text-sm text-slate-600">
            {messages.users.editModal.loadingDetails}
          </p>
        ) : editLoadError && !editDetail ? (
          <div className="space-y-4">
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
            >
              {editLoadError}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={closeEditModal}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                {messages.app.cancel}
              </button>
            </div>
          </div>
        ) : editDetail ? (
          <form onSubmit={(event) => void handleEditSubmit(event)} className="space-y-4">
            {editError ? (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
              >
                {editError}
              </div>
            ) : null}

            <div>
              <label
                htmlFor="edit-username"
                className="block text-sm font-medium text-slate-700"
              >
                {messages.users.fields.username}
              </label>
              <input
                id="edit-username"
                type="text"
                dir="ltr"
                readOnly
                value={editDetail.user.username}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-600"
              />
              <p className="mt-1 text-xs text-slate-500">
                {messages.users.editModal.usernameReadonlyHint}
              </p>
            </div>

            <div>
              <label
                htmlFor="edit-fullname"
                className="block text-sm font-medium text-slate-700"
              >
                {messages.users.fields.fullName}
              </label>
              <input
                id="edit-fullname"
                type="text"
                dir="auto"
                value={editFullName}
                onChange={(event) => setEditFullName(event.target.value)}
                disabled={isEditSubmitting}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="edit-role"
                className="block text-sm font-medium text-slate-700"
              >
                {messages.users.fields.role}
              </label>
              <select
                id="edit-role"
                value={editRole}
                onChange={(event) =>
                  handleEditRoleChange(event.target.value as UserRole)
                }
                disabled={isEditSubmitting || isEditingSelf}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-600"
              >
                <option value="receptionist">
                  {messages.roles.receptionist}
                </option>
                <option value="manager">{messages.roles.manager}</option>
              </select>
              {isEditingSelf ? (
                <p className="mt-1 text-xs text-slate-500">
                  {messages.users.hints.selfRoleLocked}
                </p>
              ) : null}
            </div>

            {isEditDemotion ? (
              <section
                data-testid="membership-review-section"
                className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4"
              >
                <div>
                  <h3 className="text-sm font-semibold text-amber-950">
                    {messages.users.editModal.demotionReviewTitle}
                  </h3>
                  <p className="mt-1 text-xs text-amber-900">
                    {messages.users.editModal.demotionReviewDescription}
                  </p>
                </div>

                <div>
                  <div className="text-xs font-medium text-amber-950">
                    {messages.users.editModal.preservedBranchesLabel}
                  </div>
                  {editDetail.review.preservedBranches.length > 0 ? (
                    <ul className="mt-1 flex flex-wrap gap-1.5">
                      {editDetail.review.preservedBranches.map((branch) => (
                        <li
                          key={branch.id}
                          className="rounded bg-white px-2 py-0.5 text-xs font-medium text-amber-950 border border-amber-200"
                        >
                          <bdi dir="auto">{branch.name}</bdi>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-xs text-amber-900">
                      {messages.users.editModal.noPreservedBranches}
                    </p>
                  )}
                </div>

                <fieldset className="space-y-1.5">
                  <legend className="text-xs font-medium text-amber-950">
                    {messages.users.fields.branchMemberships}
                  </legend>
                  <div className="space-y-1.5 rounded-lg border border-amber-200 bg-white p-3">
                    {branches.map((branch) => {
                      const checked = editBranchIds.includes(branch.id);
                      return (
                        <label
                          key={branch.id}
                          className="flex items-center gap-2 text-sm text-slate-700"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isEditSubmitting}
                            onChange={(event) =>
                              handleEditBranchCheckboxToggle(
                                branch.id,
                                event.target.checked,
                              )
                            }
                            className="rounded border-slate-300 text-teal-700"
                          />
                          <bdi dir="auto">{branch.name}</bdi>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                <div>
                  <label
                    htmlFor="edit-default-branch"
                    className="block text-sm font-medium text-amber-950"
                  >
                    {messages.users.fields.defaultBranch}
                  </label>
                  <select
                    id="edit-default-branch"
                    value={editDefaultBranchId ?? ""}
                    onChange={(event) => {
                      const raw = event.target.value;
                      handleEditDefaultBranchChange(
                        raw === "" ? null : Number(raw),
                      );
                    }}
                    disabled={isEditSubmitting}
                    className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  >
                    <option value="">
                      {messages.users.fields.selectBranchPlaceholder}
                    </option>
                    {demotionDefaultOptions.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.name}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-start gap-2 text-xs font-medium text-amber-950">
                  <input
                    type="checkbox"
                    checked={confirmMembershipReview}
                    disabled={isEditSubmitting}
                    onChange={(event) =>
                      setConfirmMembershipReview(event.target.checked)
                    }
                    className="mt-0.5 rounded border-amber-400 text-teal-700"
                  />
                  <span>{messages.users.editModal.confirmReviewLabel}</span>
                </label>
              </section>
            ) : (
              <>
                <div>
                  <label
                    htmlFor="edit-default-branch"
                    className="block text-sm font-medium text-slate-700"
                  >
                    {messages.users.fields.defaultBranch}
                  </label>
                  <select
                    id="edit-default-branch"
                    value={editDefaultBranchId ?? ""}
                    onChange={(event) => {
                      const raw = event.target.value;
                      handleEditDefaultBranchChange(
                        raw === "" ? null : Number(raw),
                      );
                    }}
                    disabled={isEditSubmitting}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  >
                    {editRole === "manager" ? (
                      <option value="">
                        {messages.users.fields.noneBranchOption}
                      </option>
                    ) : (
                      <option value="">
                        {messages.users.fields.selectBranchPlaceholder}
                      </option>
                    )}
                    {branches.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.name}
                      </option>
                    ))}
                  </select>
                </div>

                {editRole === "receptionist" ? (
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium text-slate-700">
                      {messages.users.fields.branchMemberships}
                    </legend>
                    <div className="space-y-1.5 rounded-lg border border-slate-200 p-3">
                      {branches.map((branch) => {
                        const checked = editBranchIds.includes(branch.id);
                        const isDefault = editDefaultBranchId === branch.id;
                        return (
                          <label
                            key={branch.id}
                            className="flex items-center gap-2 text-sm text-slate-700"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={isEditSubmitting || isDefault}
                              onChange={(event) =>
                                handleEditBranchCheckboxToggle(
                                  branch.id,
                                  event.target.checked,
                                )
                              }
                              className="rounded border-slate-300 text-teal-700"
                            />
                            <bdi dir="auto">{branch.name}</bdi>
                            {isDefault ? (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                                {messages.users.fields.defaultBranchTag}
                              </span>
                            ) : null}
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                ) : null}
              </>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isEditSubmitting}
                onClick={closeEditModal}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {messages.app.cancel}
              </button>
              <button
                type="submit"
                disabled={isEditSubmitting || isEditLoading}
                className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isEditSubmitting
                  ? messages.users.editModal.submitting
                  : messages.users.editModal.submit}
              </button>
            </div>
          </form>
        ) : null}
      </ModalDialog>

      {/* Deactivate / Reactivate Confirmation Modal */}
      <ModalDialog
        isOpen={confirmAction !== null}
        title={
          confirmAction?.kind === "reactivate"
            ? messages.users.confirmModal.reactivateTitle
            : messages.users.confirmModal.deactivateTitle
        }
        titleId="confirm-user-action-title"
        onClose={closeConfirmModal}
        isBusy={isConfirmSubmitting}
      >
        {confirmAction ? (
          <div className="space-y-4">
            {confirmError ? (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
              >
                {confirmError}
              </div>
            ) : null}

            <p className="text-sm text-slate-700">
              {confirmAction.kind === "deactivate"
                ? messages.users.confirmModal.deactivateMessage
                : messages.users.confirmModal.reactivateMessage}
            </p>

            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              <div className="font-semibold text-slate-900">
                <bdi dir="auto">{confirmAction.user.fullName}</bdi>
              </div>
              <div dir="ltr" className="text-xs text-slate-600">
                {confirmAction.user.username}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={isConfirmSubmitting}
                onClick={closeConfirmModal}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {messages.app.cancel}
              </button>
              <button
                type="button"
                disabled={isConfirmSubmitting}
                onClick={() => void handleConfirmSubmit()}
                className={
                  confirmAction.kind === "deactivate"
                    ? "rounded-lg bg-rose-700 px-4 py-2 text-sm font-medium text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50"
                    : "rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
                }
              >
                {confirmAction.kind === "deactivate"
                  ? isConfirmSubmitting
                    ? messages.users.confirmModal.deactivateSubmitting
                    : messages.users.confirmModal.deactivateSubmit
                  : isConfirmSubmitting
                    ? messages.users.confirmModal.reactivateSubmitting
                    : messages.users.confirmModal.reactivateSubmit}
              </button>
            </div>
          </div>
        ) : null}
      </ModalDialog>

      {/* One-time Temporary Password Dialog */}
      <TemporaryPasswordDialog
        username={tempPasswordState?.username ?? null}
        temporaryPassword={tempPasswordState?.temporaryPassword ?? null}
        onAcknowledge={handleAcknowledgeTempPassword}
      />
    </section>
  );
}
