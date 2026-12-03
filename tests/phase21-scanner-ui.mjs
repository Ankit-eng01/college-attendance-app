import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const base = process.env.ATTENDIFY_TEST_BASELINE ?? 'http://127.0.0.1:4352';
const preview = process.env.ATTENDIFY_TEST_PREVIEW ?? 'http://127.0.0.1:4351';
const pdf = process.env.ATTENDIFY_TEST_PDF;
const fixtures = process.env.ATTENDIFY_TEST_FIXTURES;
const output = resolve(process.env.ATTENDIFY_TEST_OUTPUT ?? 'phase21-test-results');
for (const url of [base, preview]) assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(pdf && fixtures, 'Provide the synthetic PDF and structured fixture directory.');
mkdirSync(output, { recursive: true });
const { chromium } = createRequire(process.env.ATTENDIFY_PLAYWRIGHT_PACKAGE ?? import.meta.url)('playwright');
const browser = await chromium.launch();
const evidence = { browser: browser.version(), steps: {}, screenshots: [], errors: [] };
const save = () => writeFileSync(join(output, 'phase21-browser-evidence.json'), JSON.stringify(evidence, null, 2));

const seed = {
  schemaVersion: 20, authChoice: 'guest', isSetupCompleted: true, onboardingVersion: 1,
  onboardingCompletedAt: '2026-12-03T00:00:00Z', cloudSyncEnabled: false, studentName: 'Scanner QA',
  subjects: [{ id: 'stable-math', name: 'Applied Algebra', unitWeight: 2, category: 'theory', attended: 4, total: 5 }],
  timetable: [
    { id: 'existing-weekly', day: 5, start: '16:00', end: '17:00', subjectId: 'stable-math', recurrence: 'weekly' },
    { id: 'existing-dated', day: 1, start: '08:00', end: '09:00', date: '2026-12-07', subjectId: 'stable-math', recurrence: 'once' },
  ],
};
const csv = (name, data) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(data) });
const validCsv = csv('timetable.csv', 'Day,Subject name,Start time,End time,Class type\nWednesday,Applied Algebra,14:00,15:30,Theory\n');
const uncertainCsv = csv('attention.csv', 'Day,Subject name,Start time,End time,Class type\nWednesday,Applied Algebra,14:00,15:30,Theory\nThursday,Geography,,15:30,Theory\n');

async function session(origin, width, height, options = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...options });
  await context.route('**/*', route => {
    const target = new URL(route.request().url());
    return target.origin === origin ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', err => evidence.errors.push(err.message));
  await page.addInitScript(() => {
    window.scannerQA = [];
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, ...args) {
        super(url, ...args);
        if (!String(url).includes('timetable-worker.js')) return;
        this.qa = { started: performance.now() };
        window.scannerQA.push(this.qa);
        this.addEventListener('message', ({ data }) => {
          this.qa.elapsed = performance.now() - this.qa.started;
          this.qa.result = data.result;
        });
      }
      terminate() {
        if (this.qa) this.qa.terminated = true;
        return super.terminate();
      }
    };
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.AttendifyApp && navigator.serviceWorker.controller?.state === 'activated', null, { timeout: 30000 });
  await loadProfile(page, seed);
  return { context, page };
}

