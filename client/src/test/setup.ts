import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { resetServerClockOffset } from "../api/client";

afterEach(() => {
  cleanup();
  resetServerClockOffset();
  document.documentElement.lang = "en";
  document.documentElement.dir = "ltr";
  window.localStorage?.clear();
  window.sessionStorage?.clear();
  vi.restoreAllMocks();
});
