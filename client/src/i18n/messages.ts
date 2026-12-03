export interface ApiErrorInfo {
  code: string;
  serverMessage: string;
  retryAfterSeconds?: number;
  isNetworkError: boolean;
}

const VALIDATION_MESSAGE_MAP: Readonly<Record<string, string>> = {
  "Username is required": "Username is required.",
  "Password is required": "Password is required.",
  "Current password is required": "Current password is required.",
  "New password is required": "New password is required.",
  "Password contains invalid Unicode characters":
    "Password contains invalid characters.",
  "Password cannot contain control characters":
    "Password cannot contain control characters.",
  "Password cannot be blank or whitespace only":
    "Password cannot be blank or spaces only.",
  "Password must be at least 10 characters":
    "Password must be at least 10 characters.",
  "Password must be at most 128 characters":
    "Password must be at most 128 characters.",
  "Password must be at most 256 UTF-8 bytes":
    "Password exceeds the maximum supported length.",
  "Password cannot match the username":
    "Password cannot match your username.",
  "Password is too common; please choose a less predictable password":
    "Password is too common. Please choose a less predictable password.",
};

export const messages = {
  app: {
    name: "Avicenna Polyclinics",
    loadingSession: "Loading session...",
    verifyingSession: "Verifying session...",
    retry: "Retry",
    cancel: "Cancel",
    dismiss: "Dismiss",
  },
  roles: {
    manager: "Manager",
    receptionist: "Receptionist",
  },
  health: {
    label: "API Status",
    connected: "Connected",
    disconnected: "Disconnected",
  },
  notices: {
    sessionEnded: "Your session ended. Please sign in again.",
    loggedOut: "You have been signed out.",
    connectionLost: "Connection lost, retrying...",
    passwordChanged: "Your password has been updated.",
    branchAccessUpdated:
      "Your branch access changed. Please verify your active branch.",
  },
  login: {
    title: "Sign in",
    subtitle: "Sign in to access your branch workspace.",
    usernameLabel: "Username",
    passwordLabel: "Password",
    submit: "Sign in",
    submitting: "Signing in...",
    usernameRequired: "Username is required.",
    passwordRequired: "Password is required.",
  },
  passwordInput: {
    showPassword: "Show password",
    hidePassword: "Hide password",
    showLabel: "Show",
    hideLabel: "Hide",
  },
  changePassword: {
    forcedTitle: "Password change required",
    forcedNotice:
      "You must change your temporary password before accessing the workspace.",
    voluntaryTitle: "Change password",
    voluntarySubtitle:
      "Update your account password. All other active sessions will be signed out.",
    currentPasswordLabel: "Current password",
    newPasswordLabel: "New password",
    confirmPasswordLabel: "Confirm new password",
    policyHint:
      "Use 10–128 characters. Spaces and Arabic or English characters are allowed.",
    submit: "Update password",
    submitting: "Updating password...",
    currentPasswordRequired: "Current password is required.",
    newPasswordRequired: "New password is required.",
    confirmPasswordRequired: "Please confirm your new password.",
    confirmPasswordMismatch:
      "New password and confirmation do not match.",
  },
  shell: {
    activeBranchLabel: "Active branch",
    signedInAs: "Signed in as",
    changePasswordLink: "Change password",
    logoutButton: "Log out",
    loggingOut: "Logging out...",
    workspaceTitle: "Workspace",
    workspaceSubtitle:
      "Your active branch is verified on every request. Patient and workspace data stays in memory for this session only.",
    activeBranchSummary: "Active branch summary",
    branchCodeLabel: "Branch code",
    selectBranchHeading: "Select a branch to continue",
    selectBranchPrompt: "Select a branch above to open the workspace.",
    noBranchesTitle: "No branches available",
    noBranchesMessage: "No branches assigned. Please contact a manager.",
    loadingBranches: "Loading allowed branches...",
    branchesLoadError: "Unable to load branches.",
  },
  branchSelector: {
    label: "Branch",
    placeholder: "Select branch",
    singleBranchAriaLabel: "Assigned branch",
  },
  errors: {
    INVALID_CREDENTIALS: "Invalid username or password.",
    UNAUTHENTICATED: "Your session ended. Please sign in again.",
    PASSWORD_CHANGE_REQUIRED:
      "You must change your password before continuing.",
    INVALID_CURRENT_PASSWORD: "Current password is incorrect.",
    PASSWORD_REUSE_NOT_ALLOWED:
      "New password must be different from your current password.",
    RATE_LIMITED: "Too many attempts. Please wait and try again.",
    rateLimitedWithRetry: (seconds: number) =>
      `Too many attempts. Please try again in ${seconds} seconds.`,
    FORBIDDEN: "You do not have permission to perform this action.",
    NOT_FOUND: "The requested item or branch was not found.",
    SERVICE_UNAVAILABLE:
      "Authentication service is temporarily busy. Please try again.",
    INVALID_ORIGIN: "Request origin is not allowed.",
    VALIDATION_ERROR: "Please check your input and try again.",
    INVALID_JSON: "Invalid request format.",
    PAYLOAD_TOO_LARGE: "Request payload is too large.",
    INTERNAL_ERROR: "An unexpected server error occurred. Please try again.",
    NETWORK_ERROR:
      "Unable to reach the server. Check your connection and try again.",
    UNKNOWN_ERROR: "Something went wrong. Please try again.",
  },
} as const;

export function mapApiErrorToMessage(error: ApiErrorInfo): string {
  if (error.isNetworkError || error.code === "NETWORK_ERROR") {
    return messages.errors.NETWORK_ERROR;
  }

  switch (error.code) {
    case "INVALID_CREDENTIALS":
      return messages.errors.INVALID_CREDENTIALS;
    case "UNAUTHENTICATED":
      return messages.errors.UNAUTHENTICATED;
    case "PASSWORD_CHANGE_REQUIRED":
      return messages.errors.PASSWORD_CHANGE_REQUIRED;
    case "INVALID_CURRENT_PASSWORD":
      return messages.errors.INVALID_CURRENT_PASSWORD;
    case "PASSWORD_REUSE_NOT_ALLOWED":
      return messages.errors.PASSWORD_REUSE_NOT_ALLOWED;
    case "RATE_LIMITED":
      return typeof error.retryAfterSeconds === "number" &&
        error.retryAfterSeconds > 0
        ? messages.errors.rateLimitedWithRetry(error.retryAfterSeconds)
        : messages.errors.RATE_LIMITED;
    case "FORBIDDEN":
      return messages.errors.FORBIDDEN;
    case "NOT_FOUND":
      return messages.errors.NOT_FOUND;
    case "SERVICE_UNAVAILABLE":
      return messages.errors.SERVICE_UNAVAILABLE;
    case "INVALID_ORIGIN":
      return messages.errors.INVALID_ORIGIN;
    case "VALIDATION_ERROR": {
      const mapped = VALIDATION_MESSAGE_MAP[error.serverMessage];
      return mapped ?? messages.errors.VALIDATION_ERROR;
    }
    case "INVALID_JSON":
      return messages.errors.INVALID_JSON;
    case "PAYLOAD_TOO_LARGE":
      return messages.errors.PAYLOAD_TOO_LARGE;
    case "INTERNAL_ERROR":
      return messages.errors.INTERNAL_ERROR;
    default:
      return messages.errors.UNKNOWN_ERROR;
  }
}
