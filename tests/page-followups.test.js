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
  test('Kitchen starts no trial and says nothing: the engine already shows the refusal', () => {
    const start = body(page('kitchen'), 'start');
    expect(start).toMatch(/const made = await engine\.createTask\(/);
    const stop = start.indexOf('if (!made) return;');
    expect(stop).toBeGreaterThan(-1);
    // Saving the running trial and the success words both come after the check.
    expect(start.indexOf('setTrials(')).toBeGreaterThan(stop);
    expect(start.indexOf('cv.toast(')).toBeGreaterThan(stop);
    // The button is freed either way.
    expect(start.indexOf('setBusy(false)')).toBeLessThan(stop);
    expect(start.match(/cv\.toast\(/g)).toHaveLength(1);
  });

  test('Tables says "Added to Today" only when a task came back', () => {
    const add = body(page('throughput'), 'add');
    expect(add).toMatch(/const made = await engine\.createTask\(/);
    expect(add).toMatch(/if \(made\) cv\.toast\('Added to Today\./);
    expect(add.match(/cv\.toast\(/g)).toHaveLength(1);
  });
});

describe('removing a person', () => {
  test('Team says they were signed out everywhere, which the server now does', () => {
    expect(page('team')).toContain("cv.toast('Removed from the group and signed out everywhere. Their login stays.')");
    expect(page('team')).not.toContain("'Removed from the group. Their login stays.'");
  });
});
