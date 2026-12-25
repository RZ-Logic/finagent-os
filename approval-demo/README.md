# `approval-demo/`: try to approve your own work

A page where a visitor plays the approval step of the flagship run (FAO-GOV-004). Press Approve as Aisha, who started the run, and the page refuses. Then decide the run as Sarah and Marcus: two approvals commit it, one rejection closes it.

**Live at https://rz-logic.github.io/finagent-os/**, on GitHub Pages. It is a simulation: the rules run in the visitor's browser on the repo's sample balances, with no connection to the live system. The real approval page is [`approval-app/`](../approval-app/), which needs a sign-in.

## Files

| File | Purpose |
|---|---|
| `index.html` | The whole page: markup, styles, drawings and script in one file, with no build step. It loads nothing else, and its own content security policy blocks every outside request |
| `share.png` | The picture that link previews show |
| `test/`, `package.json`, `package-lock.json` | The tests and their two pinned tools, PGlite and Playwright. Not published |

The page sends nothing and stores nothing. GitHub logs the IP address of everyone who visits a Pages site, for security.

## The rules on the page

They are the checks in `fao_hitl_decide` ([migration 0019](../supabase/migrations/20261107_0019_dual_approval_rpcs.sql)) that a visitor can reach here, in the same order:

| Check | Answer |
|---|---|
| The run is already approved or rejected | `410 ALREADY_DECIDED` |
| The account deciding is the one that started the run | `403 SOD_SELF_APPROVAL` |
| It rejects | `200 OK`: the run is closed and marked `ROLLED_BACK` |
| It has approved before | `409 ALREADY_APPROVED` |
| It is the first to approve | `200 AWAITING_FURTHER_APPROVAL` |
| It is the second to approve | `200 OK`: the run is committed |

No refusal adds a row to the run ledger. Each goes to the refusal journal, at most 20 a minute for one account and then one line that says so.

**Left out:** sign-in, the approver's note, the 24-hour deadline, who granted an approver the role, an account, role or agent switched off midway, two decisions at the same moment, and the check that the ledger is complete before the commit. The real ones are tested in [`supabase/tests/`](../supabase/tests/) and [`test/api/`](../test/api/).

## Tests

```
cd approval-demo
npm ci
npx playwright install chromium
npm test
```

They need Node 22 or later and take under a minute. `TEST_BROWSER=firefox` or `TEST_BROWSER=webkit` picks another engine once it is installed the same way; `TEST_BROWSER=chrome` or `TEST_BROWSER=msedge` uses the browser on the computer.

**On Windows, don't run them over and over.** When Chrome, Edge or Chromium starts with a new profile, it can try an empty Windows password, and Windows counts that as a failed sign-in. A run starts the browser twice, so an account that locks after ten failures can lock on the fifth run.

- **`test/database.mjs`** is the reference. It runs the committed migrations and seeds, unedited, in PGlite (Postgres 18 inside Node; live is Postgres 17), replays the run with the workflow's own threshold query and its *Init Execution* and *Per-Asset Reconcile* nodes, and asks `fao_hitl_decide` for its answer to all 1,554 sequences of one to four presses. Only the seed for local tests is left out.
- **`test/rules.test.mjs`** makes the same presses on the page and compares what it shows with those answers: the headline, the account labels, the drawing, the ledger and the journal. It holds the balances and the quoted SQL to the repo as well, and breaks twelve things one at a time to show that the comparison notices.
- **`test/page.test.mjs`** uses the page like a visitor: mouse, keyboard, touch, no scripts, 320 to 2560 px wide, larger text (Chromium and Firefox), Safari's wider code font (WebKit), contrast and reduced motion. It also checks the names and roles that a screen reader gets.

[`approval-demo.yml`](../.github/workflows/approval-demo.yml) runs them in Chromium, Firefox and WebKit on every push that changes the page or a file the tests read, and publishes from `main` only when all three pass.
