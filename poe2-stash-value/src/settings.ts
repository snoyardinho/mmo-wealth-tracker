import { useEffect, useState } from "react";

export const EXCHANGE_TYPES: { id: string; label: string }[] = [
  { id: "Currency", label: "Currency" }, { id: "Fragments", label: "Fragments" }, { id: "Abyss", label: "Abyssal Bones" },
  { id: "UncutGems", label: "Uncut Gems" }, { id: "LineageSupportGems", label: "Lineage Gems" }, { id: "Essences", label: "Essences" },
  { id: "SoulCores", label: "Soul Cores" }, { id: "Idols", label: "Idols" }, { id: "Runes", label: "Runes" },
  { id: "Ritual", label: "Omens" }, { id: "Expedition", label: "Expedition" }, { id: "Delirium", label: "Liquid Emotions" },
  { id: "Breach", label: "Catalysts" }, { id: "Verisium", label: "Verisium" }, { id: "Forgemarks", label: "Forgemarks & Bloodmarks" },
];

export interface Settings {
  league: string | null; // null = current league (first from poe.ninja)
  refreshMinutes: number; // 5..15
  valuation: "exalted" | "divine";
  types: string[]; // exchange categories to price; Currency is always included
  snapshotEveryDays: 0 | 1 | 2;
}

export const DEFAULT_SETTINGS: Settings = { league: null, refreshMinutes: 10, valuation: "exalted", types: ["Currency"], snapshotEveryDays: 1 };

export function usePersistent<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key);
      return s ? { ...(initial as object), ...JSON.parse(s) } as T : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => localStorage.setItem(key, JSON.stringify(v)), [key, v]);
  return [v, setV];
}

export function usePersistentList<T>(key: string): [T[], (v: T[] | ((p: T[]) => T[])) => void] {
  const [v, setV] = useState<T[]>(() => {
    try { return JSON.parse(localStorage.getItem(key) ?? "[]"); } catch { return []; }
  });
  useEffect(() => localStorage.setItem(key, JSON.stringify(v)), [key, v]);
  return [v, setV];
}
