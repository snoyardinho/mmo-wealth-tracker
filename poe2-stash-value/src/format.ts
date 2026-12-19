import type { Confidence } from "../shared/types";
export function num(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const d = Math.abs(n) >= 100 ? 1 : Math.abs(n) >= 1 ? digits : Math.abs(n) >= 0.01 ? 4 : 6;
  return n.toLocaleString(undefined, { maximumFractionDigits: d });
}
export function pct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
}
export function when(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  return `${d.toLocaleString()} (${mins < 1 ? "just now" : mins < 120 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`})`;
}
export const CONF_LABEL: Record<Confidence, string> = { high: "Reliable", medium: "Check", low: "Low confidence", none: "No price" };
