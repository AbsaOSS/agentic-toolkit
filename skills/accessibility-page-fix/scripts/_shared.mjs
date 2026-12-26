// Shared helpers for the accessibility-page-fix scripts. Not meant to be run directly.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Loads Playwright from the app being tested (the current directory), not from the skill folder. */
export function loadPlaywright() {
  const require = createRequire(path.join(process.cwd(), 'noop.js'));
  for (const name of ['@playwright/test', 'playwright']) {
    try {
      return require(name);
    } catch {
      /* try the next one */
    }
  }
  console.error('Playwright not found. Run this from the app directory after installing @playwright/test.');
  process.exit(2);
}

/** Minimal `--flag value` parser: positional args first, then flags. */
export function parseArgs(argv, defaults = {}) {
  const positional = [];
  const flags = { ...defaults };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[key] = true;
      else {
        flags[key] = next;
        i++;
      }
    } else positional.push(argv[i]);
  }
  return { positional, flags };
}

/** Loads the `{ before(page), after(page) }` object a `run=<file.mjs>#<export>` step names. */
async function loadState(step) {
  const [file, name] = step.slice(4).split('#');
  const state = (await import(pathToFileURL(path.resolve(file)).href))[name];
  if (!state?.before && !state?.after) throw new Error(`"${step}" names no export with a before or after function`);
  return state;
}

/**
 * Opens `url` in a fresh browser context; `--storage` loads a saved Playwright storageState (for logged-in pages) and
 * `--init` runs a script before the page's own code (a login kept in sessionStorage, which storageState can't hold).
 */
export async function openPage(url, flags, viewport = { width: 1440, height: 900 }) {
  // `--click "a;;b"` runs each step in turn, to reach a state before the checks run: a selector is clicked,
  // `hover=<selector>` hovers it, `fail=<url glob>` makes those requests return a 500, from before the page loads, and
  // `run=<file.mjs>#<export>` calls your own functions: `before(page)` before the page loads (mocked requests) and
  // `after(page)` as a step (typing, larger text)
  const steps = flags.click ? String(flags.click).split(';;').map(step => step.trim()) : [];
  const states = new Map();
  for (const step of steps.filter(step => step.startsWith('run='))) states.set(step, await loadState(step));
  const { chromium } = loadPlaywright();
  // Without partial raster, Chromium draws the same page the same way every time. With it, rounded corners differ by a
  // few pixels between two screenshots of one page, depending on which tiles a resize redraws
  const browser = await chromium.launch({ args: ['--disable-partial-raster'] });
  const context = await browser.newContext({ viewport, ...(flags.storage ? { storageState: flags.storage } : {}) });
  if (flags.init) await context.addInitScript({ path: path.resolve(String(flags.init)) });
  const page = await context.newPage();
  const failing = steps.filter(step => step.startsWith('fail=')).map(step => step.slice(5));
  const failed = new Set();
  for (const glob of failing) {
    await page.route(glob, route => {
      failed.add(glob);
      return route.fulfill({ status: 500, json: { message: 'Mocked server error' } });
    });
  }
  for (const state of states.values()) await state.before?.(page);
  await page.goto(url);
  if (flags.wait) {
    // Wait until the element exists, not until it is visible: at some sizes (320 px, 200% text) the page may hide
    // or push it off-screen, which is exactly what the checks are looking for.
    try {
      await page.locator(flags.wait).first().waitFor({ state: 'attached', timeout: Number(flags['wait-timeout'] ?? 20000) });
    } catch (error) {
      await browser.close();
      throw new Error(`Could not reach --wait "${flags.wait}"; refusing to check the wrong page or state`, { cause: error });
    }
  }
  // A `run=` step may hold a request open to show a loading state: the network is never idle then
  await page.waitForLoadState('networkidle', { timeout: states.size ? 5000 : 30000 }).catch(() => {});
  await page.waitForTimeout(Number(flags.settle ?? 800));
  for (const step of steps.filter(step => !step.startsWith('fail='))) {
    const action = step.match(/^(hover|run)=/)?.[1] ?? 'click';
    try {
      if (action === 'run') await states.get(step).after?.(page);
      else await page.locator(action === 'hover' ? step.slice(6) : step).first()[action]({ timeout: 10000 });
    } catch (error) {
      await browser.close();
      throw new Error(`Could not ${action} --click "${step}"; refusing to check the wrong page or state`, { cause: error });
    }
    await page.waitForTimeout(Number(flags.settle ?? 800));
  }
  const unused = failing.filter(glob => !failed.has(glob));
  if (unused.length) {
    await browser.close();
    throw new Error(`No request matched "fail=${unused.join('", "fail=')}"; refusing to check the wrong page or state`);
  }
  return { browser, context, page };
}
