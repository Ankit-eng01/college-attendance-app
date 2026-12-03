export const fields = Object.freeze({
  day: 'Weekday', subjectCode: 'Subject code', subjectName: 'Subject name',
  start: 'Start time', end: 'End time', duration: 'Duration (minutes)', classType: 'Class type',
  batch: 'Batch', section: 'Section', room: 'Room',
});
export const fileLimit = 5 * 1024 * 1024;
const aliases = {
  day: ['day', 'weekday', 'dayofweek', 'days'],
  subjectCode: ['subjectcode', 'coursecode', 'modulecode', 'code', 'papercode', 'abbreviation', 'abbr', 'abbreviations'],
  subjectName: ['subjectname', 'subject', 'course', 'coursename', 'coursetitle', 'modulename', 'name', 'papername', 'nameofsubjects'],
  start: ['start', 'starttime', 'from', 'fromtime', 'begins', 'begintime'],
  end: ['end', 'endtime', 'to', 'totime', 'ends', 'finishtime'],
  duration: ['duration', 'durationminutes', 'durationmins', 'minutes', 'practicaldurationminutes'],
  classType: ['classtype', 'type', 'sessiontype', 'lessonformat'],
  batch: ['batch', 'group', 'batchcode', 'labgroup'],
  section: ['section', 'cohort', 'division'],
  room: ['room', 'roomno', 'venue', 'classroom'],
};
const heading = (value) => typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
const safeText = (value, limit = 80) =>
  (typeof value === 'string' || typeof value === 'number') && String(value).trim().length <= limit
    ? String(value).trim() : '';
const dangerous = (value) => value?.unsafe === true || typeof value === 'string' && /^\s*[=+@]/.test(value);
const codeKey = (value) => value.normalize('NFKC').toUpperCase();
const rowLimit = 200;
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const classTypes = new Map([
  ['theory', 'theory'], ['lecture', 'theory'], ['th', 'theory'],
  ['lab', 'lab'], ['practical', 'lab'], ['pr', 'lab'],
  ['tutorial', 'tutorial'], ['other', 'other'],
]);

function csvRows(source, separator) {
  const result = [];
  let row = [], value = '', quoted = false, closed = false;
  const cell = () => {
    if (row.length >= 64) throw new Error('The file exceeds 64 columns.');
    row.push(value);
    value = '';
    closed = false;
  };
  const line = () => {
    cell();
    if (row.some(Boolean)) result.push(row);
    if (result.length > 1200) throw new Error('The file exceeds 1,200 populated lines.');
    row = [];
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') { value += '"'; i++; }
        else { quoted = false; closed = true; }
      } else value += char;
    } else if (char === separator) cell();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      line();
    } else if (closed) {
      if (char !== ' ') throw new Error('Malformed CSV quoting.');
    } else if (char === '"') {
      if (value.trim()) throw new Error('Malformed CSV quoting.');
      value = '';
      quoted = true;
    } else value += char;
    if (value.length > 8192) throw new Error('An individual field is too long.');
  }
  if (quoted) throw new Error('Unclosed CSV field.');
  if (row.length || value || closed) line();
  return result;
}

function readCsv(text) {
  const candidates = [];
  for (const separator of [',', ';', '\t']) {
    try {
      const rows = csvRows(text, separator);
      if (rows.length) candidates.push(rows);
    } catch (error) {
      // A delimiter inside a quoted heading can invalidate only one dialect.
    }
  }
  const rank = (rows) => {
    const sample = rows.slice(0, 16);
    const widths = sample.map((row) => row.length);
    const widest = Math.max(...widths);
    return widest === 1 ? 0 : widths.filter((width) => width === widest).length + widest / 100;
  };
  candidates.sort((a, b) => rank(b) - rank(a));
  if (!candidates.length || rank(candidates[0]) === 0) throw new Error('CSV needs a readable header and separated columns.');
  return candidates[0];
}

function readJson(text) {
  let envelope;
  try { envelope = JSON.parse(text); }
  catch { throw new Error('The JSON file is malformed.'); }
  if (envelope?.schemaVersion != null && String(envelope.schemaVersion) !== '1') throw new Error('This timetable JSON version is unsupported.');
  const sources = Array.isArray(envelope?.sheets) ? envelope.sheets
    : [{ name: 'Timetable', rows: Array.isArray(envelope) ? envelope : envelope?.rows ?? envelope?.classes }];
  if (!sources.length || sources.length > 24) throw new Error('Choose 1 to 24 sheets.');
  const sheets = sources.map((source, index) => {
    if (!Array.isArray(source?.rows) || !source.rows.length || source.rows.length > 1200 ||
        source.rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('JSON needs an array of timetable objects.');
    }
    const keys = [...new Set(source.rows.flatMap((row) => Object.keys(row)))];
    if (!keys.length || keys.length > 64) throw new Error('JSON exceeds the column limit or has no fields.');
    return { name: safeText(source.name) || 'Sheet ' + (index + 1),
      rows: [keys, ...source.rows.map((row) => keys.map((key) => Object.hasOwn(row, key) ? row[key] : ''))] };
  });
  const legend = envelope?.subjectLegend ?? envelope?.legend;
  const ownLegend = legend && typeof legend === 'object' && !Array.isArray(legend) ? Object.entries(legend) : [];
  return { sheets, legend: ownLegend };
}

