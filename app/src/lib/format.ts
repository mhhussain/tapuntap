/** Converts a Firestore Timestamp, Date, ISO string or epoch-millis number to epoch millis. */
export function toMillis(v: unknown): number | null {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") { const t = Date.parse(v); return Number.isNaN(t) ? null : t; }
  if (v instanceof Date) return v.getTime();
  const anyV = v as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
  if (typeof anyV.toMillis === "function") return anyV.toMillis();
  if (typeof anyV.seconds === "number") return anyV.seconds * 1000 + Math.floor((anyV.nanoseconds ?? 0) / 1e6);
  return null;
}

export function fmtTime(value: unknown): string {
  const ms = toMillis(value);
  if (!ms) return "";
  return new Date(ms).toLocaleString();
}

// Aligned to design --mana-* tokens (styles.css)
const COLOR_TONES: Record<string, string> = {
  W: "oklch(0.92 0.02 85)",   // bone
  U: "oklch(0.62 0.10 240)",  // slate-blue
  B: "oklch(0.40 0.04 320)",  // plum
  R: "oklch(0.60 0.16 30)",   // rust
  G: "oklch(0.58 0.10 150)",  // moss
};

export function colorTone(colors: string[]): string {
  if (!colors || colors.length === 0) return "oklch(0.65 0.01 80)"; // --mana-c colorless
  if (colors.length > 1) return "oklch(0.78 0.14 75)";              // multicolor → accent
  return COLOR_TONES[colors[0]] || "oklch(0.65 0.01 80)";
}
