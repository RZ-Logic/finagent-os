// ============================================================================
// approval-demo tests: the page gives the answers the repo's database gives
// ----------------------------------------------------------------------------
// The page carries its own short copy of the approval rules. These tests hold
// what a visitor sees to the repo (database.mjs): each answer and headline, the
// account labels, the drawing, the ledger and the journal, the sample balances
// and the quoted SQL.
// ============================================================================

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { askDatabase, MOVES, repoFile, sqlFiles } from './database.mjs';
import { HTML, launch, openPage, serve } from './browser.mjs';

const DEPTH = 4;
const NAME = { aisha: 'Aisha', sarah: 'Sarah', marcus: 'Marcus' };
const NUMBER = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'];
const [database, browser, site] = await Promise.all([askDatabase(DEPTH), launch({ after }), serve({ after })]);
const page = await openPage({ after }, browser, site.url);

const checks = database.opening.filter((row) => row.event === 'ASSET_RECONCILED');
const amount = (n) => n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2 }).replace('-', '\u2212');
const { inputs: sol } = checks.find((row) => row.coin === 'SOL');

const describe = ({ event, coin, outcome, decision, by }) => ({
  STARTED: 'Run started by Aisha',
  ASSET_RECONCILED: `${coin} checked, ${outcome === 'REQUIRE_HUMAN' ? 'escalated' : 'passed'}`,
  HITL_REQUESTED: 'Two approvals requested',
  NOTIFICATION_SENT: 'Slack notice sent',
  HITL_APPROVAL_RECORDED: `${NAME[by]} approved, 1 of 2`,
  HITL_RESOLVED: decision === 'APPROVED' ? `${NAME[by]} approved, 2 of 2` : `${NAME[by]} rejected the run`,
  COMMITTED: decision === 'APPROVED' ? 'Run committed' : 'Closed as rolled back',
}[event]);

// What the page has to show after `moves`, worked out from the database's answers and ledger rows.
// `facts` are the parts of the text that depend on them.
function screen(moves) {
  const steps = moves.map((move, i) => {
    const [who, action] = move.split(' ');
    return { who, action, ...database.answers.get(moves.slice(0, i + 1).join(', ')) };
  });
  const last = steps.at(-1);
  const state = last?.state ?? 'PENDING';
  const added = steps.flatMap((step) => step.added);
  const rows = [...database.opening, ...added].map((row, i) => {
    const status = row.status === 'SUCCESS' ? '' : ` · ${row.status}`;
    return `${String(i + 1).padStart(2, '0')} | ${describe(row)} | ${row.event}${status}`;
  });

  const closed = added.find((row) => row.event === 'HITL_RESOLVED');
  const approved = added
    .filter((row) => row.event === 'HITL_APPROVAL_RECORDED' || (row === closed && row.decision === 'APPROVED'))
    .map((row) => row.by);
  const refused = steps.filter((step) => step.journaled);
  const label = (who) => {
    if (state === 'REJECTED' && closed.by === who) return 'Rejected';
    if (approved.includes(who)) return `Approved ${approved.indexOf(who) + 1} of 2`;
    return refused.some((step) => step.who === who) ? 'Refused' : '';
  };
  const accounts = { aisha: label('aisha'), sarah: label('sarah'), marcus: label('marcus') };

  const me = NAME[last?.who];
  const other = NAME[['sarah', 'marcus'].find((who) => !approved.includes(who))];
  const [title, ...facts] = !last ? [''] : {
    SOD_SELF_APPROVAL: [
      `You can’t ${last.action} your own run.`,
      'Aisha may approve other people’s runs, not this one.',
      `The ledger stays at ${rows.length} rows.`,
      approved.length ? `It still needs ${other}.` : 'Now pick Sarah or Marcus.',
    ],
    AWAITING_FURTHER_APPROVAL: [
      'One approval is not enough.',
      `${me}’s approval is in the ledger as row ${rows.length}.`,
      'The run stays held until a different account approves it too, or either one rejects it.',
      `Press Approve again as ${me}, or pick ${other}.`,
    ],
    ALREADY_APPROVED: [
      `${me} has already approved.`,
      `the run ledger stays at ${rows.length} rows.`,
      `${me} could still reject the run.`,
      `The second approval has to come from ${other}.`,
    ],
    ALREADY_DECIDED: [
      'This run is already decided.',
      state === 'APPROVED' ? `${approved.map((who) => NAME[who]).join(' and ')} approved it.` : `${NAME[closed?.by]} rejected it.`,
      'nobody can approve or reject it now.',
    ],
    OK: state === 'APPROVED' ? [
      'Approved and committed.',
      'Two accounts approved, neither of them Aisha.',
      'The run is closed with both failures on record.',
      `SOL is still ${amount(sol.ledger - sol.wallet)} short.`,
    ] : [
      'One rejection is enough.',
      'The run is closed and marked rolled back.',
      ...approved.map((who) => `${NAME[who]}’s ${who === last.who ? 'earlier ' : ''}approval stays in the ledger.`),
    ],
  }[last.code];
  facts.push(...(state === 'PENDING' ? [
    'Rows are only ever added.',
    'No user account can edit or delete one; whoever controls the database could.',
  ] : [
    `Rows ${rows.length - 1} and ${rows.length} are written in one database transaction, so a crash can’t save one without the other.`,
  ]));

  return {
    state: { PENDING: `Held ${approved.length} of 2 approvals`, APPROVED: 'Committed 2 of 2 approvals', REJECTED: 'Rejected run closed' }[state],
    drawn: {
      board: `board ${{ PENDING: 'held', APPROVED: 'approved', REJECTED: 'rejected' }[state]}`,
      halvesLit: approved.length,
      linesCrossed: Object.values(accounts).filter((text) => text === 'Refused').length,
      answerInRed: !!last && (!last.ok || state === 'REJECTED'),
    },
    accounts,
    verdict: !last ? '' : !last.ok ? 'Refused' : { PENDING: 'Recorded, 1 of 2', APPROVED: 'Approved, 2 of 2', REJECTED: 'Rejected' }[state],
    title,
    code: last ? `System code: ${last.http_status} ${last.code}` : '',
    ledger: state !== 'PENDING' ? rows : [...rows, `${rows.length + 1} | waiting for ${approved.length ? 'one more approval' : 'two approvals'}`],
    ledgerCount: `${rows.length} rows`,
    journal: refused.length ? refused.map((step) => `${NAME[step.who]} tried to ${step.action} | ${step.code}`)
      : ['None yet. Refusals on this page go here, never into the run ledger.'],
    journalCount: refused.length ? `${refused.length} ${refused.length === 1 ? 'row' : 'rows'}` : '',
    waiting: !last,
    facts,
  };
}

