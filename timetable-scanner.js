/* global AttendifyCalc, appState, STORAGE_KEY, renderApp, queueCloudSync */
(function () {
  'use strict';

  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const types = [['theory', 'Lecture'], ['tutorial', 'Tutorial'], ['lab', 'Lab / practical'], ['other', 'Other']];
  const fold = (value) => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

  function subjectMatches(row, subjects) {
    return subjects.filter((subject) => fold(subject.name) === fold(row.subjectName) ||
      (row.subjectCode && fold(subject.code) === fold(row.subjectCode)));
  }

  function planImport(draft, state, mode, calc) {
    const current = Array.isArray(state.timetable) ? state.timetable : [];
    const schedule = mode === 'replace' ? current.filter((row) => row.recurrence === 'once') : [...current];
    const errors = [];
    let added = 0;
    let duplicates = 0;
    const key = (row) => JSON.stringify([row.day, row.subjectId || fold(row.subjectName),
      row.start, row.end, row.classType, row.recurrence, row.cancelled, row.holiday]);
    const occurrenceKey = (row) => JSON.stringify([row.day, row.subjectId || fold(row.subjectName),
      row.start, row.end, row.recurrence, row.cancelled, row.holiday]);
    const currentByKey = new Map(current.map((row) => [key(row), row]));
    const selected = draft.filter((row) => row.include);
    if (!selected.length) errors.push('Select at least one class.');
    for (const [index, row] of selected.entries()) {
      const label = 'Class ' + (index + 1);
      const matches = subjectMatches(row, state.subjects);
      const subject = row.subjectId === undefined && matches.length === 1 ? matches[0]
        : state.subjects.find((item) => item.id === row.subjectId);
      if (row.subjectId === undefined && matches.length > 1) {
        errors.push(label + ' matches multiple subjects. Choose one explicitly.');
        continue;
      }
      if (!row.weekly || !fold(row.subjectName) || !Number.isInteger(row.day) || row.day < 0 || row.day > 6 ||
        !types.some(([value]) => value === row.classType) || !/^\d\d:\d\d$/.test(row.start ?? '') ||
        !/^\d\d:\d\d$/.test(row.end ?? '') || row.end <= row.start) {
        errors.push(label + ' needs a subject, day, valid time range, class type and weekly confirmation.');
        continue;
      }
      const entry = calc.normalizeTimetableEntry({
        ...row, subjectId: subject?.id ?? '', recurrence: 'weekly',
        notes: [row.subjectCode && 'Code ' + row.subjectCode, row.section && 'Section ' + row.section,
          row.batch && 'Batch ' + row.batch].filter(Boolean).join(' · '),
      }, state.subjects);
      if (!entry || entry.start !== row.start || entry.end !== row.end) {
        errors.push(label + ' has invalid class details.');
        continue;
      }
      const entryKey = key(entry);
      const duplicate = schedule.some((item) => occurrenceKey(item) === occurrenceKey(entry) ||
        ((!item.subjectId || !entry.subjectId) && fold(item.subjectName) === fold(entry.subjectName) &&
          occurrenceKey({ ...item, subjectId: entry.subjectId }) === occurrenceKey(entry)));
      if (duplicate) {
        duplicates++;
        continue;
      }
      const overlap = schedule.find((item) => calc.timetableOverlap(item, entry));
      if (overlap && !row.allowOverlap) {
        errors.push(label + ' overlaps ' + overlap.subjectName + '. Adjust the time or allow the overlap.');
        continue;
      }
      const previous = currentByKey.get(entryKey);
      schedule.push(previous ? { ...entry, id: previous.id, notes: entry.notes || previous.notes } : entry);
      added++;
    }
    if (schedule.length > 200) errors.push('Attendify can sync up to 200 timetable classes. Exclude some classes or replace the weekly schedule.');
    return { schedule, errors, added, duplicates };
  }

  async function scanLocally(documentFile, signal, createWorker = () => new Worker('timetable-worker.js?v=5')) {
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted();
      const result = await new Promise((resolve, reject) => {
        let worker;
        try { worker = createWorker(); }
        catch (error) { resolve({ error: error.message, retryable: true }); return; }

        let finished = false;
        function finish(callback, value) {
          if (finished) return;
          finished = true;
          signal.removeEventListener('abort', abort);
          worker.onmessage = worker.onerror = worker.onmessageerror = null;
          worker.terminate();
          callback(value);
        }
        function abort() { finish(reject, signal.reason); }
        function crashed() { finish(resolve, { error: 'The offline scanner stopped. Try again or enter the classes manually.', retryable: true }); }

        signal.addEventListener('abort', abort, { once: true });
        worker.onmessage = ({ data }) => finish(resolve, data);
        worker.onerror = worker.onmessageerror = crashed;
        if (signal.aborted) abort();
        else {
          try { worker.postMessage({ file: documentFile }); }
          catch (_) { crashed(); }
        }
      });

      if (result?.result) return result.result;
      if (!result?.retryable || attempt === 1) throw new Error(result?.error || 'Could not read the timetable.');
    }
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { planImport, scanLocally };
    return;
  }

  const byId = (id) => document.getElementById(id);
  const open = byId('ttScanOpen');
  const dialog = byId('ttScanDialog');
  if (!open || !dialog || !window.AttendifyCalc) return;

  const file = byId('ttScanFile');
  const camera = byId('ttScanCamera');
  const preview = byId('ttScanPreview');
  const status = byId('ttScanStatus');
  const scan = byId('ttScanStart');
  const results = byId('ttScanResults');
  const section = byId('ttScanSection');
  const batch = byId('ttScanBatch');
  const list = byId('ttScanRows');
  const mode = byId('ttScanMode');
  const importButton = byId('ttScanImport');
  const undoButton = byId('ttScanUndo');
  const progress = byId('ttScanProgress');
  const settings = { maxBytes: 5 * 1024 * 1024, maxPages: 5 };
  const canScan = typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined";
  open.hidden = false;
  let selectedFile;
  let objectUrl;
  let controller;
  let scanAccount;
  let draft = [];
  let undo;

  function account() {
    return appState.syncCode && appState.syncAuthKey ? appState.syncCode + ':' + appState.syncAuthKey : '';
  }

  function description(text) {
    status.textContent = text;
  }

  function reset() {
    controller?.abort();
    controller = null;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    selectedFile = null;
    scanAccount = null;
    file.value = '';
    camera.value = '';
    preview.replaceChildren();
    draft = [];
    list.replaceChildren();
    results.hidden = true;
    progress.hidden = true;
    scan.disabled = true;
    scan.textContent = 'Scan timetable';
    mode.value = 'merge';
    description('');
  }

  function choose(input) {
    const selected = input.files?.[0];
    if (!selected) return;
    reset();
    const allowed = /\.(?:jpe?g|png|webp|pdf)$/i;
    if (!allowed.test(selected.name) || !selected.size || selected.size > settings.maxBytes) {
      description('Choose a JPG, PNG, WEBP or PDF within the file size limit.');
      return;
    }
    selectedFile = selected;
    const name = document.createElement('span');
    name.textContent = selected.name + ' (' + Math.max(1, Math.ceil(selected.size / 1024)) + ' KB)';
    preview.append(name);
    if (/\.pdf$/i.test(selected.name)) {
      const link = document.createElement('a');
      objectUrl = URL.createObjectURL(new Blob([selected], { type: 'application/pdf' }));
      link.href = objectUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Preview PDF (opens in a new tab)';
      preview.append(link);
    } else {
      objectUrl = URL.createObjectURL(selected);
      const photo = new Image();
      photo.alt = 'Selected timetable image';
      photo.src = objectUrl;
      preview.append(photo);
    }
    scan.disabled = !canScan;
  }

  function option(select, value, text) {
    select.add(new Option(text, value));
  }

  function populateFilter(select, values, label) {
    const choices = [...new Set(values.filter(Boolean))].sort();
    select.replaceChildren();
    option(select, '', 'All ' + label);
    for (const name of choices) option(select, name, name);
    select.parentElement.hidden = choices.length === 0;
  }

  function visibleRows() {
    return draft.filter((row) => (!section.value || !row.section || row.section === section.value) &&
      (!batch.value || !row.batch || row.batch === batch.value));
  }

  function field(parent, name, value, options, update, type = 'text', maxLength = 80) {
    const label = document.createElement('label');
    label.textContent = name;
    const input = document.createElement(options ? 'select' : 'input');
    if (options) for (const [key, text] of options) option(input, key, text);
    else {
      input.type = type;
      if (type === 'text') input.maxLength = maxLength;
    }
    input.className = type === 'checkbox' ? '' : 'form-inp';
    if (type === 'checkbox') input.checked = Boolean(value);
    else input.value = value ?? '';
    input.addEventListener(type === 'text' && !options ? 'input' : 'change', () => {
      update(type === 'checkbox' ? input.checked : input.value);
      updatePlan();
    });
    label.append(input);
    parent.append(label);
  }

  function renderDraft() {
    list.replaceChildren();
    const rows = visibleRows().sort((a, b) => (a.day ?? 7) - (b.day ?? 7) ||
      String(a.start ?? '').localeCompare(String(b.start ?? '')));
    for (const day of [...new Set(rows.map((row) => row.day))]) {
      const heading = document.createElement('h3');
      heading.textContent = day === null ? 'Day to confirm' : days[day];
      list.append(heading);
      for (const row of rows.filter((item) => item.day === day)) {
        const card = document.createElement('fieldset');
        const legend = document.createElement('legend');
        const title = row.subjectName || 'Unknown subject';
        legend.textContent = row.period ? title + ' · Period ' + row.period : title;
        card.append(legend);
        const set = (key) => (value) => { row[key] = value; };
        field(card, 'Include class', row.include, null, set('include'), 'checkbox');
        field(card, 'Subject', row.subjectName, null, set('subjectName'));
        const subjects = appState.subjects.map((item) => [item.id, item.name]);
        field(card, 'Attendance subject', row.subjectId ?? '', [
          ['', 'Match automatically'], ['__unlinked__', 'Keep as timetable-only'], ...subjects,
        ], (value) => { row.subjectId = value || undefined; });
        field(card, 'Day', row.day, [['', 'Choose day'], ...days.map((name, index) => [String(index), name])],
          (value) => { row.day = value === '' ? null : Number(value); });
        field(card, 'Starts', row.start, null, set('start'), 'time');
        field(card, 'Ends', row.end, null, set('end'), 'time');
        field(card, 'Class type', row.classType, [['', 'Choose type'], ...types], set('classType'));
        field(card, 'Subject code', row.subjectCode, null, set('subjectCode'), 'text', 40);
        field(card, 'Room', row.room, null, set('room'), 'text', 40);
        field(card, 'Faculty', row.faculty, null, set('faculty'), 'text', 60);
        if (row.pattern?.toLowerCase() !== 'weekly' || row.uncertain.includes('pattern')) {
          field(card, 'Confirm this class repeats weekly', row.weekly, null, set('weekly'), 'checkbox');
        }
        field(card, 'Allow overlap', row.allowOverlap, null, set('allowOverlap'), 'checkbox');
        const warnings = document.createElement('p');
        warnings.className = 'tt-scan-warning';
        warnings.textContent = [
          [row.section, row.batch].filter(Boolean).join(' / '),
          row.pattern?.toLowerCase() !== 'weekly' && row.pattern !== 'manual' && row.pattern,
          row.uncertain.length && 'Uncertain fields: ' + row.uncertain.join(', '),
          ...row.warnings,
        ].filter(Boolean).join(' · ');
        card.append(warnings);
        list.append(card);
      }
    }
    updatePlan();
  }

  function updatePlan() {
    const plan = planImport(visibleRows(), appState, mode.value, AttendifyCalc);
    byId('ttScanIssues').textContent = [
      plan.errors[0], plan.errors.length > 1 && (plan.errors.length - 1) + ' more issues',
      plan.duplicates && plan.duplicates + ' duplicate classes will be skipped.',
      !plan.errors.length && plan.added + ' classes ready to import.',
    ].filter(Boolean).join(' ');
    importButton.disabled = Boolean(plan.errors.length || !plan.added);
    return plan;
  }

  async function run() {
    if (!canScan || !selectedFile || controller) return;
    const signedIn = account();
    const activeState = appState;
    const request = new AbortController();
    controller = request;
    results.hidden = true;
    scan.disabled = true;
    progress.hidden = false;
    description('Reading timetable…');
    try {
      const result = await scanLocally(selectedFile, AbortSignal.any([request.signal, AbortSignal.timeout(45000)]));
      if (controller !== request || account() !== signedIn || appState !== activeState) return;
      scanAccount = signedIn;
      draft = result.entries.map((row) => ({
        ...row,
        include: !row.uncertain.length && !result.warnings?.length,
        weekly: row.pattern?.toLowerCase() === 'weekly' && !row.uncertain.includes('pattern'),
      }));
      if (!draft.length) {
        description(result.warnings?.join(' ') || 'No readable classes found. Try a clearer file or enter the classes manually.');
        return;
      }
      populateFilter(section, draft.map((row) => row.section), 'sections');
      populateFilter(batch, draft.map((row) => row.batch), 'batches');
      results.hidden = false;
      renderDraft();
      const review = result.warnings?.length || draft.some((row) => row.uncertain.length)
        ? 'Check uncertain rows against the document before selecting them for import.' : '';
      description(['Review the extracted classes before importing.', review, ...(result.warnings || [])].filter(Boolean).join(' '));
    } catch (error) {
      if (controller === request) description(error.name === 'TimeoutError' ? 'The scan timed out. Try again.' :
        error instanceof TypeError || error instanceof SyntaxError ? 'The on-device scanner could not read this file.' : error.message);
    } finally {
      if (controller === request) {
        controller = null;
        scan.disabled = !canScan;
        scan.textContent = 'Rescan';
        progress.hidden = true;
      }
    }
  }

  function commit(schedule) {
    const next = { ...appState, timetable: schedule, localUpdatedAt: Date.now() };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); }
    catch { return false; }
    appState.timetable = schedule;
    appState.localUpdatedAt = next.localUpdatedAt;
    renderApp();
    if (appState.cloudSyncEnabled !== false && appState.isSetupCompleted &&
        (appState.subjects.length || appState.accountEmail)) queueCloudSync();
    return true;
  }

  open.addEventListener('click', () => {
    reset();
    byId('ttScanLimit').textContent = 'JPG, PNG, WEBP or PDF · ' +
      (settings.maxBytes / (1024 * 1024)).toFixed(1) + ' MB max · ' + settings.maxPages + ' PDF pages max';
    byId('ttScanPrivacy').textContent = 'The scanner reads this file on your device. Review and correct the draft before importing.';
    if (!canScan) description('Scanning is unavailable in this browser. You can enter classes manually.');
    dialog.showModal();
  });
  if (window.matchMedia('(pointer: coarse)').matches) camera.parentElement.hidden = false;
  file.addEventListener('change', () => choose(file));
  camera.addEventListener('change', () => choose(camera));
  scan.addEventListener('click', run);
  byId('ttScanAdd').addEventListener('click', () => {
    if (controller) return;
    if (draft.length >= 100) {
      description('This review can hold up to 100 classes.');
      return;
    }
    if (!draft.length) {
      scanAccount = account();
      populateFilter(section, [], 'sections');
      populateFilter(batch, [], 'batches');
    }
    section.value = '';
    batch.value = '';
    draft.push({
      day: null, subjectName: '', start: '', end: '', classType: '',
      weekly: false, pattern: 'manual', include: false, uncertain: [], warnings: [],
    });
    results.hidden = false;
    renderDraft();
    list.querySelector('fieldset:last-child input[type="text"]')?.focus();
    description('Enter the class details, confirm it repeats weekly, then select it for import.');
  });
  mode.addEventListener('change', updatePlan);
  section.addEventListener('change', renderDraft);
  batch.addEventListener('change', renderDraft);
  byId('ttScanCancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', reset);
  importButton.addEventListener('click', () => {
    if (scanAccount !== account()) {
      description('Your account changed. Scan again before importing.');
      return;
    }
    const plan = updatePlan();
    if (plan.errors.length || !plan.added) return;
    if (mode.value === 'replace' && !window.confirm('Replace your weekly timetable with the selected classes?')) return;
    const previous = appState.timetable;
    if (!commit(plan.schedule)) {
      description('Could not save the timetable. Free up storage and try again.');
      return;
    }
    undo = { previous, state: appState, account: account(), after: JSON.stringify(plan.schedule) };
    undoButton.hidden = false;
    dialog.close();
    byId('ttScanOutcome').textContent = 'Imported ' + plan.added + ' classes.';
  });
  undoButton.addEventListener('click', () => {
    const outcome = byId('ttScanOutcome');
    if (!undo || undo.state !== appState || undo.account !== account() ||
      undo.after !== JSON.stringify(appState.timetable)) {
      undoButton.hidden = true;
      undo = null;
      outcome.textContent = 'The timetable changed after import. Undo is no longer available.';
      return;
    }
    if (!commit(undo.previous)) {
      outcome.textContent = 'Could not restore the previous timetable. Try again.';
      return;
    }
    undo = null;
    undoButton.hidden = true;
    outcome.textContent = 'Previous timetable restored.';
  });
})();

