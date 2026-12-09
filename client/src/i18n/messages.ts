import { formatEgp } from "../utils/billingFormat";

export interface ApiErrorInfo {
  code: string;
  serverMessage: string;
  retryAfterSeconds?: number;
  details?: unknown;
  isNetworkError: boolean;
  isTimeout?: boolean;
}

export interface ReasonMessages {
  readonly required: string;
  readonly length: string;
  readonly noLetter: string;
  readonly digitRun: string;
  readonly invalidUnicode: string;
  readonly controlChars: string;
  readonly bidiChars: string;
  readonly zeroWidth: string;
  readonly genericFallback: string;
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
  "Username must be 3-50 ASCII characters, start with a letter or digit, and contain only letters, digits, \".\", \"_\", or \"-\"":
    "Username must be 3–50 ASCII characters, start with a letter or digit, and use only letters, digits, ., _, or -.",
  "Full name contains invalid Unicode characters":
    "Full name contains invalid characters.",
  "Full name cannot contain control characters or line breaks":
    "Full name cannot contain control characters or line breaks.",
  "Full name cannot contain bidirectional control characters":
    "Full name cannot contain directional control characters.",
  "Full name must be between 2 and 100 characters":
    "Full name must be between 2 and 100 characters.",
  "Full name may contain only Arabic or English letters, spaces, apostrophes, hyphens, and dots":
    "Full name may contain only Arabic or English letters, spaces, apostrophes, hyphens, and dots.",
  "Full name must include at least one letter":
    "Full name must include at least one letter.",
  "Receptionists require a default branch":
    "Receptionists require a default branch.",
  "Receptionists require at least one branch membership":
    "Receptionists require at least one branch membership.",
  "Default branch must be included in branch memberships":
    "Default branch must be included in branch memberships.",
  "Default branch cannot be removed from branch memberships":
    "Default branch cannot be removed from branch memberships.",
  "Managers cannot have branch memberships assigned":
    "Managers cannot have branch memberships assigned.",
  "Doctor name contains invalid Unicode characters":
    "Doctor name contains invalid characters.",
  "Doctor name cannot contain control characters, tabs, or line breaks":
    "Doctor name cannot contain control characters, tabs, or line breaks.",
  "Doctor name cannot contain bidirectional control characters":
    "Doctor name cannot contain directional control characters.",
  "Doctor name cannot contain zero-width characters":
    "Doctor name cannot contain invisible characters.",
  "Doctor name must be between 2 and 100 characters":
    "Doctor name must be between 2 and 100 characters.",
  "Doctor name may contain only Arabic or Latin letters, spaces, and '.', \"'\", '’', '-', '(', ')'":
    "Doctor name may contain only Arabic or Latin letters, spaces, and . ' ’ - ( ).",
  "Doctor name must include at least one Arabic or Latin letter":
    "Doctor name must include at least one Arabic or Latin letter.",
  "Doctor specialty contains invalid Unicode characters":
    "Specialty contains invalid characters.",
  "Doctor specialty cannot contain control characters, tabs, or line breaks":
    "Specialty cannot contain control characters, tabs, or line breaks.",
  "Doctor specialty cannot contain bidirectional control characters":
    "Specialty cannot contain directional control characters.",
  "Doctor specialty cannot contain zero-width characters":
    "Specialty cannot contain invisible characters.",
  "Doctor specialty must be between 2 and 100 characters":
    "Specialty must be between 2 and 100 characters.",
  "Doctor specialty may contain only Arabic or Latin letters, spaces, and '.', \"'\", '’', '-', '(', ')', '/', '&', ','":
    "Specialty may contain only Arabic or Latin letters, spaces, and . ' ’ - ( ) / & ,.",
  "Doctor specialty must include at least one Arabic or Latin letter":
    "Specialty must include at least one Arabic or Latin letter.",
  "Patient name contains invalid Unicode characters":
    "Patient name contains invalid characters.",
  "Patient name cannot contain control characters, tabs, or line breaks":
    "Patient name cannot contain control characters, tabs, or line breaks.",
  "Patient name cannot contain bidirectional control characters":
    "Patient name cannot contain directional control characters.",
  "Patient name cannot contain zero-width characters":
    "Patient name cannot contain invisible characters.",
  "Patient name must be between 2 and 100 characters":
    "Patient name must be between 2 and 100 characters.",
  "Patient name may contain only Arabic or Latin letters, spaces, and '.', \"'\", '’', '-'":
    "Patient name may contain only Arabic or Latin letters, spaces, and . ' ’ -.",
  "Patient name must include at least one Arabic or Latin letter":
    "Patient name must include at least one Arabic or Latin letter.",
  "Phone number must be a valid Egyptian or international phone number":
    "Enter a valid Egyptian or international phone number.",
  "Room contains invalid Unicode characters":
    "Room contains invalid characters.",
  "Room cannot contain control characters, tabs, or line breaks":
    "Room cannot contain control characters, tabs, or line breaks.",
  "Room cannot contain bidirectional control characters":
    "Room cannot contain directional control characters.",
  "Room cannot contain zero-width characters":
    "Room cannot contain invisible characters.",
  "Room must be between 1 and 50 characters":
    "Room must be between 1 and 50 characters.",
  "Room may contain only Arabic or Latin letters, digits, spaces, and '-', '/', '.', '#', '(', ')'":
    "Room may contain only Arabic or Latin letters, digits, spaces, and - / . # ( ).",
  "Date must be in YYYY-MM-DD format": "Enter a valid date (YYYY-MM-DD).",
  "Date must be a valid calendar date": "Enter a valid calendar date.",
  "Date cannot be in the future": "Date cannot be in the future.",
  "fromDate cannot be after toDate": "Start date cannot be after end date.",
  "Date range cannot exceed 31 days": "Date range cannot exceed 31 days.",
  "Date range cannot exceed 366 days": "Date range cannot exceed 366 days.",
  'Provide either branchId or scope="all"': "Select a valid report scope.",
  "fromDate is required": "Start date is required.",
  "toDate is required": "End date is required.",
  "Time must be in 24-hour HH:MM format (00:00-23:59)":
    "Enter a valid 24-hour time (HH:MM).",
  "Selected doctor does not match the reservation":
    "Selected doctor does not match the reservation.",
  "reservationId must be an integer": "Select a valid booking.",
  "reservationId must be a positive integer": "Select a valid booking.",
  "reservationId must be a safe integer": "Select a valid booking.",
  "amount must be a whole number of EGP":
    "Decimals are not allowed. Enter whole EGP only.",
  "amount must be a positive whole number of EGP":
    "Amount must be greater than 0 EGP.",
  "amount must be a safe integer": "Enter a valid whole EGP amount.",
  "clinicRateBp must be an integer":
    "Enter a valid clinic percentage with up to 2 decimal places.",
  "clinicRateBp must be between 0 and 10000":
    "Clinic percentage must be between 0 and 100.",
  "platformRateBp must be an integer":
    "Enter a valid Vezeeta percentage with up to 2 decimal places.",
  "platformRateBp must be between 0 and 10000":
    "Vezeeta percentage must be between 0 and 100.",
  "platformRateBp must be 0 unless patientSource is vezeeta":
    "Vezeeta fee applies only when Patient source is Vezeeta.",
  "Combined clinicRateBp and platformRateBp cannot exceed 10000":
    "Clinic % plus Vezeeta fee % cannot exceed 100%.",
  "confirmDuplicate cannot be true without a reservationId":
    "Duplicate confirmation applies only to a linked booking.",
  "Void reason is required": "Void reason is required.",
  "Void reason must be a string": "Void reason must be text.",
  "Void reason contains invalid Unicode characters":
    "Void reason contains invalid characters.",
  "Void reason cannot contain control characters, tabs, or line breaks":
    "Void reason cannot contain control characters, tabs, or line breaks.",
  "Void reason cannot contain bidirectional control characters":
    "Void reason cannot contain directional control characters.",
  "Void reason cannot contain zero-width characters":
    "Void reason cannot contain invisible characters.",
  "Void reason must be between 5 and 200 characters":
    "Void reason must be between 5 and 200 characters.",
  "Void reason must describe the reason in Arabic or English words":
    "Describe the reason in Arabic or English words.",
  "Describe the reason in words, without phone numbers":
    "Describe the reason in words, without phone numbers.",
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
    managerAccessRemoved:
      "Your manager access changed. You were returned to the workspace.",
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
    navAriaLabel: "Workspace navigation",
    receptionNavLink: "Reception",
    billingNavLink: "Billing",
    payoutsNavLink: "Payouts",
    reportsNavLink: "Reports",
    doctorsNavLink: "Doctors",
    usersNavLink: "Users",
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
  users: {
    pageTitle: "User Management",
    pageSubtitle:
      "Create accounts, manage roles and branch access, reset temporary passwords, and deactivate or reactivate users.",
    createButton: "Create user",
    loadingUsers: "Loading users...",
    loadError: "Unable to load users.",
    emptyState: "No users match the current search or filters.",
    searchLabel: "Search users",
    searchPlaceholder: "Search by name or username",
    roleFilterLabel: "Role",
    statusFilterLabel: "Status",
    filterAll: "All",
    statusActive: "Active",
    statusInactive: "Inactive",
    mustChangePasswordBadge: "Must change password",
    noDefaultBranch: "None (all branches)",
    youBadge: "You",
    columns: {
      fullName: "Full name",
      username: "Username",
      role: "Role",
      defaultBranch: "Default branch",
      branches: "Assigned branches",
      status: "Status",
      actions: "Actions",
    },
    actions: {
      edit: "Edit",
      resetPassword: "Reset password",
      deactivate: "Deactivate",
      reactivate: "Reactivate",
    },
    hints: {
      selfAction: "Another manager must perform this action.",
      selfRoleLocked: "Another manager must change your role.",
      selfPasswordHint: "Use Change Password to update your own password.",
      inactiveReset: "Reactivate this user before resetting their password.",
      lastManager: "At least one active manager account is required.",
    },
    notices: {
      userCreated: "User created. Share the one-time temporary password securely.",
      userUpdated: "User details updated.",
      passwordReset: "Temporary password generated and active sessions signed out.",
      userDeactivated: "User deactivated and active sessions signed out.",
      userReactivated: "User reactivated with a new temporary password.",
    },
    createModal: {
      title: "Create user",
      submit: "Create user",
      submitting: "Creating...",
    },
    editModal: {
      title: "Edit user",
      loadingDetails: "Loading user access details...",
      submit: "Save changes",
      submitting: "Saving...",
      usernameReadonlyHint: "Usernames cannot be changed.",
      demotionReviewTitle: "Membership review required",
      demotionReviewDescription:
        "Changing this manager to a receptionist narrows their access strictly to the checked branches below.",
      preservedBranchesLabel: "Previously preserved branch memberships:",
      noPreservedBranches: "No previously preserved branch memberships.",
      confirmReviewLabel:
        "I have reviewed the preserved memberships and confirmed the final branch access and default branch.",
      confirmReviewRequiredError:
        "Please confirm the membership review before saving.",
    },
    confirmModal: {
      deactivateTitle: "Deactivate user",
      deactivateMessage:
        "Deactivating this user immediately signs them out of all active sessions and prevents sign-in until reactivated.",
      deactivateSubmit: "Deactivate user",
      deactivateSubmitting: "Deactivating...",
      reactivateTitle: "Reactivate user",
      reactivateMessage:
        "Reactivating this user generates a new one-time temporary password and requires a password change on next sign-in.",
      reactivateSubmit: "Reactivate user",
      reactivateSubmitting: "Reactivating...",
    },
    tempPasswordModal: {
      title: "One-time temporary password",
      description:
        "This temporary password is shown only once and must be changed on the user's next sign-in.",
      usernameLabel: "Username",
      passwordLabel: "Temporary password",
      copyButton: "Copy password",
      copiedStatus: "Copied to clipboard",
      copyFailedStatus: "Copy failed. Please select and copy the password manually.",
      acknowledgeButton: "I have saved it",
    },
    fields: {
      username: "Username",
      fullName: "Full name",
      role: "Role",
      defaultBranch: "Default branch",
      noneBranchOption: "None",
      selectBranchPlaceholder: "Select a branch",
      branchMemberships: "Branch memberships",
      defaultBranchTag: "Default",
    },
    validation: {
      usernameRequired: "Username is required.",
      fullNameRequired: "Full name is required.",
      defaultBranchRequired: "Select a default branch for this receptionist.",
      branchMembershipsRequired:
        "Select at least one branch membership for this receptionist.",
      defaultBranchMustBeMember:
        "The default branch must be included in branch memberships.",
    },
  },
  branchSelector: {
    label: "Branch",
    placeholder: "Select branch",
    singleBranchAriaLabel: "Assigned branch",
  },
  reception: {
    pageTitle: "Reception",
    pageSubtitle:
      "Manage today's appointments, add new bookings, and update visit statuses for the selected branch.",
    bookingSectionTitle: "New booking",
    scheduleSectionTitle: "Daily schedule",
    fields: {
      doctor: "Doctor",
      selectDoctorPlaceholder: "Select a doctor",
      date: "Date",
      time: "Time",
      patientName: "Patient name",
      phone: "Phone number",
      room: "Room (optional)",
    },
    buttons: {
      addDoctor: "Add doctor",
      bookAppointment: "Book appointment",
      bookingInProgress: "Booking...",
      previousDay: "Previous day",
      today: "Today",
      nextDay: "Next day",
      complete: "Complete",
      noShow: "No-show",
      cancel: "Cancel",
      edit: "Edit",
      reopen: "Reopen",
      updatingStatus: "Updating...",
    },
    ariaActions: {
      completeAt: (time: string) => `Complete booking at ${time}`,
      noShowAt: (time: string) => `Mark no-show at ${time}`,
      cancelAt: (time: string) => `Cancel booking at ${time}`,
      editAt: (time: string) => `Edit booking at ${time}`,
      reopenAt: (time: string) => `Reopen booking at ${time}`,
    },
    filters: {
      dateLabel: "Schedule date",
      doctorLabel: "Filter by doctor",
      allDoctors: "All doctors",
      statusLabel: "Filter by status",
      allStatuses: "All statuses",
    },
    columns: {
      time: "Time",
      reference: "Reference",
      patient: "Patient",
      phone: "Phone",
      doctor: "Doctor",
      room: "Room",
      status: "Status",
      actions: "Actions",
    },
    statuses: {
      booked: "Booked",
      completed: "Completed",
      cancelled: "Cancelled",
      no_show: "No-show",
    },
    badges: {
      newBooking: "New",
      takenSlot: "Taken",
      inactiveDoctor: "Inactive",
      cancelledFinal: "Cancelled, final",
    },
    doctorOptionLabel: (name: string, specialty: string) =>
      `${name} (${specialty})`,
    inactiveDoctorOptionLabel: (name: string, specialty: string) =>
      `${name} (${specialty}) — Inactive`,
    inactiveDoctorFallback: "Inactive doctor",
    noRoom: "—",
    states: {
      loadingDoctors: "Loading doctors...",
      doctorsLoadError: "Unable to load doctors.",
      noActiveDoctors:
        "No active doctors in this branch yet. Add a doctor to start booking.",
      selectedDoctorBecameInactive:
        "The selected doctor is no longer active. Please choose another doctor.",
      loadingSchedule: "Loading schedule...",
      scheduleLoadError: "Unable to load schedule.",
      emptySchedule: "No reservations found for this date and filter.",
    },
    notices: {
      bookingCreatedPrefix: "Booking created for",
      bookingCreatedAt: "at",
      bookingCreatedReferenceLabel: "Reference",
      bookingCreatedFiltersReset:
        "Schedule filters were reset so the new booking is visible.",
      slotTakenAnnouncement: (time: string) =>
        `This slot at ${time} is already taken. The conflicting booking is highlighted in the schedule.`,
      slotTakenNotFound:
        "This slot is already taken, but the conflicting booking could not be found. Refresh the schedule and try again.",
      statusUpdated: (statusLabel: string, time: string) =>
        `Booking at ${time} marked as ${statusLabel}.`,
      bookingUpdated: "Booking updated.",
      bookingNotFound: "This booking could not be found.",
      doctorAdded: "Doctor added and selected.",
      doctorReloadFailedAfterAdd:
        "Doctor was added, but the doctor list could not be refreshed. You can still select them.",
    },
    validation: {
      doctorRequired: "Select a doctor.",
      dateRequired: "Select a booking date.",
      dateInvalid: "Enter a valid calendar date.",
      dateInPast: "Booking date cannot be in the past.",
      dateTooFarAhead: "Booking date cannot be more than one year ahead.",
      timeRequired: "Enter a booking time.",
      timeInvalid: "Enter a valid 24-hour time (HH:MM).",
      patientNameRequired: "Patient name is required.",
      phoneRequired: "Phone number is required.",
      doctorNameRequired: "Doctor name is required.",
      doctorSpecialtyRequired: "Doctor specialty is required.",
    },
    addDoctorDialog: {
      title: "Add doctor",
      nameLabel: "Doctor name",
      specialtyLabel: "Specialty",
      submit: "Add doctor",
      submitting: "Adding...",
    },
    editDialog: {
      title: "Edit booking",
      doctorLabel: "Doctor",
      doctorReadonlyHint: "Doctor cannot be changed when editing a booking.",
      submit: "Save changes",
      submitting: "Saving...",
    },
    cancelDialog: {
      title: "Cancel booking",
      warning: "Cancelling this booking is permanent and cannot be undone.",
      timeLabel: "Time",
      doctorLabel: "Doctor",
      keepButton: "Keep booking",
      confirmButton: "Cancel booking",
      submittingButton: "Cancelling...",
    },
    correctionDialog: {
      title: "Confirm status change",
      timeLabel: "Time",
      doctorLabel: "Doctor",
      confirmButton: "Confirm change",
      submittingButton: "Updating...",
      descriptions: {
        completedToNoShow: "Change from completed to no-show.",
        completedToBooked: "Change from completed to booked (reopen).",
        noShowToCompleted: "Change from no-show to completed.",
        noShowToBooked: "Change from no-show to booked (reopen).",
      },
    },
  },
  billing: {
    pageTitle: "Billing",
    pageSubtitle:
      "Review branch bills, payment method totals, and per-doctor share breakdowns.",
    filtersSectionTitle: "Billing filters",
    modeLabel: "Date mode",
    singleDayMode: "Single day",
    dateRangeMode: "Date range",
    buttons: {
      previousDay: "Previous day",
      today: "Today",
      nextDay: "Next day",
      refresh: "Refresh",
      refreshing: "Refreshing...",
      loadMore: "Load more",
      loadingMore: "Loading more...",
      clearFilters: "Clear filters",
    },
    filters: {
      dateLabel: "Business date",
      fromDateLabel: "From date",
      toDateLabel: "To date",
      doctorLabel: "Filter by doctor",
      allDoctors: "All doctors",
      paymentMethodLabel: "Filter by payment method",
      allPaymentMethods: "All payment methods",
      showVoidedLabel: "Show voided",
    },
    validation: {
      invalidDate: "Enter a valid date.",
      rangeOrderInvalid: "Start date cannot be after end date.",
      rangeTooLong: "Date range cannot exceed 31 days.",
      dateInFuture: "Date cannot be in the future.",
    },
    states: {
      loadingBills: "Loading bills...",
      loadErrorPrefix: "Unable to load bills.",
      loadMoreErrorPrefix: "Unable to load more bills.",
      updating: "Updating",
      outOfDate: "Out of date",
      emptyByDoctorVoided: "Bills exist but were voided.",
      emptyByDoctorNone: "No bills for this selection.",
      emptyBillsVoided: "Bills exist but were voided.",
      emptyBillsNone: "No bills found for the selected date and filters.",
    },
    summary: {
      headingSingleDay: "Total for the day",
      headingRange: "Total for the selected range",
      filteredViewLabel: "Filtered view, not the full day",
      billCountLabel: "Bills",
      totalAmountLabel: "Total",
      clinicShareLabel: "Clinic share",
      vezeetaShareLabel: "Vezeeta share",
      doctorsShareLabel: "Doctors' shares",
      doctorsSharesSingleDay: "Doctors' shares",
      cashReceivedSingleDay: "Cash received",
      doctorsSharesRange: "Doctors' shares (selected range)",
      cashReceivedRange: "Cash received (selected range)",
      doctorsShareFiltered: "Doctors' share (filtered)",
      cashReceivedFiltered: "Cash received (filtered)",
      doctorsExceedCash: (formattedDiff: string) =>
        `Doctors' shares are ${formattedDiff} more than the cash received.`,
      voidedNote: (count: number, formattedAmount: string) =>
        count === 1
          ? `Voided: 1 bill (${formattedAmount})`
          : `Voided: ${count} bills (${formattedAmount})`,
      paymentMethodCaption: "Amounts by payment method",
      paymentMethodColumns: {
        method: "Method",
        bills: "Bills",
        total: "Total",
        clinic: "Clinic",
        vezeeta: "Vezeeta",
        doctors: "Doctors",
      },
      totalRowLabel: "Total",
      byDoctorHeadingSingleDay: "Per-doctor summary",
      byDoctorHeadingRange: "Total for the range",
      byDoctorCaptionSingleDay: "Per-doctor summary",
      byDoctorCaptionRange: "Total for the range",
      byDoctorColumns: {
        doctor: "Doctor",
        bills: "Bills",
        total: "Total",
        doctorShare: "Doctor's share",
        cash: "Cash",
        card: "Card",
        insurance: "Insurance",
        bankTransfer: "Bank transfer",
      },
    },
    list: {
      heading: "Bills",
      caption: "Bills list",
      columns: {
        reference: "Reference",
        reservation: "Reservation",
        doctor: "Doctor",
        source: "Source",
        method: "Method",
        amount: "Amount",
        clinic: "Clinic",
        vezeeta: "Vezeeta",
        doctorShare: "Doctor share",
        time: "Time",
        status: "Status",
      },
      voidedTag: "Voided",
      voidedAtLabel: "Voided at",
      voidReasonLabel: "Void reason",
      voidButton: "Void",
      voidButtonAriaLabel: (reference: string) => `Void bill ${reference}`,
      inactiveDoctorTag: "Inactive",
      inactiveDoctorFallback: "Inactive doctor",
      nonePlaceholder: "—",
      roundingFootnote:
        "Amounts are rounded to whole pounds, so they can differ slightly from the percentage.",
    },
    voidDialog: {
      title: "Void bill",
      detailsCaption: "Bill to void",
      referenceLabel: "Reference",
      amountLabel: "Amount",
      doctorLabel: "Doctor",
      paymentMethodLabel: "Payment method",
      sourceLabel: "Source",
      irreversibleNote: "Voiding cannot be undone.",
      reasonLabel: "Reason for voiding",
      reasonHint:
        "Describe the reason. Do not enter patient names or phone numbers.",
      characterCount: (count: number, max: number) => `${count} / ${max}`,
      backButton: "Back",
      confirmButton: "Void this bill",
      submittingButton: "Voiding…",
      retryButton: "Retry",
      ambiguousTitle: "We could not confirm whether the bill was voided.",
      ambiguousNote:
        "Retrying is safe. Check the bills list to see whether the bill shows as voided.",
      voidedAnnouncement: (reference: string) => `Bill ${reference} voided.`,
      validation: {
        required: "Void reason is required.",
        length: "Void reason must be between 5 and 200 characters.",
        noLetter: "Describe the reason in Arabic or English words.",
        digitRun: "Describe the reason in words, without phone numbers.",
        invalidUnicode: "Void reason contains invalid characters.",
        controlChars:
          "Void reason cannot contain control characters, tabs, or line breaks.",
        bidiChars: "Void reason cannot contain directional control characters.",
        zeroWidth: "Void reason cannot contain invisible characters.",
      },
    },
    patientSources: {
      doctor_referral: "Doctor referral",
      clinic: "Clinic",
      vezeeta: "Vezeeta",
    },
    paymentMethods: {
      cash: "Cash",
      card: "Card",
      insurance: "Insurance",
      bank_transfer: "Bank transfer",
    },
    newBill: {
      heading: "New bill",
      recordedForTodayPrefix: "This bill will be recorded for today,",
      viewingOtherDateNotice: (date: string) =>
        `You are viewing ${date}. New bills are always recorded for today.`,
      rangeModeNote:
        "New bills can only be created for today in single-day mode.",
      returnToSingleDay: "Return to single-day mode",
      dateChangedNotice:
        "The Cairo date changed. The draft was cleared and a new bill was started.",
      fields: {
        doctor: "Doctor",
        selectDoctorPlaceholder: "Select an active doctor",
        noActiveDoctors:
          "No active doctors in this branch yet. Add a doctor on the Reception screen.",
        bookingLegend: "Booking (optional)",
        walkInOption: "Walk-in (no booking)",
        loadingBookings: "Loading today's bookings...",
        bookingsLoadError: "Unable to load today's bookings.",
        noBookingsForDoctor: "No bookings today for this doctor.",
        billedTag: "Billed",
        amount: "Amount (EGP)",
        amountPlaceholder: "Whole EGP (e.g. 250)",
        patientSourceLegend: "Patient source",
        clinicPercent: "Clinic percentage (%)",
        clinicPercentPlaceholder: "0 to 100 (up to 2 decimals)",
        vezeetaPercent: "Vezeeta fee %",
        vezeetaPercentPlaceholder: "0 to 100 (up to 2 decimals)",
        paymentMethodLegend: "Payment method",
      },
      preview: {
        label: "Preview: the server calculates the final amounts",
        amountLabel: "Bill amount",
        clinicLabel: "Clinic share",
        vezeetaLabel: "Vezeeta fee",
        doctorLabel: "Doctor share",
        placeholder: "—",
      },
      buttons: {
        saveBill: "Save bill",
        savingBill: "Saving...",
        clearForm: "Clear form",
        retry: "Retry",
        discardAndStartNew: "Discard and start a new bill",
        startNewBill: "Start a new bill",
      },
      missingFieldsPrefix: "Complete required fields before saving:",
      fieldNames: {
        doctor: "Doctor",
        amount: "Amount",
        patientSource: "Patient source",
        clinicPercent: "Clinic percentage",
        vezeetaPercent: "Vezeeta fee %",
        paymentMethod: "Payment method",
      },
      validation: {
        doctorRequired: "Select an active doctor.",
        amountRequired: "Enter the bill amount in whole EGP.",
        amountInvalidFormat:
          "Enter whole EGP digits only (no commas, spaces, currency text, signs, or decimals).",
        amountDecimalsRejected:
          "Decimals are not allowed. Enter whole EGP only.",
        amountMustBePositive: "Amount must be greater than 0 EGP.",
        amountExceedsMax: (formattedMax: string) =>
          `Amount cannot exceed ${formattedMax}.`,
        patientSourceRequired: "Select a patient source.",
        clinicPercentRequired: "Enter the clinic percentage.",
        percentInvalidFormat:
          "Enter a percentage from 0 to 100 with up to 2 decimal places.",
        percentTooManyDecimals:
          "Use at most 2 decimal places for percentages.",
        percentOutOfRange: "Percentage must be between 0 and 100.",
        combinedPercentExceeds100:
          "Clinic % plus Vezeeta fee % cannot exceed 100%.",
        paymentMethodRequired: "Select a payment method.",
        doctorMismatch: "Selected doctor does not match the reservation.",
        doctorInactiveBilling:
          "The selected doctor is inactive and cannot accept walk-in bills. Please choose an active doctor.",
      },
      confirmDialog: {
        title: "Confirm bill details",
        doctorLabel: "Doctor",
        bookingLabel: "Booking",
        walkInValue: "Walk-in (no booking)",
        linkedBookingPrefix: "Linked booking",
        amountLabel: "Amount",
        patientSourceLabel: "Patient source",
        paymentMethodLabel: "Payment method",
        clinicShareLabel: "Clinic share",
        vezeetaShareLabel: "Vezeeta fee",
        doctorShareLabel: "Doctor share",
        backButton: "Back",
        confirmButton: "Confirm and save",
        submittingButton: "Saving...",
      },
      duplicateDialog: {
        title: "Visit already has an active bill",
        messageWithCount: (count: number) =>
          count === 1
            ? "This visit already has 1 active bill. Add another?"
            : `This visit already has ${count} active bills. Add another?`,
        messageFallback:
          "This visit already has an active bill. Add another?",
        cancelButton: "Cancel",
        confirmButton: "Add another bill",
        submittingButton: "Saving...",
      },
      clearDialog: {
        title: "Clear form",
        message: "Clear the entered bill details and start a new bill?",
        keepButton: "Keep editing",
        confirmButton: "Clear form",
      },
      discardDialog: {
        title: "Discard unconfirmed bill",
        message:
          "The earlier bill may already have been saved on the server. Check the bills list before discarding this form and starting a new bill.",
        keepButton: "Keep locked",
        confirmButton: "Discard and start a new bill",
      },
      ambiguous: {
        bannerTitle: "We could not confirm whether the bill was saved.",
        bannerGuidance:
          "Retrying with the same details is safe and will not create a duplicate. Check the bills list before discarding.",
        delayedAppearanceNote: "A bill may take a moment to appear.",
        matchingBillHint:
          "A matching bill appears in the list. Retrying is safe and will not create a duplicate.",
        startedOnEarlierDayNote:
          "This locked bill was started on an earlier Cairo day. Retrying will still safely replay the original bill if it was saved.",
      },
      notices: {
        billSavedTitle: "Bill saved.",
        referenceLabel: "Reference",
        amountLabel: "Amount",
        clinicLabel: "Clinic",
        vezeetaLabel: "Vezeeta",
        doctorLabel: "Doctor",
        billSavedAnnouncement: (reference: string, formattedAmount: string) =>
          `Bill ${reference} saved for ${formattedAmount}.`,
        switchedToTodayAndClearedFilters:
          "Showing today's bills. Filters that would hide this bill were cleared.",
        switchedToToday: "Showing today's bills.",
      },
    },
    voidReasonMessages: {
      required: "Void reason is required.",
      length: "Void reason must be between 5 and 200 characters.",
      noLetter: "Describe the reason in Arabic or English words.",
      digitRun: "Describe the reason in words, without phone numbers.",
      invalidUnicode: "Void reason contains invalid characters.",
      controlChars:
        "Void reason cannot contain control characters, tabs, or line breaks.",
      bidiChars: "Void reason cannot contain directional control characters.",
      zeroWidth: "Void reason cannot contain invisible characters.",
      genericFallback: "Please check your input and try again.",
    } satisfies ReasonMessages,
  },
  payouts: {
    pageTitle: "Doctor payouts",
    pageSubtitle:
      "Review daily doctor shares, recorded payouts, and outstanding balances for the selected branch.",
    dateSectionTitle: "Selected date",
    buttons: {
      previousDay: "Previous day",
      today: "Today",
      nextDay: "Next day",
      refresh: "Refresh",
      refreshing: "Refreshing...",
    },
    filters: {
      dateLabel: "Payout date",
    },
    states: {
      loadingPayouts: "Loading payouts...",
      loadErrorPrefix: "Unable to load payouts.",
      updating: "Updating",
      emptyBalances: "No doctor payouts are due on this date.",
      emptyPayouts: "No payouts recorded for this date.",
      loadedAnnouncement: (date: string) => `Payouts for ${date} loaded.`,
    },
    totals: {
      heading: "Daily totals",
      doctorsSharesLabel: "Doctors' shares",
      paidLabel: "Paid",
      outstandingLabel: "Outstanding",
      overpaidLabel: "Overpaid",
      cashReceivedLabel: "Cash received from bills on this date",
      cashReceivedNote:
        "Payouts are recorded against the day the doctor worked, so this is not the cash in the drawer.",
      cashLoadingPlaceholder: "—",
    },
    balances: {
      heading: "Doctor balances",
      caption: "Doctor payout balances for the selected date",
      columns: {
        doctor: "Doctor",
        owed: "Owed",
        paid: "Paid",
        outstanding: "Outstanding",
        actions: "Actions",
      },
      inactiveDoctorTag: "Inactive",
      settledLabel: "Settled",
      overpaidBy: (formattedAmount: string) =>
        `Overpaid by ${formattedAmount}`,
      overpaidExplanation: "A bill was voided after this doctor was paid.",
      payButton: "Pay",
      payButtonAriaLabel: (doctorName: string, date: string) =>
        `Pay ${doctorName} for ${date}`,
      nothingToPayReason: "Nothing to pay",
      overpaidReason: "Overpaid",
    },
    list: {
      heading: "Payouts",
      caption: "Recorded payouts for the selected date",
      columns: {
        reference: "Reference",
        doctor: "Doctor",
        amount: "Amount",
        method: "Method",
        time: "Time",
        status: "Status",
      },
      methods: {
        cash: "Cash",
        bank_transfer: "Bank transfer",
      },
      inactiveDoctorTag: "Inactive",
      recordedLabel: "Recorded",
      reversedTag: "Reversed",
      reversedAtLabel: "Reversed",
      reversalReasonLabel: "Reversal reason",
      reverseButton: "Reverse",
      reverseButtonAriaLabel: (reference: string) =>
        `Reverse payout ${reference}`,
      nonePlaceholder: "—",
    },
    reversalReasonMessages: {
      required: "Reversal reason is required.",
      length: "Reversal reason must be between 5 and 200 characters.",
      noLetter: "Describe the reason in Arabic or English words.",
      digitRun: "Describe the reason in words, without phone numbers.",
      invalidUnicode: "Reversal reason contains invalid characters.",
      controlChars:
        "Reversal reason cannot contain control characters, tabs, or line breaks.",
      bidiChars:
        "Reversal reason cannot contain directional control characters.",
      zeroWidth: "Reversal reason cannot contain invisible characters.",
      genericFallback: "Please check your input and try again.",
    } satisfies ReasonMessages,
    reports: {
    revenue: {
      defaultDocumentTitle: "Revenue",
      headingPrefix: "Revenue",
      controlsHeading: "Report scope and period",
      scopeLabel: "Scope",
      allBranchesOption: "All branches",
      periodLegend: "Period",
      presets: {
        today: "Today",
        yesterday: "Yesterday",
        this_week: "This week",
        last_7_days: "Last 7 days",
        this_month: "This month (month to date)",
        last_month: "Last month",
        custom: "Custom",
      },
      fromDateLabel: "From",
      toDateLabel: "To",
      refreshButton: "Refresh",
      refreshingButton: "Refreshing...",
      branchListLoadError: "The branch list could not be loaded.",
      deletedBranchNotice:
        "The selected branch is no longer available. Showing all branches.",
      validation: {
        invalidDate: "Enter valid From and To dates.",
        rangeOrderInvalid: "From date cannot be after To date.",
        dateInFuture: "Dates cannot be after today in Cairo.",
        rangeTooLong: "Date range cannot exceed 366 days.",
      },
      states: {
        initialLoading: "Loading…",
        loading: "Loading revenue report...",
        loadErrorPrefix: "Unable to load revenue report.",
        updating: "Updating",
        outOfDateBadge: "Out of date",
        outOfDateDescription:
          "Displayed figures do not match the current selection.",
        emptyPeriodNotice: "No bills in this period.",
        stillChangingNote: "Today's figures are still changing.",
        newMonthNote:
          "A new month has just started, so there is little data yet. Choose Last month or Last 7 days for more.",
        voidedNote: (count: number, formattedAmount: string) =>
          count === 1
            ? `Voided: 1 bill (${formattedAmount}) is not included.`
            : `Voided: ${count} bills (${formattedAmount}) are not included.`,
        reportUpdatedAnnouncement: "Report updated.",
        emptyPeriodAnnouncement: "Report updated. No bills in this period.",
        rolloverAnnouncement:
          "The Cairo date changed and the report period was updated.",
      },
      summaryCards: {
        heading: "Summary",
        totalRevenue: "Total revenue",
        clinicShare: "Clinic share",
        vezeetaFees: "Vezeeta fees",
        doctorsShares: "Doctors' shares",
        bills: "Bills",
        averageBill: "Average bill",
        nonePlaceholder: "—",
      },
      chart: {
        byDayHeading: "Revenue by day",
        byMonthHeading: "Revenue by month",
        viewAsTableButton: "View as table",
        groupAriaDescription:
          "Bar chart of revenue over time. Refer to the text summary above or toggle View as table for full tabular data.",
        noRevenueSummary: "No revenue in this period.",
        summaryTotal: (formattedAmount: string) =>
          `Total revenue: ${formattedAmount}.`,
        summaryHighestDay: (dateLabel: string, formattedAmount: string) =>
          `Highest day: ${dateLabel} (${formattedAmount}).`,
        summaryHighestMonth: (monthLabel: string, formattedAmount: string) =>
          `Highest month: ${monthLabel} (${formattedAmount}).`,
        highestLabel: "Highest",
        zeroMarkerLabel: "0 EGP",
        readoutPrompt:
          "Use Left and Right arrow keys, hover, or tap a bar to inspect a period.",
        readoutLabel: (
          periodLabel: string,
          formattedAmount: string,
          billCount: number,
          shareText: string,
        ) =>
          `${periodLabel}: ${formattedAmount}, ${billCount} ${billCount === 1 ? "bill" : "bills"}, ${shareText} of total`,
        barAriaLabel: (
          periodLabel: string,
          formattedAmount: string,
          billCount: number,
          isHighest: boolean,
        ) =>
          `${periodLabel}: ${formattedAmount}, ${billCount} ${billCount === 1 ? "bill" : "bills"}${isHighest ? ", Highest" : ""}`,
        tableCaptionDay: "Revenue by day",
        tableCaptionMonth: "Revenue by month",
        dateColumn: "Date",
        monthColumn: "Month",
      },
      tables: {
        columns: {
          branch: "Branch",
          method: "Method",
          source: "Source",
          doctor: "Doctor",
          bills: "Bills",
          total: "Total",
          share: "Share",
          clinic: "Clinic",
          vezeetaFees: "Vezeeta fees",
          doctorsShares: "Doctors' shares",
        },
        byBranchHeading: "By branch",
        byBranchCaption: "Revenue by branch",
        byPaymentMethodHeading: "By payment method",
        byPaymentMethodCaption: "Revenue by payment method",
        byPatientSourceHeading: "By patient source",
        byPatientSourceCaption: "Revenue by patient source",
        byDoctorHeading: "By doctor",
        byDoctorCaption: "Revenue by doctor",
        totalRowLabel: "Total",
        totalAllDoctorsLabel: (count: number) => `Total (all ${count} doctors)`,
        showAllDoctors: (count: number) => `Show all ${count} doctors`,
        showTopDoctors: (limit: number) => `Show top ${limit} doctors`,
        inactiveDoctorTag: "Inactive",
      },
    },
  },
  errors: {
      IDEMPOTENCY_KEY_REUSED:
        "This payout could not be submitted. Please start a new payout.",
      TIMEOUT:
        "The request timed out. Please check whether the payout was saved before trying again.",
      DOCTOR_NOT_FOUND:
        "The selected doctor was not found in this branch. The balances have been refreshed.",
    },
    payDialog: {
      title: "Record payout",
      confirmTitle: "Confirm payout",
      discardTitle: "Discard unconfirmed payout",
      detailsCaption: "Payout summary",
      doctorLabel: "Doctor",
      dateLabel: "Date",
      outstandingLabel: "Outstanding",
      amountLabel: "Amount (EGP)",
      amountPlaceholder: "Whole EGP (e.g. 500)",
      methodLegend: "Payout method",
      payButton: "Pay",
      cancelButton: "Cancel",
      backButton: "Back",
      confirmButton: "Confirm and record payout",
      submittingButton: "Recording...",
      retryButton: "Retry",
      discardButton: "Discard and start a new payout",
      keepLockedButton: "Keep locked",
      checkingLatestBalance: "Checking the latest balance...",
      reloadFailedTitle: "Could not check the latest balance.",
      retryReloadButton: "Retry",
      missingPrefix: "Before continuing:",
      missingAmount: "Enter an amount",
      missingMethod: "Choose a method",
      validation: {
        amountRequired: "Enter the payout amount in whole EGP.",
        amountDecimalsRejected:
          "Decimals are not allowed. Enter whole EGP only.",
        amountInvalidFormat:
          "Enter whole EGP digits only (no commas, spaces, currency text, signs, or decimals).",
        amountMustBePositive: "Amount must be greater than 0 EGP.",
        amountExceedsLimit: (formattedMax: string) =>
          `At most ${formattedMax} can be recorded in one payout. Enter a smaller amount.`,
        amountExceedsBalance: (formattedOutstanding: string) =>
          `At most ${formattedOutstanding} can be paid for this doctor and date.`,
        methodRequired: "Choose a payout method.",
      },
      ambiguous: {
        title: "We could not confirm whether the payout was saved.",
        guidance:
          "Closing is disabled until you retry or discard, so nothing is lost. Retrying with the same details is safe and will not create a second payout.",
        lockedAnnouncement:
          "Payout confirmation is locked. Retry or discard to continue.",
        matchingLockedHint:
          "A payout with the same details was recorded just now. Retrying is safe and will not create a second payout.",
        matchingResetHint:
          "A payout with the same details appears in the list. Check it before paying again.",
        matchingFoundAnnouncement:
          "A matching payout was found in the list.",
        discardMessage:
          "The earlier payout may already have been saved on the server. Discarding will check the latest balance and start a new payout.",
      },
      notices: {
        alreadyCovered:
          "This payout is already covered. Check the payouts list.",
        recordedAnnouncement: (reference: string) =>
          `Payout ${reference} recorded.`,
      },
    },
    reverseDialog: {
      title: "Reverse payout",
      detailsCaption: "Payout to reverse",
      referenceLabel: "Reference",
      doctorLabel: "Doctor",
      amountLabel: "Amount",
      methodLabel: "Method",
      irreversibleNote: "Reversing cannot be undone.",
      reasonLabel: "Reversal reason",
      reasonHint:
        "Describe the reason. Do not enter patient names or phone numbers.",
      characterCount: (count: number, max: number) => `${count} / ${max}`,
      backButton: "Back",
      confirmButton: "Reverse this payout",
      submittingButton: "Reversing...",
      retryButton: "Retry",
      ambiguousTitle: "We could not confirm whether the payout was reversed.",
      ambiguousNote:
        "Retrying is safe. Check the payouts list to see whether the payout shows as reversed.",
      reversedAnnouncement: (reference: string) =>
        `Payout ${reference} reversed.`,
    },
  },
  reports: {
    subNav: {
      ariaLabel: "Reports navigation",
      revenueLink: "Revenue",
      payoutBalancesLink: "Payout balances",
    },
    presets: {
      today: "Today",
      yesterday: "Yesterday",
      this_week: "This week",
      last_7_days: "Last 7 days",
      last_31_days: "Last 31 days (including today)",
      this_month: "This month (month to date)",
      last_month: "Last month",
      custom: "Custom",
    },
    revenue: {
      defaultDocumentTitle: "Revenue",
      headingPrefix: "Revenue",
      controlsHeading: "Report scope and period",
      scopeLabel: "Scope",
      allBranchesOption: "All branches",
      periodLegend: "Period",
      presets: {
        today: "Today",
        yesterday: "Yesterday",
        this_week: "This week",
        last_7_days: "Last 7 days",
        this_month: "This month (month to date)",
        last_month: "Last month",
        custom: "Custom",
      },
      fromDateLabel: "From",
      toDateLabel: "To",
      refreshButton: "Refresh",
      refreshingButton: "Refreshing...",
      branchListLoadError: "The branch list could not be loaded.",
      deletedBranchNotice:
        "The selected branch is no longer available. Showing all branches.",
      validation: {
        invalidDate: "Enter valid From and To dates.",
        rangeOrderInvalid: "From date cannot be after To date.",
        dateInFuture: "Dates cannot be after today in Cairo.",
        rangeTooLong: "Date range cannot exceed 366 days.",
      },
      states: {
        initialLoading: "Loading…",
        loading: "Loading revenue report...",
        loadErrorPrefix: "Unable to load revenue report.",
        updating: "Updating",
        outOfDateBadge: "Out of date",
        outOfDateDescription:
          "Displayed figures do not match the current selection.",
        emptyPeriodNotice: "No bills in this period.",
        stillChangingNote: "Today's figures are still changing.",
        newMonthNote:
          "A new month has just started, so there is little data yet. Choose Last month or Last 7 days for more.",
        voidedNote: (count: number, formattedAmount: string) =>
          count === 1
            ? `Voided: 1 bill (${formattedAmount}) is not included.`
            : `Voided: ${count} bills (${formattedAmount}) are not included.`,
        reportUpdatedAnnouncement: "Report updated.",
        emptyPeriodAnnouncement: "Report updated. No bills in this period.",
        rolloverAnnouncement:
          "The Cairo date changed and the report period was updated.",
      },
      summaryCards: {
        heading: "Summary",
        totalRevenue: "Total revenue",
        clinicShare: "Clinic share",
        vezeetaFees: "Vezeeta fees",
        doctorsShares: "Doctors' shares",
        bills: "Bills",
        averageBill: "Average bill",
        nonePlaceholder: "—",
      },
      chart: {
        byDayHeading: "Revenue by day",
        byMonthHeading: "Revenue by month",
        viewAsTableButton: "View as table",
        groupAriaDescription:
          "Bar chart of revenue over time. Refer to the text summary above or toggle View as table for full tabular data.",
        noRevenueSummary: "No revenue in this period.",
        summaryTotal: (formattedAmount: string) =>
          `Total revenue: ${formattedAmount}.`,
        summaryHighestDay: (dateLabel: string, formattedAmount: string) =>
          `Highest day: ${dateLabel} (${formattedAmount}).`,
        summaryHighestMonth: (monthLabel: string, formattedAmount: string) =>
          `Highest month: ${monthLabel} (${formattedAmount}).`,
        highestLabel: "Highest",
        zeroMarkerLabel: "0 EGP",
        readoutPrompt:
          "Use Left and Right arrow keys, hover, or tap a bar to inspect a period.",
        readoutLabel: (
          periodLabel: string,
          formattedAmount: string,
          billCount: number,
          shareText: string,
        ) =>
          `${periodLabel}: ${formattedAmount}, ${billCount} ${billCount === 1 ? "bill" : "bills"}, ${shareText} of total`,
        barAriaLabel: (
          periodLabel: string,
          formattedAmount: string,
          billCount: number,
          isHighest: boolean,
        ) =>
          `${periodLabel}: ${formattedAmount}, ${billCount} ${billCount === 1 ? "bill" : "bills"}${isHighest ? ", Highest" : ""}`,
        tableCaptionDay: "Revenue by day",
        tableCaptionMonth: "Revenue by month",
        dateColumn: "Date",
        monthColumn: "Month",
      },
      tables: {
        columns: {
          branch: "Branch",
          method: "Method",
          source: "Source",
          doctor: "Doctor",
          bills: "Bills",
          total: "Total",
          share: "Share",
          clinic: "Clinic",
          vezeetaFees: "Vezeeta fees",
          doctorsShares: "Doctors' shares",
        },
        byBranchHeading: "By branch",
        byBranchCaption: "Revenue by branch",
        byPaymentMethodHeading: "By payment method",
        byPaymentMethodCaption: "Revenue by payment method",
        byPatientSourceHeading: "By patient source",
        byPatientSourceCaption: "Revenue by patient source",
        byDoctorHeading: "By doctor",
        byDoctorCaption: "Revenue by doctor",
        totalRowLabel: "Total",
        totalAllDoctorsLabel: (count: number) => `Total (all ${count} doctors)`,
        showAllDoctors: (count: number) => `Show all ${count} doctors`,
        showTopDoctors: (limit: number) => `Show top ${limit} doctors`,
        inactiveDoctorTag: "Inactive",
      },
    },
    payoutBalances: {
      defaultDocumentTitle: "Payout balances",
      headingPrefix: "Payout balances",
      states: {
        initialLoading: "Loading…",
        loading: "Loading payout balances report...",
        loadErrorPrefix: "Unable to load payout balances report.",
        updating: "Updating",
        outOfDateBadge: "Out of date",
        outOfDateDescription:
          "Displayed figures do not match the current selection.",
        stillChangingNote: "Today's figures are still changing.",
        emptyActivityNotice: "No payouts or doctor earnings in this period.",
        noAttentionNeededNotice:
          "No outstanding or overpaid balances in this period.",
        reportUpdatedAnnouncement: "Report updated.",
        emptyActivityAnnouncement:
          "Report updated. No payouts or doctor earnings in this period.",
        noAttentionAnnouncement:
          "Report updated. No outstanding or overpaid balances in this period.",
        rolloverAnnouncement:
          "The Cairo date changed and the report period was updated.",
      },
      summaryCards: {
        heading: "Summary",
        doctorsShares: "Doctors' shares",
        paid: "Paid",
        outstanding: "Outstanding",
        overpaid: "Overpaid",
        overpaidExplanation:
          "Paid more than the doctor earned on some days, for example after a bill was voided.",
      },
      tables: {
        columns: {
          branch: "Branch",
          doctor: "Doctor",
          doctorsShares: "Doctors' shares",
          paid: "Paid",
          outstanding: "Outstanding",
          overpaid: "Overpaid",
          openDays: "Open days",
          oldestOpenDay: "Oldest open day",
          date: "Date",
          balance: "Balance",
        },
        byBranchHeading: "By branch",
        byBranchCaption: "Payout balances by branch",
        byDoctorHeading: "By doctor",
        byDoctorCaption: "Payout balances by doctor",
        attentionSwitchLabel: "Only doctors who need attention",
        hiddenSettledCount: (count: number) =>
          count === 1
            ? "1 settled doctor hidden"
            : `${count} settled doctors hidden`,
        shownSettledCount: (count: number) =>
          count === 1
            ? "1 settled doctor shown"
            : `${count} settled doctors shown`,
        expandDoctorDatesAriaLabel: (doctorName: string, branchCode: string) =>
          `Daily balances for ${doctorName} (${branchCode})`,
        expandButtonShow: "Dates",
        expandButtonHide: "Hide dates",
        datesTableCaption: (doctorName: string, branchCode: string) =>
          `Open and overpaid dates for ${doctorName} (${branchCode})`,
        settledDatesMessage:
          "No open or overpaid days in this period — all days are settled.",
        overpaidWord: "Overpaid",
        overpaidBy: (formattedAmount: string) =>
          `Overpaid by ${formattedAmount}`,
        totalRowLabel: "Total",
        totalAllDoctorsLabel: (count: number) =>
          `Total (all ${count} doctors)`,
        showAllDoctors: (count: number) => `Show all ${count} doctors`,
        showTopDoctors: (limit: number) => `Show top ${limit} doctors`,
        inactiveDoctorTag: "Inactive",
        nonePlaceholder: "—",
      },
    },
    csvExport: {
      billsButton: "Download bills (CSV)",
      payoutsButton: "Download payouts (CSV)",
      billsNote: "Includes voided bills, marked Voided.",
      payoutsNote: "Includes reversed payouts, marked Reversed.",
      financialDataNote: "Contains financial data. Store the file securely.",
      disabledLoading: "Wait for the report to finish loading",
      disabledFailed: "The report could not be loaded. Retry first.",
      disabledOutOfDate: "The report is out of date. Choose a valid period.",
      preparing: "Preparing file…",
      downloadStarted: "Download started.",
      cancelled: "Export cancelled.",
      cancelledReportChanged: "Export cancelled because the report changed.",
      errors: {
        downloadIncomplete:
          "The download did not finish. The file may be incomplete, so try again.",
      },
    },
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
    MANAGER_ONLY: "Only a manager can do this.",
    DATE_OUT_OF_WINDOW: "That date is outside the available history window.",
    MANAGER_ONLY_OPTION: "This option is available to managers only.",
    STATUS_CHANGE_MANAGER_ONLY: "Only a manager can make this status change.",
    SELF_ACTION_NOT_ALLOWED:
      "Another manager must perform this action. Use Change Password to update your own password.",
    LAST_MANAGER_REQUIRED: "At least one active manager account is required.",
    STALE_REVIEW:
      "This user's role or branch memberships changed while you were reviewing. Please review the updated memberships and try again.",
    MEMBERSHIP_REVIEW_REQUIRED:
      "Please review and confirm branch memberships before changing a manager to a receptionist.",
    USER_INACTIVE:
      "Cannot reset the password of an inactive user. Reactivate the user first.",
    ALREADY_INACTIVE:
      "This user is already inactive. The list has been refreshed.",
    ALREADY_ACTIVE: "This user is already active. The list has been refreshed.",
    USERNAME_TAKEN: "A user with this username already exists.",
    RESERVATION_IN_PAST:
      "Reservation date and time cannot be in the past.",
    RESERVATION_TOO_FAR_AHEAD:
      "Reservation date cannot be more than one year ahead.",
    DOCTOR_NOT_FOUND:
      "The selected doctor was not found in this branch. The doctor list has been refreshed.",
    DOCTOR_INACTIVE:
      "The selected doctor is inactive and cannot accept new reservations.",
    DOCTOR_NAME_TAKEN:
      "A doctor with this name already exists in this branch. If they are not in the list, a manager may need to reactivate them.",
    DOCTOR_HAS_UPCOMING_BOOKINGS:
      "This doctor has upcoming bookings. Cancel or move them in Reception first.",
    SLOT_TAKEN:
      "This doctor is already booked for the selected date and time.",
    INVALID_STATUS_TRANSITION:
      "This booking was updated or cannot be changed. The schedule has been refreshed.",
    RESERVATION_NOT_EDITABLE: "This booking can no longer be edited.",
    RESERVATION_HAS_PAYMENT:
      "Cannot cancel a reservation that has an active payment.",
    RESERVATION_CANCELLED:
      "Cannot record a payment for a cancelled reservation.",
    RESERVATION_ALREADY_BILLED:
      "This visit already has an active bill. Please confirm before adding another.",
    reservationAlreadyBilledWithCount: (count: number) =>
      count === 1
        ? "This visit already has 1 active bill. Please confirm before adding another."
        : `This visit already has ${count} active bills. Please confirm before adding another.`,
    IDEMPOTENCY_KEY_REUSED:
      "This bill could not be submitted. Please start a new bill.",
    ALREADY_VOIDED: "This bill has already been voided.",
    VOID_CLOCK_CONFLICT:
      "The bill could not be voided right now. Please try again in a moment.",
    PAYOUT_EXCEEDS_BALANCE:
      "That payout is more than the outstanding balance. Reload and try again.",
    payoutExceedsBalanceWithAmount: (formattedAmount: string) =>
      `That is more than the outstanding balance. At most ${formattedAmount} can be paid for this doctor and date.`,
    PAYOUT_EXCEEDS_BALANCE_NONE_OUTSTANDING:
      "Nothing is outstanding for this doctor on this date.",
    PAYOUT_ALREADY_REVERSED: "This payout has already been reversed.",
    PAYOUT_CLOCK_CONFLICT:
      "The payout could not be reversed right now. Please try again in a moment.",
    EXPORT_TOO_LARGE: "This period has too many rows. Choose a shorter period.",
    EXPORT_BUSY: "Another export is running. Try again in a few seconds.",
    EXPORT_TIMEOUT:
      "The export took too long. Choose a shorter period and try again.",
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
    TIMEOUT:
      "The request timed out. Please check whether the bill was saved before trying again.",
    UNKNOWN_ERROR: "Something went wrong. Please try again.",
  },
  doctors: {
    pageTitle: "Doctors",
    pageSubtitle:
      "Add doctors, update names and specialties, and deactivate or reactivate doctors in the selected branch.",
    addButton: "Add doctor",
    loading: "Loading doctors...",
    loadError: "Unable to load doctors.",
    emptyState: "No doctors in this branch.",
    tableCaption: "Doctors in the selected branch",
    counts: (active: number, inactive: number) =>
      `${active} active, ${inactive} inactive`,
    columns: {
      name: "Name",
      specialty: "Specialty",
      status: "Status",
      actions: "Actions",
    },
    status: {
      active: "Active",
      inactive: "Inactive",
    },
    actions: {
      edit: "Edit",
      deactivate: "Deactivate",
      reactivate: "Reactivate",
    },
    addDuplicateHint:
      "If this doctor is in the list as Inactive, reactivate them instead.",
    announcements: {
      added: "Doctor added.",
      updated: "Doctor updated.",
      deactivated: "Doctor deactivated.",
      reactivated: "Doctor reactivated.",
    },
    notices: {
      doctorNotFound:
        "This doctor is no longer available in this branch. The list has been refreshed.",
    },
    editDialog: {
      titlePrefix: "Edit",
      nameLabel: "Doctor name",
      specialtyLabel: "Specialty",
      submit: "Save changes",
      submitting: "Saving...",
    },
    deactivateDialog: {
      titlePrefix: "Deactivate",
      description:
        "Deactivated doctors cannot receive new bookings, while existing records and payouts remain available.",
      checkingBalance: "Checking the payout balance…",
      checkFailed: "The payout balance could not be checked.",
      noUnpaidBalance: "No unpaid balance in the last 366 days.",
      owedWarningBefore: "This doctor is still owed ",
      owedWarningAfter:
        " for the last 366 days. Deactivating does not pay or cancel this balance.",
      overpaidWarningBefore: "This doctor was overpaid by ",
      overpaidWarningAfter: " in the last 366 days.",
      upcomingBookingsError:
        "This doctor has upcoming bookings. Cancel or move them in Reception first.",
      confirm: "Deactivate",
      submitting: "Deactivating...",
    },
    reactivateDialog: {
      titlePrefix: "Reactivate",
      description:
        "This doctor will become active again and available for new bookings and bills.",
      confirm: "Reactivate",
      submitting: "Reactivating...",
    },
  },
} as const;

