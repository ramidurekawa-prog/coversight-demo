/**
 * The setup path as it was before the 30-minute work (main at b554833), walked by a
 * script the way an owner would do it. Kept so the before figure can be re-run.
 *   node scripts/onboarding/walk-before.cjs <bundle dir> <A|B> [base url] [shots dir]
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { walk, settle } = require('./walk-lib.cjs');

const dir = process.argv[2] || '/tmp/ob';
const set = process.argv[3] || 'A';
const base = process.argv[4] || 'http://localhost:3000';
const shots = process.argv[5] || '/tmp/walk/before';
fs.mkdirSync(shots, { recursive: true });
const files = [...fs.readdirSync(path.join(dir, set)).map((f) => path.join(dir, set, f)), ...fs.readdirSync(path.join(dir, 'shared')).map((f) => path.join(dir, 'shared', f))];

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1366, height: 900 } });
  const w = walk(p, `before, set ${set}`);
  const { act } = w;
  const unsaved = [];
  const shot = (n) => p.screenshot({ path: path.join(shots, `${n}.png`), fullPage: true });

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
  await act.fill(p.locator('#cv-name'), 'Sam Owner');
  await act.fill(p.locator('#cv-group'), 'Harbor Bistro');
  await act.click(p.locator('button[type=submit]'));
  await w.wait(async () => { await p.waitForURL(/today/, { timeout: 60000 }); await settle(p); });
  act.read();
  await shot('01-landed');

  // The new account is on a copy of the sample. Its own restaurant is made on Settings > Team.
  w.begin('Make the real restaurant');
  await act.click(p.getByRole('link', { name: 'Settings' }).first());
  await w.wait(async () => { await p.waitForURL(/team/); await settle(p); });
  act.read();
  await act.fill(p.getByPlaceholder('Group name'), 'Harbor Bistro');
  await act.fill(p.getByPlaceholder('Room 1 name'), 'Harbor Bistro');
  await act.click(p.getByRole('button', { name: 'Create the group' }));
  await w.wait(async () => { await p.waitForLoadState('load'); await p.waitForTimeout(500); await settle(p); });
  act.read();
  await shot('02-own-group');

  w.begin('Open Getting started');
  await w.wait(async () => { await p.goto(`${base}/start/`); await settle(p); });
  act.read();
  await shot('03-start');
  await act.click(p.getByRole('button', { name: 'Upload or type it in' }));
  await w.wait(async () => { await p.waitForURL(/inputs/); await settle(p); });
  act.read();
  await shot('04-data');

  w.begin('Drop every file');
  await act.click(p.getByText('Upload a file', { exact: false }).first());
  await w.wait(() => p.locator('input[type=file][multiple]').first().waitFor({ state: 'attached' }));
  await act.files(p.locator('input[type=file][multiple]').first(), files);
  await w.wait(() => p.locator('[data-found="1"]').waitFor({ timeout: 120000 }));
  act.read();
  await shot('05-found');

  w.begin('Load the Toast export');
  const toastLoad = p.locator('tr[data-row="toast"] button');
  if (await toastLoad.count()) {
    await act.click(toastLoad);
    await w.wait(async () => { await p.getByText(/Toast data loaded|Not saved|didn.t|Couldn/).first().waitFor({ timeout: 180000 }).catch(() => null); await settle(p); });
  }
  await shot('06-toast');

  // Each spreadsheet is opened, checked and saved one at a time.
  const labels = [];
  for (const row of await p.locator('[data-found="1"] tbody tr:not([data-row])').all()) {
    const t = (await row.locator('td').first().innerText()).split('\n')[0].trim();
    if (t && !/^Toast data loaded/.test(t)) labels.push(t);
  }
  for (const [i, label] of labels.entries()) {
    w.begin(`Review ${label}`);
    if (!(await p.locator('[data-found="1"]').count())) {
      // The list of dropped files is gone once the page reloads its data: the owner drops the files again.
      await p.waitForTimeout(500);
      const chooser = p.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null);
      await act.click(p.getByText('Upload a file', { exact: false }).first());
      const fc = await chooser;
      if (fc) { w.act.files({ setInputFiles: (x) => fc.setFiles(x) }, files); }
      else { const inp = p.locator('input[type=file][multiple]').first(); await inp.waitFor({ state: 'attached', timeout: 10000 }); await act.files(inp, files); }
      await w.wait(() => p.locator('[data-found="1"]').waitFor({ timeout: 60000 }).catch(async () => { await shot(`x-reopen-${i}`); throw new Error('list gone'); }));
    }
    const row = p.locator('[data-found="1"] tbody tr', { hasText: label }).first();
    act.read();
    const sel = row.locator('select');
    if (await sel.count() && !(await sel.inputValue())) {
      const guess = /invoice/i.test(label) ? 'invoices' : /count/i.test(label) ? 'counts' : /cost/i.test(label) ? 'recipes' : /schedule/i.test(label) ? 'shifts' : 'days';
      await act.pick(sel, guess);
    }
    await act.click(row.getByRole('button', { name: /Review|Opened/ }));
    await w.wait(() => p.getByRole('button', { name: /^Save/ }).first().waitFor({ timeout: 30000 }).catch(() => null));
    await p.waitForTimeout(400);
    act.read();
    await shot(`07-review-${i}`);
    const confirm = p.locator('label', { hasText: 'These columns are right' }).locator('input[type=checkbox]');
    if (await confirm.count()) await act.click(confirm.first());
    const save = p.getByRole('button', { name: /^Save/ }).first();
    await w.wait(() => p.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find((x) => /^Save/.test(x.textContent.trim())); return b && !b.disabled; }, null, { timeout: 30000 }).catch(() => null));
    if (await save.isEnabled().catch(() => false)) {
      await act.click(save);
      await w.wait(async () => { await p.waitForTimeout(300); await settle(p); });
      const sure = p.getByRole('button', { name: /^Save anyway|^Yes, save|^Confirm/ }).first();
      if (await sure.count()) { await act.click(sure); await w.wait(() => settle(p)); }
    } else {
      console.log(`Save not available for ${label}`);
      unsaved.push(label);
    }
    await shot(`08-saved-${i}`);
    const close = p.getByRole('button', { name: 'Close' }).first();
    if (await close.count()) { await act.click(close); await w.wait(() => settle(p)); }
  }
  await shot('09-end');
  const r = { ...w.report(), unsaved };
  fs.writeFileSync(path.join(shots, 'report.json'), JSON.stringify(r, null, 2));
  console.log(JSON.stringify(r, null, 2));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
