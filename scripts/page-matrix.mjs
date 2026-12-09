// The page acceptance matrix (docs/release/pages.json), read from the code.
//
//   node scripts/page-matrix.mjs          writes docs/release/pages.json
//   node scripts/page-matrix.mjs --check  exits 1 when the file differs from the code
//
// Nothing in the matrix is typed by hand except `acceptance` (kept from the
// file as it stands). Every other field is read from the source with the
// TypeScript parser: a page's own file, and from there only the declarations
// it reaches by name through its imports. What cannot be read from code is
// null and is listed under `gaps`. tests/page-matrix.test.js fails when the
// file and the code disagree.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MATRIX_PATH = 'docs/release/pages.json';
export const VERSION = 1;

const PAGES_DIR = 'components/screens/pages';
const ENGINE = 'components/engine.js';
const EXT = ['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '/index.js', '/index.ts'];
const rd = (f) => readFileSync(join(ROOT, f), 'utf8');
const isFile = (f) => existsSync(join(ROOT, f)) && statSync(join(ROOT, f)).isFile();
const uniq = (a) => [...new Set(a)].sort();

/** An import specifier, as written in `from`, to a repo path (null: a package, or nothing there). */
function resolveFrom(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = relative(ROOT, resolve(join(ROOT, dirname(fromFile)), spec)).split('\\').join('/');
  for (const e of EXT) if (isFile(base + e)) return base + e;
  return null;
}

/* ------------------------------------------------------------------ one module, parsed */

const parsed = new Map();

/** A module as its top-level declarations: the names each one declares, the identifiers it uses and its node. */
function moduleOf(file) {
  if (parsed.has(file)) return parsed.get(file);
  const text = rd(file);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.(jsx|tsx)$/.test(file) ? ts.ScriptKind.TSX : file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const imports = new Map(); // local name -> { from, name }
  const exported = new Map(); // a name in an `export { … }` list -> the local name it stands for, or { from, name } when handed on from another module
  const stars = []; // `export * from` modules
  const decls = [];
  const bindingNames = (n, out) => {
    if (ts.isIdentifier(n)) out.push(n.text);
    else if (ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) for (const e of n.elements) if (!ts.isOmittedExpression(e)) bindingNames(e.name, out);
  };
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) {
      const from = resolveFrom(file, st.moduleSpecifier.text);
      const c = st.importClause;
      if (!c) continue;
      if (c.name) imports.set(c.name.text, { from, name: 'default' });
      if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) imports.set(c.namedBindings.name.text, { from, name: '*' });
      if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const el of c.namedBindings.elements) imports.set(el.name.text, { from, name: (el.propertyName || el.name).text });
      continue;
    }
    // An export list declares and runs nothing: each name is its declaration's, here (`export { a, b as c }`) or in the
    // module it is handed on from (`export { a } from './x'`). Read as a statement of its own it would be one that
    // always runs and uses every name in it, and any import from the file would reach all of them.
    if (ts.isExportDeclaration(st)) {
      const from = st.moduleSpecifier ? resolveFrom(file, st.moduleSpecifier.text) : null;
      if (!st.exportClause) stars.push(from);
      else if (ts.isNamedExports(st.exportClause)) for (const el of st.exportClause.elements) { const local = (el.propertyName || el.name).text; exported.set(el.name.text, st.moduleSpecifier ? { from, name: local } : local); }
      else exported.set(st.exportClause.name.text, { from, name: '*' }); // export * as ns from
      continue;
    }
    const names = [];
    if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) names.push(st.name ? st.name.text : 'default');
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) bindingNames(d.name, names);
    else if (ts.isExportAssignment(st)) names.push('default');
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) names.push('default');
    const uses = new Set();
    // References only: a property's name (`x.call`, `{ call: 1 }`, `<a href>`) is not a use of something called `call`.
    const isName = (n) => {
      const p = n.parent;
      return (ts.isPropertyAccessExpression(p) && p.name === n) || ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isJsxAttribute(p) || ts.isPropertySignature(p)) && p.name === n)
        || (ts.isBindingElement(p) && p.propertyName === n) || (ts.isQualifiedName(p) && p.right === n);
    };
    const walk = (n) => { if (ts.isIdentifier(n) && !isName(n)) uses.add(n.text); n.forEachChild(walk); };
    walk(st);
    // A statement that declares nothing (a call at module level) runs whenever the module is loaded.
    decls.push({ names, uses, node: st, always: names.length === 0 });
  }
  const m = { file, text, sf, imports, exported, stars, decls };
  parsed.set(file, m);
  return m;
}

/**
 * Everything a root reaches: the root file whole, then by name through imports, inside components/ and app/ only.
 * The engine is not walked: its calls are read by method name (engineRoutes).
 * @returns {{ file: string, decl: object }[]} reached declarations, the root's first
 */