export function extractExistingTransactionCount(
  details: unknown,
): number | null {
  if (typeof details !== "object" || details === null || Array.isArray(details)) {
    return null;
  }
  const raw = (details as { existingTransactionCount?: unknown })
    .existingTransactionCount;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : null;
}

const REASON_SERVER_ERROR_CATEGORY_MAP: Readonly<
  Record<string, keyof ReasonMessages>
> = {
  "Void reason is required": "required",
  "Void reason must be a string": "genericFallback",
  "Void reason contains invalid Unicode characters": "invalidUnicode",
  "Void reason cannot contain control characters, tabs, or line breaks":
    "controlChars",
  "Void reason cannot contain bidirectional control characters": "bidiChars",
  "Void reason cannot contain zero-width characters": "zeroWidth",
  "Void reason must be between 5 and 200 characters": "length",
  "Void reason must describe the reason in Arabic or English words": "noLetter",
  "Describe the reason in words, without phone numbers": "digitRun",
};

/**
 * Maps a server `VALIDATION_ERROR` field error for the reason field
 * (`details.fieldErrors.reason`) to a screen-appropriate client message using
 * the required `reasonMessages` map. Returns `null` when the error does not
 * concern the reason. Never returns raw server text.
 */
export function extractVoidReasonFieldError(
  details: unknown,
  reasonMessages: ReasonMessages,
): string | null {
  if (typeof details !== "object" || details === null || Array.isArray(details)) {
    return null;
  }
  const fieldErrors = (details as { fieldErrors?: unknown }).fieldErrors;
  if (
    typeof fieldErrors !== "object" ||
    fieldErrors === null ||
    Array.isArray(fieldErrors)
  ) {
    return null;
  }
  const reasonErrors = (fieldErrors as Record<string, unknown>).reason;
  if (!Array.isArray(reasonErrors) || reasonErrors.length === 0) {
    return null;
  }
  for (const item of reasonErrors) {
    if (
      typeof item === "string" &&
      Object.prototype.hasOwnProperty.call(REASON_SERVER_ERROR_CATEGORY_MAP, item)
    ) {
      const category = REASON_SERVER_ERROR_CATEGORY_MAP[item];
      if (category) {
        return reasonMessages[category];
      }
    }
  }
  return reasonMessages.genericFallback;
}

