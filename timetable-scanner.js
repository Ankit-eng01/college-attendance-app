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
    const notesCode = (row) => fold(/^Code ([A-Z0-9-]+)(?:\s|$)/i.exec(row.notes ?? '')?.[1]);
    const currentByKey = new Map(current.map((row) => [key(row), row]));
    const linkedCodes = new Map();
    const selected = draft.filter((row) => row.include);
    if (!selected.length) errors.push('Select at least one class.');
    for (const [index, row] of selected.entries()) {
      const label = 'Class ' + (index + 1);
      if (row.uncertain?.includes('batch') && !row.batchConfirmed) {
        errors.push(label + ' needs an explicit batch assignment.');
        continue;
      }
      const matches = subjectMatches(row, state.subjects);
      const subject = row.subjectId === undefined && matches.length === 1 ? matches[0]
        : state.subjects.find((item) => item.id === row.subjectId);
      const code = fold(row.subjectCode);
      if (row.subjectId && row.subjectId !== '__unlinked__' && !subject) {
        errors.push(label + ' refers to an attendance subject that changed. Choose it again.');
        continue;
      }
      if (subject && code && linkedCodes.has(subject.id) && linkedCodes.get(subject.id) !== code) {
        errors.push(label + ' links a different subject code to the same attendance subject.');
        continue;
      }
      if (subject && code) linkedCodes.set(subject.id, code);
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
      const duplicate = schedule.find((item) => occurrenceKey(item) === occurrenceKey(entry) ||
        ((!item.subjectId || !entry.subjectId) && fold(item.subjectName) === fold(entry.subjectName) &&
          occurrenceKey({ ...item, subjectId: entry.subjectId }) === occurrenceKey(entry)));
      if (duplicate) {
        const priorCode = notesCode(duplicate);
        if (priorCode && code && priorCode !== code) {
          errors.push(label + ' shares a time and name with a different subject code. Review both classes.');
        } else duplicates++;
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

  function subjectGroups(rows, legend) {
    const groups = new Map();
    for (const row of rows) {
      const code = row.subjectCode?.trim().toUpperCase();
      if (!code) continue;
      if (!groups.has(code)) groups.set(code, []);
      groups.get(code).push(row);
    }
    return [...groups].map(([code, matches]) => {
      const reads = [...new Set(matches.map((row) => row.subjectName?.trim()).filter(Boolean))];
      return { code, matches, reads, name: legend[code] ?? (reads.length === 1 ? reads[0] : ''),
        disputed: reads.length !== 1 || matches.some((row) => row.uncertain.includes('subjectName') ||
          row.uncertain.includes('subjectCode')) };
    });
  }

  function confirmSubjectMappings(groups, values, subjects) {
    const used = new Set();
    const selected = [];
    for (const [index, value] of values.entries()) {
      const group = groups[index];
      if (!value.name.trim() && !value.link) continue;
      const subject = value.link && subjects.find((item) => item.id === value.link);
      if (value.link && !subject) return 'An attendance subject changed. Choose it again.';
      if (subject && used.has(subject.id)) return 'Use a different attendance subject for each subject code.';
      if (subject) used.add(subject.id);
      selected.push({ group, subject, name: subject?.name ?? value.name.trim() });
    }
    for (const { group, subject, name } of selected) for (const row of group.matches) {
      row.subjectName = name;
      row.subjectId = subject?.id ?? '__unlinked__';
      row.uncertain = row.uncertain.filter((field) => field !== 'subjectName');
      row.subjectConfirmed = true;
    }
    return '';
  }

  function timeBoundaryFields(columns, share = true) {
    const fields = [];
    for (const [index, column] of columns.entries()) {
      const previous = columns[index - 1];
      if (share && previous && previous.end && previous.end === column.start) {
        const shared = fields.at(-1);
        shared.label += ' / period ' + column.number + ' start';
        shared.keys.push([index, 'start']);
        shared.disputed ||= column.disputed;
      } else {
        fields.push({ label: 'Period ' + column.number + ' start', value: column.start,
          keys: [[index, 'start']], disputed: column.disputed });
      }
      fields.push({ label: 'Period ' + column.number + ' end', value: column.end,
        keys: [[index, 'end']], disputed: column.disputed });
    }
    return fields;
  }

  function confirmTimeColumns(rows, columns) {
    const valid = (value) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
    let lastBoundary = '';
    for (const { start, end } of columns) {
      for (const value of [start, end].filter(Boolean)) {
        if (!valid(value)) return 'Enter valid start and end times.';
        if (value < lastBoundary) return 'Time boundaries must be in order without overlapping periods.';
        lastBoundary = value;
      }
      if (start && end && end <= start) return 'Each period must end after it starts.';
    }
    const byNumber = new Map(columns.map((column) => [column.number, column]));
    for (const row of rows) {
      if (!Number.isInteger(row.period) || !byNumber.has(row.period)) continue;
      const span = [];
      const finish = row.periodEnd ?? row.period;
      const spanLength = finish - row.period + 1;
      if (Number.isInteger(finish) && spanLength > 0 && spanLength <= columns.length) {
        for (let number = row.period; number <= finish; number++) span.push(byNumber.get(number));
      }
      const continuous = span.length > 0 && span.every((column, index) => column?.start && column.end && !column.break &&
        (!index || span[index - 1].end === column.start));
      const hadUncertainty = row.uncertain.includes('start') || row.uncertain.includes('end');
      const start = continuous ? span[0].start : '';
      const end = continuous ? span.at(-1).end : '';
      row.timeConfirmed ||= continuous && (hadUncertainty || row.start !== start || row.end !== end);
      row.start = start;
      row.end = end;
      row.uncertain = row.uncertain.filter((field) => field !== 'start' && field !== 'end');
      if (!continuous) {
        row.include = false;
        row.uncertain.push('start', 'end');
      }
    }
    return '';
  }

  function combineScanSignals(signals) {
    if (typeof AbortSignal.any === 'function') {
      return { signal: AbortSignal.any(signals), dispose() {} };
    }
    const combined = new AbortController();
    const sources = new Set();
    function dispose() {
      for (const source of sources) source.removeEventListener('abort', onAbort);
      sources.clear();
    }
    function onAbort(event) {
      dispose();
      combined.abort(event.target.reason);
    }
    for (const source of signals) {
      if (source.aborted) {
        dispose();
        combined.abort(source.reason);
        break;
      }
      source.addEventListener('abort', onAbort);
      sources.add(source);
    }
    return { signal: combined.signal, dispose };
  }

  async function scanLocally(documentFile, signal, createWorker = () => new Worker('timetable-worker.js?v=7'), options = {}) {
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
          try { worker.postMessage({ file: documentFile, ...options }); }
          catch (_) { crashed(); }
        }
      });

      if (result?.result) return result.result;
      if (!result?.retryable || attempt === 1) throw new Error(result?.error || 'Could not read the timetable.');
    }
  }

  async function routeScan(file, signal, { experimental = false, grid = null, legacyWorker, advancedWorker } = {}) {
    const prefix = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const header = String.fromCharCode(...prefix);
    // PDF vector and ruled-PDF processing stay in the verified legacy worker, even with opt-in enabled.
    const image = (prefix[0] === 137 && header.slice(1, 4) === 'PNG') ||
      (prefix[0] === 255 && prefix[1] === 216 && prefix[2] === 255) ||
      (header.startsWith('RIFF') && header.endsWith('WEBP'));
    if (!experimental || !image) return scanLocally(file, signal, legacyWorker, { grid });
    let rejection;
    try {
      const advanced = await scanLocally(file, signal, advancedWorker, { grid });
      if (!advanced.advancedRejected) return advanced;
      rejection = advanced.advancedRejected;
    } catch (error) {
      if (signal.aborted) throw error;
      rejection = 'advanced-worker-unavailable';
    }
    const legacy = await scanLocally(file, signal, legacyWorker, { grid });
    return { ...legacy, advancedRejected: rejection,
      warnings: [...new Set([...(legacy.warnings ?? []), 'Review the fallback result or enter classes manually.'])] };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { planImport, scanLocally, routeScan, combineScanSignals, subjectGroups, confirmSubjectMappings, timeBoundaryFields, confirmTimeColumns };
    return;
  }

  const byId = (id) => document.getElementById(id);
  const legacyWeightedProfile = () => typeof storedWeightedProfile === 'function' ? storedWeightedProfile() : null;
  const open = byId('ttScanOpen');
  const dialog = byId('ttScanDialog');
  if (!open || !dialog || !window.AttendifyCalc) return;

  const file = byId('ttScanFile');
  const camera = byId('ttScanCamera');
  const preview = byId('ttScanPreview');
  const gridEditor = byId('ttScanGrid');
  const gridRows = byId('ttScanGridRows');
  const gridCols = byId('ttScanGridCols');
  const gridFooter = byId('ttScanGridFooter');
  const gridView = byId('ttScanGridView');
  let gridImage;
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
  let sourceKind;
  let requestedSourceKind;
  let structuredFile;
  let structuredRevision;
  const mappingPanel = byId('ttImportMapping');
  const mappingSheets = byId('ttImportSheets');
  const mappingError = byId('ttImportMappingError');
  const remap = byId('ttImportRemap');
  const selectComplete = byId('ttImportSelectComplete');

  function stateStamp() {
    const saved = localStorage.getItem(STORAGE_KEY);
    let storage = saved;
    try {
      const profile = JSON.parse(saved);
      if (profile) {
        delete profile.lastSyncedAt;
        delete profile.localUpdatedAt;
        delete profile.syncMeta;
        storage = JSON.stringify(profile);
      }
    } catch {}
    return { state: appState, revision: appState.dataRevision,
      timetable: JSON.stringify(appState.timetable), storage };
  }

  function isCurrent(stamp) {
    if (!stamp) return true;
    const current = stateStamp();
    return stamp.state === current.state && stamp.revision === current.revision &&
      stamp.timetable === current.timetable && stamp.storage === current.storage;
  }
  let objectUrl;
  let controller;
  let scanAccount;
  let draft = [];
  let subjectLegend = {};
  let subjectEvidence = {};
  let requireBatch = false;
  let requireSection = false;
  let timeColumns = [];
  let stages = [];
  let applyStage;
  const assist = byId('ttScanAssist');
  const assistFields = byId('ttScanAssistFields');
  const assistError = byId('ttScanAssistError');
  const editSubjects = byId('ttScanEditSubjects');
  const editTimes = byId('ttScanEditTimes');
  let undo;
  let processingClock;
  let completion;
  const dayFilter = byId('ttScanDayFilter');
  const reviewFilter = byId('ttScanReviewFilter');
  const documentPanel = byId('ttScanDocument');
  const stageCopy = {
    upload: ['01', 'Scan timetable', 'Turn your timetable into a smart schedule.'],
    scanning: ['02', 'Analyzing timetable', 'Reading your timetable locally.'],
    review: ['03', 'Review timetable', 'Confirm your extracted classes.'],
    complete: ['04', 'You’re all set!', 'Your timetable has been imported.'],
  };

  function setStage(stage, focus = true) {
    const [step, title, subtitle] = stageCopy[stage];
    dialog.dataset.stage = stage;
    byId('ttScanStep').textContent = step + ' / 04';
    byId('ttScanStep').setAttribute('aria-label', 'Step ' + Number(step) + ' of 4');
    byId('ttScanTitle').textContent = title;
    byId('ttScanSubtitle').textContent = subtitle;
    byId('ttScanUpload').hidden = stage !== 'upload';
    byId('ttScanLive').hidden = stage !== 'scanning';
    byId('ttScanComplete').hidden = stage !== 'complete';
    documentPanel.hidden = !selectedFile || stage === 'scanning' || stage === 'complete';
    if (focus) byId('ttScanTitle').focus({ preventScroll: true });
    dialog.scrollTop = 0;
  }

  function startProcessing(label) {
    setStage('scanning');
    byId('ttScanOperation').textContent = label;
    byId('ttScanElapsed').textContent = '0 s';
    progress.hidden = false;
    const start = performance.now();
    clearInterval(processingClock);
    processingClock = setInterval(() => {
      byId('ttScanElapsed').textContent = Math.floor((performance.now() - start) / 1000) + ' s';
    }, 1000);
  }

  function finishProcessing() {
    clearInterval(processingClock);
    progress.hidden = true;
    if (dialog.dataset.stage === 'scanning') setStage('upload');
  }

  function cancelProcessing() {
    controller?.abort();
    controller = null;
    scan.disabled = false;
    finishProcessing();
    description('Scan cancelled. Your file is ready to try again.');
  }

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
    sourceKind = null;
    requestedSourceKind = null;
    structuredFile = null;
    structuredRevision = null;
    mappingPanel.hidden = true;
    mappingSheets.replaceChildren();
    mappingError.textContent = '';
    scanAccount = null;
    file.value = '';
    camera.value = '';
    preview.replaceChildren();
    gridEditor.hidden = true;
    gridEditor.open = false;
    gridRows.value = gridCols.value = gridFooter.value = '';
    gridView.width = gridView.height = 0;
    gridImage = undefined;
    draft = [];
    subjectLegend = {};
    subjectEvidence = {};
    requireBatch = false;
    requireSection = false;
    timeColumns = [];
    stages = [];
    assist.hidden = true;
    assistFields.replaceChildren();
    list.replaceChildren();
    results.hidden = true;
    progress.hidden = true;
    scan.disabled = true;
    scan.textContent = 'Scan timetable';
    mode.value = 'merge';
    dayFilter.value = reviewFilter.value = '';
    byId('ttScanFileActions').hidden = true;
    byId('ttScanBrowse').textContent = 'Browse files';
    completion = null;
    setStage('upload', false);
    finishProcessing();
    description('');
  }

  function choose(selected, requested = '') {
    if (!selected) return;
    reset();
    const extension = selected.name.split('.').at(-1).toLowerCase();
    const kind = ['jpg','jpeg','png','webp'].includes(extension) ? 'photo' : extension;
    if (!['photo','pdf','xlsx','csv','json'].includes(kind) || (requested && kind !== requested) ||
        !selected.size || selected.size > settings.maxBytes) {
      description('Choose the indicated file type, up to 5 MB.');
      return;
    }
    selectedFile = selected;
    sourceKind = kind;
    const name = document.createElement('span');
    name.className = 'tt-file-name';
    name.textContent = selected.name;
    const details = document.createElement('small');
    details.textContent = extension.toUpperCase() + ' · ' + Math.max(1, Math.ceil(selected.size / 1024)) + ' KB';
    preview.append(name, details);
    byId('ttScanFileActions').hidden = false;
    byId('ttScanBrowse').textContent = 'Change file';
    setStage('upload', false);
    documentPanel.open = true;
    if (/\.pdf$/i.test(selected.name)) {
      const link = document.createElement('a');
      objectUrl = URL.createObjectURL(new Blob([selected], { type: 'application/pdf' }));
      link.href = objectUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Preview PDF (opens in a new tab)';
      preview.append(link);
    } else if (kind === 'photo') {
      objectUrl = URL.createObjectURL(selected);
      const photo = new Image();
      photo.alt = 'Selected timetable image';
      gridImage = photo;
      photo.addEventListener('load', drawGrid, { once: true });
      gridEditor.hidden = !canScan;
      photo.src = objectUrl;
      preview.append(photo);
    }
    scan.disabled = !canScan && (kind === 'photo' || kind === 'pdf');
    scan.textContent = ['xlsx','csv','json'].includes(kind) ? 'Read structured file' : 'Scan timetable';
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
    if (options) input.setAttribute('aria-label', name);
    input.className = type === 'checkbox' ? '' : 'form-inp';
    if (type === 'checkbox') input.checked = Boolean(value);
    else input.value = value ?? '';
    input.addEventListener(type === 'text' && !options ? 'input' : 'change', () => {
      update(type === 'checkbox' ? input.checked : input.value);
      updatePlan();
    });
    label.append(input);
    parent.append(label);
    return input;
  }

  function showReview() {
    setStage('review', dialog.dataset.stage !== 'review');
    documentPanel.open = window.matchMedia('(min-width: 780px)').matches;
    assist.hidden = true;
    results.hidden = false;
    editSubjects.hidden = !draft.some((row) => row.subjectCode);
    editTimes.hidden = !timeColumns.length;
    remap.hidden = !structuredFile;
    selectComplete.hidden = !structuredFile;
    renderDraft();
    description('Check any highlighted rows against the original document.');
  }

  function nextStage() {
    const stage = stages.shift();
    if (!stage) {
      showReview();
      return;
    }
    setStage('review', dialog.dataset.stage !== 'review');
    documentPanel.open = window.matchMedia('(min-width: 780px)').matches;
    results.hidden = true;
    assist.hidden = false;
    assistFields.replaceChildren();
    assistError.textContent = '';
    const title = byId('ttScanAssistTitle');
    const help = byId('ttScanAssistHelp');
    byId('ttScanAssistSkip').hidden = stage === 'batch';
    if (stage === 'subjects') {
      title.textContent = 'Confirm subjects';
      help.textContent = 'Confirm each code once. Existing attendance subjects keep their names and history.';
      const groups = subjectGroups(draft, subjectLegend);
      const choices = [['', 'Timetable only'], ...appState.subjects.map((subject) => [subject.id, subject.name])];
      const values = groups.map((group) => {
        const card = document.createElement('fieldset');
        const heading = document.createElement('legend');
        heading.textContent = group.code + ' · ' + group.matches.length + ' classes' + (group.disputed ? ' · check name or code' : '');
        card.append(heading);
        const evidence = subjectEvidence[group.code];
        if (group.disputed && evidence?.reads?.length) {
          const reads = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = 'Show original readings';
          reads.append(summary);
          for (const read of evidence.reads) {
            const text = document.createElement('p');
            text.textContent = read.engine + ' · ' + read.region + ' · ' + read.raw;
            reads.append(text);
          }
          card.append(reads);
        }
        const value = { name: group.matches.some((row) => row.subjectConfirmed) ? group.matches[0].subjectName : group.name,
          link: group.matches[0].subjectConfirmed && group.matches[0].subjectId !== '__unlinked__' ? group.matches[0].subjectId : '' };
        field(card, group.code + ' name', value.name, null, (name) => { value.name = name; });
        field(card, group.code + ' attendance subject', value.link, choices, (link) => { value.link = link; });
        assistFields.append(card);
        return value;
      });
      applyStage = () => {
        const error = confirmSubjectMappings(groups, values, appState.subjects);
        if (!error) for (const group of groups) {
          if (group.matches[0].subjectConfirmed) subjectLegend[group.code] = group.matches[0].subjectName;
        }
        return error;
      };
    } else if (stage === 'times') {
      title.textContent = 'Confirm time headers';
      const breaks = timeColumns.filter((column) => column.break).map((column) => column.number);
      help.textContent = 'Check the printed times. Shared boundaries update both columns.' +
        (breaks.length ? ' Break columns: ' + breaks.join(', ') + '.' : '');
      const edited = timeColumns.map((column) => ({ ...column }));
      const times = document.createElement('div');
      times.className = 'tt-scan-time-fields';
      const drawTimes = (share) => {
        times.replaceChildren();
        for (const boundary of timeBoundaryFields(edited, share)) {
          field(times, boundary.label + (boundary.disputed ? ' · check time' : ''), boundary.value, null, (value) => {
            for (const [index, key] of boundary.keys) edited[index][key] = value;
          }, 'time');
        }
      };
      if (timeBoundaryFields(timeColumns).some((boundary) => boundary.keys.length > 1)) {
        field(assistFields, 'Edit shared boundaries separately', false, null, (split) => drawTimes(!split), 'checkbox');
      }
      assistFields.append(times);
      drawTimes(true);
      applyStage = () => {
        const error = confirmTimeColumns(draft, edited);
        if (!error) timeColumns = edited.map((column) => ({ ...column, disputed: !column.start || !column.end }));
        return error;
      };
    } else {
      title.textContent = 'Select batch';
      help.textContent = 'Review classes shared by everyone and those for your batch.';
      let chosen = batch.value;
      const choices = Array.from(batch.options, ({ value, text }) => [value, text]);
      field(assistFields, 'Timetable batch', chosen, choices, (value) => { chosen = value; });
      applyStage = () => {
        if (!chosen) return 'Choose your batch or common classes only.';
        batch.value = chosen;
        return '';
      };
    }
    title.focus();
  }

  byId('ttScanAssistConfirm').addEventListener('click', () => {
    if (scanAccount !== account()) {
      assistError.textContent = 'Your account changed. Scan again before importing.';
      return;
    }
    const error = applyStage();
    if (error) assistError.textContent = error;
    else nextStage();
  });
  byId('ttScanAssistSkip').addEventListener('click', nextStage);
  editSubjects.addEventListener('click', () => { stages = ['subjects']; nextStage(); });
  editTimes.addEventListener('click', () => { stages = ['times']; nextStage(); });

  days.forEach((day, index) => option(dayFilter, String(index), day));
  const cards = new Map();
  const expanded = new WeakSet();

  function updateCard(row, card) {
    const outcome = planImport([{ ...row, include: true }], appState, mode.value, AttendifyCalc);
    const ready = !row.uncertain.length && !outcome.errors.length;
    card.dataset.reviewStatus = ready ? 'ready' : 'review';
    card.querySelector('.tt-row-meta').textContent = [
      row.subjectCode, days[row.day] && Number.isInteger(row.day) ? days[row.day] : '', row.start && row.end && row.start + '–' + row.end,
      types.find(([value]) => value === row.classType)?.[1], row.batch && 'Batch ' + row.batch,
    ].filter(Boolean).join(' · ');
    card.querySelector('.tt-row-state').textContent = outcome.duplicates ? 'Duplicate' : ready ? 'Ready' : 'Needs review';
    card.querySelector('.tt-row-legend').textContent = row.subjectName || 'Missing subject';
    card.querySelector('.tt-row-validation').textContent = outcome.errors[0] || '';
    return ready;
  }

  function applyReviewFilters() {
    let showing = 0;
    for (const [row, card] of cards) {
      card.hidden = Boolean(dayFilter.value && String(row.day) !== dayFilter.value ||
        reviewFilter.value && card.dataset.reviewStatus !== reviewFilter.value);
      if (!card.hidden) showing++;
    }
    for (const heading of list.querySelectorAll('h3[data-day]')) {
      heading.hidden = ![...cards].some(([row, card]) => String(row.day) === heading.dataset.day && !card.hidden);
    }
    byId('ttScanNoFiltered').hidden = Boolean(showing);
  }

  function renderDraft() {
    list.replaceChildren();
    cards.clear();
    const rows = visibleRows().sort((a, b) => (a.day ?? 7) - (b.day ?? 7) ||
      String(a.start ?? '').localeCompare(String(b.start ?? '')));
    for (const day of [...new Set(rows.map((row) => row.day))]) {
      const heading = document.createElement('h3');
      heading.dataset.day = String(day);
      heading.textContent = day === null ? 'Day to confirm' : days[day];
      list.append(heading);
      for (const row of rows.filter((item) => item.day === day)) {
        const card = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.className = 'tt-row-legend';
        card.append(legend);
        const head = document.createElement('div');
        head.className = 'tt-row-head';
        const meta = document.createElement('p');
        meta.className = 'tt-row-meta';
        const state = document.createElement('span');
        state.className = 'tt-row-state';
        head.append(meta, state);
        card.append(head);
        const set = (key) => (value) => { row[key] = value; };
        field(card, 'Include class', row.include, null, set('include'), 'checkbox').parentElement.classList.add('tt-row-select');
        const edit = document.createElement('details');
        edit.className = 'tt-row-edit';
        edit.open = expanded.has(row);
        const summary = document.createElement('summary');
        summary.textContent = 'Edit class';
        edit.append(summary);
        edit.addEventListener('toggle', () => {
          if (edit.open) expanded.add(row);
          else expanded.delete(row);
        });
        const fields = document.createElement('div');
        fields.className = 'tt-row-fields';
        edit.append(fields);
        card.append(edit);
        field(fields, 'Subject', row.subjectName, null, set('subjectName'));
        if (Object.keys(subjectLegend).length) {
          const choices = Object.entries(subjectLegend).map(([code, name]) => [code, code + ' — ' + name]);
          field(fields, 'Timetable subject legend', row.subjectCode, [['', 'Choose a mapping'], ...choices], (code) => {
            if (!code) return;
            row.subjectCode = code;
            row.subjectName = subjectLegend[code];
            renderDraft();
          });
        }
        if (row.uncertain.includes('batch')) {
          field(fields, 'Batch', row.batch, null, (value) => {
            row.batch = value.trim().toUpperCase() || null;
            row.batchConfirmed = Boolean(row.batch);
          });
        }
        const subjects = appState.subjects.map((item) => [item.id, item.name]);
        field(fields, 'Attendance subject', row.subjectId ?? '', [
          ['', 'Match automatically'], ['__unlinked__', 'Keep as timetable-only'], ...subjects,
        ], (value) => { row.subjectId = value || undefined; });
        field(fields, 'Day', row.day, [['', 'Choose day'], ...days.map((name, index) => [String(index), name])],
          (value) => { row.day = value === '' ? null : Number(value); });
        field(fields, 'Starts', row.start, null, set('start'), 'time');
        field(fields, 'Ends', row.end, null, set('end'), 'time');
        field(fields, 'Class type', row.classType, [['', 'Choose type'], ...types], set('classType'));
        field(fields, 'Subject code', row.subjectCode, null, set('subjectCode'), 'text', 40);
        field(fields, 'Room', row.room, null, set('room'), 'text', 40);
        field(fields, 'Faculty', row.faculty, null, set('faculty'), 'text', 60);
        if (row.pattern?.toLowerCase() !== 'weekly' || row.uncertain.includes('pattern')) {
          field(fields, 'Confirm this class repeats weekly', row.weekly, null, set('weekly'), 'checkbox');
        }
        field(fields, 'Allow overlap', row.allowOverlap, null, set('allowOverlap'), 'checkbox');
        const warnings = document.createElement('p');
        warnings.className = 'tt-scan-warning';
        warnings.textContent = [
          [row.section, row.batch].filter(Boolean).join(' / '),
          row.pattern?.toLowerCase() !== 'weekly' && row.pattern !== 'manual' && row.pattern,
          row.subjectConfirmed && 'Subject confirmed by you',
          row.timeConfirmed && 'Times confirmed by you',
          row.scanVerified && !row.uncertain.length && !row.subjectConfirmed && !row.timeConfirmed && 'Verified by scanner',
          row.uncertain.length && 'Uncertain fields: ' + row.uncertain.join(', '),
          ...row.warnings,
        ].filter(Boolean).join(' · ');
        fields.append(warnings);
        const validation = document.createElement('p');
        validation.className = 'tt-row-validation';
        fields.append(validation);
        cards.set(row, card);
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
    if (requireBatch && !batch.value) {
      plan.errors.push('Choose a batch before importing.');
      byId('ttScanIssues').textContent = 'Choose a batch before importing.';
    }
    if (requireSection && !section.value) {
      plan.errors.push('Choose one section before importing.');
      byId('ttScanIssues').textContent = 'Choose one section before importing.';
    }
    importButton.disabled = Boolean(plan.errors.length || !plan.added);
    const rows = visibleRows();
    const selected = rows.filter((row) => row.include).length;
    let readyCount = 0;
    for (const [row, card] of cards) if (updateCard(row, card)) readyCount++;
    byId('ttScanDetected').textContent = draft.length;
    byId('ttScanReady').textContent = readyCount;
    byId('ttScanNeedsReview').textContent = rows.length - readyCount;
    byId('ttScanSelected').textContent = selected;
    importButton.textContent = selected ? 'Import selected classes (' + selected + ')' : 'Import selected classes';
    applyReviewFilters();
    return plan;
  }

  function readBoundaries(input) {
    if (!input.value.trim()) return [];
    return input.value.split(',').map((part) => {
      const values = part.trim().split('/').map((value) => value.trim() ? Number(value) / 100 : NaN);
      return values.length === 1 ? [values[0], values[0]] : values;
    });
  }

  function drawGrid() {
    if (!gridImage?.naturalWidth) return;
    const width = Math.min(1080, gridImage.naturalWidth);
    const height = Math.round(width * gridImage.naturalHeight / gridImage.naturalWidth);
    gridView.width = width;
    gridView.height = height;
    const context = gridView.getContext('2d');
    context.drawImage(gridImage, 0, 0, width, height);
    context.lineWidth = 2;
    function draw(lines, horizontal) {
      lines.forEach(([first, last], index) => {
        if (![first, last].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return;
        context.strokeStyle = horizontal && index + 1 === Number(gridFooter.value) ? '#ffbe37' : '#00d1ff';
        context.beginPath();
        if (horizontal) {
          context.moveTo(0, first * height);
          context.lineTo(width, last * height);
        } else {
          context.moveTo(first * width, 0);
          context.lineTo(last * width, height);
        }
        context.stroke();
      });
    }
    draw(readBoundaries(gridRows), true);
    draw(readBoundaries(gridCols), false);
  }

  let draggedBoundary;
  function gridPoint(event) {
    const rect = gridView.getBoundingClientRect();
    return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
  }

  gridView.addEventListener('pointerdown', (event) => {
    const [x, y] = gridPoint(event);
    const rect = gridView.getBoundingClientRect();
    const candidates = [gridRows, gridCols].flatMap((input, axis) => {
      const position = axis ? x : y, across = axis ? y : x;
      const scale = axis ? rect.width : rect.height;
      return readBoundaries(input).map(([a, b], index) => ({
        input, axis, index, distance: Math.abs(position - (a + (b - a) * across)) * scale,
      })).filter(({ distance }) => distance <= 14);
    }).sort((a, b) => a.distance - b.distance);
    if (!candidates.length) return;
    const { input, axis, index } = candidates[0];
    draggedBoundary = { input, axis, index, position: axis ? x : y, lines: readBoundaries(input) };
    gridView.setPointerCapture(event.pointerId);
  });

  gridView.addEventListener('pointermove', (event) => {
    if (!draggedBoundary) return;
    const [x, y] = gridPoint(event);
    const { input, axis, index, position, lines } = draggedBoundary;
    const delta = (axis ? x : y) - position;
    const shifted = lines[index].map((point, edge) => Math.max(
      (lines[index - 1]?.[edge] ?? -.015) + .015, Math.min(
        (lines[index + 1]?.[edge] ?? 1.015) - .015, point + delta)));
    const display = lines.map((line, lineIndex) => (lineIndex === index ? shifted : line)
      .map((point) => (point * 100).toFixed(2)).join('/')).join(', ');
    input.value = display;
    drawGrid();
  });
  gridView.addEventListener('lostpointercapture', () => { draggedBoundary = undefined; });

  async function detectGrid() {
    if (!gridImage || controller) return;
    const activeFile = selectedFile;
    const request = new AbortController();
    controller = request;
    scan.disabled = true;
    startProcessing('Detecting grid boundaries');
    description('Detecting grid boundaries…');
    const operation = combineScanSignals([request.signal, AbortSignal.timeout(15000)]);
    try {
      const result = await scanLocally(activeFile, operation.signal,
        undefined, { geometryOnly: true });
      if (controller !== request || activeFile !== selectedFile) return;
      if (!result.grid) {
        description('Grid boundaries are unclear. Enter them using the photo preview below.');
        return;
      }
      const asText = (lines) => lines.map(([a, b]) => [a, b].map((x) => (100 * x).toFixed(2)).join('/')).join(', ');
      gridRows.value = asText(result.grid.rows);
      gridCols.value = asText(result.grid.columns);
      drawGrid();
      description('Check the drawn boundaries before scanning the adjusted grid.');
    } catch (error) {
      if (controller === request) description('Could not detect the grid. You can enter boundaries manually.');
    } finally {
      operation.dispose();
      if (controller === request) {
        controller = null;
        scan.disabled = !canScan;
        finishProcessing();
      }
    }
  }

  function scanAdjustedGrid() {
    const rows = readBoundaries(gridRows), columns = readBoundaries(gridCols);
    const valid = (lines, max) => lines.length >= 4 && lines.length <= max && lines.every((line, index) =>
      line.length === 2 && line.every((point, edge) => Number.isFinite(point) && point >= 0 && point <= 1 &&
        (!index || point > lines[index - 1][edge])));
    const footer = gridFooter.value ? Number(gridFooter.value) - 1 : null;
    if (!valid(rows, 23) || !valid(columns, 15) ||
        (footer !== null && (!Number.isInteger(footer) || footer < 3 || footer >= rows.length - 1))) {
      description('Enter ordered grid boundaries and a legend boundary inside the grid.');
      return;
    }
    void run({ rows, columns, footer });
  }

  function present(result, signedIn) {
      scanAccount = signedIn;
      subjectLegend = Object.assign(Object.create(null), result.subjectLegend);
      subjectEvidence = Object.assign(Object.create(null), result.subjectEvidence);
      timeColumns = result.timeColumns ?? [];
      draft = result.entries.map((row) => ({
        ...row,
        include: !row.structured && !row.uncertain.length && !result.warnings?.length,
        scanVerified: !row.uncertain.length && !result.warnings?.length,
        weekly: row.pattern?.toLowerCase() === 'weekly' && !row.uncertain.includes('pattern'),
      }));
      if (!draft.length) {
        description(result.warnings?.join(' ') || 'No readable classes found. Try a clearer file or enter the classes manually.');
        return;
      }
      populateFilter(section, draft.map((row) => row.section), 'sections');
      requireSection = Boolean(structuredFile && section.options.length > 2);
      populateFilter(batch, draft.map((row) => row.batch), 'batches');
      requireBatch = draft.some((row) => row.batch);
      if (requireBatch) {
        batch.options[0].textContent = 'Choose your batch';
        option(batch, '__common__', 'Common classes only');
      }
      stages = [];
      if (subjectGroups(draft, subjectLegend).some((group) => group.disputed)) stages.push('subjects');
      if (timeColumns.some((column) => column.disputed)) stages.push('times');
      if (requireBatch) stages.push('batch');
      if (stages.length) description('Check the extracted information before reviewing classes.');
      nextStage();
  }

  function renderMappings() {
    setStage('review');
    mappingSheets.replaceChildren();
    const { workbook, configurations, importer, grids } = structuredFile;
    workbook.sheets.forEach((sheet, index) => {
      const config = configurations[index];
      const panel = document.createElement('fieldset');
      panel.dataset.sheet = String(index);
      const title = document.createElement('legend');
      title.textContent = sheet.name;
      panel.append(title);
      const roles = [['timetable','Timetable'],['legend','Subject legend'],['skip','Skip sheet']];
      if (sheet.grid) roles.splice(1, 0, ['grid', 'Timetable grid']);
      field(panel, 'Sheet role', config.kind, roles,
        (kind) => { config.kind = kind; renderMappings(); });
      if (config.kind === 'grid') {
        const suggestions = grids.suggestGrids(sheet.grid);
        const block = config.grid ??= { ...(suggestions[0] ?? {
          transpose: false, dayAxis: 0, groupAxis: -1, startHeader: 0, endHeader: 0,
          first: 1, last: 6, firstSlot: 1, lastSlot: 5,
        }), clockMode: '', names: false, defaultType: '' };
        const controls = document.createElement('div');
        controls.className = 'tt-import-columns';
        const instructions = document.createElement('p');
        instructions.textContent = 'Use worksheet coordinates starting at 1 (A = 1). Select a single timetable block. Use the same start and end header line for time ranges.';
        panel.append(instructions, controls);
        field(controls, 'Detected block', String(config.blockIndex ?? (suggestions.length ? 0 : -1)), [
          ['-1', 'Manual coordinates'], ...suggestions.map((item, number) => [String(number),
            (item.transpose ? 'Columns ' : 'Rows ') + (item.first + 1) + '–' + (item.last + 1) +
            ' / time header ' + (item.startHeader + 1)])
        ], (value) => {
          config.blockIndex = Number(value);
          if (suggestions[config.blockIndex]) Object.assign(block, suggestions[config.blockIndex]);
          renderMappings();
        });
        field(controls, 'Weekdays run down', String(Number(block.transpose)), [['0', 'Rows'], ['1', 'Columns']],
          (value) => { block.transpose = value === '1'; });
        for (const [key, label] of Object.entries({dayAxis: 'Weekday label axis', groupAxis: 'Section label axis (0 if absent)',
          startHeader: 'Start time header line', endHeader: 'End time header line',
          first: 'First weekday line', last: 'Last weekday line', firstSlot: 'First period axis', lastSlot: 'Last period axis'})) {
          field(controls, label, String(block[key] + 1), null, (value) => { block[key] = Number(value) - 1; }, 'number');
        }
        field(controls, 'Text time notation', block.clockMode, [['', 'Confirm only explicit or Excel times'],
          ['24', '24-hour clock'], ['daytime', '12-hour daytime (06:00–21:00)']], (value) => { block.clockMode = value; });
        field(controls, 'Plain class cells contain full subject names', block.names, null,
          (value) => { block.names = value; }, 'checkbox');
        field(controls, 'Type for unmarked classes', block.defaultType, [['', 'Leave unresolved'], ...types],
          (value) => { block.defaultType = value; });
        mappingSheets.append(panel);
        return;
      }
      const lineOptions = sheet.rows.map((row, line) => [String(line), 'Line ' + (line + 1) + ' · ' +
        row.map((value) => typeof value === 'string' || typeof value === 'number' ? String(value) : '').filter(Boolean).slice(0, 4).join(' / ').slice(0, 90)]);
      if (config.kind !== 'skip') field(panel, 'Header line', String(config.headerIndex), lineOptions, (value) => {
        config.headerIndex = Number(value);
        config.columns = importer.suggestMapping(sheet.rows, config.headerIndex);
        renderMappings();
      });
      if (config.kind !== 'skip') {
        const box = document.createElement('div');
        box.className = 'tt-import-columns';
        const headers = sheet.rows[config.headerIndex] ?? [];
        const width = Math.max(...sheet.rows.map((row) => row.length));
        const choices = [['', 'Unmapped'], ...Array.from({ length: width }, (_, col) => {
          const value = headers[col];
          const caption = ['string','number'].includes(typeof value) ? String(value).slice(0, 70) : '';
          return [String(col), 'Column ' + (col + 1) + (caption ? ' · ' + caption : '')];
        })];
        for (const [key, label] of Object.entries(importer.fields)) {
          if (config.kind === 'legend' && !['subjectCode','subjectName'].includes(key)) continue;
          field(box, label, config.columns[key] === undefined ? '' : String(config.columns[key]), choices, (value) => {
            if (value === '') delete config.columns[key];
            else config.columns[key] = Number(value);
          });
        }
        panel.append(box);
      }
      mappingSheets.append(panel);
    });
    mappingPanel.hidden = false;
    results.hidden = assist.hidden = true;
    mappingError.textContent = '';
  }

  async function readStructured() {
    if (!selectedFile || controller) return;
    const request = new AbortController();
    controller = request;
    const stamp = stateStamp();
    progress.hidden = false;
    scan.disabled = true;
    results.hidden = assist.hidden = mappingPanel.hidden = true;
    structuredFile = null;
    draft = [];
    startProcessing('Loading file reader');
    description('Reading structured timetable locally…');
    try {
      const importer = await import('./timetable-import.mjs');
      if (controller !== request) return;
      byId('ttScanOperation').textContent = 'Decoding workbook or data file';
      const workbook = await importer.decodeStructured(selectedFile);
      const grids = workbook.sheets.some(sheet => sheet.grid) ? await import('./timetable-grid.mjs') : null;
      if (request.signal.aborted || controller !== request) return;
      if (!isCurrent(stamp)) throw new Error('The saved timetable changed. Open the file again.');
      structuredRevision = stamp;
      structuredFile = { importer, workbook, grids, configurations: workbook.sheets.map((sheet, index) =>
        ({ sheet: index, ...importer.suggestMapping(sheet.rows) })) };
      renderMappings();
      byId('ttImportMappingTitle').focus();
      description('Confirm sheet roles and column mapping.');
    } catch (error) {
      if (!request.signal.aborted) description(error.message || 'Could not read this structured file.');
    } finally {
      if (controller === request) {
        controller = null;
        scan.disabled = false;
        finishProcessing();
      }
    }
  }

  byId('ttImportReview').addEventListener('click', () => {
    if (!structuredFile || !isCurrent(structuredRevision)) {
      mappingError.textContent = 'The saved timetable changed. Open the file again.';
      return;
    }
    try {
      const { importer, workbook, configurations, grids } = structuredFile;
      const enabled = configurations.filter(config => config.kind === 'grid');
      let result;
      if (enabled.length) {
        if (enabled.length !== 1 || configurations.some(config => config.kind === 'timetable')) {
          throw new Error('Review one grid block at a time. Set other timetable sheets to Skip.');
        }
        const selected = workbook.sheets[enabled[0].sheet];
        const records = grids.gridRecords(selected, enabled[0].grid);
        const keys = Object.keys(importer.fields);
        const sheet = { name: selected.name, rows: [keys, ...records.map(record => keys.map(key => record[key]))], sources: records };
        const legends = configurations.filter(config => config.kind === 'legend');
        result = importer.mapStructured({ ...workbook, sheets: [...workbook.sheets, sheet] },
          [...legends, { sheet: workbook.sheets.length, kind: 'timetable', headerIndex: 0, columns: importer.suggestMapping(sheet.rows, 0) }]);
      } else result = importer.mapStructured(workbook, configurations);
      if (!result.entries.length) throw new Error('No classes were mapped. Enable a timetable sheet and check its columns.');
      mappingPanel.hidden = true;
      present(result, account());
    } catch (error) { mappingError.textContent = error.message; }
  });
  remap.addEventListener('click', () => { if (structuredFile) renderMappings(); });
  selectComplete.addEventListener('click', () => {
    if ((requireBatch && !batch.value) || (requireSection && !section.value)) return;
    const visible = visibleRows();
    for (const row of visible) {
      const ambiguous = row.subjectId === undefined && subjectMatches(row, appState.subjects).length > 1;
      row.include = Boolean(!ambiguous && !row.uncertain.length && row.start && row.end && row.subjectName && row.classType);
    }
    renderDraft();
  });

  async function run(grid = null) {
    if (!canScan || !selectedFile || controller) return;
    const signedIn = account();
    const activeState = appState;
    const request = new AbortController();
    controller = request;
    results.hidden = true;
    assist.hidden = true;
    scan.disabled = true;
    progress.hidden = false;
    startProcessing(sourceKind === 'pdf' ? 'Preparing and reading PDF' : 'Reading timetable image');
    description('Extracting timetable rows on this device…');
    const operation = combineScanSignals([request.signal, AbortSignal.timeout(45000)]);
    try {
      const result = await routeScan(selectedFile, operation.signal, { grid });
      if (controller !== request || account() !== signedIn || appState !== activeState) return;
      present(result, signedIn);
    } catch (error) {
      if (controller === request) description(error.name === 'TimeoutError' ? 'The scan timed out. Try again.' :
        error instanceof TypeError || error instanceof SyntaxError ? 'The on-device scanner could not read this file.' : error.message);
    } finally {
      operation.dispose();
      if (controller === request) {
        controller = null;
        scan.disabled = !canScan;
        scan.textContent = 'Retry scan';
        finishProcessing();
      }
    }
  }

  function commit(schedule, structured = false, rawTimetable) {
    if (window.AttendifyApp?.isDemoMode?.()) return false;
    const weighted = legacyWeightedProfile();
    if (weighted && !structured) return false;
    let storedSchedule = schedule;
    if (weighted) {
      const previous = new Map(appState.timetable.map((row) => [row.id, row]));
      const original = new Map(weighted.timetable.map((row) => [row.id, row]));
      storedSchedule = rawTimetable ?? schedule.map((row) =>
        original.has(row.id) && JSON.stringify(previous.get(row.id)) === JSON.stringify(row)
          ? original.get(row.id) : row);
    }
    const next = { ...(weighted ?? appState), timetable: storedSchedule, localUpdatedAt: Date.now() };
    if (weighted || Number(appState.schemaVersion) === 20) {
      next.dataRevision = Math.min(1000000000, (Number((weighted ?? appState).dataRevision) || 0) + 1);
    }
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); }
    catch { return false; }
    appState.timetable = schedule;
    appState.localUpdatedAt = next.localUpdatedAt;
    if (!weighted && Number(appState.schemaVersion) === 20) appState.dataRevision = next.dataRevision;
    renderApp();
    if (!weighted && appState.cloudSyncEnabled !== false && appState.isSetupCompleted &&
        (appState.subjects.length || appState.accountEmail)) queueCloudSync();
    return true;
  }

  function fitViewport() {
    if (dialog.open && window.visualViewport) {
      dialog.style.setProperty('--scan-viewport-height', window.visualViewport.height + 'px');
    }
  }

  window.visualViewport?.addEventListener('resize', fitViewport);
  open.addEventListener('click', () => {
    reset();
    byId('ttScanLimit').textContent = 'Up to 5 MB per file, five pages per PDF or 200 structured timetable rows per review.';
    byId('ttScanPrivacy').textContent = 'Private · Processed on your device';
    if (!canScan) description('Scanning is unavailable in this browser. You can enter classes manually.');
    dialog.showModal();
    fitViewport();
  });
  byId('ttScanCameraButton').addEventListener('click', () => {
    camera.value = '';
    camera.click();
  });
  byId('ttScanBrowse').addEventListener('click', () => {
    requestedSourceKind = '';
    file.accept = '.jpg,.jpeg,.png,.webp,.pdf,.xlsx,.csv,.json';
    file.value = '';
    file.click();
  });
  const drop = byId('ttScanDrop');
  drop.addEventListener('dragover', (event) => {
    event.preventDefault();
    drop.classList.add('is-dragging');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-dragging'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('is-dragging');
    choose(event.dataTransfer?.files[0]);
  });
  byId('ttScanRemove').addEventListener('click', reset);
  for (const [id, kind, accepts] of [
    ['ttScanPhoto','photo','.jpg,.jpeg,.png,.webp'], ['ttScanPdf','pdf','.pdf'],
    ['ttScanXlsx','xlsx','.xlsx'], ['ttScanCsv','csv','.csv'], ['ttScanJson','json','.json'],
  ]) byId(id).addEventListener('click', () => {
    requestedSourceKind = kind;
    file.accept = accepts;
    file.value = '';
    file.click();
  });
  file.addEventListener('change', () => choose(file.files?.[0], requestedSourceKind));
  camera.addEventListener('change', () => choose(camera.files?.[0], 'photo'));
  scan.addEventListener('click', () => ['xlsx','csv','json'].includes(sourceKind) ? readStructured() : run());
  byId('ttScanDetectGrid').addEventListener('click', detectGrid);
  byId('ttScanAdjusted').addEventListener('click', scanAdjustedGrid);
  for (const input of [gridRows, gridCols, gridFooter]) input.addEventListener('input', drawGrid);
  byId('ttScanAdd').addEventListener('click', () => {
    if (controller) return;
    mappingPanel.hidden = true;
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
    expanded.add(draft.at(-1));
    dayFilter.value = reviewFilter.value = '';
    stages = [];
    showReview();
    list.querySelector('fieldset:last-child input[type="text"]')?.focus();
    description('Enter the class details, confirm it repeats weekly, then select it for import.');
  });
  mode.addEventListener('change', updatePlan);
  section.addEventListener('change', renderDraft);
  batch.addEventListener('change', renderDraft);
  dayFilter.addEventListener('change', applyReviewFilters);
  reviewFilter.addEventListener('change', applyReviewFilters);
  byId('ttScanAddReview').addEventListener('click', () => byId('ttScanAdd').click());
  byId('ttScanCancel').addEventListener('click', cancelProcessing);
  byId('ttScanDismiss').addEventListener('click', () => dialog.close());
  byId('ttScanBack').addEventListener('click', () => {
    if (dialog.dataset.stage === 'scanning') {
      cancelProcessing();
    } else if (dialog.dataset.stage === 'review') {
      results.hidden = assist.hidden = mappingPanel.hidden = true;
      setStage('upload');
      description('');
    } else dialog.close();
  });
  byId('ttScanViewTimetable').addEventListener('click', () => {
    dialog.close();
    window.AttendifyApp?.switchTab('timetable');
  });
  byId('ttScanAgain').addEventListener('click', () => {
    reset();
    byId('ttScanTitle').focus();
  });
  byId('ttScanUndoComplete').addEventListener('click', () => {
    undoButton.click();
    byId('ttDoneSync').textContent = byId('ttScanOutcome').textContent;
    byId('ttScanUndoComplete').disabled = undoButton.hidden;
    if (byId('ttScanOutcome').textContent === 'Previous timetable restored.') {
      byId('ttScanTitle').textContent = 'Import undone';
      byId('ttScanSubtitle').textContent = 'Your previous timetable is back.';
      byId('ttScanComplete').querySelector('.tt-scan-summary').hidden = true;
      completion = null;
    }
  });

  function updateCompleteSync() {
    if (!completion || completion.account !== account()) return;
    const conflict = byId('syncConflictModal')?.classList.contains('open');
    byId('ttDoneSync').textContent = !completion.queued ? 'Saved locally'
      : conflict ? 'Conflict requires review'
      : completion.confirmed ? 'Synced successfully'
      : 'Saved locally · Pending synchronization';
  }

  window.addEventListener('attendify:cloud-synced', ({ detail }) => {
    if (completion?.queued && completion.account === account() &&
      detail?.dataRevision >= completion.dataRevision && detail.timetable === completion.timetable) {
      completion.confirmed = true;
      updateCompleteSync();
    }
  });
  const conflictDialog = byId('syncConflictModal');
  if (conflictDialog) new MutationObserver(updateCompleteSync).observe(conflictDialog, { attributes: true, attributeFilter: ['class'] });
  dialog.addEventListener('close', reset);
  importButton.addEventListener('click', () => {
    if (!assist.hidden || !mappingPanel.hidden || results.hidden) return;
    if (window.AttendifyApp?.isDemoMode?.()) {
      description('Exit demo mode to import classes into your timetable.');
      return;
    }
    if (structuredFile && !isCurrent(structuredRevision)) {
      description('The saved timetable changed. Open the file again before importing.');
      return;
    }
    if (scanAccount !== account()) {
      description('Your account changed. Scan again before importing.');
      return;
    }
    const plan = updatePlan();
    if (plan.errors.length || !plan.added) return;
    if (mode.value === 'replace' && !window.confirm('Replace your weekly timetable with the selected classes?')) return;
    const previous = appState.timetable;
    const weighted = legacyWeightedProfile();
    if (weighted && !structuredFile) {
      description('Use a structured file to import into the weighted profile in this pilot.');
      return;
    }
    const rawTimetable = weighted?.timetable;
    if (!commit(plan.schedule, Boolean(structuredFile))) {
      description('Could not save the timetable. Free up storage and try again.');
      return;
    }
    undo = { previous, rawTimetable, state: appState, account: account(), after: JSON.stringify(plan.schedule), structuredRevision: structuredFile ? stateStamp() : null };
    undoButton.hidden = false;
    results.hidden = true;
    byId('ttScanOutcome').textContent = 'Imported ' + plan.added + ' classes.';
    const oldRows = new Map(previous.map((row) => [row.id, row]));
    byId('ttDoneAdded').textContent = plan.schedule.filter((row) => !oldRows.has(row.id)).length;
    const updatedCount = plan.schedule.filter((row) => oldRows.has(row.id) &&
      JSON.stringify(oldRows.get(row.id)) !== JSON.stringify(row)).length;
    byId('ttDoneUpdated').parentElement.hidden = !updatedCount;
    byId('ttDoneUpdated').textContent = updatedCount;
    byId('ttDoneDays').textContent = new Set(plan.schedule.filter(row => row.recurrence === 'weekly').map(row => row.day)).size;
    byId('ttDoneSkipped').textContent = draft.length - plan.added;
    byId('ttScanComplete').querySelector('.tt-scan-summary').hidden = false;
    byId('ttScanUndoComplete').disabled = false;
    completion = {
      account: account(),
      queued: Boolean(!weighted && appState.cloudSyncEnabled !== false && appState.isSetupCompleted &&
        (appState.subjects.length || appState.accountEmail)),
      dataRevision: appState.dataRevision || 0,
      timetable: JSON.stringify(appState.timetable),
      confirmed: false,
    };
    description('');
    setStage('complete');
    updateCompleteSync();
  });
  undoButton.addEventListener('click', () => {
    const outcome = byId('ttScanOutcome');
    if (!undo || undo.state !== appState || undo.account !== account() ||
      undo.after !== JSON.stringify(appState.timetable) || !isCurrent(undo.structuredRevision)) {
      undoButton.hidden = true;
      undo = null;
      outcome.textContent = 'The timetable changed after import. Undo is no longer available.';
      return;
    }
    if (!commit(undo.previous, Boolean(undo.structuredRevision), undo.rawTimetable)) {
      outcome.textContent = 'Could not restore the previous timetable. Try again.';
      return;
    }
    undo = null;
    undoButton.hidden = true;
    outcome.textContent = 'Previous timetable restored.';
  });
})();