export async function decodeStructured(file) {
  if (!file?.size || file.size > fileLimit) throw new Error('Choose a nonempty timetable file up to 5 MB.');
  const ext = file.name.split('.').at(-1).toLowerCase();
  if (ext === 'xlsx') {
    if (!globalThis.DecompressionStream || !globalThis.DOMParser) throw new Error('This browser cannot read Excel files. Use CSV or JSON.');
    const { readExcel } = await import('./timetable-xlsx.mjs');
    return { sheets: await readExcel(new Uint8Array(await file.arrayBuffer())), legend: [] };
  }
  if (!['csv', 'json'].includes(ext)) throw new Error('Choose XLSX, CSV or JSON.');
  const source = (await file.text()).replace(/^\uFEFF/, '');
  if (source.includes('\0') || source.includes('\uFFFD')) throw new Error('Save the text file as UTF-8 and try again.');
  return ext === 'csv' ? { sheets: [{ name: 'Timetable', rows: readCsv(source) }], legend: [] } : readJson(source);
}

export function suggestMapping(rows, headerIndex) {
  function derive(index) {
    const headers = (rows[index] ?? []).map(heading);
    return Object.fromEntries(Object.entries(aliases).flatMap(([key, values]) => {
      const hits = headers.flatMap((label, col) => values.includes(label) ? [col] : []);
      return hits.length === 1 ? [[key, hits[0]]] : [];
    }));
  }
  if (Number.isInteger(headerIndex)) return derive(headerIndex);
  const candidates = rows.slice(0, 30).map((_, index) => {
    const columns = derive(index);
    return { headerIndex: index, columns, strength: Object.keys(columns).length + (columns.day !== undefined ? 2 : 0) };
  }).sort((a, b) => b.strength - a.strength);
  const best = candidates[0] ?? { headerIndex: 0, columns: {}, strength: 0 };
  const { columns } = best;
  const kind = columns.day !== undefined && (columns.start !== undefined || columns.end !== undefined)
    ? 'timetable'
    : columns.subjectCode !== undefined && columns.subjectName !== undefined && columns.day === undefined
      ? 'legend' : 'skip';
  return { ...best, kind };
}

export function structuredTime(value) {
  if (typeof value === 'number' && value >= 0 && value < 1) {
    const minutes = Math.round(value * 1440);
    return minutes < 1440 && Math.abs(minutes - value * 1440) < .0001 ? clock(minutes) : null;
  }
  const match = /^(\d{1,2}):([0-5]\d)(?::00)?\s*(am|pm)?$/i.exec(safeText(value));
  if (!match) return null;
  const hour = Number(match[1]);
  const meridian = match[3]?.toLowerCase();
  if (meridian ? hour < 1 || hour > 12 : hour > 23) return null;
  return clock((meridian ? (hour % 12) + (meridian === 'pm' ? 12 : 0) : hour) * 60 + Number(match[2]));
}
function clock(minutes) {
  return [Math.floor(minutes / 60), minutes % 60].map((unit) => String(unit).padStart(2, '0')).join(':');
}
function minutes(value) {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}
function dayNumber(raw) {
  const normalized = safeText(raw).toLowerCase();
  const text = new Map([['tues','tue'],['weds','wed'],['thur','thu'],['thurs','thu']]).get(normalized) ?? normalized;
  if (/^[0-6]$/.test(text)) return Number(text);
  const index = weekdays.findIndex((day) => text === day || text === day.slice(0, 3));
  return index >= 0 ? index : null;
}