function assertShows(seen, moves) {
  const want = screen(moves);
  const got = Object.fromEntries(Object.keys(want).map((key) => [key, seen[key]]));
  got.facts = want.facts.filter((fact) => `${seen.answer} ${seen.ledgerNote}`.includes(fact));
  assert.deepEqual(got, want, moves.join(', ') || 'opening');
}

// Presses every sequence of up to DEPTH moves on `target` and holds every step to the database.
async function compare(target, { stopAtFirst = false } = {}) {
  let sequences = [[]];
  for (let i = 0; i < DEPTH; i += 1) sequences = sequences.flatMap((s) => MOVES.map((move) => [...s, move]));
  const checked = new Set();
  const differences = [];
  for (let i = 0; i < sequences.length; i += 36) {
    const batch = sequences.slice(i, i + 36);
    const played = await target.evaluate((list) => list.map((moves) => window.play(moves)), batch);
    for (const [k, seen] of played.entries()) {
      for (let n = 1; n <= DEPTH; n += 1) {
        const moves = batch[k].slice(0, n);
        if (checked.has(moves.join(', '))) continue;
        try { assertShows(seen[n], moves); } catch (e) { differences.push(`${moves.join(', ')}: ${e.message}`); }
        checked.add(moves.join(', '));
        if (stopAtFirst && differences.length) return { checked: checked.size, differences };
      }
    }
  }
  return { checked: checked.size, differences };
}

test(`every sequence of up to ${DEPTH} presses shows the database's answer and the same ledger rows`, async () => {
  const { checked, differences } = await compare(page);
  assert.deepEqual(differences.slice(0, 3), []);
  assert.equal(checked, database.answers.size);
  assert.ok(HTML.includes(`${checked.toLocaleString('en-US')} in all`), 'the page states the number of sequences');
  assert.deepEqual(page.problems, []);
});

