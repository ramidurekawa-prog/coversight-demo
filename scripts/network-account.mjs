// Coversight staff only: mark a group as a pilot or paying account, or take the mark off.
// Only a marked group with a live POS feed counts toward the restaurant network's floors
// (server/network.ts counts()). There is no route for this on purpose: a customer can't mark itself.
//
//   DATABASE_URL=... node scripts/network-account.mjs <group id> pilot|paid|none
//
// Prints the group's name and its mark before and after. Never touches a sample group.
import postgres from 'postgres';

const [id, mark] = process.argv.slice(2);
const MARKS = ['pilot', 'paid', 'none'];
if (!id || !MARKS.includes(mark)) {
  console.error('Usage: node scripts/network-account.mjs <group id> pilot|paid|none');
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set.');
  process.exit(2);
}
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
try {
  const [org] = await sql`select name, sample, meta->>'account' as account from orgs where id = ${id}`;
  if (!org) throw new Error('No group with that id.');
  if (org.sample) throw new Error('That is a sample group: it never counts, so it is never marked.');
  if (mark === 'none') await sql`update orgs set meta = meta - 'account', updated_at = now() where id = ${id}`;
  else await sql`update orgs set meta = jsonb_set(meta, '{account}', to_jsonb(${mark}::text)), updated_at = now() where id = ${id}`;
  console.log(`${org.name}: ${org.account ?? 'none'} -> ${mark}`);
} catch (e) {
  console.error(String(e?.message ?? e));
  process.exitCode = 1;
} finally {
  await sql.end();
}
