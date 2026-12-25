// ============================================================================
// approval-demo tests: the page works for a visitor
// ----------------------------------------------------------------------------
// By mouse, by keyboard and by touch, without scripts, at any width, in dark and
// light, with the names and roles that a screen reader gets; and it asks the
// network for nothing.
// ============================================================================

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, repoFile } from './database.mjs';
import { BROWSER, HTML, launch, openPage, serve } from './browser.mjs';

const [browser, site] = await Promise.all([launch({ after }), serve({ after })]);
const open = (t, options) => openPage(t, browser, site.url, options);
const see = (page) => page.evaluate(() => window.look());
const account = (page, who) => page.locator(`label.who:has(input[value=${who}])`);
const button = (page, name) => page.getByRole('button', { name, exact: true });

test('mouse: Aisha is refused, two others approve, the run closes', async (t) => {
  const page = await open(t, { reducedMotion: 'no-preference' });
  await button(page, 'Approve').click();
  let seen = await see(page);
  assert.deepEqual([seen.title, seen.ledgerCount, seen.journalCount, seen.accounts.aisha], ['You can’t approve your own run.', '10 rows', '1 row', 'Refused']);
  assert.match(seen.answer, /Segregation of duties/);

  await account(page, 'sarah').click();
  await button(page, 'Approve').click();
  await account(page, 'marcus').click();
  await button(page, 'Approve').click();
  seen = await see(page);
  assert.deepEqual(seen.accounts, { aisha: 'Refused', sarah: 'Approved 1 of 2', marcus: 'Approved 2 of 2' });
  assert.deepEqual([seen.title, seen.state, seen.ledgerCount], ['Approved and committed.', 'Committed 2 of 2 approvals', '13 rows']);

  await page.locator('#rule summary').click();
  assert.equal((await see(page)).ruleOpen, true);
  await button(page, 'Reset').click();
  seen = await see(page);
  assert.deepEqual([seen.waiting, seen.account, seen.state, seen.ledgerCount, seen.journalCount, seen.ruleOpen], [true, 'aisha', 'Held 0 of 2 approvals', '10 rows', '', false]);
  assert.deepEqual(page.problems, []);
});

test('keyboard: the whole run can be decided without a mouse', async (t) => {
  const page = await open(t);
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
  // The focused control, and whether its outline shows. An account's outline is drawn on its row.
  const focus = () => page.evaluate(() => {
    const el = document.activeElement;
    const style = getComputedStyle(el.type === 'radio' ? el.nextElementSibling : el);
    return `${el.value || el.id || el.textContent.trim()}${style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2 ? '' : ' (no outline)'}`;
  });

  await page.locator('input[value=aisha]').focus();
  const order = [];
  for (let i = 0; i < 3; i += 1) { await press('Tab'); order.push(await focus()); }
  assert.deepEqual(order, ['approve', 'reject', 'reset']);

  await press('Shift+Tab', 'Shift+Tab', 'Enter');
  assert.deepEqual([(await see(page)).verdict, await focus()], ['Refused', 'approve'], 'Enter presses Approve and focus stays there');
  await press('Shift+Tab', 'ArrowDown');
  // WebKit draws no outline on an account reached with an arrow key; its row still shows that it is picked
  assert.match(await focus(), BROWSER === 'webkit' ? /^sarah/ : /^sarah$/);
  await press('Tab', 'Space', 'Shift+Tab', 'ArrowDown', 'Tab', 'Space');
  assert.deepEqual([(await see(page)).title, await focus()], ['Approved and committed.', 'approve']);
  await press('Tab', 'Tab', 'Enter');
  const seen = await see(page);
  assert.deepEqual([seen.waiting, await focus()], [true, 'reset']);
  assert.match(seen.answer, /^Reset\. The run is held again/, 'the reset is announced');
});

test('touch: on a phone the answer and the buttons are on the screen together', async (t) => {
  const phone = { viewport: { width: 390, height: 664 }, hasTouch: true, deviceScaleFactor: 2 };
  const page = await open(t, BROWSER === 'firefox' ? phone : { ...phone, isMobile: true });
  await account(page, 'aisha').tap();
  await button(page, 'Approve').tap();
  assert.equal((await see(page)).verdict, 'Refused');
  const answer = await page.locator('#answer').boundingBox();
  const approve = await button(page, 'Approve').boundingBox();
  assert.ok(approve.y >= 0 && answer.y + answer.height <= 665, JSON.stringify({ approve, answer }));
});

test('accessibility tree: names, roles and the answer in a status region', async (t) => {
  const page = await open(t);
  const tree = await page.locator('main').ariaSnapshot();
  for (const part of ['radiogroup "Choose a demo account"', 'radio "Aisha started this run" [checked]', 'radio "Sarah controller"', 'radio "Marcus CFO"',
    'button "Approve"', 'button "Reject"', 'button "Reset"', 'heading "Try to approve your own work."', 'columnheader "Covered"', 'rowheader "SOL"']) {
    assert.ok(tree.includes(part), part);
  }
  await button(page, 'Approve').click();
  const answer = await page.getByRole('status').ariaSnapshot();
  assert.ok(answer.includes('heading "You can’t approve your own run."'), answer);
});

