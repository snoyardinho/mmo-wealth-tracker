import { useEffect, useState } from "react";
import { SHARD_RECIPES, STALE_AFTER_MS, VOLUME_LOW_DIV, VOLUME_MEDIUM_DIV } from "../../shared/pricing";
import { EXCHANGE_TYPES, type Settings } from "../settings";

interface Props {
  settings: Settings;
  setSettings: (s: Settings) => void;
  leagues: { id: string; name: string }[];
  onRefresh: () => void;
}

export function SettingsPage({ settings, setSettings, leagues, onRefresh }: Props) {
  const [status, setStatus] = useState<string>("checking…");
  useEffect(() => {
    fetch("/api/status").then((r) => r.json()).then((s) => setStatus(`connected, source ${s.base}`)).catch(() => setStatus("backend not reachable"));
  }, []);
  const set = (p: Partial<Settings>) => setSettings({ ...settings, ...p });
  const toggle = (t: string) => set({ types: settings.types.includes(t) ? settings.types.filter((x) => x !== t) : [...settings.types, t] });
  return (
    <section className="settings">
      <label>League
        <select value={settings.league ?? ""} onChange={(e) => set({ league: e.target.value || null })}>
          <option value="">Current league{leagues[0] ? ` (${leagues[0].name})` : ""}</option>
          {leagues.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>
      <label>Refresh prices every
        <select value={settings.refreshMinutes} onChange={(e) => set({ refreshMinutes: Number(e.target.value) })}>
          {[5, 10, 15].map((m) => <option key={m} value={m}>{m} minutes</option>)}
        </select>
        <button onClick={onRefresh}>Refresh now</button>
      </label>
      <label>Show values in
        <select value={settings.valuation} onChange={(e) => set({ valuation: e.target.value as Settings["valuation"] })}>
          <option value="exalted">Exalted Orbs</option><option value="divine">Divine Orbs</option>
        </select>
      </label>
      <fieldset><legend>Price categories (more categories = more items the scanner can recognise)</legend>
        {EXCHANGE_TYPES.map((t) => (
          <label key={t.id} className="check">
            <input type="checkbox" checked={t.id === "Currency" || settings.types.includes(t.id)} disabled={t.id === "Currency"} onChange={() => toggle(t.id)} /> {t.label}
          </label>
        ))}
      </fieldset>
      <fieldset><legend>API</legend>
        <p>Prices come from the public poe.ninja API through this app's local server, which caches them (at most one request per category every 5 minutes). Status: <b>{status}</b>. No key is needed. To use another address, start the app with <code>NINJA_BASE=...</code>.</p>
      </fieldset>
      <fieldset><legend>Rules used</legend>
        <ul>
          {SHARD_RECIPES.map((r) => <li key={r.shard}>{r.ratio} × {r.shard} = 1 {r.orb}: a shard is never valued above orb ÷ {r.ratio} unless the shard market trades at least as much as the orb.</li>)}
          <li>Low confidence: under {VOLUME_LOW_DIV} Divine of recent volume, no recent data point, or prices older than {STALE_AFTER_MS / 3600000} hours. "Check": under {VOLUME_MEDIUM_DIV} Divine or a 7-day move over 300%.</li>
          <li>Items without a poe.ninja price count as 0 and are listed as "No price". Nothing is guessed.</li>
        </ul>
      </fieldset>
    </section>
  );
}
