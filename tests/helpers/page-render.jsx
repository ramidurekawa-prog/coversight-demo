// Render a page the way the shell does, on the server side of React (no DOM needed), with the engine loaded
// against a stubbed server. Each test file must mock '../lib/client/auth' and 'next/navigation' itself
// (vi.mock is hoisted per file): see tests/page-states.test.jsx.
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { vi } from 'vitest';

import { SEED } from '../../lib/data/seed.js';

export const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

/** A signed-in group's first load, as /api/state answers it. */
export const stateFor = (role, { orgId = 'group-a', sample = true } = {}) => ({ org: { id: orgId, name: 'Rosewood', sample }, viewer: { userId: 'u1', role, name: 'Pat' }, base: SEED, inputs: {}, log: [], actions: {} });

/**
 * Load a fresh engine. `routes` maps a path (without its query) to a function of the request that returns a
 * reply; anything else answers an empty list. `role` null: no server (the browser-only demo).
 * `sample: false` loads it as a real group (pages then read the server's lists, not the sample's story).
 * @param {{ role?: string | null, sample?: boolean, routes?: Record<string, (init: any, path: string) => any> }} [o]
 */
export async function loadApp({ role = 'owner', routes = {}, sample = true } = {}) {
  vi.resetModules();
  const calls = [];
  const store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  vi.stubGlobal('window', { localStorage, location: { pathname: '/', search: '', assign: () => {} }, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal('setInterval', () => 1);
  const all = { '/api/state': () => (role ? reply(stateFor(role, { sample })) : reply({}, 404)), ...routes };
  vi.stubGlobal('fetch', async (path, init = {}) => {
    const bare = String(path).split('?')[0];
    calls.push({ path: String(path), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    const r = all[bare];
    return r ? r(init, String(path)) : reply({ tasks: [], windows: [], items: [], unread: 0 });
  });
  const { engine } = await import('../../components/engine.js');
  const { Screen } = await import('../../components/screen.jsx');
  const { CvCtx } = await import('../../components/screens/core.jsx');
  await engine.hydrate();
  // Server rendering reads the store's server snapshot (the first-load placeholder in the app): here it is the loaded state.
  engine.server = () => engine.get();
  // Let the lists the first load starts (tasks, windows) answer.
  await new Promise((r) => setTimeout(r, 0));
  const ctx = (demoRole = 'owner') => ({ go() {}, loc: engine.get().room, room: engine.get().room, version: engine.get().version, pickRoom() {}, role: demoRole, openDeriv() {}, approve() {}, toast() {}, tools: false });
  /** @param {string} page @param {{ id?: string, demoRole?: string }} [o] */
  const render = (page, { id, demoRole } = {}) => renderToStaticMarkup(<CvCtx.Provider value={ctx(demoRole)}><Screen page={page} id={id ?? null} /></CvCtx.Provider>);
  /** Render any element inside the app's context. */
  const renderEl = (el, { demoRole } = {}) => renderToStaticMarkup(<CvCtx.Provider value={ctx(demoRole)}>{el}</CvCtx.Provider>);
  return { engine, render, renderEl, calls };
}

/** The visible words of rendered HTML, tags dropped. */
export const words = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&apos;/g, '’').replace(/\s+/g, ' ').trim();

/** A request that never answers: the page stays in its loading state. */
export const hang = () => new Promise(() => {});
/** Wait for timers and answers in flight (debounced saves wait 350 ms). */
export const settle = (ms = 0) => new Promise((r) => setTimeout(r, ms));