test('the page asks for nothing but itself, stores nothing and blocks outside requests', async (t) => {
  const own = await serve(t);
  const page = await openPage(t, browser, own.url);
  await page.evaluate(() => window.play(['aisha approve', 'sarah approve', 'marcus approve', 'aisha reject']));
  const kept = await page.evaluate(() => [document.cookie, localStorage.length, sessionStorage.length]);
  assert.deepEqual(kept, ['', 0, 0]);
  assert.deepEqual(own.asked, ['/finagent-os/']);

  const blocked = await page.evaluate(async () => {
    const seen = new Set();
    document.addEventListener('securitypolicyviolation', (e) => seen.add(e.effectiveDirective));
    await fetch('/anything').catch(() => {});
    new Image().src = '/anything.png';
    await new Promise((done) => { setTimeout(done, 200); });
    return [...seen].sort();
  });
  assert.deepEqual(blocked, ['connect-src', 'img-src']);
  assert.deepEqual(own.asked, ['/finagent-os/']);
});

test('without JavaScript the page says so and still shows the balances', async (t) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(site.url);
  assert.equal(await page.locator('noscript .lead').isVisible(), true);
  assert.equal(await page.locator('.balances').isVisible(), true);
  assert.equal(await page.locator('.card').isVisible(), false);
});

test('every link into the repo leads to something that is there', () => {
  const repo = 'https://github.com/RZ-Logic/finagent-os';
  // GitHub's own rule for a heading's address: an emoji goes, the space after it becomes a hyphen.
  const address = (line) => line.replace(/^#+ /, '').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const headings = (file) => repoFile(file).split(/\r?\n/).filter((line) => line.startsWith('#')).map(address);
  const links = [...HTML.matchAll(/<a [^>]*href="([^"$]+)"/g)].map((match) => match[1]);
  assert.ok(links.length > 5);
  for (const link of links) {
    if (link === 'https://github.com/RZ-Logic') continue;
    assert.ok(link.startsWith(repo), link);
    const [path, anchor] = link.slice(repo.length).split('#');
    const file = path.replace(/^\/(blob|tree)\/main\//, '');
    if (file) assert.ok(existsSync(join(REPO, file)), link);
    if (anchor) assert.ok(headings(file || 'README.md').includes(decodeURIComponent(anchor)), link);
  }
});

test('a shared link shows a picture that is published with the page', () => {
  const tag = (name) => new RegExp(`<(?:meta|link) (?:property|name|rel)="${name}" (?:content|href)="([^"]+)"`).exec(HTML)[1];
  const png = readFileSync(join(REPO, 'approval-demo/share.png'));
  assert.equal(tag('og:url'), tag('canonical'));
  assert.equal(tag('og:image'), `${tag('canonical')}share.png`);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(tag('og:image:width')), Number(tag('og:image:height'))]);
  assert.match(repoFile('.github/workflows/approval-demo.yml'), /cp approval-demo\/index\.html approval-demo\/share\.png site\//);
});

const STATES = [[], ['aisha approve'], ['aisha approve', 'sarah approve'], ['sarah approve', 'sarah approve'], ['sarah approve', 'marcus approve', 'aisha reject'],
  ['aisha approve', 'marcus approve', 'marcus reject'], ['aisha approve', 'aisha approve', 'aisha approve', 'aisha approve', 'aisha approve', 'sarah approve', 'marcus reject']];

// Runs in the page: anything that touches, runs off the screen or is too small to press.
async function layoutProblems(states) {
  const found = [];
  const name = (el) => `"${el.textContent.trim().slice(0, 24)}"`;
  const all = (selector, inside = document) => [...inside.querySelectorAll(selector)];
  const twoFrames = () => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); });

  // The box around an element's text. The element itself can be wider than what it says.
  const textBox = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const lines = [...range.getClientRects()].filter((line) => line.width);
    const edge = (furthest, side) => furthest(...lines.map((line) => line[side]));
    return lines.length && { el, left: edge(Math.min, 'left'), right: edge(Math.max, 'right'), top: edge(Math.min, 'top'), bottom: edge(Math.max, 'bottom') };
  };
  // Texts on the same line need 4 px between them.
  const touch = (a, b) => Math.max(a.left, b.left) - Math.min(a.right, b.right) < 4
    && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3;

  // Texts that have to keep clear of each other.
  const neighbours = () => [
    ...all('.row').map((row) => all('.name, .role, .stand b, .stand span', row)),
    ...all('#rows li, #tries li, tr, .top, .acts').map((row) => [...row.children]),
    all('.failed, .decide > .cap, .gate p, .people, .acts'),
  ];

  for (const moves of states) {
    window.play(moves);
    for (const open of [false, true]) {
      document.getElementById('rule').open = open;
      await twoFrames();
      const report = (problem) => found.push(`${moves.join(', ') || 'opening'}${open ? ', rule open' : ''}: ${problem}`);

      const extra = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      if (extra > 0) report(`${extra} px wider than the screen`);
      for (const group of neighbours()) {
        const boxes = group.map(textBox).filter(Boolean);
        boxes.forEach((a, i) => boxes.slice(i + 1).filter((b) => touch(a, b)).forEach((b) => report(`${name(a.el)} touches ${name(b.el)}`)));
      }
      for (const el of all('button, .who')) if (el.getBoundingClientRect().height < 44) report(`${name(el)} is under 44 px high`);
    }
  }
  return found;
}

