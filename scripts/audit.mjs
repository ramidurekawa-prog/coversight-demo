/**
 * The free Profitability Audit, from a folder of Toast data exports, run on the
 * machine that has the files (the founder-run version of the public /report page).
 *
 *   node scripts/audit.mjs <folder> [--name "Harbor Grill"] [--seats 90]
 *        [--short-hour 40 --idle-hour 22] [--out report.md]
 *
 * Same reader, model and findings as the app (lib/data/audit.js). No file is uploaded anywhere.
 */
import fs from 'node:fs';
import path from 'node:path';
import { auditFacts, auditMarkdown, auditRoom } from '../lib/data/audit.js';

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

/** Every .csv under the folder (one level of sub-folders, as Toast's export zip unpacks). */
function csvFiles(dir) {
  const found = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) for (const f of fs.readdirSync(p)) { if (/\.csv$/i.test(f)) found.push(path.join(p, f)); }
    else if (/\.csv$/i.test(e.name)) found.push(p);
  }
  return found;
}

const a = args(process.argv.slice(2));
const dir = a._[0];
if (!dir || !fs.existsSync(dir)) {
  console.error('Usage: node scripts/audit.mjs <folder of Toast export CSVs> [--name "Name"] [--seats 90] [--short-hour 40 --idle-hour 22] [--out report.md]');
  process.exit(1);
}
const texts = csvFiles(dir).map((p) => ({ name: path.basename(p), text: fs.readFileSync(p, 'utf8') }));
const name = a.name || 'Your restaurant';
const run = auditRoom(texts, { name, seats: a.seats });
if (!run.ok) { console.error(run.error); process.exit(1); }
const costs = Number(a['short-hour']) > 0 && Number(a['idle-hour']) > 0 ? { shortHour: Number(a['short-hour']), idleHour: Number(a['idle-hour']) } : null;
const md = auditMarkdown(auditFacts(run, { name, costs }));
if (a.out) { fs.writeFileSync(a.out, md); console.log(`Wrote ${a.out}`); } else console.log(md);
