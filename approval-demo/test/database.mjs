// ============================================================================
// approval-demo tests: the repo's own database, to compare the page with
// ----------------------------------------------------------------------------
// Controls: FAO-GOV-004 (segregation of duties, decisions), FAO-GOV-001
// (ledger, refusal journal).
//
// Runs the committed migrations and seeds, unedited, in PGlite: Postgres
// compiled to WebAssembly, inside this Node process. Then it replays the
// flagship run with the workflow's own threshold query and its Init Execution
// and Per-Asset Reconcile nodes, and asks fao_hitl_decide for its answer to
// every short sequence of decisions. No rule is written here a second time.
//
// Left out: supabase/seeds/local, which raises the journal's limit for other
// tests. Not covered: sign-in, PostgREST, n8n and Slack; test/api and test/e2e
// are for those.
// ============================================================================

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const repoFile = (path) => readFileSync(join(REPO, path), 'utf8').replace(/^\uFEFF/, '');
export const sqlFiles = (folder) => readdirSync(join(REPO, folder)).filter((name) => name.endsWith('.sql')).sort().map((name) => `${folder}/${name}`);

export const EMAIL = {
  aisha: 'aisha.okonkwo@finagent-os.demo',
  sarah: 'sarah.chen@finagent-os.demo',
  marcus: 'marcus.patel@finagent-os.demo',
};

// What a Supabase project provides before the first migration runs.
const SUPABASE = `
  CREATE SCHEMA extensions;
  CREATE SCHEMA auth;
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE ROLE authenticator LOGIN NOINHERIT;
  CREATE ROLE supabase_admin SUPERUSER;
  GRANT anon, authenticated, service_role TO authenticator;
  GRANT USAGE ON SCHEMA public, extensions, auth TO anon, authenticated, service_role;
  CREATE TABLE auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE);
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT (auth.jwt() ->> 'sub')::uuid $$;
  SET search_path = public, extensions;`;

async function openDatabase() {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  const run = async (path, sql = repoFile(path)) => {
    try { await db.exec(sql); } catch (e) { throw new Error(`${path}: ${e.message}`); }
  };

  await db.exec(SUPABASE);
  for (const file of sqlFiles('supabase/migrations')) await run(file);
  for (const email of [...Object.values(EMAIL), 'mcp.reader@finagent-os.demo']) await db.query('INSERT INTO auth.users (email) VALUES ($1)', [email]);
  for (const file of sqlFiles('supabase/seeds')) await run(file);
  // The pgTAP suite's helpers: they switch to a user or to the workflow role and call the public functions.
  const helpers = 'supabase/tests/_helpers/install.sql';
  await run(helpers, repoFile(helpers).replace(/CREATE EXTENSION IF NOT EXISTS pgtap[^;]*;/, ''));
  return db;
}

// One node of the exported flagship workflow.
const workflowNode = (name) => JSON.parse(repoFile('workflows/fao_reserve_recon_v1.json')).nodes.find((n) => n.name === name).parameters;

// Runs a Code node as n8n would run it.
function codeNode(name, input, results) {
  const { jsCode } = workflowNode(name);
  const items = (list) => ({ all: () => list, first: () => list[0] });
  const out = new Function('$', '$input', jsCode)((node) => items(results[node]), items(input));
  results[name] = out;
  return out.map(({ json }) => Object.fromEntries(Object.entries(json).filter(([key]) => !key.startsWith('_'))));
}

export const MOVES = Object.keys(EMAIL).flatMap((who) => ['approve', 'reject'].map((action) => `${who} ${action}`));

// The held run, and the answer to every sequence of one to `depth` decisions on it.
export async function askDatabase(depth) {
  const db = await openDatabase();
  const value = async (sql, params) => Object.values((await db.query(sql, params)).rows[0])[0];

  // Aisha starts the run; the workflow claims it, checks seven coins and asks for a decision.
  const start = await value('SELECT tests.start_run($1)', [EMAIL.aisha]);
  const results = { 'Claim Run': [{ json: { r: await value('SELECT tests.claim($1)', [start.run_token]) } }] };
  await value('SELECT tests.append($1::jsonb)', [JSON.stringify(codeNode('Init Execution', [], results))]);
  const thresholds = (await db.query(workflowNode('Get Materiality Thresholds').query, ['Spot'])).rows;
  await value('SELECT tests.append($1::jsonb)', [JSON.stringify(codeNode('Per-Asset Reconcile', thresholds.map((json) => ({ json })), results))]);
  const { hitl_id: request } = await value('SELECT tests.finalize($1::uuid)', [start.correlation_id]);
  await db.exec('BEGIN; SET LOCAL ROLE fao_workflow');
  await db.query("SELECT public.fao_notification_record($1, 'REQUESTED', 0, 'SENT', 'slack', NULL, NULL)", [request]);
  await db.exec('COMMIT');

  const ledger = async () => (await db.query(`
    SELECT l.inputs ->> 'event_type' AS event, l.inputs ->> 'asset' AS coin, l.inputs, l.policy_outcome::text AS outcome,
           l.status::text AS status, l.hitl_status::text AS decision,
           split_part(u.email, '.', 1) AS by
      FROM public.shadow_ledger l
      LEFT JOIN auth.users u ON u.id::text = coalesce(l.hitl_approver_id::text, l.inputs ->> 'approver_id', l.inputs ->> 'decided_by')
     WHERE l.correlation_id = $1 ORDER BY l.ledger_id`, [start.correlation_id])).rows;
  const journaled = () => value('SELECT count(*)::int FROM public.fao_refusal_journal');
  const decide = async (move) => {
    const [who, action] = move.split(' ');
    const before = await journaled();
    const answer = await value('SELECT tests.decide_raw($1, $2, $3)', [EMAIL[who], String(request), action === 'approve' ? 'APPROVED' : 'REJECTED']);
    return { ...answer, journaled: await journaled() - before };
  };

  const opening = await ledger();
  const held = (await db.query(`
    SELECT enforced_approvals AS approvals, round(extract(epoch FROM timeout_at - created_at) / 3600)::int AS hours
      FROM public.hitl_queue WHERE hitl_id = $1`, [request])).rows[0];
  const accounts = Object.fromEntries((await db.query(`
    SELECT split_part(o.email, '.', 1) AS who, o.role AS title, array_agg(r.role::text ORDER BY r.role::text) AS roles
      FROM public.process_owners o JOIN public.fao_user_roles r ON r.user_id = o.id GROUP BY 1, 2`)).rows.map((row) => [row.who, row]));

  // Each decision runs inside a savepoint, so every sequence starts from the same held run.
  const answers = new Map();
  const walk = async (path, rowsBefore) => {
    if (path.length === depth) return;
    for (const move of MOVES) {
      await db.exec(`SAVEPOINT step${path.length}`);
      const answer = await decide(move);
      const rows = await ledger();
      const state = await value('SELECT decision::text FROM public.hitl_queue WHERE hitl_id = $1', [request]);
      answers.set([...path, move].join(', '), { ...answer, state, added: rows.slice(rowsBefore) });
      await walk([...path, move], rows.length);
      await db.exec(`ROLLBACK TO SAVEPOINT step${path.length}`);
    }
  };
  await db.exec('BEGIN');
  await walk([], opening.length);
  await db.exec('ROLLBACK');

  // One account refused again and again inside a minute: how many attempts are written down.
  const repeated = [];
  await db.exec('BEGIN');
  for (let i = 0; i < 23; i += 1) repeated.push((await decide('aisha approve')).journaled);
  await db.exec('ROLLBACK');

  await db.close();
  return { opening, held, accounts, answers, repeated };
}