export function extractMaxAmountEgp(details: unknown): number | null {
  if (typeof details !== "object" || details === null || Array.isArray(details)) {
    return null;
  }
  const raw = (details as { maxAmountEgp?: unknown }).maxAmountEgp;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : null;
}

export interface PayoutExceedsBalanceDetails {
  readonly outstandingAmount?: unknown;
}

/**
 * Extracts `details.outstandingAmount` from a `PAYOUT_EXCEEDS_BALANCE` error
 * payload only when `details` is a plain object and `outstandingAmount` is a
 * safe integer (positive, zero, or negative). Returns `null` otherwise.
 */
export function extractPayoutOutstandingAmount(details: unknown): number | null {
  if (typeof details !== "object" || details === null || Array.isArray(details)) {
    return null;
  }
  const raw = (details as PayoutExceedsBalanceDetails).outstandingAmount;
  return typeof raw === "number" && Number.isSafeInteger(raw) ? raw : null;
}

const egpLimitFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

function formatMaxEgpForMessage(maxAmount: number): string {
  return `${egpLimitFormatter.format(maxAmount)} EGP`;
}

function mapFieldValidationMessage(details: unknown): string | null {
  if (typeof details !== "object" || details === null || Array.isArray(details)) {
    return null;
  }
  const fieldErrors = (details as { fieldErrors?: unknown }).fieldErrors;
  if (
    typeof fieldErrors !== "object" ||
    fieldErrors === null ||
    Array.isArray(fieldErrors)
  ) {
    return null;
  }

  for (const value of Object.values(fieldErrors as Record<string, unknown>)) {
    if (!Array.isArray(value)) {
      continue;
    }
    for (const item of value) {
      if (
        typeof item === "string" &&
        Object.prototype.hasOwnProperty.call(VALIDATION_MESSAGE_MAP, item)
      ) {
        return VALIDATION_MESSAGE_MAP[item] ?? null;
      }
    }
  }

  return null;
}

