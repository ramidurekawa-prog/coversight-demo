import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

/* Small page rules that have no model behind them: what a screen may say after the server answers. */
const page = (id) => readFileSync(`components/screens/pages/${id}.jsx`, 'utf8');
/** The body of `const <name> = async () => { ... };` in a page file. */
const body = (src, name) => {
  const from = src.indexOf(`const ${name} = async () => {`);
  expect(from, name).toBeGreaterThan(-1);
  return src.slice(from, src.indexOf('\n  };', from));
};

describe('a task the server refused', () => {
  test('Kitchen starts no trial unless the task was made, and says why with Try again', () => {
    const src = page('kitchen');
    const start = body(src, 'start');
    expect(start).toMatch(/const made = await adding\.add\(/);
    const stop = start.indexOf('if (!made) return;');
    expect(stop).toBeGreaterThan(-1);
    // Saving the running trial and the success words both come after the check.
    expect(start.indexOf('setTrials(')).toBeGreaterThan(stop);
    expect(start.indexOf('cv.toast(')).toBeGreaterThan(stop);
    expect(start.match(/cv\.toast\(/g)).toHaveLength(1);
    // The refusal is shown on the card, and Try again starts the whole trial again.
    expect(src).toMatch(/<TaskFailed t=\{adding\} what="the trial’s steps to Today" onRetry=\{start\} \/>/);
  });

  test('Tables says "Added to Today" only when a task came back, and says why when it didn’t', () => {
    const src = page('throughput');
    const add = body(src, 'add');
    expect(add).toMatch(/const made = await adding\.add\(/);
    expect(add).toMatch(/if \(made\) cv\.toast\('Added to Today\./);
    expect(add.match(/cv\.toast\(/g)).toHaveLength(1);
    expect(src).toMatch(/<TaskFailed t=\{adding\}/);
  });
});

describe('removing a person', () => {
  test('Team says they were signed out everywhere, which the server now does', () => {
    expect(page('team')).toContain("cv.toast('Removed from the group and signed out everywhere. Their login stays.')");
    expect(page('team')).not.toContain("'Removed from the group. Their login stays.'");
  });
});
