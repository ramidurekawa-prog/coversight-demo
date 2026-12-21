'use client';

import * as React from 'react';

import { Icon, RowMark } from '../../kit';
import { useCv, cvMoney, CV_GROUP, CV_NOW, Claim, Pill, PageHead } from '../core';
import { AsOf, Failed, ListState, Waiting, useList } from '../states';
import { engine, useEngine } from '../../engine';
import { COMPARISONS, dayLabel, HANDLED_KEY, needsAttention, PERIODS, portfolioView } from '../../../lib/data/page/portfolio';
import { MarginLines, RoomBars, roomColor, Spark } from './portfolio-charts';
import { Mark, ScoreTabs, SortTh } from './portfolio.tabs';
import { locationReport, roomBadges, roomMark, roomsHeadline, sortRows } from '../../../lib/data/page/scoreboard';
import s from './portfolio.module.css';
import { PagePart, PageParts } from '../page-parts';

const PREFS = 'cv-portfolio-view';
const DEFAULTS = { period: 'week', comparison: 'own', show: 'all', table: false };
/* A steady room whose contribution can't be counted yet is "not enough data", never "in the green" (roomMark). */
const NOT_YET = { tone: 'neutral', icon: 'Minus', label: 'Not enough data yet' };
const tierOf = (r) => (roomMark(r) === 'none' ? NOT_YET : TIER[r.priority.tier]);
const TIER = { urgent: { tone: 'bad', icon: 'Siren', label: 'Needs you' }, watch: { tone: 'warn', icon: 'TriangleAlert', label: 'Worth a look' }, steady: { tone: 'good', icon: 'ShieldCheck', label: 'In the green' } };
const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);

/* The view the owner picked survives going into a room and back. */
function usePrefs() {
  const [p, setP] = React.useState(DEFAULTS);
  React.useEffect(() => {
    try { const v = JSON.parse(window.sessionStorage.getItem(PREFS) || 'null'); if (v) setP({ ...DEFAULTS, ...v }); } catch { /* storage blocked */ }
  }, []);
  const set = (k, v) => setP((cur) => {
    const next = { ...cur, [k]: v };
    try { window.sessionStorage.setItem(PREFS, JSON.stringify(next)); } catch { /* storage blocked */ }
    return next;
  });
  return [p, set];
}

/** A figure's status, with its icon. Calculated and unavailable use the claim chip's styles. */
function Status({ m }) {
  const tip = [m.source, m.dataThrough && `Data through ${dayLabel(m.dataThrough)}`, ...(m.limitations || [])].filter(Boolean).join('. ');
  if (m.status === 'verified') return <Claim k="book" />;
  if (m.status === 'observed') return <Claim k="obs" />;
  if (m.status === 'estimated') return <Claim k="est" />;
  if (m.status === 'calculated') return <span className="cv-claim obs" title={tip}><Icon name="Calculator" size={12} keep />Calculated</span>;
  return <span className="cv-claim none" title={tip}><Icon name="Ban" size={12} keep />Unavailable</span>;
}

