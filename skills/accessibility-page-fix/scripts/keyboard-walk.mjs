#!/usr/bin/env node
// Tabs through a page and prints every stop: what it is, its name, whether it is visible and whether focusing it
// changes the pixels around it (a visible focus indicator). Flags problems with "ISSUE".
//
// Usage (run from the app directory):
//   node <skill>/scripts/keyboard-walk.mjs <url> [--wait <selector>] [--max 80] [--storage <state.json>]
//        [--start <selector>] [--no-visual] [--click "<selector>;;<selector>"]
//   --start  element to click before walking (default: the first h1, else the page corner)
//   --click  clicks to open a menu or dialog before walking
import { openPage, parseArgs } from './_shared.mjs';

const { positional, flags } = parseArgs(process.argv.slice(2), { max: 80 });
if (!positional[0]) {
  console.error('Usage: keyboard-walk.mjs <url> [--wait <selector>] [--max 80] [--storage <state.json>] [--start <selector>] [--no-visual] [--click <selectors>]');
  process.exit(2);
}
const { browser, page } = await openPage(positional[0], flags);

// Tabs pressed on one element before it counts as a trap: a date or time input has a Tab stop per field
const TRAP_TABS = 10;

/** The focused element, looking into open shadow roots and iframes; null when nothing is focused. */
async function focusedElement() {
  let focused = null;
  for (let frame = page.mainFrame(); frame; frame = await focused.contentFrame()) {
    const active = await frame.evaluateHandle(() => {
      let el = document.activeElement;
      while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
      // <body> means "nothing focused", unless it is itself the editable area of a rich text editor
      return el === document.body && !el?.isContentEditable ? null : el;
    });
    if (!active.asElement()) break;
    focused = active.asElement();
  }
  return focused;
}

async function describe() {
  const focused = await focusedElement();
  if (!focused) return { body: true };
  const details = await focused.evaluate(el => {
    const composedParent = node => node.parentElement || node.getRootNode()?.host || null;
    const cs = getComputedStyle(el);
    const name = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    // An id per element: tag, name and box can match for two elements once the page scrolls. Random, so that ids
    // from different iframes don't clash.
    window.__walkIds ??= new Map();
    if (!window.__walkIds.has(el)) window.__walkIds.set(el, Math.random());
    let inert = false;
    for (let node = el; node; node = composedParent(node)) inert ||= node.hasAttribute?.('inert');
    return { id: window.__walkIds.get(el), tag: el.tagName.toLowerCase(), role: el.getAttribute('role'), name, hidden: cs.visibility === 'hidden', inert, defaultRing: cs.outlineStyle === 'auto' };
  });
  // Relative to the page's viewport, also for an element inside an iframe
  const r = (await focused.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const viewport = page.viewportSize();
  const visible = !details.hidden && r.width > 0 && r.height > 0 && r.y + r.height > 0 && r.x + r.width > 0 && r.y < viewport.height && r.x < viewport.width;
  return { ...details, body: false, focused, visible, box: [r.x, r.y, r.width, r.height].map(Math.round) };
}

/** Screenshot of the area around the focused element, as a flat pixel array. */
async function pixelsAround(box) {
  const pad = 10;
  const clip = { x: Math.max(0, box[0] - pad), y: Math.max(0, box[1] - pad), width: Math.max(1, box[2] + pad * 2), height: Math.max(1, box[3] + pad * 2) };
  const png = await page.screenshot({ clip });
  return page.evaluate(async b64 => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    return Array.from(x.getImageData(0, 0, c.width, c.height).data);
  }, png.toString('base64'));
}

/** Counts pixels that change around the element when it loses focus; few or none means no visible focus indicator. */
async function focusIndicatorPixels({ focused, box }) {
  const withFocus = await pixelsAround(box);
  await focused.evaluate(el => el.blur());
  const without = await pixelsAround(box);
  await focused.evaluate(el => el.focus()); // put focus back so the next Tab continues from here
  let changed = 0;
  for (let i = 0; i < withFocus.length; i += 4) {
    if (Math.abs(withFocus[i] - without[i]) + Math.abs(withFocus[i + 1] - without[i + 1]) + Math.abs(withFocus[i + 2] - without[i + 2]) > 30) changed++;
  }
  return changed;
}

const start = flags.start ? page.locator(flags.start).first() : page.locator('h1').first();
if (await start.count()) await start.click({ force: true }).catch(() => {});
else await page.mouse.click(2, 2);