export type ReservationDetailFieldKey =
  | "patientName"
  | "phone"
  | "date"
  | "time"
  | "room";

const RESERVATION_DETAIL_FIELD_KEYS: readonly ReservationDetailFieldKey[] = [
  "patientName",
  "phone",
  "date",
  "time",
  "room",
];

export function extractReservationValidationFieldErrors(
  details: unknown,
): Partial<Record<ReservationDetailFieldKey, string>> {
  if (typeof details !== "object" || details === null || Array.isArray(details)) {
    return {};
  }
  const fieldErrors = (details as { fieldErrors?: unknown }).fieldErrors;
  if (
    typeof fieldErrors !== "object" ||
    fieldErrors === null ||
    Array.isArray(fieldErrors)
  ) {
    return {};
  }

  const mapped: Partial<Record<ReservationDetailFieldKey, string>> = {};
  const record = fieldErrors as Record<string, unknown>;
  for (const key of RESERVATION_DETAIL_FIELD_KEYS) {
    const entries = record[key];
    if (!Array.isArray(entries) || entries.length === 0) {
      continue;
    }
    for (const item of entries) {
      if (
        typeof item === "string" &&
        Object.prototype.hasOwnProperty.call(VALIDATION_MESSAGE_MAP, item)
      ) {
        const translated = VALIDATION_MESSAGE_MAP[item];
        if (translated) {
          mapped[key] = translated;
          break;
        }
      }
    }
    if (!mapped[key]) {
      mapped[key] = messages.errors.VALIDATION_ERROR;
    }
  }
  return mapped;
}

