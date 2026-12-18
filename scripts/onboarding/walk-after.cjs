/**
 * The setup path after the 30-minute work, walked by a script the way an owner would do it: sign up (name,
 * restaurant, seats), drop every file on Getting started, press Load, then a week later drop only that week's
 * Toast export on the Data page. Same action costs as walk-before.cjs (scripts/onboarding/walk-lib.cjs).
 *   node scripts/onboarding/walk-after.cjs <bundle dir> <A|B> [base url] [shots dir]
 * Run scripts/onboarding/make-bundle.mjs and make-week.mjs first.
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { walk, settle } = require('./walk-lib.cjs');

const dir = process.argv[2] || '/tmp/ob';
const set = process.argv[3] || 'A';
const base = process.argv[4] || 'http://localhost:3000';
const shots = process.argv[5] || `/tmp/walk/after${set}`;
fs.mkdirSync(shots, { recursive: true });
const list = (d) => fs.readdirSync(path.join(dir, d)).map((f) => path.join(dir, d, f));
const files = [...list(set), ...list('shared')];
const week = fs.existsSync(path.join(dir, 'week')) ? list('week') : [];

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1366, height: 900 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  const posts = [];
  p.on('response', (r) => { if (r.request().method() === 'POST' && /\/api\/inputs/.test(r.url())) posts.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  const w = walk(p, `after, set ${set}`);
  const { act } = w;
  const shot = (n) => p.screenshot({ path: path.join(shots, `${n}.png`), fullPage: true });
  const timings = {};

  w.begin('Sign up');
  await w.wait(() => p.goto(`${base}/login/`));
  act.read();
  await act.fill(p.locator('#cv-email'), `owner${Date.now()}@example.com`, true);
  await act.click(p.locator('button[type=submit]'));
  await w.wait(() => p.locator('#cv-pw, #cv-code').first().waitFor());
  act.read();
  await act.click(p.getByText('New here? Create an account'));
  await act.fill(p.locator('#cv-newpw'), 'a long enough password here', true);
  await act.click(p.locator('button[type=submit]'));
  await w.wait(() => p.locator('#cv-name').waitFor({ timeout: 30000 }));
  act.read();
  await shot('01-setup');
  await act.fill(p.locator('#cv-name'), 'Sam Owner');
  await act.fill(p.locator('#cv-group'), 'Harbor Bistro');
  await act.fill(p.locator('#cv-seats'), '90');
  await act.click(p.locator('button[type=submit]'));
  await w.wait(async () => { await p.waitForURL(/start/, { timeout: 60000 }); await settle(p); });
  act.read();
  await shot('02-start');

  w.begin('Drop every file and load');
  const drop = p.locator('[data-quick-load] input[type=file]').first();
  await w.wait(() => drop.waitFor({ state: 'attached', timeout: 30000 }));
  let t = Date.now();
  await act.files(drop, files);
  await w.wait(() => p.locator('[data-quick-load="plan"]').waitFor({ timeout: 300000 }));
  timings.readMs = Date.now() - t;
  act.read();
  await shot('03-plan');
  const plan = await p.locator('[data-plan]').evaluateAll((els) => els.map((e) => ({ state: e.dataset.plan, text: e.innerText.split('\n').slice(0, 2).join(' · ') })));
  const load = p.getByRole('button', { name: /^Load \d+ files?$/ });
  t = Date.now();
  await act.click(load);
  await w.wait(() => p.locator('[data-quick-load="done"]').waitFor({ timeout: 600000 }));
  timings.loadMs = Date.now() - t;
  act.read();
  await shot('04-done');
  const done = await p.locator('[data-quick-load="done"]').innerText();

  w.begin('See the numbers');
  await w.wait(async () => { await p.goto(`${base}/today/`); await settle(p); });
  act.read();
  await shot('05-today');
  const today = (await p.locator('main').innerText().catch(() => '')).slice(0, 600);

  let repeat = null;
  if (week.length) {
    w.begin('Next week: drop the new week');
    await w.wait(async () => { await p.goto(`${base}/inputs/`); await settle(p); });
    act.read();
    const chooser = p.waitForEvent('filechooser', { timeout: 10000 });
    await act.click(p.getByRole('button', { name: /Upload files/ }).first());
    const fc = await chooser;
    t = Date.now();
    w.act.files({ setInputFiles: (x) => fc.setFiles(x) }, week);
    await w.wait(() => p.locator('[data-quick-load="plan"]').waitFor({ timeout: 120000 }));
    const readMs = Date.now() - t;
    act.read();
    await shot('06-week-plan');
    t = Date.now();
    await act.click(p.getByRole('button', { name: /^Load \d+ files?$/ }));
    await w.wait(() => p.locator('[data-quick-load="done"]').waitFor({ timeout: 300000 }));
    repeat = { readMs, loadMs: Date.now() - t, text: await p.locator('[data-quick-load="done"]').innerText() };
    act.read();
    await shot('07-week-done');
  }

  // The same plan on a phone.
  const m = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await m.context().addCookies(await p.context().cookies());
  await m.goto(`${base}/start/`); await settle(m);
  await m.screenshot({ path: path.join(shots, '08-phone-start.png'), fullPage: true });

  const r = { ...w.report(), timings, plan, done, repeat, today, errors, posts };
  fs.writeFileSync(path.join(shots, 'report.json'), JSON.stringify(r, null, 2));
  console.log(JSON.stringify(r, null, 2));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
