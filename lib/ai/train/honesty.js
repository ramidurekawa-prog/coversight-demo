/**
 * The honesty checks (item 14 of the learning plan): every gain has to hold
 * on real restaurants.
 *
 *  - evidenceOf(): how much of the evidence is real and how much Simulated.
 *  - honestyGate(): a record whose evidence is Simulated only is never fit to
 *    serve, whatever its decision says.
 *  - promotable(): the one check a server's servable() can call: the model in
 *    use was promoted by the newest promote or rollback, on real evidence,
 *    and, when it went through shadow mode, on real nights.
 *  - misspecification(): a gain on Simulated restaurants that does not show on
 *    real ones means the made-up ones are missing something real. It is
 *    reported, never hidden.
 *
 * Pure: no I/O, no clock, no Math.random.
 */
import { beats } from './promote.js';
import { SHADOW_RUNS } from './shadow.js';

const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const REGISTRY_VERSION = 'registry-1';

const tally = (units) => ({
  restaurants: new Set(units.map((u) => u.unit)).size,
  groups: new Set(units.map((u) => u.group)).size,
  units: units.length,
});

/**
 * Real and Simulated evidence in a dataset (buildDataset() output) or a list of units.
 * @param {{ units?: any[] } | any[]} dsOrUnits
 * @returns {{ real: { restaurants: number, groups: number, units: number }, simulated: { restaurants: number, groups: number, units: number } }}
 */
export function evidenceOf(dsOrUnits) {
  const units = (Array.isArray(dsOrUnits) ? dsOrUnits : Array.isArray(dsOrUnits?.units) ? dsOrUnits.units : []).filter(isObj);
  return { real: tally(units.filter((u) => u.simulated !== true)), simulated: tally(units.filter((u) => u.simulated === true)) };
}

/**
 * 'real', 'simulated' or 'mixed' for a pool, from the rows' own flags and
 * whether the dataset built from it was marked Simulated.
 * @param {{ patterns?: any[], records?: any[] } | null} pool
 * @param {boolean} dsSimulated
 * @returns {'real'|'simulated'|'mixed'}
 */
export function evidenceKind(pool, dsSimulated) {
  if (!dsSimulated) return 'real';
  const rows = [...(Array.isArray(pool?.patterns) ? pool.patterns : []), ...(Array.isArray(pool?.records) ? pool.records : [])];
  return rows.some((r) => isObj(r) && r.simulated !== true) ? 'mixed' : 'simulated';
}

const SIM_ONLY = 'Only Simulated evidence. A gain has to hold on real restaurants first.';

/**
 * May this record's model be served? Never on Simulated evidence alone.
 * A mixed pool is marked Simulated by buildDataset(), so it fails too.
 * @param {any} record
 * @returns {{ ok: boolean, reason: string }}
 */
export function honestyGate(record) {
  if (!isObj(record)) return { ok: false, reason: 'There is no record of how it was checked.' };
  if (record.simulated === true || record.evidence === 'simulated') return { ok: false, reason: SIM_ONLY };
  if (record.evidence === 'mixed') return { ok: false, reason: 'Part of its evidence was Simulated. A gain has to hold on real restaurants alone.' };
  if (record.decision === 'promote' && isObj(record.shadow) && record.shadow.real !== true) return { ok: false, reason: 'Its time in the background was not on real restaurants.' };
  return { ok: true, reason: 'Checked on real restaurants.' };
}

/**
 * Is the model in use fit to serve? The newest promote or rollback in the
 * history must be the promote of the version in use, its record must pass
 * honestyGate(), and when it came through shadow mode the verdict must come
 * from at least SHADOW_RUNS real runs. With neither left in the history (it
 * keeps the newest records only) it stands only when no record on file is
 * Simulated. With a trainer, the params must also be the trainer's version.
 * @param {any} reg
 * @param {{ id: string, version: string }} [trainer]
 */
export function promotable(reg, trainer) {
  if (!isObj(reg) || reg.v !== REGISTRY_VERSION || !Array.isArray(reg.history) || !isObj(reg.params)) return false;
  if (trainer && reg.model !== trainer.id) return false;
  const cur = reg.current;
  if (!Number.isInteger(cur)) return false;
  const params = reg.params[String(cur)];
  if (!isObj(params)) return false;
  if (trainer && params.version !== trainer.version) return false;
  const last = [...reg.history].reverse().find((h) => h?.decision === 'promote' || h?.decision === 'rollback');
  if (!last) return reg.history.every((h) => isObj(h) && h.simulated !== true && h.evidence !== 'simulated' && h.evidence !== 'mixed');
  if (last.decision !== 'promote' || last.version !== cur) return false;
  if (!honestyGate(last).ok) return false;
  if (isObj(last.shadow) && !(last.shadow.real === true && fin(last.shadow.nights) && last.shadow.nights >= SHADOW_RUNS)) return false;
  return true;
}

const gain = (trainer, c, b) => {
  if (!fin(c) || !fin(b) || b === 0) return null;
  const g = trainer?.better === 'lower' ? (b - c) / Math.abs(b) : (c - b) / Math.abs(b);
  return Math.round(g * 1e4) / 1e4;
};

/**
 * Did a model gain on Simulated restaurants but not on real ones? That means
 * the made-up restaurants are missing something real (the simulation is
 * misspecified). Not flagged the other way round, and not flagged when the
 * real side could not be scored (nothing to compare yet).
 * @param {{ simulated: { candidate: number|null, baseline: number|null }, real: { candidate: number|null, baseline: number|null } }} sides
 * @param {any} trainer
 * @returns {{ flag: boolean, text: string, simulatedGain: number|null, realGain: number|null, checked: boolean }}
 */
export function misspecification({ simulated, real } = /** @type {any} */ ({}), trainer) {
  const simulatedGain = gain(trainer, simulated?.candidate, simulated?.baseline);
  const realGain = gain(trainer, real?.candidate, real?.baseline);
  const checked = fin(real?.candidate) && fin(real?.baseline);
  if (!checked) return { flag: false, text: 'It has not been checked on real restaurants yet.', simulatedGain, realGain, checked };
  const simWins = beats(trainer, simulated?.candidate, simulated?.baseline);
  const realWins = beats(trainer, real.candidate, real.baseline);
  if (simWins && !realWins) {
    return { flag: true, text: 'It looked better on made-up restaurants but not on real ones, so the made-up ones are missing something real.', simulatedGain, realGain, checked };
  }
  return { flag: false, text: realWins ? 'The gain held on real restaurants.' : 'It showed no gain on made-up or real restaurants.', simulatedGain, realGain, checked };
}

/**
 * The Sous fact when a gain did not hold on real restaurants, else null.
 * @param {ReturnType<typeof misspecification> | null} report
 */
export function honestyFact(report) {
  if (!report || report.flag !== true) return null;
  return {
    id: 'learn:honesty', topic: 'track', label: 'Checked on real restaurants', go: 'how',
    text: `${report.text} I kept using what works on real restaurants. Made-up restaurants are only for testing the machinery, never for proof.`,
    say: 'A model looked better on made-up restaurants but not on real ones. I kept the one that works on real ones.',
    todo: 'Nothing to do. I only switch when a gain holds on real restaurants.',
  };
}