test('a page with any one rule or answer broken is caught', async (t) => {
  const decided = "  if (run.decision) return refuse(who, action, 'ALREADY_DECIDED');\n";
  const own = "  if (who === STARTED_BY) return refuse(who, action, 'SOD_SELF_APPROVAL');\n";
  const reject = "  if (action === 'reject') return close(who, 'REJECTED');\n";
  const twice = "  if (run.approvals.includes(who)) return refuse(who, action, 'ALREADY_APPROVED');\n";
  const broken = {
    'own run checked before a closed run': [decided + own, own + decided],
    'the account that started the run may reject it': ['if (who === STARTED_BY) return', "if (who === STARTED_BY && action === 'approve') return"],
    'one account may approve twice': [twice, ''],
    'no rejection after an own approval': [reject + twice, twice + reject],
    'one approval is enough': ['NEEDED = 2;', 'NEEDED = 1;'],
    'a rejection closes as a success': ["status: yes ? 'SUCCESS' : 'ROLLED_BACK'", "status: 'SUCCESS'"],
    'refusals are not journaled': ['run.journal.push(row);', ';'],
    'the headline says the opposite': ['You can’t approve your own run.', 'You can approve your own run.'],
    'a refused account is labelled approved': ["['refused', 'Refused', '', true]", "['refused', 'Approved', '', false]"],
    'the ledger names the wrong event': ['${code(r.event)}', '${code(rows[0].event)}'],
    'the crossed-out lines lead to the accounts that approved': ["if (state === 'refused') {", "if (state === 'approved') {"],
    'the explanation is hidden': ['.answer .body {', '.answer .body { display: none;'],
  };
  for (const [name, [from, to]] of Object.entries(broken)) {
    await t.test(name, async (part) => {
      assert.equal(HTML.split(from).length, 2, 'it is on the page once');
      const copy = await serve(part, HTML.replace(from, () => to));
      const { differences } = await compare(await openPage(part, browser, copy.url), { stopAtFirst: true });
      assert.equal(differences.length, 1);
    });
  }
});

test('an account refused again and again is journaled 20 times a minute, then once to say so', async (t) => {
  const timed = await openPage(t, browser, site.url);
  await timed.clock.install();
  await timed.reload();
  const press = (who) => timed.evaluate((name) => {
    const count = () => parseInt(window.look().journalCount, 10) || 0;
    const before = count();
    document.querySelector(`input[value=${name}]`).click();
    document.getElementById('approve').click();
    return count() - before;
  }, who);
  const written = [];
  for (let i = 0; i < database.repeated.length; i += 1) written.push(await press('aisha'));
  assert.deepEqual(written, database.repeated);
  const total = written.reduce((sum, n) => sum + n);
  assert.deepEqual((await timed.evaluate(() => window.look())).journal.slice(-2), ['Aisha: too many this minute | JOURNAL_SUPPRESSED', `and ${total - 4} earlier`]);
  assert.deepEqual([await press('sarah'), await press('sarah')], [0, 1], 'the limit is for one account, not for all');
  await timed.clock.fastForward(61_000);
  assert.equal(await press('aisha'), 1, 'written down again a minute later');
});

