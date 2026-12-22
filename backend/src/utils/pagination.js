/**
 * Parse a limit/offset query value into a safe integer. Anything that is not a
 * plain non-negative integer falls back to the default; the rest is clamped.
 */
export const clampInt = (value, fallback, min, max) => {
  if (!/^\d+$/.test(String(value ?? ''))) return fallback;
  return Math.min(Math.max(Number(value), min), max);
};

export const MAX_PAGE_SIZE = 500;
export const MAX_OFFSET = 10_000_000;