async function loadProfile(page, state) {
  await page.evaluate(value => {
    AttendifyApp.replaceState(value);
    AttendifyApp.saveStateOnly();
    document.getElementById('welcomeScreen').hidden = true;
    AttendifyApp.closeAuthGate();
    AttendifyApp.switchTab('timetable');
  }, state);
}
const stage = (page, value) => page.waitForFunction(s => document.querySelector('#ttScanDialog').dataset.stage === s, value);
const click = (page, id) => page.locator('#' + id).click();
const open = (page) => click(page, 'ttScanOpen');
async function file(page, source) {
  await page.locator('#ttScanFile').setInputFiles(source);
  await page.waitForFunction(() => !document.querySelector('#ttScanStart').disabled);
}
async function screenshot(page, name) {
  await page.screenshot({ path: join(output, 'phase21-' + name + '.png') });
  evidence.screenshots.push('phase21-' + name + '.png');
}
async function parseStructured(page, source, grid = false) {
  await file(page, source);
  await click(page, 'ttScanStart');
  await page.locator('#ttImportReview').waitFor();
  if (grid) {
    const sheet = page.locator('#ttImportSheets fieldset').first();
    await sheet.getByLabel('Sheet role').selectOption('grid');
    await sheet.getByLabel('Plain class cells contain full subject names').check();
  }
  await click(page, 'ttImportReview');
}
async function workerResult(page) {
  await page.waitForFunction(() => scannerQA.some(x => x.result), null, { timeout: 47000 });
  return page.evaluate(() => scannerQA.find(x => x.result));
}
async function checkLayout(page, width, height) {
  await page.setViewportSize({ width, height });
  const value = await page.locator('#ttScanDialog').evaluate(d => ({
    w: d.clientWidth, content: d.scrollWidth, closed: !d.open,
  }));
  assert.equal(value.closed, false);
  assert.ok(value.content <= value.w + 1, 'dialog overflow at ' + width + 'px');
  const action = page.locator('#ttScanImport:visible, #ttScanBrowse:visible, #ttScanViewTimetable:visible, #ttScanCancel:visible').first();
  const rect = await action.boundingBox();
  if (rect) {
    assert.ok(rect.width >= 44 && rect.height >= 44);
    assert.ok(rect.x >= -1 && rect.width + rect.x <= width + 1, 'action outside viewport at ' + width + 'px');
  }
  return value;
}
async function api(path, body) {
  const res = await fetch(preview + path, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const counts = page => page.evaluate(() => ['Detected','Ready','NeedsReview','Selected'].map(name => Number(document.querySelector('#ttScan' + name).textContent)));
let step;
try {
  step = 'baseline PDF';
  const previous = await session(base, 1440, 1000);
  await open(previous.page);
  await file(previous.page, pdf);
  const baselineStart = Date.now();
  await click(previous.page, 'ttScanStart');
  const original = await workerResult(previous.page);
  await previous.page.locator('#ttScanReview').waitFor();
  evidence.steps.baselinePdf = { rows: original.result.entries.length, workerMs: Math.round(original.elapsed), clickToReviewMs: Date.now()-baselineStart };
  await previous.context.close();

  step = 'mobile four stages';
  const mobile = await session(preview, 390, 844, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = mobile.page;
  await open(p);
  await stage(p,'upload');
  await screenshot(p, 'mobile-01-upload');
  evidence.steps.upload = {};
  for (const width of [320,360,390,412]) evidence.steps.upload[width] = await checkLayout(p,width,844);
  await p.setViewportSize({width:390,height:844});
  // Test the actual file input and the production worker, with no fake processing delay.
  const chooser=p.waitForEvent('filechooser');
  await click(p,'ttScanBrowse');
  await (await chooser).setFiles(pdf);
  assert.ok(await p.locator('#ttScanStart').isEnabled());
  assert.match(await p.locator('#ttScanPreview').innerText(), /PDF.+KB/s);
  const updatedStart=Date.now();
  await click(p,'ttScanStart');
  await stage(p,'scanning');
  assert.equal(await p.locator('#ttScanProgress').getAttribute('value'),null);
  await screenshot(p,'mobile-02-scanning');
  const updated=await workerResult(p);
  await p.locator('#ttScanReview').waitFor();
  assert.deepEqual(updated.result, original.result);
  evidence.steps.pdfParity={exactSameOutput:true,rows:updated.result.entries.length,workerMs:Math.round(updated.elapsed),clickToReviewMs:Date.now()-updatedStart};
  await screenshot(p,'mobile-03-review');
  assert.deepEqual(await counts(p),[4,3,1,3]);
  evidence.steps.review={};
  for (const width of [320,360,390,412,768,1024,1440]) evidence.steps.review[width]=await checkLayout(p,width,844);
  await p.setViewportSize({width:390,height:844});
  await p.locator('#ttScanDayFilter').selectOption('1');
  assert.equal(await p.locator('#ttScanRows fieldset:visible').count(),1);
  await p.locator('#ttScanDayFilter').selectOption('');
  await p.locator('.tt-row-edit summary').first().click();
  await p.locator('#ttScanRows fieldset').first().getByLabel('Starts').fill('09:05');
  assert.match(await p.locator('.tt-row-meta').first().innerText(),/09:05/);
  await click(p,'ttScanImport');
  await stage(p,'complete');
  assert.equal(await p.locator('#ttDoneAdded').innerText(),'3');
  assert.equal(await p.locator('#ttDoneSync').innerText(),'Saved locally');
  await screenshot(p,'mobile-04-complete');
  await click(p,'ttScanUndoComplete');
  assert.equal(await p.locator('#ttScanTitle').innerText(),'Import undone');
  assert.equal(await p.evaluate(()=>appState.timetable.length),2);
  evidence.steps.editMergeUndo={passed:true};
  await mobile.context.close();

  step = 'desktop and cancellation';
  const wide=await session(preview,1440,1000);
  const d=wide.page;
  await open(d);
  await screenshot(d,'desktop-01-upload');
  await file(d,pdf);
  await click(d,'ttScanStart');
  await stage(d,'scanning');
  await screenshot(d,'desktop-02-scanning');
  await d.waitForFunction(()=>scannerQA.length>0);
  await click(d,'ttScanCancel');
  await stage(d,'upload');
  await d.waitForFunction(()=>scannerQA[0].terminated);
  assert.ok(await d.locator('#ttScanResults').isHidden());
  await click(d,'ttScanStart');
  await d.locator('#ttScanReview').waitFor({timeout:47000});
  assert.deepEqual(await counts(d),[4,3,1,3]);
  await screenshot(d,'desktop-03-review');
  await click(d,'ttScanImport');
  await stage(d,'complete');
  await screenshot(d,'desktop-04-complete');
  await click(d,'ttScanUndoComplete');
  await click(d,'ttScanAgain');
  await stage(d,'upload');
  assert.ok(await d.locator('#ttScanStart').isDisabled());
  evidence.steps.cancellationAndRetry={workerTerminated:true,reviewOnlyReopenedOnRetry:true};

  step = 'recoverable failure and uncertainty';
  await file(d,{name:'invalid.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-invalid')});
  await click(d,'ttScanStart');
  await stage(d,'upload');
  const failure=await d.locator('#ttScanStatus').innerText();
  assert.ok(failure.trim());
  assert.match(await d.locator('#ttScanStart').innerText(),/Retry/);
  await parseStructured(d,uncertainCsv);
  await d.locator('#ttScanReview').waitFor();
  assert.deepEqual(await counts(d),[2,1,1,0]);
  await d.locatorSelector?.catch?.(()=>{});
  await d.locator('#ttScanReviewFilter').selectOption('review');
  assert.equal(await d.locator('#ttScanRows fieldset:visible').count(),1);
  assert.equal(await d.locator('#ttScanRows fieldset:visible input[type=checkbox]').first().isChecked(),false);
  await d.locator('#ttScanReviewFilter').selectOption('');
  await click(d,'ttImportSelectComplete');
  assert.deepEqual(await counts(d),[2,1,1,1]);
  await d.locator('#ttScanMode').selectOption('replace');
  const dismiss = d.waitForEvent('dialog');
  const firstReplace=click(d,'ttScanImport');
  await (await dismiss).dismiss();
  await firstReplace;
  await stage(d,'review');
  const confirm=d.waitForEvent('dialog');
  const replacement=click(d,'ttScanImport');
  await (await confirm).accept();
  await replacement;
  await stage(d,'complete');
  assert.ok(await d.evaluate(()=>appState.timetable.some(row=>row.id==='existing-dated')&&!appState.timetable.some(row=>row.id==='existing-weekly')));
  await click(d,'ttScanUndoComplete');
  await click(d,'ttScanAgain');
  evidence.steps.failureUncertaintyReplace={error:failure,protectedUncertainRows:true,confirmedReplaceAndUndo:true};

  step = 'native grid and batch';
  await parseStructured(d,join(fixtures,'device-grid.xlsx'),true);
  await d.getByLabel('Timetable batch').selectOption('P1');
  await click(d,'ttScanAssistConfirm');
  const practical=d.getByRole('group',{name:/Applied Algebra/}).first();
  await practical.locator('summary').click();
  assert.equal(await practical.getByLabel('Starts').inputValue(),'09:00');
  assert.equal(await practical.getByLabel('Ends').inputValue(),'11:00');
  evidence.steps.gridBatch={batch:'P1',mergedPractical:['09:00','11:00']};
  await click(d,'ttScanDismiss');
  await wide.context.close();

  step = 'light theme, reduced motion, offline import and keyboard';
  const light=await session(preview,320,740,{ colorScheme:'light',reducedMotion:'reduce',isMobile:true,hasTouch:true });
  await light.page.evaluate(()=>{ appState.themeMode='light'; applyThemeUI(appState.activeTheme); saveStateOnly(); });
  await light.page.waitForFunction(()=>navigator.serviceWorker.controller?.state==='activated');
  await light.context.setOffline(true);
  await light.page.goto(preview+'/?offline-ui-test=1',{waitUntil:'domcontentloaded'});
  await loadProfile(light.page,{...seed,themeMode:'light'});
  await open(light.page);
  await checkLayout(light.page,320,740);
  await light.page.keyboard.press('Tab');
  assert.ok(await light.page.evaluate(()=>document.getElementById('ttScanDialog').contains(document.activeElement)));
  const prefs=await light.page.locator('#ttScanDialog').evaluate(dialog=>({
    background:getComputedStyle(dialog).backgroundColor,
    reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
  }));
  assert.ok(prefs.reducedMotion);
  assert.ok(Number(prefs.background.match(/\d+/)?.[0])>190,'light theme surface is not light');
  await screenshot(light.page,'mobile-light-upload');
  await parseStructured(light.page,validCsv);
  await light.page.locator('#ttScanReview').waitFor();
  await light.page.locator('.tt-row-edit summary').first().click();
  await light.page.getByLabel('Subject',{exact:true}).first().focus();
  await checkLayout(light.page,320,500);
  await click(light.page,'ttImportSelectComplete');
  await click(light.page,'ttScanImport');
  await stage(light.page,'complete');
  assert.equal(await light.page.locator('#ttDoneSync').innerText(),'Saved locally');
  evidence.steps.lightKeyboardOffline={passed:true};
  await light.context.close();

  step = 'synthetic synchronization status';
  const credentials = { email:'phase21-'+randomUUID()+'@example.test', password:randomBytes(22).toString('base64url'),student_name:'Phase21 QA' };
  const register = await api('/auth/register',credentials);
  assert.equal(register.status,200);
  const cloud=await session(preview,412,850);
  const cp=cloud.page;
  await loadProfile(cp,{...seed,cloudSyncEnabled:true,authChoice:'account',accountEmail:credentials.email,
    syncCode:register.body.sync_code,syncAuthKey:register.body.auth_token});
  assert.equal((await cp.evaluate(()=>syncToCloudStorage())).ok,true);
  await cp.evaluate(() => {
    window.syncTestReceipts = [];
    window.addEventListener('attendify:cloud-synced', ({ detail }) => {
      syncTestReceipts.push({ matches: detail.timetable === JSON.stringify(appState.timetable),
        revision: detail.dataRevision, localRevision: appState.dataRevision });
    });
  });
  await open(cp);
  await parseStructured(cp,validCsv);
  await cp.locator('#ttScanReview').waitFor();
  await click(cp,'ttImportSelectComplete');
  await click(cp,'ttScanImport');
  await stage(cp,'complete');
  assert.match(await cp.locator('#ttDoneSync').innerText(), /Pending synchronization/);
  try {
    await cp.waitForFunction(()=>document.querySelector('#ttDoneSync').textContent==='Synced successfully',null,{timeout:12000});
  } finally {
    evidence.steps.syncAcknowledgement = await cp.evaluate(() => ({
      receipts: syncTestReceipts,
      online: navigator.onLine,
      status: document.querySelector('#ttDoneSync').textContent,
      stage: document.querySelector('#ttScanDialog').dataset.stage,
      hasConflict: document.querySelector('#syncConflictModal').classList.contains('open')
    }));
  }
  const snapshot=await api('/pull',{sync_code:register.body.sync_code,auth_token:register.body.auth_token});
  assert.equal(snapshot.status,200);
  assert.ok(snapshot.body.data.timetable.some(row=>row.subjectId==='stable-math'&&row.start==='14:00'));
  await click(cp,'ttScanAgain');
  const remoteChange=await api('/push',{sync_code:register.body.sync_code,auth_token:register.body.auth_token,
    expected_revision:snapshot.body.revision,data:{...snapshot.body.data,studentName:'Remote synthetic revision'}});
  assert.equal(remoteChange.status,200);
  await parseStructured(cp,csv('second.csv','Day,Subject name,Start time,End time,Class type\nThursday,Applied Algebra,14:00,15:30,Theory\n'));
  await cp.locator('#ttScanReview').waitFor();
  await click(cp,'ttImportSelectComplete');
  await click(cp,'ttScanImport');
  await stage(cp,'complete');
  await cp.waitForFunction(()=>document.querySelector('#ttDoneSync').textContent==='Conflict requires review',null,{timeout:15000});
  const guarded=await api('/pull',{sync_code:register.body.sync_code,auth_token:register.body.auth_token});
  assert.equal(guarded.body.revision,remoteChange.body.revision);
  evidence.steps.confirmedSync={verifiedAgainstDisposableBackend:true,pendingStatus:true,conflictStatusAndRemotePreservation:true};
  await cloud.context.close();

  evidence.status='PASS';
} catch (error) {
  evidence.status='STOPPED';
  evidence.failedAt=step;
  evidence.error=error.message;
  process.exitCode=1;
} finally {
  save();
  console.log(JSON.stringify(evidence,null,2));
  await browser.close();
}