function Seg({ label, value, options, onChange }) {
  return (
    <div className={s.seg} role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? s.on : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

/** A change against the room's own normal, as an arrow chip. */
function Delta({ c }) {
  if (!c || c.unavailable || c.marginPts == null) return null;
  const flat = Math.abs(c.marginPts) < 1;
  return (
    <span className={`${s.delta} ${flat ? '' : c.marginPts > 0 ? s.up : s.down}`} title={`Contribution margin against its own last ${c.weeks} weeks`}>
      <Icon name={flat ? 'ArrowRight' : c.marginPts > 0 ? 'TrendingUp' : 'TrendingDown'} size={13} />{flat ? 'Margin as usual' : `${Math.abs(c.marginPts).toFixed(1)} pts`}
    </span>
  );
}

/** The group's own change: the latest period's margin against the 8 weeks before it. */
function groupChange(series, weeks) {
  const cur = series.slice(-weeks).filter(Boolean), base = series.slice(0, -weeks).slice(-8).filter(Boolean);
  if (!cur.length || base.length < 4) return null;
  const m = (a) => a.reduce((x, p) => x + p.contribution, 0) / a.reduce((x, p) => x + p.revenue, 0);
  return { marginPts: (m(cur) - m(base)) * 100, weeks: base.length };
}

/** One side of a location's report card: facts, each with its detail behind a tap. */
function LocList({ title, tone, icon, list, empty }) {
  return (
    <div className={`${s.locList} ${s['l' + tone]}`}>
      <span className={s.locListHead}><Icon name={icon} size={15} />{title}<span className={s.count}>{list.length}</span></span>
      {list.length ? (
        <ul>
          {list.map((x) => (
            <li key={x.k} className={x.tone ? s['i' + x.tone] : undefined}>
              <RowMark name={x.icon} />
              {x.sub ? <details><summary className={s.sumLine}>{x.text}</summary><span className="cv-xs cv-muted">{x.sub}</span></details> : <span>{x.text}</span>}
            </li>
          ))}
        </ul>
      ) : <span className="cv-small cv-muted">{empty}</span>}
    </div>
  );
}

/* ================================================================ Portfolio */
function CvPortfolio() {
  const cv = useCv();
  const eng = useEngine();
  const [prefs, setPref] = usePrefs();
  const [sort, setSort] = React.useState({ key: 'rank', dir: 'asc' });
  const real = eng.mode === 'server' && !!eng.org && !eng.org.sample;
  /* Verified savings come from the test windows, a list that loads after the page: until it is in (or when it failed) there is no figure, never $0. */
  const tests = useList('windows');
  const testsIn = !real || tests.ready;
  /* One clock for the render: the sample group lives on its own date. */
  const now = real ? Date.now() : Date.parse(`${CV_NOW.iso}T19:15:00Z`);
  const handled = Object.fromEntries(CV_GROUP.rows.map((r) => [r.id, eng.actions[r.id]?.[HANDLED_KEY] || {}]));
  const v = portfolioView(CV_GROUP, { real, windows: eng.windows || [], now, handled, period: prefs.period, comparison: prefs.comparison });
  const { rooms, ranked, totals: t, open } = v;
  const order = rooms.map((r) => r.id);
  const n = rooms.length, one = n === 1;
  // Feeds that stopped coming in, across the rooms: the same count each room's top bar shows.
  const feedsLate = rooms.reduce((sum, r) => sum + (r.stale || 0), 0);
  const tiles = prefs.show === 'attention' ? ranked.filter(needsAttention) : ranked;
  const con = t.contribution, sv = t.savings;
  const gc = groupChange(t.series, v.weeks);
  const top = ranked[0];
  const badges = roomBadges(rooms);
  const margin = (r) => (r.money.contribution.value != null && r.money.revenue.value ? r.money.contribution.value / r.money.revenue.value : null);
  const SORT = { rank: (r) => r.rank, name: (r) => r.name, revenue: (r) => r.money.revenue.value, contribution: (r) => r.money.contribution.value, margin, food: (r) => r.money.foodPct, labour: (r) => r.money.labourPct, saved: (r) => r.savings.runRate };
  const rows = sortRows(tiles, SORT[sort.key], sort.dir);

  const go = (roomId, page, params) => { cv.pickRoom(roomId); cv.go(page, params); };
  /* A room opens on its own days: the Scoreboard's other tab. */
  const openRoom = (id) => go(id, 'daily');
  const over = [eng.org?.name ?? 'Rosewood Restaurant Group', real ? (t.dataThrough ? `data through ${dayLabel(t.dataThrough)}` : 'waiting for your data') : `Sample · ${CV_NOW.week}`].join(' · ');

  return (
    <div className={`cv-page wide ${s.viz}`}>
      <ScoreTabs tab="portfolio" />
      {/* One restaurant whose numbers aren't complete: say what is missing under the headline, so it reads as a next step, not a verdict. */}
      <PageHead over={over} q={roomsHeadline(ranked, { period: prefs.period === 'week' ? 'this week' : 'over 4 weeks', kept: con.value, top })}
        sub={one && real && con.value == null ? rooms[0]?.money?.limitations?.[0] : undefined} />

      <div className={s.controls}>
        <Seg label="Reporting period" value={prefs.period} options={Object.entries(PERIODS).map(([k, p]) => [k, p.label])} onChange={(x) => setPref('period', x)} />
        {!one && <Seg label="Show restaurants" value={prefs.show} options={[['all', `All ${n}`], ['attention', `Needs attention · ${t.attention}`]]} onChange={(x) => setPref('show', x)} />}
        <span className={s.fresh}>
          {t.coverage.offline || t.coverage.stale ? <Pill tone="warn" icon="Clock">{[t.coverage.offline && `${t.coverage.offline} offline`, t.coverage.stale && `${t.coverage.stale} stale`].filter(Boolean).join(' · ')}</Pill>
            : real ? <Pill tone="good" icon="CircleCheck">{t.dataThrough ? `Through ${dayLabel(t.dataThrough)}` : 'No data yet'}</Pill>
              : <Pill icon="FlaskConical">Sample data</Pill>}
        </span>
      </div>

      {/* A location whose data couldn't be read is named, so the totals below are never taken for the whole group's. */}
      {(CV_GROUP.failed || []).length > 0 && (
        <Failed what={`${CV_GROUP.failed.map((f) => f.name).join(' and ')}’s data`} kept={`The totals below cover ${n} of ${n + CV_GROUP.failed.length} locations, so they are not the group’s total.`} onRetry={() => engine.hydrate()} />
      )}

      {/* Held: a room whose data stopped coming in shows its last good week with its date, never today's numbers. */}
      {real && rooms.some((r) => r.state === 'stale' || r.state === 'offline') && (
        <p className="cv-held" role="note"><b>Held back:</b> {rooms.filter((r) => r.state === 'stale' || r.state === 'offline').map((r) => `${one ? 'Your restaurant’s' : `${r.short}’s`} data stops at ${dayLabel(r.dataThrough)} (${r.dataAge} days ago)`).join('; ')}. {one ? 'Its figures' : 'Those figures'} are as of that day{one ? '' : ', and a room more than a week behind is left out of the group total'}. Bring the data up to date on Data.</p>
      )}

      <PageParts page="portfolio">
      <PagePart id="rooms">
      {/* ---- Every restaurant */}
      <section className="cv-col" style={{ gap: 10 }} aria-labelledby="pf-rooms">
        <div className={s.sectionHead}>
          <h3 id="pf-rooms" className="cv-h4">{one ? 'Your restaurant' : 'Location by location'}</h3>
          <Seg label="View" value={prefs.table ? 'table' : 'tiles'} options={[['tiles', 'By location'], ['table', 'Table']]} onChange={(x) => setPref('table', x === 'table')} />
        </div>
        {!prefs.table ? (
          <div className={s.locs}>
            {tiles.map((r) => {
              const T = tierOf(r), m = r.money;
              const rep = locationReport(r, open.filter((x) => x.roomId === r.id), { badges: badges[r.id] || [] });
              return (
                <article key={r.id} className={`${s.loc} ${s[r.priority.tier]}`} aria-labelledby={`loc-${r.id}`}>
                  <button type="button" className={s.locHead} onClick={() => openRoom(r.id)} aria-label={`${r.name}: open its days`}>
                    <span className={s.locName}>
                      {!one && <span className={s.rankBadge} aria-label={`Ranked ${r.rank} of ${n}`}>{r.rank}</span>}
                      <i style={{ background: roomColor(order.indexOf(r.id)) }} />
                      <span id={`loc-${r.id}`}>{r.short}</span>
                      <Pill tone={T.tone} icon={T.icon}>{T.label}</Pill>
                    </span>
                    <span className={s.locFig}>
                      <span className={s.big2}>{m.contribution.value == null ? '—' : cvMoney(Math.round(m.contribution.value))}</span>
                      <Delta c={m.change} />
                      {r.atRisk?.total > 0 && <span className={s.tileSub}><b>{cvMoney(r.atRisk.total)} a week at risk</b>{r.atRisk.red ? ' · a red week' : ''}{r.atRisk.paused ? ' · savings paused' : ''}</span>}
                      <span className={s.tileSub}>{m.contribution.value == null ? (r.state === 'sample' ? 'Sample numbers' : r.state === 'offline' ? `No data for ${r.dataAge} days` : r.state === 'nodata' ? 'Waiting for its first data, not a zero' : 'Incomplete data') : <>kept after food & labor · {pct(m.revenue.value ? m.contribution.value / m.revenue.value : null)} margin</>}</span>
                    </span>
                    <span className={s.locSpark}><Spark values={m.series.map((p) => p?.contribution ?? null)} color={roomColor(order.indexOf(r.id))} label={`${r.short} contribution, last 12 weeks`} /></span>
                    <span className={s.locGo}>Its days<Icon name="ArrowRight" size={14} /></span>
                  </button>
                  <div className={s.locCols}>
                    <LocList title="Going well" tone="good" icon="CircleCheck" list={rep.good} empty="Nothing stands out yet." />
                    <LocList title="Not going well" tone="bad" icon="TriangleAlert" list={rep.bad} empty="Nothing is going wrong." />
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="cv-card flush">
            <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Restaurants table">
              <table className="cv-table">
                <caption className={s.sr}>Restaurants ranked by priority, {PERIODS[prefs.period].label.toLowerCase()}</caption>
                <thead><tr>
                  <SortTh k="rank" label="#" sort={sort} setSort={setSort} first="asc" />
                  <SortTh k="name" label="Restaurant" sort={sort} setSort={setSort} first="asc" />
                  <th scope="col">Standing</th>
                  <SortTh k="revenue" label="Revenue" sort={sort} setSort={setSort} right />
                  <SortTh k="contribution" label="Contribution" sort={sort} setSort={setSort} right />
                  <SortTh k="margin" label="Margin" sort={sort} setSort={setSort} right />
                  <SortTh k="food" label="Food" sort={sort} setSort={setSort} right first="asc" />
                  <SortTh k="labour" label="Labor" sort={sort} setSort={setSort} right first="asc" />
                  <SortTh k="saved" label="Verified /wk" sort={sort} setSort={setSort} right />
                  <th scope="col">Data</th><th scope="col">Main issue</th>
                </tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={s.rowBtn} onClick={() => openRoom(r.id)}>
                      <td className="cv-num">{r.rank}</td>
                      <td><button type="button" className={s.linkish} onClick={(e) => { e.stopPropagation(); openRoom(r.id); }}>{r.name}</button></td>
                      <td><Mark mark={roomMark(r)} kind="room" /></td>
                      <td className="r cv-num">{r.money.revenue.value == null ? '—' : cvMoney(Math.round(r.money.revenue.value))}</td>
                      <td className="r"><span className="cv-num">{r.money.contribution.value == null ? '—' : cvMoney(Math.round(r.money.contribution.value))}</span> <Status m={r.money.contribution} /></td>
                      <td className="r cv-num">{pct(margin(r))}</td>
                      <td className="r cv-num">{pct(r.money.foodPct)}</td>
                      <td className="r cv-num">{pct(r.money.labourPct)}</td>
                      <td className="r cv-num">{testsIn ? cvMoney(Math.round(r.savings.runRate)) : '—'}</td>
                      <td className="cv-xs">{r.state === 'sample-group' ? 'Sample' : r.dataThrough ? dayLabel(r.dataThrough) : 'None'}</td>
                      <td className="cv-small">{r.mainIssue || '—'}</td>
                    </tr>
                  ))}
                </tbody>
                {!one && (
                  <tfoot><tr className={s.total}><td /><th scope="row" colSpan={2}>Group · {t.counted} of {n}</th><td className="r cv-num">{t.revenue == null ? '—' : cvMoney(Math.round(t.revenue))}</td><td className="r cv-num">{con.value == null ? '—' : cvMoney(Math.round(con.value))}</td><td className="r cv-num">{pct(con.value != null && t.revenue ? con.value / t.revenue : null)}</td><td className="r cv-num">{pct(t.foodPct)}</td><td className="r cv-num">{pct(t.labourPct)}</td><td className="r cv-num">{testsIn ? cvMoney(Math.round(sv.runRate)) : '—'}</td><td colSpan={2} /></tr></tfoot>
                )}
              </table>
            </div>
            {!one && <button type="button" className="cv-link cv-small" style={{ alignSelf: 'flex-start', marginTop: 10 }} onClick={() => cv.go('comparison')}>Before and after, room by room <Icon name="ArrowRight" size={13} /></button>}
          </div>
        )}
      </section>
      </PagePart>

      <PagePart id="numbers">
      {/* ---- Big numbers */}
      {/* The headline and the location cards already say the group total and who needs attention; a group only repeats what they don't. */}
      <div className={`${s.kpis} ${one ? '' : s.kpis2}`}>
        {one && <div className={s.kpi}>
          <div className={s.kpiHead}><span>Contribution</span><Status m={con} /></div>
          <span className={s.big}>{con.value == null ? '—' : cvMoney(Math.round(con.value))}</span>
          <div className={s.kpiFoot}>
            {gc && <Delta c={gc} />}
            <span className={s.kpiNote}>{con.value == null ? (rooms[0]?.money?.limitations?.[0] ?? 'Needs a full week of sales and payroll') : `after food & labor · ${t.counted === n ? (one ? 'your room' : `all ${n}`) : `${t.counted} of ${n} rooms`}`}</span>
          </div>
          {t.series.some(Boolean) && <Spark values={t.series.map((p) => p?.contribution ?? null)} label="Group contribution, last 12 weeks" />}
        </div>}
        {!testsIn ? (
          <div className={s.kpi}>
            <div className={s.kpiHead}><span>Verified savings</span><Claim k="book" /></div>
            {tests.failed ? <ListState name="windows" what="the verified tests" lines={0} /> : <Waiting what="the verified tests" lines={1} />}
          </div>
        ) : real && !sv.toDate && !sv.runRate && !sv.reversed.length && !sv.suspended ? (
          /* No test has been verified here yet: say so, never a $0 that reads like a result. */
          <button type="button" className={`${s.kpi} ${s.kpiBtn}`} onClick={() => cv.go('windows')} aria-label="Verified savings: none yet. Open the tests.">
            <div className={s.kpiHead}><span>Verified savings</span><Claim k="book" /></div>
            <span className={s.big}>None yet</span>
            <div className={s.kpiFoot}><span className={s.kpiNote}>Counted only once a change passes its test</span></div>
          </button>
        ) : (
          <button type="button" className={`${s.kpi} ${s.kpiBtn}`} onClick={() => cv.go(real ? 'windows' : 'ledger')} aria-label={`Verified savings ${cvMoney(Math.round(sv.runRate))} a week. Open the proof.`}>
            <div className={s.kpiHead}><span>Verified savings</span><Claim k="book" /></div>
            <span className={`${s.big} ${sv.runRate ? 'cv-up' : ''}`}>{cvMoney(Math.round(sv.runRate))}<small>/wk</small></span>
            <div className={s.kpiFoot}>
              <span className={s.kpiNote}>{cvMoney(Math.round(sv.toDate))} to date</span>
              {sv.reversed.length > 0 && <span className={`${s.delta} ${s.down}`}><Icon name="Undo2" size={13} />{sv.reversed.length} reversed</span>}
              {sv.suspended > 0 && <span className={`${s.delta} ${s.warnChip}`}><Icon name="CirclePause" size={13} />{cvMoney(Math.round(sv.suspended))} paused</span>}
            </div>
            {real && tests.at && <AsOf at={tests.at} label="Tests as of" />}
          </button>
        )}
        {one && <div className={s.kpi}>
          <div className={s.kpiHead}><span>Open items</span></div>
          <span className={s.big}>{one ? open.length : t.attention}{!one && <small> of {n}</small>}</span>
          <div className={s.dots} aria-label={rooms.map((r) => `${r.short}: ${tierOf(r).label}`).join(', ')}>
            {ranked.map((r) => <span key={r.id} className={`${s.dot} ${s[r.priority.tier]}`} title={`${r.short}: ${tierOf(r).label}`}><Icon name={tierOf(r).icon} size={12} />{r.short}</span>)}
          </div>
        </div>}
        <div className={s.kpi}>
          <div className={s.kpiHead}><span>{one ? 'Last week’s numbers' : 'Locations with last week’s numbers'}</span></div>
          <span className={s.big}>{t.coverage.complete}<small> of {n}</small></span>
          <div className={s.cover} role="img" aria-label={`${t.coverage.complete} of ${n} locations with complete data`}>
            {rooms.map((r) => <span key={r.id} className={r.counted ? s.covOk : r.state === 'sample' ? s.covSample : s.covBad} title={`${r.short}: ${r.counted ? 'complete' : r.state === 'sample' ? 'sample numbers' : r.state === 'offline' ? 'offline' : 'incomplete'}`} />)}
          </div>
          <span className={s.kpiNote}>{[t.coverage.sample && `${t.coverage.sample} sample`, t.coverage.offline && `${t.coverage.offline} offline`, t.coverage.stale && `${t.coverage.stale} stale`].filter(Boolean).join(' · ') || (feedsLate ? `This week’s numbers are in · ${feedsLate} feed${feedsLate === 1 ? ' needs' : 's need'} updating` : t.coverage.complete < n ? (one ? 'Not complete yet' : `${n - t.coverage.complete} not complete yet`) : 'Every location complete')}</span>
        </div>
      </div>
      </PagePart>

      <PagePart id="charts" when={!one}>
      {/* ---- Charts */}
      {!one && (
        <div className={s.charts}>
          <figure className={s.chart}>
            <figcaption><span>Contribution by restaurant</span><span className={s.cap}>{PERIODS[prefs.period].label}</span></figcaption>
            <RoomBars rooms={rooms} order={order} onOpen={openRoom} />
          </figure>
          <figure className={s.chart}>
            <figcaption><span>Margin, last 12 weeks</span><span className={s.cap}>after food & labor</span></figcaption>
            <MarginLines rooms={rooms} order={order} group={t.series} />
          </figure>
        </div>
      )}
      </PagePart>

      <PagePart id="detail">
      <details className={s.fold}>
        <summary><Icon name="Info" size={15} />How these numbers work</summary>
        <dl className={s.prov}>
          <dt>Contribution</dt><dd>Revenue − food − labor. Not net profit: rent and other costs aren’t taken off.{con.limitations.length ? ` ${con.limitations.join(' ')}` : ''}</dd>
          <dt>Group totals</dt><dd>Only locations with a complete period of their own data. Others are left out and flagged, never counted as zero. Rates are group totals over group sales.</dd>
          <dt>Verified savings</dt><dd>Verified tests only, at the low end of each measured range. {cvMoney(Math.round(sv.accrued))} accrued {prefs.period === 'week' ? 'this week' : 'in these 4 weeks'}. Estimates are never added.</dd>
          <dt>Arrows</dt><dd>Margin against the location’s own last 8 weeks, so locations of different sizes aren’t compared with each other.</dd>
          <dt>Compare</dt>
          <dd>
            <select className="input" style={{ width: 'auto', height: 32 }} value={prefs.comparison} onChange={(e) => setPref('comparison', e.target.value)} aria-label="Comparison">
              {Object.entries(COMPARISONS).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
            </select>
            {prefs.comparison !== 'own' && <span className="cv-xs cv-faint"> {rooms[0]?.money.change?.unavailable}</span>}
          </dd>
          <dt>Priority</dt><dd>Urgent issues first, then drops against a location’s own normal, open problems, missing data and the size of its best move against its own sales.</dd>
        </dl>
      </details>
      </PagePart>
      </PageParts>
    </div>
  );
}

export { CvPortfolio };
