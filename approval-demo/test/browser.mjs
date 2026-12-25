// ============================================================================
// approval-demo tests: open the page in a real browser and read what it shows
// ----------------------------------------------------------------------------
// TEST_BROWSER picks the browser: chromium (default), firefox or webkit as
// installed by `npx playwright install <name>`, or chrome or msedge as installed
// on this computer.
// ============================================================================

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import * as playwright from 'playwright';

export const BROWSER = process.env.TEST_BROWSER || 'chromium';
export const HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// The page sits in a folder on GitHub Pages, so it does here too.
const PATH = '/finagent-os/';

export async function launch(scope, options = {}) {
  const browser = await (['chrome', 'msedge'].includes(BROWSER)
    ? playwright.chromium.launch({ channel: BROWSER, ...options })
    : playwright[BROWSER].launch(options));
  scope.after(() => browser.close());
  return browser;
}

// Serves one page and nothing else, and keeps a list of everything that was asked for.
// `scope` is a test, or the file itself: the server stops when it ends, passed or failed.
export async function serve(scope, html = HTML) {
  const asked = [];
  const server = createServer((request, response) => {
    asked.push(request.url);
    if (request.url !== PATH) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise((ready) => { server.listen(0, '127.0.0.1', ready); });
  scope.after(() => { server.close(); server.closeAllConnections(); });
  return { url: `http://127.0.0.1:${server.address().port}${PATH}`, asked };
}

// Runs in the page: what a visitor can read now. Hidden text reads as nothing.
function look() {
  // An element with `display: contents` has no box of its own: its text shows if its parent does.
  const shown = (el) => (getComputedStyle(el).display === 'contents' ? shown(el.parentElement) : el.checkVisibility({ visibilityProperty: true }));
  const read = (el) => {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let seen = '';
    while (texts.nextNode()) if (shown(texts.currentNode.parentElement)) seen += texts.currentNode.data;
    return seen.replace(/\s+/g, ' ').trim();
  };
  const all = (selector) => [...document.querySelectorAll(selector)];
  const text = (selector) => all(selector).map(read).join(' ');
  const columns = (row) => [...row.children].map(read).join(' | ') || read(row);
  return {
    account: document.querySelector('input[name=who]:checked').value,
    state: text('#state'),
    drawn: {
      board: document.getElementById('board').className,
      halvesLit: all('.half.on').length,
      linesCrossed: all('#wires g').length,
      answerInRed: all('#answer .bad').length === 1,
    },
    accounts: Object.fromEntries(all('.stand').map((el) => [el.id.slice(2), read(el)])),
    verdict: text('#answer .verdict'),
    title: text('#answer h2'),
    answer: text('#answer :is(h2, p)'),
    code: text('#answer .code'),
    ledger: all('#rows li').map(columns),
    ledgerCount: text('#count'),
    ledgerNote: text('#ledger-note'),
    journal: all('#tries li').map(columns),
    journalCount: text('#try-count'),
    waiting: document.getElementById('idle').checkVisibility(),
    ruleOpen: document.getElementById('rule').open,
  };
}

// Runs in the page: start over, make each move, and note what the page shows after every one.
function play(moves) {
  document.getElementById('reset').click();
  return [window.look(), ...moves.map((move) => {
    const [who, action] = move.split(' ');
    document.querySelector(`input[value=${who}]`).click();
    document.getElementById(action).click();
    return window.look();
  })];
}

// window.look() and window.play() are there for the tests to call. `problems` collects errors and console messages.
export async function openPage(scope, browser, url, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce', ...options });
  scope.after(() => context.close());
  const page = await context.newPage();
  page.problems = [];
  page.on('console', (message) => page.problems.push(message.text()));
  page.on('pageerror', (error) => page.problems.push(String(error)));
  await page.addInitScript(`window.look = ${look}; window.play = ${play};`);
  await page.goto(url);
  return page;
}