export function reach(root) {
  const seen = new Set();
  const out = [];
  const queue = [];
  const add = (file, name, why = '') => {
    if (!file || file === ENGINE || !/^(components|app)\//.test(file) || !/\.(jsx?|tsx?)$/.test(file)) return;
    const m = moduleOf(file);
    // The name as the module declares it: an export list may give it another name, or hand it on from another module.
    const as = name === '*' ? null : m.exported.get(name);
    const local = typeof as === 'string' ? as : name;
    const here = m.decls.some((d) => d.names.includes(local));
    if (as && typeof as !== 'string') add(as.from, as.name, why); // export { a } from './x'
    else if (as && !here && m.imports.has(local)) add(m.imports.get(local).from, m.imports.get(local).name, why); // imported, then exported in a list
    else if (name === '*' || (!as && !here)) for (const from of m.stars) add(from, name, why); // export * from './x'
    m.decls.forEach((d, i) => {
      if (!(name === '*' || d.always || d.names.includes(local))) return;
      const key = `${file}#${i}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ file, decl: d, why });
      queue.push({ m, d });
    });
  };
  add(root, '*');
  while (queue.length) {
    const { m, d } = queue.shift();
    for (const id of d.uses) {
      const why = `${m.file} ${d.names[0] ?? '(module)'}`;
      if (m.imports.has(id)) { const im = m.imports.get(id); add(im.from, im.name === 'default' ? 'default' : im.name, why); } else add(m.file, id, why);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ routes a declaration calls */

let ROUTES = null;
function routes() {
  if (!ROUTES) {
    ROUTES = new Map();
    for (const r of JSON.parse(rd('docs/release/routes.json')).routes) {
      if (!ROUTES.has(r.route)) ROUTES.set(r.route, []);
      ROUTES.get(r.route).push(r.method);
    }
  }
  return ROUTES;
}

const HOLE = '\u0000';
/** '/api/…' as written (a template's holes marked) or null when the node is not such a string. */
function apiPath(n) {
  let s = null;
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) s = n.text;
  else if (ts.isTemplateExpression(n)) s = n.head.text + n.templateSpans.map((sp) => HOLE + sp.literal.text).join('');
  return s && s.startsWith('/api/') ? s : null;
}

/** The route in docs/release/routes.json a written path names, or null. */
export function routeFor(written) {
  const segs = written.split('?')[0].replace(/\/+$/, '').split('/');
  // A route written out in full wins over one with a placeholder (`/api/invites/accept` is not `/api/invites/[token]`).
  const fits = [...routes().keys()].filter((route) => {
    const rs = route.split('/');
    return rs.length === segs.length && rs.every((r, i) => (r.startsWith('[') ? segs[i] !== '' : r === segs[i]));
  });
  const holes = (route) => route.split('/').filter((r) => r.startsWith('[')).length;
  return fits.sort((a, b) => holes(a) - holes(b))[0] ?? null;
}

const explicitMethod = (text) => text.match(/\bmethod:\s*['"]([A-Z]+)['"]/)?.[1] ?? null;

/** A function's definition by name: in this file, or where it is imported from. */
function definitionOf(m, name) {
  let found = null;
  const walk = (n) => {
    if (found) return;
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n;
    else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) found = n.initializer;
    else n.forEachChild(walk);
  };
  walk(m.sf);
  if (found) return { m, fn: found };
  const im = m.imports.get(name);
  return im?.from && isFile(im.from) && /\.(jsx?|tsx?)$/.test(im.from) ? definitionOf(moduleOf(im.from), im.name) : null;
}

/** The function a node sits in, and the name it is known by. */
function enclosingFunction(n) {
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return { fn: p, name: p.name.text };
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return { fn: p, name: p.parent.name.text };
  }
  return null;
}

/**
 * The HTTP method(s) of one written path, read from how it is sent.
 * @returns {string[] | null} null: not a request (a comparison), or the method could not be read
 */
function methodsAt(m, lit) {
  let arg = lit;
  for (let p = lit.parent; p; arg = p, p = p.parent) {
    if (ts.isBinaryExpression(p) && p.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return []; // compared, not sent
    if (ts.isJsxAttribute(p)) return p.name.getText() === 'href' ? ['GET'] : null; // a download link
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) return /\.href$/.test(p.left.getText()) ? ['GET'] : null;
    if (!ts.isCallExpression(p) || p.arguments[0] !== arg) continue;
    const callee = ts.isIdentifier(p.expression) ? p.expression.text : ts.isPropertyAccessExpression(p.expression) ? p.expression.name.text : null;
    const args = p.arguments.map((a) => a.getText()).join(', ');
    const said = explicitMethod(args);
    if (said) return [said];
    if (callee === 'fetch' || callee === 'groupFetch') {
      // An `init` handed on from the function this sits in (`...(init || {})`): the method is whatever its callers pass.
      const inFn = enclosingFunction(p);
      const params = inFn ? inFn.fn.parameters.map((q) => q.name.getText()) : [];
      const spread = [...args.matchAll(/\.\.\.\(?\s*([A-Za-z_$][\w$]*)/g)].map((x) => x[1]).find((x) => params.includes(x));
      if (!spread) return ['GET'];
      const found = [];
      const walk = (n) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === inFn.name) found.push(explicitMethod(n.arguments.map((a) => a.getText()).join(', ')) || 'GET');
        n.forEachChild(walk);
      };
      walk(m.sf);
      return found.length ? uniq(found) : null;
    }
    const def = callee ? definitionOf(m, callee) : null;
    if (!def) return null;
    const body = def.fn.getText();
    if (/\?\s*'GET'\s*:\s*'POST'/.test(body)) {
      // helper(path, body[, method]): a GET with no body, else a POST, unless the third argument names the method
      const third = p.arguments[2];
      if (/\bmethod:\s*method\s*\|\|/.test(body) && third && ts.isStringLiteral(third)) return [third.text];
      return [p.arguments.length >= 2 && p.arguments[1].getText() !== 'undefined' ? 'POST' : 'GET'];
    }
    return [explicitMethod(body) || 'GET'];
  }
  return null;
}

/** Calls in one declaration: [{ route, method, via }]; `unread` collects what could not be read. */
function callsIn(file, decl, unread) {
  const m = moduleOf(file);
  const out = [];
  const walk = (n) => {
    const written = apiPath(n);
    if (written) {
      const methods = methodsAt(m, n);
      if (methods && methods.length === 0) return; // a comparison
      const route = routeFor(written);
      const shown = written.split(HOLE).join('{…}');
      if (!route) unread.push({ file, written: shown, why: 'no such route in docs/release/routes.json' });
      else if (!methods) unread.push({ file, written: shown, why: 'the method could not be read from the call' });
      else for (const method of methods) {
        if (routes().get(route).includes(method)) out.push({ route, method, via: file });
        else unread.push({ file, written: shown, why: `${method} is not a method of ${route} in docs/release/routes.json` });
      }
      return;
    }
    n.forEachChild(walk);
  };
  walk(decl.node);
  return out;
}

let ENGINE_ROUTES = null;
/** engine.<method>() → the routes it calls, following the engine's calls to itself. Read from components/engine.js. */
function engineRoutes(unread) {
  if (ENGINE_ROUTES) return ENGINE_ROUTES;
  const m = moduleOf(ENGINE);
  const own = new Map();
  const inner = new Map();
  const obj = m.decls.find((d) => d.names.includes('engine')).node.declarationList.declarations[0].initializer;
  for (const prop of obj.properties) {
    if (!prop.name) continue;
    const name = prop.name.getText();
    own.set(name, callsIn(ENGINE, { node: prop }, unread));
    const calls = new Set();
    const walk = (n) => { if (ts.isPropertyAccessExpression(n) && n.expression.getText() === 'engine') calls.add(n.name.text); n.forEachChild(walk); };
    walk(prop);
    inner.set(name, calls);
  }
  ENGINE_ROUTES = new Map();
  for (const name of own.keys()) {
    const seen = new Set();
    const all = [];
    // A method that reloads after a refusal (`void engine.hydrate()`) is not a read of its own: the load is the shell's, under `shared`.
    const go = (k) => { if (seen.has(k) || !own.has(k)) return; seen.add(k); all.push(...own.get(k)); inner.get(k).forEach((x) => { if (x !== 'hydrate') go(x); }); };
    go(name);
    if (name === 'hydrate') inner.get(name).forEach(go);
    ENGINE_ROUTES.set(name, all);
  }
  return ENGINE_ROUTES;
}

/* ------------------------------------------------------------------ states, by what the code draws */

/**
 * What counts as a state: a construct the code draws or sets, never a guess from a name. The first match in the
 * page's own files, then in what it reaches, is recorded with the text found, so a reader can open the file at it.
 */
export const STATE_MARKS = {
  loading: [
    { kind: 'placeholder', re: /aria-label="Loading"/ },
    { kind: 'text', re: /Loading the [a-z ]+…/ },
    { kind: 'text', re: /Loading…/ },
    { kind: 'component', re: /<Waiting\b/ },
  ],
  empty: [
    { kind: 'blank-room', re: /\broom\??\.blank\b/ },
    { kind: 'component', re: /<Empty\b/ },
    { kind: 'component', re: /className="cv-empty"/ },
    { kind: 'text', re: /No [a-z][a-z ’'-]{2,40} yet/ },
    { kind: 'text', re: /Nothing [a-z][a-z ’'-]{2,30} yet/ },
  ],
  error: [
    { kind: 'text', re: /[Cc]ouldn(’|&apos;)t (load|find|read)[a-z ]{0,24}/ },
    { kind: 'setter', re: /setErr\(/ },
    { kind: 'setter', re: /setError\(/ },
    { kind: 'setter', re: /setOffline\(/ },
    // The shared failed state (components/screens/states.jsx): "Couldn’t load …" with Try again.
    { kind: 'component', re: /<Failed\b/ },
  ],
  held: [
    { kind: 'text', re: /On hold\b/ },
    // The shared held note (components/screens/states.jsx Held): a paused action said beside the control it holds.
    { kind: 'component', re: /<Held\b/ },
    { kind: 'text', re: /Held back:/ },
    { kind: 'component', re: /<Held\b/ },
    { kind: 'refusal', re: /staleRefusal\(/ },
    { kind: 'component', re: /<Held\b/ },
  ],
  /* Read only when none of the above and no held saved key is found (so earlier rows keep their marks): an action
     that waits while the numbers behind it are stale, loading or offline (components/screens/states.jsx useHold). */
  heldHook: [
    { kind: 'hook', re: /\buseHold\(/ },
  ],
};

const codeLines = (text) => text.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(l));

/** The first construct of a kind: in the page's own files (`own: true`), else in a helper it reaches, which may be drawing only a part of the page. */
function stateIn(kind, mine, others) {
  for (const [own, reached] of [[true, mine], [false, others]]) {
    for (const { kind: k, re } of STATE_MARKS[kind]) {
      if (!own && k === 'text') continue; // words in a shared helper say nothing certain about this page
      for (const { file, decl } of reached) {
        for (const line of codeLines(decl.node.getText())) { const hit = line.match(re); if (hit) return { file, mark: hit[0].trim(), kind: k, own }; }
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ small readers */

/** The keys of a top-level object literal, read without running the file. */
function objectKeys(file, name) {
  const d = moduleOf(file).decls.find((x) => x.names.includes(name));
  const init = d.node.declarationList.declarations.find((x) => x.name.getText() === name).initializer;
  const obj = ts.isCallExpression(init) ? init.arguments[0] : init; // Object.freeze({...})
  return obj.properties.map((p) => p.name.getText().replace(/^['"]|['"]$/g, ''));
}

function appPageFiles(dir = 'app') {
  const out = [];
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (e.isDirectory()) { if (!(dir === 'app' && e.name === 'api')) out.push(...appPageFiles(`${dir}/${e.name}`)); } else if (/^page\.(tsx|jsx|ts|js)$/.test(e.name)) out.push(`${dir}/${e.name}`);
  }
  return out.sort();
}

/** Every test file with the repo files it imports or names by path. */
function testIndex() {
  const out = [];
  for (const name of readdirSync(join(ROOT, 'tests')).sort()) {
    if (!/\.test\.(js|jsx|ts)$/.test(name)) continue;
    const file = `tests/${name}`;
    const text = rd(file);
    const touches = new Set();
    for (const x of text.matchAll(/(?:from\s+|import\(\s*)['"`](\.[^'"`$]+)['"`]/g)) { const r = resolveFrom(file, x[1]); if (r) touches.add(r); }
    for (const x of text.matchAll(/['"`]((?:components|lib|server|app)\/[\w\-./[\]]+\.(?:jsx?|tsx?))['"`]/g)) if (isFile(x[1])) touches.add(x[1]);
    out.push({ file, text, touches });
  }
  return out;
}

/* ------------------------------------------------------------------ one record */

/** lib modules that carry a request or a rule, not a figure: never a page's source of truth. */
const PLUMBING = /^lib\/(auth|client)\/|^lib\/pages\.js$/;
/** The derived room and its parts, as components/screens/core.jsx hands them out (CV_D, CV_GROUP, CV_PROOF, …). */
const CORE_ROOM = /^CV_[A-Z_]+$/;

/** What a root reaches, as the fields of a record. `own`: is this file the page's own (states and sources lead with it). */
function readRoot(root, own, ctx) {
  const reached = reach(root);
  const mine = reached.filter((r) => own(r.file));
  const others = reached.filter((r) => !own(r.file));
  const calls = [];
  const checks = [];
  const saved = new Map();
  let auth = false;
  for (const { file, decl } of reached) {
    const m = moduleOf(file);
    calls.push(...callsIn(file, decl, ctx.unread));
    const fromEngine = (id) => m.imports.get(id)?.from === ENGINE;
    const walk = (n) => {
      if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'engine' && fromEngine('engine')) {
        for (const c of ctx.engine.get(n.name.text) || []) calls.push({ ...c, via: file });
        // engine.act(key, …) and engine.saved(key) name a saved decision the same way useSaved does
        const call = n.parent;
        if ((n.name.text === 'act' || n.name.text === 'saved') && ts.isCallExpression(call) && call.expression === n && call.arguments[0]) {
          const key = stringOf(m, call.arguments[0]);
          if (key === null) ctx.unread.push({ file, written: `engine.${n.name.text}(…)`, why: 'the saved key is not a plain string' });
          else if (!saved.has(key)) saved.set(key, { file, mark: `engine.${n.name.text}(${call.arguments[0].getText()}` });
        }
      }
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const callee = n.expression.text;
        if (callee === 'useSaved' && fromEngine('useSaved')) {
          const k = n.arguments[0];
          const key = k ? stringOf(m, k) : null;
          if (key === null) ctx.unread.push({ file, written: 'useSaved(…)', why: 'the saved key is not a plain string' });
          else if (!saved.has(key)) saved.set(key, { file, mark: `useSaved(${k.getText()}` });
          for (const c of ctx.engine.get('act')) calls.push({ ...c, via: file });
        }
        if (callee === 'can' && m.imports.get('can')?.from === 'lib/auth/roles.js') {
          const p = n.arguments[1];
          if (p && ts.isStringLiteral(p)) checks.push({ permission: p.text, file });
          else ctx.unread.push({ file, written: n.getText().slice(0, 60), why: 'the permission is not a plain string' });
        }
      }
      if (ts.isIdentifier(n) && n.text === 'authClient' && m.imports.get('authClient')?.from === 'lib/client/auth.ts' && !ts.isImportSpecifier(n.parent)) auth = true;
      n.forEachChild(walk);
    };
    walk(decl.node);
  }
  if (auth) calls.push({ route: '/api/auth/[...all]', method: '*', via: 'lib/client/auth.ts authClient' });
  const key = (c) => `${c.route} ${c.method}`;
  const byCall = new Map();
  for (const c of calls) { if (!byCall.has(key(c))) byCall.set(key(c), { route: c.route, method: c.method, via: [] }); byCall.get(key(c)).via.push(c.via); }
  const all = [...byCall.values()].map((c) => ({ ...c, via: uniq(c.via) })).sort((a, b) => key(a).localeCompare(key(b)));
  // lib modules the page's own files import and use
  const client = new Set();
  const room = new Set();
  const server = new Set();
  for (const { file, decl } of mine) {
    const m = moduleOf(file);
    for (const id of decl.uses) {
      const im = m.imports.get(id);
      if (im?.from?.startsWith('lib/') && !PLUMBING.test(im.from)) client.add(im.from);
      if (im?.from?.startsWith('server/')) server.add(im.from);
      if (CORE_ROOM.test(id) && im?.from === 'components/screens/core.jsx') room.add(id);
    }
  }
  for (const c of all) {
    const rf = `app${c.route}/route.ts`;
    if (!isFile(rf)) continue;
    for (const im of moduleOf(rf).imports.values()) if (im.from?.startsWith('server/')) server.add(im.from);
  }
  const states = {};
  for (const kind of Object.keys(STATE_MARKS)) states[kind] = stateIn(kind, mine, others);
  const heldHook = states.heldHook;
  delete states.heldHook;
  return {
    reads: all.filter((c) => c.method === 'GET'),
    writes: all.filter((c) => c.method !== 'GET'),
    saved: [...saved.entries()].map(([k, at]) => ({ key: k, file: at.file, mark: at.mark, serverKey: ctx.actionKeys.includes(k), heldWhenStale: ctx.held.includes(k) })).sort((a, b) => a.key.localeCompare(b.key)),
    checks: uniq(checks.map((c) => `${c.permission}\u0001${c.file}`)).map((s) => { const [permission, file] = s.split('\u0001'); return { permission, file }; }),
    source: { room: [...room].sort(), client: uniq(client), server: uniq(server) },
    states,
    heldHook,
    files: uniq(mine.map((r) => r.file)),
  };
}

/** A string as the code gives it: written out, or a top-level constant of the same file set to one. */
function stringOf(m, n) {
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  if (!ts.isIdentifier(n)) return null;
  const im = m.imports.get(n.text);
  if (im) return im.from && isFile(im.from) && /\.(jsx?|tsx?)$/.test(im.from) ? stringOf(moduleOf(im.from), ts.factory.createIdentifier(im.name)) : null;
  const d = m.decls.find((x) => x.names.includes(n.text));
  const init = d && ts.isVariableStatement(d.node) ? d.node.declarationList.declarations.find((x) => x.name.getText() === n.text)?.initializer : null;
  return init && (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) ? init.text : null;
}

/** Test files that import or name one of these modules. */
const testsFor = (modules, ctx) => ctx.tests.filter((t) => modules.some((f) => t.touches.has(f))).map((t) => t.file);

/** The modules that are about one page and nothing else: its own files, its lib/data/page readers, its /api/page routes and their server/page modules. */
function pageModules(rec) {
  const out = new Set(rec.files);
  for (const f of [...rec.source.client, ...rec.source.server]) if (/^(lib\/data\/page|server\/page)\//.test(f)) out.add(f);
  for (const c of [...rec.reads, ...rec.writes]) if (c.route.startsWith('/api/page/')) out.add(`app${c.route}/route.ts`);
  return [...out];
}

/* ------------------------------------------------------------------ the matrix */

const ABOUT = [
  'The page acceptance matrix: every page of the app, where it sits, what the code checks before showing or doing something on it, the server routes it calls, where its numbers come from, the states the code draws, and the tests that name it.',
  'Written by `node scripts/page-matrix.mjs` from the source; tests/page-matrix.test.js fails when a page in lib/pages.js or a page route under app/ has no record, when a record names a page, route, method, permission, file or test that does not exist, and when this file differs from what the code says. Only `acceptance` is kept by hand.',
  'How each field is read. nav: lib/pages.js (CV_NAV, CV_TABS, CV_SETTINGS, CV_FOLDED). door: lib/auth/gate.js. permissions.page: the permission the page as a whole needs; null because no code checks one (see gaps). permissions.checks: every can(role, permission) the page reaches, with the file it is in. reads and writes: every /api path the page file writes down, and those in the declarations it reaches by name through its imports, with the method read from the call (reads are GET, writes are every other method, including a POST that only checks something); `via` is the file the call is written in (a call made through components/engine.js or useSaved is listed at the file that makes it). Who may call a route is in docs/release/routes.json. saved: the keys named in useSaved, engine.act and engine.saved (written through POST /api/actions, read with the first load; a key read straight out of the engine\'s `actions` is not listed); serverKey: the key is one the server accepts (docs/release/actions.json); heldWhenStale: the key is refused while the last refresh failed (lib/client/backend.js). source.room: the parts of the derived room the page\'s own files read from components/screens/core.jsx (CV_D and the rest, all computed by lib/data/model.js over the seed-shaped data and the stored inputs); source.client: lib modules the page\'s own files use (lib/auth, lib/client and lib/pages.js left out: they carry requests and rules, not figures); source.server: server modules the routes it calls import. states: the first construct of each kind found in the page\'s own files (own: true), else in a helper it reaches (own: false: that helper may draw only a part of the page; wording alone is never taken from a helper); the constructs are STATE_MARKS in the script, and `kind` says which was found (empty: blank-room is a branch on a room with no data, lever-gate the shell\'s screen for a lever with no rows, component and text an empty list or panel; held: saved-key is a decision the engine refuses while the last refresh failed). null means none of those constructs was found, not that the page was walked. tests: test files that import or name the page\'s own files, its lib/data/page readers, its /api/page routes or their server/page modules.',
  'What every page gets from the shell (the first load, tasks, notifications, Sous, the page agent strip) is under `shared`, once, and is not repeated per page.',
].join(' ');

/**
 * @param {{ acceptance?: Record<string, unknown> }} [keep] the hand-kept values of the file as it stands
 */
export async function buildMatrix(keep = {}) {
  const P = await import(pathToFileURL(join(ROOT, 'lib/pages.js')).href);
  const { doorFor } = await import(pathToFileURL(join(ROOT, 'lib/auth/gate.js')).href);
  const { HELD_WHEN_STALE } = await import(pathToFileURL(join(ROOT, 'lib/client/backend.js')).href);
  const unread = [];
  const ctx = { unread, engine: engineRoutes(unread), held: Object.keys(HELD_WHEN_STALE), actionKeys: JSON.parse(rd('docs/release/actions.json')).actions.map((a) => a.key), tests: testIndex() };
  const gates = objectKeys('components/screens/lever-empty.jsx', 'LEVER_GATES');
  const publicPath = (p) => doorFor({ pathname: p, signedIn: false, hasDatabase: true }) === null;
  const nav = (id) => {
    const group = P.CV_NAV.find((g) => g.items.includes(id));
    const fam = P.familyOf(id);
    const parentGroup = P.CV_NAV.find((g) => g.items.includes(fam.parent))?.label ?? null;
    const tabLabel = fam.tabs ? fam.tabs.find(([t]) => t === fam.tab)?.[1] ?? null : null;
    const base = { group: parentGroup, parent: fam.parent, tab: fam.tabs ? fam.tab : null, tabLabel, foldedInto: P.CV_FOLDED[id] ?? null, hidden: !!P.CV_PAGES[id].hidden };
    if (P.CV_FOLDED[id]) return { place: 'folded', ...base };
    if (fam.parent === P.CV_SETTINGS) return { place: 'settings', ...base };
    if (group) return { place: 'group', ...base };
    if (fam.tabs) return { place: 'tab', ...base };
    return { place: null, ...base };
  };
  const appRouteOf = (id) => (id === 'week' ? 'app/page.tsx' : id === 'packet' || id === 'finding' ? `app/${id}/[id]/page.tsx` : 'app/[screen]/page.tsx');
  const urlOf = (id) => (id === 'packet' || id === 'finding' ? `/${id}/[id]` : P.pathFor(id));

  const pages = Object.keys(P.CV_PAGES).map((id) => {
    const file = `${PAGES_DIR}/${id}.jsx`;
    const own = (f) => f.startsWith(`${PAGES_DIR}/${id}.`) || f.startsWith(`${PAGES_DIR}/${id}-`);
    const r = readRoot(file, own, ctx);
    const states = { ...r.states };
    if (!states.empty && gates.includes(id)) states.empty = { file: 'components/screens/lever-empty.jsx', mark: `${id}: { levers:`, kind: 'lever-gate', own: false };
    if (!states.held) { const k = r.saved.find((s) => s.heldWhenStale); if (k) states.held = { file: k.file, mark: k.mark, kind: 'saved-key', own: own(k.file) }; }
    if (!states.held && r.heldHook) states.held = r.heldHook;
    return {
      id,
      title: P.CV_PAGES[id].title,
      path: urlOf(id),
      appRoute: appRouteOf(id),
      file,
      files: r.files,
      nav: nav(id),
      door: publicPath(urlOf(id).replace('[id]', 'x')) ? 'open' : 'session',
      readsEveryRoom: P.GROUP_PAGES.includes(id),
      leverGate: gates.includes(id),
      permissions: { page: null, checks: r.checks },
      reads: r.reads,
      writes: r.writes,
      saved: r.saved,
      source: r.source.room.length || r.source.client.length || r.source.server.length ? r.source : null,
      states,
      tests: testsFor(pageModules(r), ctx),
      acceptance: keep.acceptance?.[id] ?? null,
    };
  });

  // Page routes under app/ that are not a screen in lib/pages.js.
  const claimed = new Set(pages.map((p) => p.appRoute));
  const app = appPageFiles().filter((f) => !claimed.has(f)).map((f) => {
    const path = `/${dirname(f).replace(/^app\/?/, '')}`;
    const r = readRoot(f, (x) => x === f || x.startsWith('components/auth/') || x.startsWith(`${dirname(f)}/`), ctx);
    return {
      id: path.slice(1).split('/')[0],
      path,
      appRoute: f,
      files: r.files,
      door: publicPath(path.replace(/\[[^\]]+\]/g, 'x')) ? 'open' : 'session',
      permissions: { page: null, checks: r.checks },
      reads: r.reads,
      writes: r.writes,
      saved: r.saved,
      source: r.source.client.length || r.source.server.length ? { room: [], client: r.source.client, server: r.source.server } : null,
      states: r.states,
      tests: testsFor(r.files, ctx),
      acceptance: keep.acceptance?.[path] ?? null,
    };
  });

  const shell = readRoot('components/shell.jsx', (f) => !f.startsWith(`${PAGES_DIR}/`), ctx);
  const mark = (file, text) => (rd(file).includes(text) ? { file, mark: text } : null);
  const shared = {
    door: { file: 'lib/auth/gate.js', rule: 'no session cookie: sent to /login, except the open pages. Each route still checks the session itself.' },
    shell: { file: 'components/shell.jsx', reads: shell.reads, writes: shell.writes, saved: shell.saved, checks: shell.checks },
    leverGate: { file: 'components/screens/lever-empty.jsx', pages: gates, rule: 'a room on its own data that has none of the lever\'s rows is shown what to add instead of the page' },
    states: {
      loading: mark('components/shell.jsx', "if (eng.mode === 'pending') return null;"),
      error: mark('app/error.tsx', 'This page didn&apos;t load'),
      held: mark('components/engine.js', 'const held = heldWhenStale(key);'),
      notSaved: mark('components/engine.js', 'notice: `Not saved: ${err.message}`'),
    },
    tests: ctx.tests.filter((t) => /\b(CV_PAGES|SCREEN_PAGES)\b|docs\/release\/(routes|pages)\.json/.test(t.text)).map((t) => t.file),
  };

  const called = new Set([...pages, ...app, shared.shell].flatMap((r) => [...r.reads, ...r.writes].map((c) => `${c.route} ${c.method}`)));
  const routesNotCalled = [...routes().entries()].flatMap(([route, ms]) => ms.filter((m) => !called.has(`${route} ${m}`) && !called.has(`${route} *`)).map((method) => ({ route, method })));

  const gaps = [];
  gaps.push({ page: '*', field: 'permissions.page', why: 'No page is refused by role: the door asks only for a session (lib/auth/gate.js) and the shell draws any page for any signed-in role. What a role may read or do is decided by each route (docs/release/routes.json) and by the can() checks listed per page.' });
  for (const p of [...pages, ...app]) {
    const who = p.id;
    for (const k of Object.keys(p.states)) if (!p.states[k]) gaps.push({ page: who, field: `states.${k}`, why: 'none of the constructs in STATE_MARKS is in the page\'s code; whether the state exists in another form needs a walk (B7.2)' });
    for (const k of p.saved) if (!k.serverKey) gaps.push({ page: who, field: 'saved', why: `${k.key} (${k.file}) is not a saved key in docs/release/actions.json: whether it is only ever written in the browser-only demo was not established here` });
    if (!p.tests.length) gaps.push({ page: who, field: 'tests', why: 'no test file imports or names this page\'s own modules (its files, lib/data/page readers, /api/page routes, server/page modules). Tests of the server modules behind its other routes (source.server) are not attributed to a page here; the all-page tests are under shared.tests' });
    if (!p.source) gaps.push({ page: who, field: 'source', why: 'the page reads no derived room, lib module or server route that could be established from its code' });
    if ('nav' in p && !p.nav.place) gaps.push({ page: who, field: 'nav.place', why: 'not in the sidebar, a tab, Settings or folded into a page' });
  }
  for (const u of uniq(unread.map((x) => JSON.stringify(x))).map((s) => JSON.parse(s))) gaps.push({ page: null, field: 'routes', why: `${u.file}: ${u.written}: ${u.why}` });

  return { version: VERSION, about: ABOUT, shared, pages, app, routesNotCalled, gaps };
}

/**
 * Everything wrong with a matrix against the repository: a page or page route with no record, and a record that
 * names something that is not there. Empty when it holds.
 * @returns {Promise<string[]>}
 */
export async function matrixProblems(matrix) {
  const P = await import(pathToFileURL(join(ROOT, 'lib/pages.js')).href);
  const { PERMISSIONS } = await import(pathToFileURL(join(ROOT, 'lib/auth/roles.js')).href);
  const out = [];
  const actionKeys = JSON.parse(rd('docs/release/actions.json')).actions.map((a) => a.key);
  const ids = matrix.pages.map((p) => p.id);
  for (const id of Object.keys(P.CV_PAGES)) if (!ids.includes(id)) out.push(`page ${id} (lib/pages.js) has no record`);
  for (const id of ids) {
    if (!P.CV_PAGES[id]) out.push(`record ${id} names a page that is not in lib/pages.js`);
    if (ids.indexOf(id) !== ids.lastIndexOf(id)) out.push(`page ${id} has more than one record`);
  }
  const recs = [...matrix.pages, ...matrix.app];
  const served = new Set(recs.map((r) => r.appRoute));
  for (const f of appPageFiles()) if (!served.has(f)) out.push(`page route ${f} has no record`);
  for (const id of P.SCREEN_PAGES) { const r = matrix.pages.find((p) => p.id === id); if (r && r.appRoute !== 'app/[screen]/page.tsx') out.push(`page ${id} is served by app/[screen]/page.tsx, not ${r.appRoute}`); }
  const file = (who, f, what) => { if (typeof f !== 'string' || !isFile(f)) out.push(`${who}: ${what} ${f} does not exist`); };
  const call = (who, c) => {
    if (!routes().has(c.route)) out.push(`${who}: route ${c.route} is not in docs/release/routes.json`);
    else if (!routes().get(c.route).includes(c.method)) out.push(`${who}: ${c.method} ${c.route} is not in docs/release/routes.json`);
    else if (c.route.includes('[...') ? false : !isFile(`app${c.route}/route.ts`)) out.push(`${who}: route file app${c.route}/route.ts does not exist`);
  };
  const checkRec = (who, r) => {
    if (r.appRoute) file(who, r.appRoute, 'page route');
    if (r.file) file(who, r.file, 'page file');
    for (const f of r.files || []) file(who, f, 'file');
    for (const c of [...r.reads, ...r.writes]) call(who, c);
    for (const c of r.reads) if (c.method !== 'GET') out.push(`${who}: ${c.method} ${c.route} is listed as a read`);
    for (const c of r.writes) if (c.method === 'GET') out.push(`${who}: GET ${c.route} is listed as a write`);
    for (const c of r.permissions?.checks || r.checks || []) {
      if (!Object.hasOwn(PERMISSIONS, c.permission)) out.push(`${who}: permission ${c.permission} is not in lib/auth/roles.js`);
      file(who, c.file, 'permission check in');
    }
    for (const k of r.saved || []) {
      file(who, k.file, `saved key ${k.key} in`);
      if (isFile(k.file) && !rd(k.file).includes(k.mark)) out.push(`${who}: saved key ${k.key}: "${k.mark}" is not in ${k.file}`);
      if (k.serverKey && !actionKeys.includes(k.key)) out.push(`${who}: saved key ${k.key} is not in docs/release/actions.json`);
    }
    for (const f of [...(r.source?.client || []), ...(r.source?.server || [])]) file(who, f, 'source module');
    for (const [k, s] of Object.entries(r.states || {})) {
      if (!s) continue;
      file(who, s.file, `${k} state in`);
      if (isFile(s.file) && !rd(s.file).includes(s.mark)) out.push(`${who}: ${k} state: "${s.mark}" is not in ${s.file}`);
    }
    for (const t of r.tests || []) file(who, t, 'test file');
  };
  for (const r of recs) checkRec(r.id, r);
  checkRec('shared.shell', { ...matrix.shared.shell, states: matrix.shared.states, tests: matrix.shared.tests });
  return out;
}

const stringify = (m) => `${JSON.stringify(m, null, 2)}\n`;

/** The file as it stands (null when there is none) and what the code says, keeping the hand-kept values. */
export async function readAndBuild() {
  const at = join(ROOT, MATRIX_PATH);
  const onFile = existsSync(at) ? readFileSync(at, 'utf8') : null;
  const acceptance = {};
  if (onFile) { const cur = JSON.parse(onFile); for (const r of cur.pages || []) acceptance[r.id] = r.acceptance ?? null; for (const r of cur.app || []) acceptance[r.path] = r.acceptance ?? null; }
  const built = await buildMatrix({ acceptance });
  return { onFile, built, text: stringify(built) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { onFile, built, text } = await readAndBuild();
  const problems = await matrixProblems(built);
  for (const p of problems) console.error(p);
  if (process.argv.includes('--check')) {
    if (onFile !== text) { console.error(`${MATRIX_PATH} differs from the code: run node scripts/page-matrix.mjs`); process.exit(1); }
  } else writeFileSync(join(ROOT, MATRIX_PATH), text);
  const n = (f) => built.gaps.filter((g) => g.field === f).length;
  console.log(`${built.pages.length} pages, ${built.app.length} other page routes, ${built.routesNotCalled.length} route methods no screen calls, ${built.gaps.length} gaps (states: ${built.gaps.filter((g) => g.field.startsWith('states.')).length}, tests: ${n('tests')}, source: ${n('source')}, routes: ${n('routes')})`);
  if (problems.length) process.exit(1);
}
