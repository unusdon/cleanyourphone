/**
 * Boots the real application under Electron and checks that the window renders.
 *
 * This runs the actual main process — the same file a user runs — against the
 * stub adb, then reads the rendered DOM. It is the only test that proves the
 * window, the preload bridge, the IPC handlers and the engine work together.
 *
 * No top-level `await` anywhere in this file. Electron's ESM main process
 * deadlocks on it: the app never becomes ready because the entry module has not
 * finished evaluating, and nothing at all is printed.
 */
import { app, BrowserWindow } from 'electron';
// Static import of the bundle that actually ships, so this test exercises the
// packaged artefact rather than a parallel build of the same source. The real
// main process registers its own `whenReady` handler before ours and has
// created the window by the time we look for it.
import '../dist/main-bundle.cjs';

const failures = [];
const log = (line) => process.stdout.write(`${line}\n`);

function check(description, condition) {
  if (condition) log(`  ok    ${description}`);
  else {
    failures.push(description);
    log(`  FAIL  ${description}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 30_000, everyMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch {
      // The window may not be ready to evaluate scripts yet.
    }
    if (Date.now() > deadline) return undefined;
    await sleep(everyMs);
  }
}

async function runChecks() {
  const window = await waitFor(() => BrowserWindow.getAllWindows()[0]);
  if (!window) {
    log('  FAIL  no window was created');
    return 1;
  }

  if (window.webContents.isLoading()) {
    await new Promise((resolve) => window.webContents.once('did-finish-load', resolve));
  }

  const js = (expression) => window.webContents.executeJavaScript(expression);

  log('\nwindow boots and renders');
  check('the window has a title', (await js('document.title')) === 'Clean Your Phone');
  check(
    'the preload bridge is exposed',
    (await js('typeof window.cleanYourPhone?.connect')) === 'function',
  );
  check('the window has no Node access', (await js('typeof window.require')) === 'undefined');
  check('the window has no process object', (await js('typeof window.process')) === 'undefined');

  // The app reads the stub device, so it should reach the review screen unaided.
  const reachedReview = await waitFor(async () =>
    (await js('document.querySelectorAll(".group").length')) > 0 ? true : undefined,
  );

  log('\nit reads the phone and shows a plan');
  check('it reached the review screen without being driven', reachedReview === true);

  const headerText = await js('document.getElementById("phone-label").textContent');
  check('the header names the phone', headerText.includes('sdk_gphone64_arm64'));
  check('the header names the Android version', headerText.includes('Android 13'));

  const bodyText = await js('document.body.innerText');
  check(
    'it groups by what the software does to you',
    bodyText.includes('TRACKING AND DATA COLLECTION'),
  );
  check(
    'it shows the blocked browser with a reason',
    // innerText applies the stylesheet's text-transform, so the tag reads
    // "BLOCKED" on screen even though the element's text is "blocked".
    /blocked/i.test(bodyText) && bodyText.includes('only web browser'),
  );
  check('it never shows a package name', !/\bcom\.[a-z0-9_]+\.[a-z0-9_.]+/.test(bodyText));

  const checkedCount = await js(
    'document.querySelectorAll(\'.item input[type="checkbox"]:checked\').length',
  );
  check('it pre-ticks only the advert and tracking entries', checkedCount === 2);

  const disabledCount = await js(
    'document.querySelectorAll(\'.item input[type="checkbox"]:disabled\').length',
  );
  check('the blocked item cannot be ticked', disabledCount >= 1);

  const buttonLabel = await js('document.querySelector(".actions button.primary").textContent');
  check('the main button counts the selection', buttonLabel === 'Remove 2 items');

  log('\nthe rehearsal runs end to end');
  await js(
    '[...document.querySelectorAll(".actions button")].find((b) => b.textContent.includes("Rehearse")).click()',
  );

  const finished = await waitFor(async () =>
    (await js('document.querySelector(".verdict") !== null')) ? true : undefined,
  );
  check('a rehearsal reaches the finished screen', finished === true);

  const resultText = await js('document.body.innerText');
  check('it says nothing was changed', resultText.includes('Nothing on your phone was changed'));
  check(
    'it offers a way to report a problem',
    resultText.includes('Something went wrong'),
  );

  // Clicking it must produce a report without the clipboard or a browser being
  // involved, so this checks the main process end of it directly.
  const report = await js(
    'window.cleanYourPhone.reportProblem().then(r => ({ hasMarkdown: r.markdown.length > 100, url: r.url }))',
  );
  check('a problem report is produced', report.hasMarkdown === true);
  check(
    'the report links at the project bug template',
    report.url.includes('/issues/new') && report.url.includes('template=bug.yml'),
  );
  check(
    'it reports the count it would have removed',
    resultText.includes('2 items would have been removed'),
  );

  return failures.length === 0 ? 0 : 1;
}

// A hard ceiling, so a hang fails the build instead of blocking it forever.
const guard = setTimeout(() => {
  log('\nsmoke test timed out');
  app.exit(1);
}, 120_000);

app.whenReady().then(
  async () => {
    let code = 1;
    try {
      code = await runChecks();
    } catch (error) {
      log(`\nsmoke test threw: ${error instanceof Error ? error.stack : String(error)}`);
    }
    clearTimeout(guard);
    log(code === 0 ? '\nsmoke test passed' : `\nsmoke test failed: ${failures.length} check(s)`);
    app.exit(code);
  },
  (error) => {
    log(`\nelectron never became ready: ${String(error)}`);
    app.exit(1);
  },
);
