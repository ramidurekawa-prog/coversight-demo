// One freshness answer: the top bar and Connections both read the room's feeds
// through agedFeeds() then feedHealth(), so a Toast export past its age is
// stale on both, never "Data up to date" in one place and stale in the other.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { agedFeeds, EXPORT_STALE_DAYS, exportAgeDays, feedHealth } from '../lib/data/model.js';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const feeds = (end) => [
  { name: 'Toast', state: 'healthy', dataEnd: end },
  { name: 'Waitlist', state: 'off' },
  { name: 'Recipe costs', state: 'healthy' },
];

describe('feed freshness', () => {
  it('an export more than the limit old is stale, with its age said', () => {
    const old = agedFeeds(feeds('2026-10-25'), NOW);
    expect(exportAgeDays('2026-10-25', NOW)).toBe(44);
    expect(old[0]).toMatchObject({ state: 'stale' });
    expect(old[0].note).toMatch(/44 days old/);
    expect(feedHealth(old)).toMatchObject({ stale: 1, label: '1 needs updating' });
  });
  it('a recent export, and feeds with no last day, are left as they are', () => {
    const end = new Date(NOW - EXPORT_STALE_DAYS * 864e5).toISOString().slice(0, 10);
    const fresh = agedFeeds(feeds(end), NOW);
    expect(fresh).toEqual(feeds(end));
    expect(feedHealth(fresh).stale).toBe(0);
  });
  it('the top bar reads the aged count, not the un-aged one', () => {
    const shell = readFileSync(new URL('../components/shell.jsx', import.meta.url), 'utf8');
    expect(shell).toMatch(/feedHealth\(agedFeeds\(CV_D\.feeds\)\)/);
    expect(shell).not.toMatch(/CV_D\.staleCount/);
  });
});
