export type AppLocale = "en" | "ar";

export function getDirectionForLocale(locale: AppLocale): "ltr" | "rtl" {
  return locale === "ar" ? "rtl" : "ltr";
}

export function applyDocumentLocale(locale: AppLocale = "en"): void {
  document.documentElement.lang = locale;
  document.documentElement.dir = getDirectionForLocale(locale);
}