export function mapApiErrorToMessage(error: ApiErrorInfo): string {
  if (error.isTimeout || error.code === "TIMEOUT") {
    return messages.errors.TIMEOUT;
  }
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
    case "MANAGER_ONLY":
      return messages.errors.MANAGER_ONLY;
    case "DATE_OUT_OF_WINDOW":
      return messages.errors.DATE_OUT_OF_WINDOW;
    case "MANAGER_ONLY_OPTION":
      return messages.errors.MANAGER_ONLY_OPTION;
    case "STATUS_CHANGE_MANAGER_ONLY":
      return messages.errors.STATUS_CHANGE_MANAGER_ONLY;
    case "SELF_ACTION_NOT_ALLOWED":
      return messages.errors.SELF_ACTION_NOT_ALLOWED;
    case "LAST_MANAGER_REQUIRED":
      return messages.errors.LAST_MANAGER_REQUIRED;
    case "STALE_REVIEW":
      return messages.errors.STALE_REVIEW;
    case "MEMBERSHIP_REVIEW_REQUIRED":
      return messages.errors.MEMBERSHIP_REVIEW_REQUIRED;
    case "USER_INACTIVE":
      return messages.errors.USER_INACTIVE;
    case "ALREADY_INACTIVE":
      return messages.errors.ALREADY_INACTIVE;
    case "ALREADY_ACTIVE":
      return messages.errors.ALREADY_ACTIVE;
    case "USERNAME_TAKEN":
      return messages.errors.USERNAME_TAKEN;
    case "RESERVATION_IN_PAST":
      return messages.errors.RESERVATION_IN_PAST;
    case "RESERVATION_TOO_FAR_AHEAD":
      return messages.errors.RESERVATION_TOO_FAR_AHEAD;
    case "DOCTOR_NOT_FOUND":
      return messages.errors.DOCTOR_NOT_FOUND;
    case "DOCTOR_INACTIVE":
      return messages.errors.DOCTOR_INACTIVE;
    case "DOCTOR_NAME_TAKEN":
      return messages.errors.DOCTOR_NAME_TAKEN;
    case "DOCTOR_HAS_UPCOMING_BOOKINGS":
      return messages.errors.DOCTOR_HAS_UPCOMING_BOOKINGS;
    case "SLOT_TAKEN":
      return messages.errors.SLOT_TAKEN;
    case "INVALID_STATUS_TRANSITION":
      return messages.errors.INVALID_STATUS_TRANSITION;
    case "RESERVATION_NOT_EDITABLE":
      return messages.errors.RESERVATION_NOT_EDITABLE;
    case "RESERVATION_HAS_PAYMENT":
      return messages.errors.RESERVATION_HAS_PAYMENT;
    case "RESERVATION_CANCELLED":
      return messages.errors.RESERVATION_CANCELLED;
    case "RESERVATION_ALREADY_BILLED": {
      const count = extractExistingTransactionCount(error.details);
      return count !== null
        ? messages.errors.reservationAlreadyBilledWithCount(count)
        : messages.errors.RESERVATION_ALREADY_BILLED;
    }
    case "IDEMPOTENCY_KEY_REUSED":
      return messages.errors.IDEMPOTENCY_KEY_REUSED;
    case "ALREADY_VOIDED":
      return messages.errors.ALREADY_VOIDED;
    case "VOID_CLOCK_CONFLICT":
      return messages.errors.VOID_CLOCK_CONFLICT;
    case "PAYOUT_EXCEEDS_BALANCE": {
      const outstandingAmount = extractPayoutOutstandingAmount(error.details);
      if (outstandingAmount === null) {
        return messages.errors.PAYOUT_EXCEEDS_BALANCE;
      }
      if (outstandingAmount > 0) {
        return messages.errors.payoutExceedsBalanceWithAmount(
          formatEgp(outstandingAmount),
        );
      }
      return messages.errors.PAYOUT_EXCEEDS_BALANCE_NONE_OUTSTANDING;
    }
    case "PAYOUT_ALREADY_REVERSED":
      return messages.errors.PAYOUT_ALREADY_REVERSED;
    case "PAYOUT_CLOCK_CONFLICT":
      return messages.errors.PAYOUT_CLOCK_CONFLICT;
    case "EXPORT_TOO_LARGE":
      return messages.errors.EXPORT_TOO_LARGE;
    case "EXPORT_BUSY":
      return messages.errors.EXPORT_BUSY;
    case "EXPORT_TIMEOUT":
      return messages.errors.EXPORT_TIMEOUT;
    case "NOT_FOUND":
      return messages.errors.NOT_FOUND;
    case "SERVICE_UNAVAILABLE":
      return messages.errors.SERVICE_UNAVAILABLE;
    case "INVALID_ORIGIN":
      return messages.errors.INVALID_ORIGIN;
    case "VALIDATION_ERROR": {
      const maxAmountEgp = extractMaxAmountEgp(error.details);
      if (maxAmountEgp !== null) {
        return messages.billing.newBill.validation.amountExceedsMax(
          formatMaxEgpForMessage(maxAmountEgp),
        );
      }
      const mapped = Object.prototype.hasOwnProperty.call(
        VALIDATION_MESSAGE_MAP,
        error.serverMessage,
      )
        ? VALIDATION_MESSAGE_MAP[error.serverMessage]
        : undefined;
      return (
        mapped ??
        mapFieldValidationMessage(error.details) ??
        messages.errors.VALIDATION_ERROR
      );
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

export function mapPayoutApiErrorToMessage(error: ApiErrorInfo): string {
  if (error.isTimeout || error.code === "TIMEOUT") {
    return messages.payouts.errors.TIMEOUT;
  }
  if (error.isNetworkError || error.code === "NETWORK_ERROR") {
    return messages.errors.NETWORK_ERROR;
  }
  if (error.code === "IDEMPOTENCY_KEY_REUSED") {
    return messages.payouts.errors.IDEMPOTENCY_KEY_REUSED;
  }
  if (error.code === "DOCTOR_NOT_FOUND") {
    return messages.payouts.errors.DOCTOR_NOT_FOUND;
  }
  return mapApiErrorToMessage(error);
}

/**
 * Maps CSV export errors without exposing server details, row limits,
 * Retry-After seconds, filenames, or billing-specific timeout wording.
 */
export function mapCsvExportApiErrorToMessage(error: ApiErrorInfo): string {
  if (error.code === "EXPORT_TOO_LARGE") {
    return messages.errors.EXPORT_TOO_LARGE;
  }
  if (error.code === "EXPORT_BUSY") {
    return messages.errors.EXPORT_BUSY;
  }
  if (error.code === "EXPORT_TIMEOUT") {
    return messages.errors.EXPORT_TIMEOUT;
  }
  if (
    error.isNetworkError ||
    error.code === "NETWORK_ERROR" ||
    error.isTimeout ||
    error.code === "TIMEOUT" ||
    error.code === "TRANSFER_FAILED"
  ) {
    return messages.reports.csvExport.errors.downloadIncomplete;
  }
  return mapApiErrorToMessage(error);
}