const stops = [];
let issues = 0;
for (let i = 0; i < Number(flags.max); i++) {
  let stop;
  let tabs = 0;
  do {
    await page.keyboard.press('Tab');
    stop = await describe();
    tabs++;
  } while (!stop.body && stops.at(-1) === stop.id && tabs < TRAP_TABS);
  // Tab left focus where it was (an editor that inserts a tab character, a widget that swallows Tab)
  if (!stop.body && stops.at(-1) === stop.id) {
    console.log(`${String(i + 1).padStart(2)}. ISSUE: KEYBOARD TRAP, Tab does not move focus out of this ${stop.tag}`);
    issues++;
    break;
  }
  if (stops.length && stops[0] === stop.id) {
    console.log(`-- wrapped around after ${stops.length} stops`);
    break;
  }
  let line;
  if (stop.body) {
    line = `${String(i + 1).padStart(2)}. (focus left the page / on <body>)`;
  } else {
    const problems = [];
    if (!stop.visible) problems.push('NOT VISIBLE');
    if (stop.inert) problems.push('INSIDE inert');
    // `outline-style: auto` is the browser's own ring: visible, but not the design system's (unstyled control)
    if (stop.defaultRing) problems.push("BROWSER DEFAULT FOCUS RING, not the design system's");
    if (!flags['no-visual'] && stop.visible) {
      const changed = await focusIndicatorPixels(stop);
      if (changed < 20) problems.push(`NO VISIBLE FOCUS INDICATOR (${changed}px changed)`);
    }
    issues += problems.length ? 1 : 0;
    line = `${String(i + 1).padStart(2)}. ${stop.tag}${stop.role ? `[role=${stop.role}]` : ''} "${stop.name}" ${stop.box.join('x')}${problems.length ? '  ISSUE: ' + problems.join(', ') : ''}`;
  }
  stops.push(stop.id);
  console.log(line);
}
// Heuristic: elements that look clickable (pointer cursor or an onclick attribute) but are not, and are not inside,
// something the keyboard can reach. These are the classic "div with a click handler" problem.
const findUnreachable = () => {
  const focusable = 'a[href],button,input,select,textarea,summary,[tabindex]:not([tabindex="-1"]),[role=button],[role=link],[role=menuitem],[role=tab],[contenteditable=true]';
  const allElements = [];
  const walk = root => {
    for (const el of root.querySelectorAll('*')) {
      allElements.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const composedParent = el => el.parentElement || el.getRootNode()?.host || null;
  const composedClosest = (el, selector) => {
    for (let node = el; node; node = composedParent(node)) if (node.matches?.(selector)) return node;
    return null;
  };
  const composedContains = (parent, child) => {
    for (let node = child; node; node = composedParent(node)) if (node === parent) return true;
    return false;
  };
  const out = [];
  for (const el of allElements) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || composedClosest(el, '[inert],[hidden]')) continue;
    const clickable = el.hasAttribute('onclick') || getComputedStyle(el).cursor === 'pointer';
    // Skip elements that are, are inside, or contain something focusable, and labels whose control is focusable
    // (a <label> wrapping its <input>, or pointing at it with for=)
    if (!clickable || composedClosest(el, focusable) || el.control || allElements.some(child => child !== el && child.matches(focusable) && composedContains(el, child))) continue;
    // Only report the outermost clickable element, not every child that inherits the cursor
    const parent = composedParent(el);
    if (parent && (parent.hasAttribute('onclick') || getComputedStyle(parent).cursor === 'pointer')) continue;
    out.push(`${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).trim().split(/\s+/)[0] : ''} "${(el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30)}"`);
  }
  return out.slice(0, 20);
};
const unreachable = [];
for (const frame of page.frames()) {
  // The page inside a hidden or inert iframe can't tell that it is, so check the iframe itself
  const iframe = frame.parentFrame() && (await frame.frameElement());
  if (iframe && (!(await iframe.isVisible()) || (await iframe.evaluate(el => !!el.closest('[inert]'))))) continue;
  unreachable.push(...(await frame.evaluate(findUnreachable)));
}
for (const item of unreachable) console.log(`ISSUE: looks clickable but is not keyboard-reachable: ${item}`);
issues += unreachable.length;

console.log(`\n${stops.length} stops, ${issues} issue(s). The focus-indicator test only detects "nothing changes", not whether the indicator is strong enough; check the order and the look of the ring yourself.`);
await browser.close();
