/**
 * The repeat upload: only the latest week of a bundle's Toast export, the way an owner downloads "last week" from
 * Toast. Reads <bundle dir>/A/*.zip (scripts/onboarding/make-bundle.mjs) and writes <bundle dir>/week/.
 *   node scripts/onboarding/make-week.mjs <bundle dir> [days]
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';

import { route } from '../../lib/data/sniff.js';
import { exportDays } from '../../lib/data/upload-days.js';
import { daysToFiles } from '../../lib/data/toast-api.js';
import { toCSV } from '../../lib/data/ingest.js';
import { TOAST_FILES } from '../../lib/data/toast.js';

const dir = process.argv[2] || '/tmp/ob';
const n = Number(process.argv[3] || 7);
const zips = readdirSync(join(dir, 'A')).filter((f) => f.endsWith('.zip'));
const r = route(zips.map((f) => ({ name: f, bytes: new Uint8Array(readFileSync(join(dir, 'A', f))) })));
const days = exportDays(r.toast).slice(-n);
const out = {};
for (const f of daysToFiles(days)) {
  const headers = [...new Set(f.rows.flatMap((x) => Object.keys(x)))];
  out[TOAST_FILES[f.kind].file] = strToU8(toCSV(headers, f.rows));
}
mkdirSync(join(dir, 'week'), { recursive: true });
writeFileSync(join(dir, 'week', `Toast data export ${days[0].day} to ${days.at(-1).day}.zip`), zipSync(out));
console.log(`Week in ${join(dir, 'week')}: ${days.length} days, ${days[0].day} to ${days.at(-1).day}`);
