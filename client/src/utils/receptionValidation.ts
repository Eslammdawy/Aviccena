import { messages } from "../i18n/messages";
import {
  isIsoDateMoreThanOneYearAhead,
  isValidIsoDate,
} from "./cairoDate";

const MIN_TEXT_CODE_POINTS = 2;
const MAX_TEXT_CODE_POINTS = 100;
const MIN_ROOM_CODE_POINTS = 1;
const MAX_ROOM_CODE_POINTS = 50;
const MAX_PHONE_RAW_LENGTH = 40;

const CONTROL_CHAR_REGEX = /\p{Cc}/u;
const LINE_SEPARATOR_REGEX = /[\u2028\u2029]/;
const BIDI_CONTROL_REGEX = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const ZERO_WIDTH_REGEX = /[\u200B-\u200D\u2060\uFEFF]/;
const PHONE_STRIP_INVISIBLE_REGEX =
  /[\u061C\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
const UNICODE_SPACE_RUN_REGEX = /\p{Zs}+/gu;

const HAS_ARABIC_OR_LATIN_LETTER_REGEX =
  /(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})/u;
const ALLOWED_DOCTOR_NAME_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})\p{M}*|\u0640|[ .'\u2019()-])+$/u;
const ALLOWED_DOCTOR_SPECIALTY_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})\p{M}*|\u0640|[ .'\u2019()\/&,-])+$/u;
const ALLOWED_PATIENT_NAME_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})\p{M}*|\u0640|[ .'\u2019-])+$/u;
const ALLOWED_ROOM_REGEX =
  /^(?:(?=\p{L})(?:\p{Script=Latin}|\p{Script=Arabic})\p{M}*|\u0640|[0-9 \-\/.#()])+$/u;
const INVALID_TATWEEL_REGEX =
  /\u0640\u0640|(?:^|[^\p{L}\p{M}])\u0640|\u0640(?:$|[^\p{L}])/u;

const ALLOWED_PHONE_RAW_CHAR_REGEX = /^[0-9+\-.()\p{Zs}]+$/u;
const PHONE_SEPARATORS_REGEX = /[\p{Zs}\-.()]+/gu;
const EGYPTIAN_MOBILE_REGEX = /^01[0125][0-9]{8}$/;
const EGYPTIAN_LANDLINE_REGEX = /^0[2-9][0-9]{7,8}$/;
const INTERNATIONAL_E164_REGEX = /^\+[1-9][0-9]{7,14}$/;
const ALL_SAME_DIGIT_REGEX = /^([0-9])\1+$/;

const TIME_24H_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

function hasUnpairedSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function countCodePoints(value: string): number {
  return Array.from(value).length;
}

function normalizeArabicDigits(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x0660 && code <= 0x0669) {
      result += String.fromCharCode(0x30 + (code - 0x0660));
    } else if (code >= 0x06f0 && code <= 0x06f9) {
      result += String.fromCharCode(0x30 + (code - 0x06f0));
    } else {
      result += value[i];
    }
  }
  return result;
}

export function normalizeDoctorText(raw: string): string {
  return raw.replace(UNICODE_SPACE_RUN_REGEX, " ").trim().normalize("NFC");
}

function normalizeText(raw: string): string {
  return normalizeDoctorText(raw);
}

export function normalizePatientNameClient(raw: string): string {
  return normalizeText(raw);
}

export function normalizeRoomClient(raw: string): string | null {
  const normalized = normalizeText(normalizeArabicDigits(raw));
  return normalized.length === 0 ? null : normalized;
}

function checkTextHygiene(
  raw: string,
  messagesSet: {
    invalidUnicode: string;
    controlChars: string;
    bidiChars: string;
    zeroWidth: string;
  },
): string | null {
  if (hasUnpairedSurrogate(raw)) {
    return messagesSet.invalidUnicode;
  }
  if (CONTROL_CHAR_REGEX.test(raw) || LINE_SEPARATOR_REGEX.test(raw)) {
    return messagesSet.controlChars;
  }
  if (BIDI_CONTROL_REGEX.test(raw)) {
    return messagesSet.bidiChars;
  }
  if (ZERO_WIDTH_REGEX.test(raw)) {
    return messagesSet.zeroWidth;
  }
  return null;
}

function isValidEgyptianLocalNumber(digits: string): boolean {
  return (
    (EGYPTIAN_MOBILE_REGEX.test(digits) || EGYPTIAN_LANDLINE_REGEX.test(digits)) &&
    !ALL_SAME_DIGIT_REGEX.test(digits)
  );
}

export function normalizePhoneClient(raw: string): string | null {
  if (raw.length > MAX_PHONE_RAW_LENGTH) {
    return null;
  }
  if (
    hasUnpairedSurrogate(raw) ||
    CONTROL_CHAR_REGEX.test(raw) ||
    LINE_SEPARATOR_REGEX.test(raw)
  ) {
    return null;
  }

  const strippedInvisible = raw.trim().replace(PHONE_STRIP_INVISIBLE_REGEX, "");
  if (strippedInvisible.length === 0) {
    return null;
  }

  const asciiDigits = normalizeArabicDigits(strippedInvisible);
  if (!ALLOWED_PHONE_RAW_CHAR_REGEX.test(asciiDigits)) {
    return null;
  }

  let cleaned = asciiDigits.replace(PHONE_SEPARATORS_REGEX, "");
  if (cleaned.length === 0) {
    return null;
  }

  const plusIndex = cleaned.indexOf("+");
  if (plusIndex > 0) {
    return null;
  }
  if (plusIndex === 0 && cleaned.indexOf("+", 1) !== -1) {
    return null;
  }
  if (cleaned === "+") {
    return null;
  }

  if (cleaned.startsWith("00")) {
    cleaned = `+${cleaned.slice(2)}`;
  }

  if (cleaned.startsWith("+20")) {
    let rest = cleaned.slice(3);
    if (rest.startsWith("0")) {
      rest = rest.slice(1);
    }
    const local = `0${rest}`;
    return isValidEgyptianLocalNumber(local) ? local : null;
  }

  if (cleaned.startsWith("+")) {
    if (!INTERNATIONAL_E164_REGEX.test(cleaned)) {
      return null;
    }
    const digitsAfterPlus = cleaned.slice(1);
    if (ALL_SAME_DIGIT_REGEX.test(digitsAfterPlus)) {
      return null;
    }
    return cleaned;
  }

  return isValidEgyptianLocalNumber(cleaned) ? cleaned : null;
}

export function validateDoctorName(raw: string): string | null {
  const hygieneError = checkTextHygiene(raw, {
    invalidUnicode: "Doctor name contains invalid characters.",
    controlChars: "Doctor name cannot contain control characters, tabs, or line breaks.",
    bidiChars: "Doctor name cannot contain directional control characters.",
    zeroWidth: "Doctor name cannot contain invisible characters.",
  });
  if (hygieneError) {
    return hygieneError;
  }

  const normalized = normalizeText(raw);
  if (normalized.length === 0) {
    return messages.reception.validation.doctorNameRequired;
  }

  const len = countCodePoints(normalized);
  if (len < MIN_TEXT_CODE_POINTS || len > MAX_TEXT_CODE_POINTS) {
    return "Doctor name must be between 2 and 100 characters.";
  }

  if (
    !ALLOWED_DOCTOR_NAME_REGEX.test(normalized) ||
    (normalized.includes("\u0640") && INVALID_TATWEEL_REGEX.test(normalized))
  ) {
    return "Doctor name may contain only Arabic or Latin letters, spaces, and . ' ’ - ( ).";
  }

  if (!HAS_ARABIC_OR_LATIN_LETTER_REGEX.test(normalized)) {
    return "Doctor name must include at least one Arabic or Latin letter.";
  }

  return null;
}

export function validateDoctorSpecialty(raw: string): string | null {
  const hygieneError = checkTextHygiene(raw, {
    invalidUnicode: "Specialty contains invalid characters.",
    controlChars: "Specialty cannot contain control characters, tabs, or line breaks.",
    bidiChars: "Specialty cannot contain directional control characters.",
    zeroWidth: "Specialty cannot contain invisible characters.",
  });
  if (hygieneError) {
    return hygieneError;
  }

  const normalized = normalizeText(raw);
  if (normalized.length === 0) {
    return messages.reception.validation.doctorSpecialtyRequired;
  }

  const len = countCodePoints(normalized);
  if (len < MIN_TEXT_CODE_POINTS || len > MAX_TEXT_CODE_POINTS) {
    return "Specialty must be between 2 and 100 characters.";
  }

  if (
    !ALLOWED_DOCTOR_SPECIALTY_REGEX.test(normalized) ||
    (normalized.includes("\u0640") && INVALID_TATWEEL_REGEX.test(normalized))
  ) {
    return "Specialty may contain only Arabic or Latin letters, spaces, and . ' ’ - ( ) / & ,.";
  }

  if (!HAS_ARABIC_OR_LATIN_LETTER_REGEX.test(normalized)) {
    return "Specialty must include at least one Arabic or Latin letter.";
  }

  return null;
}

export function validatePatientName(raw: string): string | null {
  const hygieneError = checkTextHygiene(raw, {
    invalidUnicode: "Patient name contains invalid characters.",
    controlChars:
      "Patient name cannot contain control characters, tabs, or line breaks.",
    bidiChars: "Patient name cannot contain directional control characters.",
    zeroWidth: "Patient name cannot contain invisible characters.",
  });
  if (hygieneError) {
    return hygieneError;
  }

  const normalized = normalizeText(raw);
  if (normalized.length === 0) {
    return messages.reception.validation.patientNameRequired;
  }

  const len = countCodePoints(normalized);
  if (len < MIN_TEXT_CODE_POINTS || len > MAX_TEXT_CODE_POINTS) {
    return "Patient name must be between 2 and 100 characters.";
  }

  if (
    !ALLOWED_PATIENT_NAME_REGEX.test(normalized) ||
    (normalized.includes("\u0640") && INVALID_TATWEEL_REGEX.test(normalized))
  ) {
    return "Patient name may contain only Arabic or Latin letters, spaces, and . ' ’ -.";
  }

  if (!HAS_ARABIC_OR_LATIN_LETTER_REGEX.test(normalized)) {
    return "Patient name must include at least one Arabic or Latin letter.";
  }

  return null;
}

export function validatePhone(raw: string): string | null {
  if (raw.trim().length === 0) {
    return messages.reception.validation.phoneRequired;
  }
  if (normalizePhoneClient(raw) === null) {
    return "Enter a valid Egyptian or international phone number.";
  }
  return null;
}

export function validateRoom(raw: string): string | null {
  if (raw.trim().length === 0) {
    return null;
  }

  const hygieneError = checkTextHygiene(raw, {
    invalidUnicode: "Room contains invalid characters.",
    controlChars: "Room cannot contain control characters, tabs, or line breaks.",
    bidiChars: "Room cannot contain directional control characters.",
    zeroWidth: "Room cannot contain invisible characters.",
  });
  if (hygieneError) {
    return hygieneError;
  }

  const normalized = normalizeText(normalizeArabicDigits(raw));
  if (normalized.length === 0) {
    return null;
  }

  const len = countCodePoints(normalized);
  if (len < MIN_ROOM_CODE_POINTS || len > MAX_ROOM_CODE_POINTS) {
    return "Room must be between 1 and 50 characters.";
  }

  if (
    !ALLOWED_ROOM_REGEX.test(normalized) ||
    (normalized.includes("\u0640") && INVALID_TATWEEL_REGEX.test(normalized))
  ) {
    return "Room may contain only Arabic or Latin letters, digits, spaces, and - / . # ( ).";
  }

  return null;
}

export function validateBookingDate(
  raw: string,
  todayCairo: string,
): string | null {
  if (raw.trim().length === 0) {
    return messages.reception.validation.dateRequired;
  }
  if (!isValidIsoDate(raw)) {
    return messages.reception.validation.dateInvalid;
  }
  if (raw < todayCairo) {
    return messages.reception.validation.dateInPast;
  }
  if (isIsoDateMoreThanOneYearAhead(raw, todayCairo)) {
    return messages.reception.validation.dateTooFarAhead;
  }
  return null;
}

export function validateBookingTime(raw: string): string | null {
  if (raw.trim().length === 0) {
    return messages.reception.validation.timeRequired;
  }
  if (!TIME_24H_REGEX.test(raw)) {
    return messages.reception.validation.timeInvalid;
  }
  return null;
}

export type DoctorFieldKey = "name" | "specialty";

export function mapDoctorValidationErrorToField(
  serverMessage: string,
): DoctorFieldKey | null {
  if (/doctor specialty/i.test(serverMessage)) {
    return "specialty";
  }
  if (/doctor name/i.test(serverMessage)) {
    return "name";
  }
  return null;
}

export type ReservationFieldKey =
  | "doctorId"
  | "date"
  | "time"
  | "patientName"
  | "phone"
  | "room";

export function mapReservationValidationErrorToField(
  serverMessage: string,
): ReservationFieldKey | null {
  if (/doctorId/i.test(serverMessage)) {
    return "doctorId";
  }
  if (/patient name/i.test(serverMessage)) {
    return "patientName";
  }
  if (/phone/i.test(serverMessage)) {
    return "phone";
  }
  if (/^date\b/i.test(serverMessage)) {
    return "date";
  }
  if (/^time\b/i.test(serverMessage)) {
    return "time";
  }
  if (/^room\b/i.test(serverMessage)) {
    return "room";
  }
  return null;
}
