import fs from 'node:fs';
import path from 'node:path';

const KEEP_BACKUPS = 60;

/** One JSON file, written safely, with a dated copy of each day's first version. */
export class Store {
  constructor(dir, seedFile) {
    this.dir = dir;
    this.file = path.join(dir, 'flips.json');
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    if (!fs.existsSync(this.file)) fs.copyFileSync(seedFile, this.file);
    // A damaged file stops the app here instead of being replaced by an empty one.
    try { this.state = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) {
      throw new Error(`${this.file} can't be read (${e.message}). Copy the newest file from ${path.join(dir, 'backups')} over it.`);
    }
  }

  save(next) {
    if (next?.rev !== this.state.rev) return { ok: false, state: this.state };
    if (!Array.isArray(next.trades) || typeof next.money !== 'object' || typeof next.items !== 'object') throw new Error('Not a valid save');
    const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const backup = path.join(this.dir, 'backups', `flips-${day}.json`);
    if (!fs.existsSync(backup)) {
      fs.copyFileSync(this.file, backup);
      const old = fs.readdirSync(path.dirname(backup)).filter((f) => /^flips-.*\.json$/.test(f)).sort().slice(0, -KEEP_BACKUPS);
      for (const f of old) fs.unlinkSync(path.join(path.dirname(backup), f));
    }
    const state = { ...next, rev: next.rev + 1 };
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(state, null, 1));
    fs.renameSync(`${this.file}.tmp`, this.file);
    this.state = state;
    return { ok: true, state };
  }
}