async function checkLayout(t, widths, { target = browser, url = site.url, size = 16 } = {}) {
  const page = await openPage(t, target, url);
  if (size !== 16 && BROWSER !== 'firefox') {
    const devtools = await page.context().newCDPSession(page);
    await devtools.send('Page.setFontSizes', { fontSizes: { standard: size, fixed: size - 3 } });
  }
  for (const [width, height] of widths) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), `${size}px`);
    assert.deepEqual((await page.evaluate(layoutProblems, STATES)).slice(0, 3), [], `${width} x ${height}`);
  }
}

const WIDTHS = [320, 344, 360, 390, 430, 540, 700, 820, 831, 833, 912, 1024, 1180, 1199, 1201, 1280, 1440, 1920, 2560];
test('nothing touches or runs off the screen, from 320 to 2560 px wide', async (t) => {
  await checkLayout(t, [...WIDTHS.map((width) => [width, 800]), [1024, 700], [1280, 700], [1440, 700]]);
});

// Safari's own code font, SF Mono, is 3 percent wider than Liberation Mono, which Linux has in its place.
if (BROWSER === 'webkit') {
  test("nor with a code font as wide as Safari's", async (t) => {
    const font = "@font-face { font-family: 'SFMono-Regular'; src: local('Liberation Mono'); size-adjust: 103%; }";
    const wide = await serve(t, HTML.replace('<style>', `<style>${font}`));
    const page = await openPage(t, browser, wide.url);
    const found = await page.evaluate(() => document.fonts.load("1rem 'SFMono-Regular'").then((fonts) => fonts.length, () => 0));
    if (!found) { t.skip('Liberation Mono is not on this computer'); return; }
    await checkLayout(t, [320, 344, 375, 390, 833, 1024, 1201, 1280, 1440].map((width) => [width, 800]), { url: wide.url });
  });
}

// The visitor's own text size setting. Firefox takes it only as it starts, and WebKit offers no way to set it.
if (BROWSER !== 'webkit') {
  test("nor with the browser's text size at 20 or 24 px instead of 16", async (t) => {
    for (const size of [20, 24]) {
      const large = BROWSER === 'firefox' ? await launch(t, { firefoxUserPrefs: { 'font.size.variable.x-western': size } }) : browser;
      await checkLayout(t, [320, 390, 540, 833, 1024, 1280, 1920].map((width) => [width, 800]), { target: large, size });
    }
  });
}

// Runs in the page: the text that stands out least from what is behind it, and by how much (WCAG 2 contrast).
function weakestContrast(states) {
  const rgba = (color) => { const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number); return [r, g, b, a]; };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const behind = (el) => (el ? over(rgba(getComputedStyle(el).backgroundColor), behind(el.parentElement)) : [255, 255, 255]);
  const linear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const luminance = ([r, g, b]) => 0.2126 * linear(r / 255) + 0.7152 * linear(g / 255) + 0.0722 * linear(b / 255);
  const isShown = (el) => !el.closest('script, style, noscript') && el.getClientRects().length && getComputedStyle(el).visibility === 'visible';

  let weakest = [Infinity];
  for (const moves of states) {
    window.play(moves);
    document.getElementById('rule').open = true;
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode.data.trim(), el = texts.currentNode.parentElement;
      if (!text || !isShown(el)) continue;
      const under = behind(el);
      const [dark, light] = [luminance(over(rgba(getComputedStyle(el).color), under)), luminance(under)].sort((a, b) => a - b);
      const ratio = (light + 0.05) / (dark + 0.05);
      if (ratio < weakest[0]) weakest = [ratio, text];
    }
  }
  return weakest;
}

test('text stands out from its background by 4.5 to 1 or more, dark and light', async (t) => {
  for (const colorScheme of ['dark', 'light']) {
    const page = await open(t, { colorScheme });
    const weakest = await page.evaluate(weakestContrast, STATES);
    assert.ok(weakest[0] >= 4.5, `${colorScheme}: ${weakest}`);
  }
});

test('with reduced motion set, nothing moves', async (t) => {
  const page = await open(t);
  for (const moves of STATES) {
    await page.evaluate((list) => window.play(list), moves);
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0, moves.join(', '));
  }
});