export function mapStructured(workbook, configurations) {
  const names = new Map();
  const entries = [];
  function addName(rawCode, rawName) {
    if (dangerous(rawCode) || dangerous(rawName)) return;
    const code = codeKey(safeText(rawCode, 40)), name = safeText(rawName);
    if (!code || !name) return;
    if (!names.has(code)) names.set(code, new Set());
    names.get(code).add(name);
  }
  for (const [code, name] of workbook.legend) addName(code, name);
  const active = configurations.filter((item) => item.kind !== 'skip');
  for (const config of active) {
    const used = Object.values(config.columns);
    if (new Set(used).size !== used.length) throw new Error('Map each source column to only one field.');
    const sheet = workbook.sheets[config.sheet];
    if (config.headerIndex < 0 || config.headerIndex >= sheet.rows.length) throw new Error('Choose a valid header line.');
    const { subjectCode, subjectName } = config.columns;
    if (config.kind === 'legend' && (subjectCode === undefined || subjectName === undefined)) {
      throw new Error('Map both the subject code and name on every enabled legend sheet.');
    }
    for (const row of sheet.rows.slice(config.headerIndex + 1)) addName(row[subjectCode], row[subjectName]);
  }
  const seen = new Map();
  for (const config of active.filter((item) => item.kind === 'timetable')) {
    const sheet = workbook.sheets[config.sheet];
    for (const [offset, row] of sheet.rows.slice(config.headerIndex + 1).entries()) {
      const raw = Object.fromEntries(Object.entries(config.columns).map(([key, col]) => [key, row[col]]));
      if (!Object.values(raw).some((value) => value !== undefined && value !== '')) continue;
      if (entries.length >= rowLimit) throw new Error('Review at most 200 timetable rows at a time. Split the source file.');
      const unsafe = Object.keys(raw).filter((key) => dangerous(raw[key]));
      for (const key of unsafe) raw[key] = undefined;
      const subjectCode = safeText(raw.subjectCode, 40);
      const candidates = names.get(codeKey(subjectCode));
      const subjectName = safeText(raw.subjectName) || (!unsafe.includes('subjectName') && candidates?.size === 1 ? [...candidates][0] : '');
      const day = dayNumber(raw.day);
      const start = structuredTime(raw.start);
      let end = structuredTime(raw.end);
      const rawDuration = safeText(raw.duration);
      const duration = /^\d{1,4}$/.test(rawDuration) ? Number(rawDuration) : null;
      if (!end && (raw.end == null || raw.end === '')) {
        if (start && duration && minutes(start) + duration < 1440 && !unsafe.includes('end')) end = clock(minutes(start) + duration);
      }
      const inconsistentDuration = rawDuration && (!duration || (start && end && minutes(end) - minutes(start) !== duration));
      const interval = start && end && end > start && !inconsistentDuration;
      const classType = classTypes.get(heading(raw.classType)) ?? '';
      const batch = safeText(raw.batch, 40) || null;
      const section = safeText(raw.section, 40) || null;
      const uncertain = new Set(unsafe);
      if (candidates?.size > 1 || !subjectName) uncertain.add('subjectName');
      if (day === null) uncertain.add('day');
      if (!interval) uncertain.add('end');
      if (!start) uncertain.add('start');
      if (!classType) uncertain.add('classType');
      if (!subjectCode && raw.subjectCode != null && raw.subjectCode !== '') uncertain.add('subjectCode');
      if (raw.batch && !batch) uncertain.add('batch');
      if (raw.section && !section) uncertain.add('section');
      const origin = sheet.sources?.[offset];
      const warnings = [sheet.name + (origin ? ' · ' + origin.location : ' · line ' + (config.headerIndex + offset + 2))];
      if (origin?.original) warnings.push(origin.original);
      if (unsafe.length) warnings.push('Formula-like or error cells were excluded.');
      if (inconsistentDuration) warnings.push('The supplied duration conflicts with the time range.');
      const signature = JSON.stringify([day, codeKey(subjectCode), subjectName, start, end, classType, batch, section]);
      const entry = { day, subjectCode, subjectName, start: start ?? '', end: interval ? end : '', classType, batch, section,
        room: safeText(raw.room, 40), pattern: 'weekly', structured: true, uncertain: [...uncertain], warnings };
      if (seen.has(signature)) {
        entry.uncertain.push('duplicate');
        entry.warnings.push('Duplicates an earlier source row.');
      } else seen.set(signature, entry);
      entries.push(entry);
    }
  }
  for (const [i, row] of entries.entries()) {
    if (row.day === null || !row.start || !row.end || row.uncertain.includes('duplicate')) continue;
    for (const other of entries.slice(i + 1)) {
      if (other.day !== row.day || !other.start || !other.end || other.start >= row.end || row.start >= other.end ||
          other.uncertain.includes('duplicate') || (other.section && row.section && other.section !== row.section) ||
          (other.batch && row.batch && other.batch !== row.batch)) continue;
      for (const item of [row, other]) {
        if (!item.uncertain.includes('overlap')) item.uncertain.push('overlap');
        if (Boolean(row.batch) !== Boolean(other.batch) && row.subjectCode &&
            codeKey(row.subjectCode) === codeKey(other.subjectCode) && !item.uncertain.includes('batch')) item.uncertain.push('batch');
      }
    }
  }
  return { entries, warnings: ['Select the classes you want to import after checking the source.'],
    subjectLegend: Object.fromEntries([...names].filter(([, labels]) => labels.size === 1)
      .map(([code, labels]) => [code, [...labels][0]])) };
}