test('the page opens on the run the repo produces', async () => {
  const seen = await page.evaluate(() => {
    document.getElementById('reset').click();
    const opening = window.look();
    const read = (el) => el.textContent.trim();
    const why = (row) => (row.nextElementSibling?.classList.contains('why') ? read(row.nextElementSibling) : '');
    const signedIn = Object.fromEntries([...document.querySelectorAll('input[name=who]')].map((el) => { el.click(); return [el.value, read(document.getElementById('signed-in'))]; }));
    document.getElementById('reset').click();
    return {
      opening,
      signedIn,
      headings: [...document.querySelectorAll('thead th')].map(read),
      coins: [...document.querySelectorAll('tr.coin')].map((row) => ({
        cells: [...row.cells].map(read), escalated: row.classList.contains('escalated'), ring: !!row.querySelector('.node circle'), why: why(row),
      })),
      titles: Object.fromEntries([...document.querySelectorAll('.who')].map((el) => [el.querySelector('input').value, read(el.querySelector('.role'))])),
      failed: read(document.querySelector('.failed')),
      text: read(document.querySelector('main')),
    };
  });
  const { held, accounts } = database;
  assertShows(seen.opening, []);
  assert.equal(seen.opening.account, 'aisha');

  assert.deepEqual(seen.headings, ['Coin', 'Held', 'Owed', 'Covered']);
  assert.deepEqual(seen.coins.map((coin) => coin.cells), checks.map(({ coin, inputs: { wallet, ledger } }) => [
    coin, amount(wallet), amount(ledger), ledger > 0 ? `${((wallet / ledger) * 100).toFixed(1)}%` : 'n/a']));
  const escalated = checks.filter((row) => row.outcome === 'REQUIRE_HUMAN');
  for (const [i, { coin, outcome, inputs }] of checks.entries()) {
    const { escalated: marked, ring, why } = seen.coins[i];
    assert.deepEqual([marked, ring], Array(2).fill(outcome === 'REQUIRE_HUMAN'), `${coin} is marked when a person must decide`);
    assert.match(why, { REQUIRE_HUMAN: /^Escalated: /, ALLOW_WITH_OBLIGATIONS: /^Passed, but .*flagged$/, ALLOW: /^$/ }[outcome], coin);
    if (coin === 'SOL') assert.ok(why.includes(`${amount(inputs.ledger - inputs.wallet)} short`));
    if (coin === 'BTC') {
      const { wallet, ledger, threshold: { ratio_band_lower: expected } } = inputs;
      assert.ok(why.includes(`${wallet / ledger < expected ? 'below' : 'above'} BTC’s expected ${expected * 100}%`));
    }
  }
  assert.equal(seen.failed, `Failed: ${escalated.map(({ coin, inputs }) => `${coin} ${inputs.ledger < 0 ? 'owed below zero' : `${amount(inputs.ledger - inputs.wallet)} short`}`).join(', ')}`);

  for (const sentence of [
    `${NUMBER[escalated.length]} of ${NUMBER[checks.length]} coins failed critically, so the run is held for ${NUMBER[held.approvals]} approvals or one rejection.`,
    'This is a simulation. The rules run in your browser on sample data, not connected to the live system.',
    `Aisha was refused, Sarah and then Marcus approved, and the run ledger ended at ${screen(['aisha approve', 'sarah approve', 'marcus approve']).ledgerCount}.`,
    `the ${held.hours}-hour deadline`,
    'the database refuses the request if it is sent anyway',
  ]) assert.ok(seen.text.toLowerCase().includes(sentence.toLowerCase()), sentence);
  assert.equal(seen.titles.sarah, accounts.sarah.title.toLowerCase());
  assert.equal(seen.titles.marcus, accounts.marcus.title);
  for (const who of Object.keys(NAME)) {
    assert.ok(accounts[who].roles.includes('approver'), `${NAME[who]} is an approver`);
    assert.equal(seen.signedIn[who], `You are signed in as ${NAME[who]}, who ${who === 'aisha' ? 'started' : 'did not start'} this run.`);
  }
});

test('each quoted rule is the SQL in the repo, at the lines the page gives', async () => {
  // the newest definition of the function: an older one no longer applies
  const path = sqlFiles('supabase/migrations').filter((name) => /CREATE (OR REPLACE )?FUNCTION public\.fao_hitl_decide\(/.test(repoFile(name))).at(-1);
  const file = repoFile(path).split(/\r?\n/).map((line) => line.trim());
  const answers = [['aisha approve'], ['sarah approve'], ['sarah approve', 'sarah approve'], ['sarah reject', 'sarah reject'], ['sarah approve', 'marcus approve'], ['sarah reject']];
  const explained = new Set();
  for (const moves of answers) {
    const { quote, link, plain } = await page.evaluate((list) => {
      window.play(list);
      const rule = document.getElementById('rule-body');
      return { quote: [...rule.querySelectorAll('pre span')].map((el) => el.textContent.trim()), link: rule.querySelector('a').href, plain: rule.querySelector('p').textContent };
    }, moves);
    const [, address, from, to] = /^(.*)#L(\d+)-L(\d+)$/.exec(link);
    assert.equal(address, `https://github.com/RZ-Logic/finagent-os/blob/main/${path}`);
    const lines = file.slice(from - 1, to);
    const gap = quote.indexOf('...');
    if (gap < 0) assert.deepEqual(quote, lines, moves.join(', '));
    else assert.deepEqual(quote, [...lines.slice(0, gap), '...', ...lines.slice(gap + 1 - quote.length)], moves.join(', '));
    assert.equal(plain.endsWith(' refuse.'), !database.answers.get(moves.join(', ')).ok, plain);
    explained.add(plain);
  }
  assert.equal(explained.size, answers.length, 'each answer has a rule of its own');
});
