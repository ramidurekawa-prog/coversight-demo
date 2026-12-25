# Release evidence

Files written by the release scripts (`scripts/release/`), one per run, committed so the release gates
(`node scripts/release/gates.mjs`) can read them. A gate counts only a file that passed and is recent enough.

| File | Written by | What it shows |
|---|---|---|
| `gates-<commit>.json` | `scripts/release/gates.mjs` | The 11 gates for one commit on one environment |
| `restore-rehearsal-*.json` | `scripts/release/restore-rehearsal.mjs` | A copy of production from a past moment opened and checked |
| `load-http-*.json` | `scripts/release/load-test.mjs` | The load test against staging over HTTP |
| `load-local-*.json` | `tests/release/load.test.ts` | The load test in one process on real PostgreSQL (one server instance, no network) |

Never put a secret, a connection string, a session cookie or a customer's data in these files.
