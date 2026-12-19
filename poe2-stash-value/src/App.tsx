import { useEffect, useMemo, useState } from "react";
import type { InventoryRow } from "../shared/types";
import { valueInventory } from "../shared/valuation";
import { usePrices } from "./api";
import { Dashboard } from "./components/Dashboard";
import { Inventory } from "./components/Inventory";
import { Market } from "./components/Market";
import type { Shot } from "./components/ScreenshotCard";
import { SettingsPage } from "./components/SettingsPage";
import { Snapshots } from "./components/Snapshots";
import { Watchlist } from "./components/Watchlist";
import { when } from "./format";
import { DEFAULT_SETTINGS, usePersistent, usePersistentList, type Settings } from "./settings";

const TABS = ["Dashboard", "Inventory", "Market", "Watchlist", "Snapshots", "Settings"] as const;

export default function App() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Inventory");
  const [settings, setSettings] = usePersistent<Settings>("poe2sv.settings", DEFAULT_SETTINGS);
  const [rows, setRows] = usePersistentList<InventoryRow>("poe2sv.rows");
  const [shots, setShots] = useState<Shot[]>([]);
  const { leagues, league, prices, loading, error, typeErrors, reload } = usePrices(settings);

  // Keep the server's automatic snapshot job in step with the app's settings and stash.
  useEffect(() => {
    const t = setTimeout(() => {
      fetch("/api/snapshot-config", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ league: settings.league, types: settings.types, everyDays: settings.snapshotEveryDays, rows }),
      }).catch(() => {});
    }, 1000);
    return () => clearTimeout(t);
  }, [settings.league, settings.types, settings.snapshotEveryDays, rows]);

  const v = useMemo(() => (prices ? valueInventory(rows, prices) : null), [rows, prices]);

  return (
    <div className="app">
      <header>
        <h1>PoE2 Stash Value</h1>
        <nav>{TABS.map((t) => <button key={t} className={t === tab ? "on" : ""} onClick={() => setTab(t)}>{t}</button>)}</nav>
        <div className="status">
          {loading && <span className="spinner" />}
          <span>{league ?? "…"}</span>
          <span className="muted">{prices ? `prices ${when(prices.sourceUpdatedAt ?? prices.fetchedAt)}` : "loading prices"}</span>
        </div>
      </header>
      {error && <p className="warn">Price problem: {error}{prices ? " Showing the last prices that loaded." : ""}</p>}
      {typeErrors.map((e) => <p key={e} className="warn">Category not loaded: {e}</p>)}
      {prices?.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
      <main>
        {tab === "Dashboard" && <Dashboard v={v} prices={prices} unit={settings.valuation} />}
        {tab === "Inventory" && <Inventory prices={prices} rows={rows} setRows={setRows} shots={shots} setShots={setShots} v={v} unit={settings.valuation} />}
        {tab === "Market" && <Market prices={prices} rows={rows} />}
        {tab === "Watchlist" && <Watchlist league={league} settings={settings} rows={rows} />}
        {tab === "Snapshots" && <Snapshots league={league} settings={settings} setSettings={setSettings} rows={rows} unit={settings.valuation} />}
        {tab === "Settings" && <SettingsPage settings={settings} setSettings={setSettings} leagues={leagues} onRefresh={reload} />}
      </main>
      <footer className="muted sm">Prices: poe.ninja (not affiliated with Grinding Gear Games). Values are market estimates, not guaranteed sale prices.</footer>
    </div>
  );
}
