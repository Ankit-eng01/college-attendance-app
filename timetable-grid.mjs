import { structuredTime } from './timetable-import.mjs';

const weekdayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const alternateDays = { tues: 2, weds: 3, thur: 4, thurs: 4, thr: 4 };
const clean = value => typeof value === 'string' ? value.trim() : '';
const dayNumber = value => {
  const day = clean(value).toLowerCase().replace(/\.$/, '');
  return Object.hasOwn(alternateDays, day) ? alternateDays[day]
    : weekdayNames.findIndex(name => day === name || day === name.slice(0, 3));
};
const times = value => {
  if (typeof value === 'number') return structuredTime(value) ? [value] : [];
  const found = clean(value).replace(/\s+/g, '').match(/^(\d{1,2}[:.]\d{2}(?:am|pm)?)(?:[-–—�](\d{1,2}[:.-]\d{2}(?:am|pm)?))?$/i);
  return found ? found.slice(1).filter(Boolean).map(time => time.replace(/[.-]/, ':')) : [];
};
const parseMinutes = value => {
  const parsed = structuredTime(value);
  return parsed ? Number(parsed.slice(0, 2)) * 60 + Number(parsed.slice(3)) : null;
};
const clock = minutes => minutes == null ? '' :
  [Math.floor(minutes / 60), minutes % 60].map(part => String(part).padStart(2, '0')).join(':');

function createView(grid, transpose) {
  const rows = Object.keys(grid.rows).map(Number);
  const endRow = Math.max(...rows), endColumn = Math.max(...Object.values(grid.rows).map(row => row.length - 1));
  const maximum = transpose ? endColumn : endRow;
  const end = transpose ? endRow : endColumn;
  function at(line, slot) {
    const [row, column] = transpose ? [slot, line] : [line, slot];
    const range = grid.merges.find(item => row >= item.r1 && row <= item.r2 && column >= item.c1 && column <= item.c2);
    const r = range?.r1 ?? row, c = range?.c1 ?? column;
    return { value: grid.rows[r]?.[c], row: r, column: c, anchor: !range || (row === r && column === c),
      lastSlot: transpose ? range?.r2 ?? slot : range?.c2 ?? slot,
      lastLine: transpose ? range?.c2 ?? line : range?.r2 ?? line,
      firstSlot: transpose ? r : c };
  }
  return { at, maximum, end };
}

export function suggestGrids(grid) {
  const proposals = [];
  for (const transpose of [false, true]) {
    const { at, maximum, end } = createView(grid, transpose);
    if (maximum > 1200 || end > 1200) continue;
    for (let dayAxis = 0; dayAxis <= Math.min(end, 12); dayAxis++) {
      let first = 0;
      while (first <= maximum) {
        if (dayNumber(at(first, dayAxis).value) < 0) { first++; continue; }
        let after = first;
        const days = new Set();
        while (after <= maximum && dayNumber(at(after, dayAxis).value) >= 0) {
          days.add(dayNumber(at(after, dayAxis).value));
          after++;
        }
        if (days.size >= 2) {
          const headers = [];
          for (let line = Math.max(0, first - 6); line < first; line++) {
            const slots = [];
            for (let slot = dayAxis + 1; slot <= end; slot++) {
              const cell = at(line, slot);
              if (cell.firstSlot === slot && times(cell.value).length) slots.push(slot);
            }
            if (slots.length >= 2) headers.push({line, slots});
          }
          if (headers.length) {
            const last = headers.at(-1), prior = headers.at(-2);
            const lastIsBoundary = times(at(last.line, last.slots[0]).value).length === 1;
            if (!lastIsBoundary || prior) {
              const start = lastIsBoundary ? prior : last;
              proposals.push({transpose, dayAxis, first, last: after - 1,
                startHeader: start.line, endHeader: last.line,
                firstSlot: start.slots[0], lastSlot: end,
                groupAxis: start.slots[0] === dayAxis + 2 ? dayAxis + 1 : -1});
            }
          }
        }
        first = after;
      }
    }
  }
  return proposals.slice(0, 24);
}

function periodTimes(raw, mode) {
  const options = value => {
    const minute = parseMinutes(value);
    if (minute == null) return [];
    if (typeof value === 'number' || /[ap]m$/i.test(value) || minute >= 13 * 60 || minute < 60) return [minute];
    if (mode === '24') return [minute];
    if (mode !== 'daytime') return [];
    return minute >= 12 * 60 ? [minute, minute - 12 * 60] : [minute, minute + 12 * 60];
  };
  const intervals = raw.map(({start, end}) => {
    if (start === undefined && end === undefined) return [[null, null]];
    return options(start).flatMap(a => options(end).filter(b => b > a && b - a <= 360).map(b => [a, b]));
  });
  const solutions = [];
  let remaining = 10000;
  function search(index, last, selected) {
    if (solutions.length > 1 || --remaining <= 0) return;
    if (index === intervals.length) { solutions.push(selected); return; }
    for (const interval of (intervals[index].length ? intervals[index] : [[null, null]])) {
      if (interval[0] == null || interval[0] >= last) search(index + 1, interval[1] ?? last, [...selected, interval]);
    }
  }
  if (mode === 'daytime') {
    const anchored = raw.some(({start, end}) => [start, end].some(value =>
      typeof value === 'number' || (typeof value === 'string' && (/[ap]m$/i.test(value) || parseMinutes(value) >= 780))));
    const fixedMorning = raw.findIndex(({start, end}) => parseMinutes(start) >= 7 * 60 &&
      parseMinutes(start) < 13 * 60 && parseMinutes(end) < parseMinutes(start));
    // The daytime setting is an explicit confirmation of ordinary daytime hours.
    if (!anchored && fixedMorning < 0) return intervals.map(() => [null, null]);
    for (const [index, choices] of intervals.entries()) intervals[index] = choices.filter(([a, b]) =>
      a == null || a >= 6 * 60 && b <= 21 * 60);
  }
  search(0, 0, []);
  return remaining > 0 && solutions.length === 1 ? solutions[0] : intervals.map(() => [null, null]);
}

function colName(index) {
  return index < 26 ? String.fromCharCode(65 + index) : colName(Math.floor(index / 26) - 1) + colName(index % 26);
}

export function gridRecords(sheet, config) {
  const {dayAxis, first, last, startHeader, endHeader, firstSlot, lastSlot, groupAxis, transpose} = config;
  const {at, maximum, end} = createView(sheet.grid, transpose);
  if (![dayAxis, first, last, startHeader, endHeader, firstSlot, lastSlot, groupAxis].every(Number.isInteger) ||
      dayAxis < 0 || groupAxis < -1 || groupAxis >= firstSlot || groupAxis === dayAxis ||
      dayAxis >= firstSlot || first > last || last > maximum || last > 1200 ||
      startHeader < 0 || endHeader < startHeader || endHeader >= first ||
      lastSlot > end || lastSlot < firstSlot || lastSlot - firstSlot >= 64) {
    throw new Error('Set the day axis, time headers and body bounds to a valid worksheet block.');
  }
  const periodHeaders = [];
  const periodBySlot = new Map();
  for (let slot = firstSlot; slot <= lastSlot; slot++) {
    const startCell = at(startHeader, slot), endCell = at(endHeader, slot);
    if (startCell.firstSlot < firstSlot || startCell.firstSlot > slot) continue;
    if (startCell.firstSlot < slot && periodBySlot.has(startCell.firstSlot)) {
      periodBySlot.set(slot, periodBySlot.get(startCell.firstSlot));
      continue;
    }
    const [start, rangeEnd] = times(startCell.value);
    const end = startHeader === endHeader ? rangeEnd : times(endCell.value)[0];
    periodBySlot.set(slot, periodHeaders.length);
    periodHeaders.push({start, end});
  }
  if (!periodHeaders.some(({start, end}) => start !== undefined && end !== undefined)) {
    throw new Error('No complete time headers found. Select the lines containing literal start and end times.');
  }
  const periods = periodTimes(periodHeaders, config.clockMode);
  const records = [];
  for (let line = first; line <= last; line++) {
    const day = dayNumber(at(line, dayAxis).value);
    if (day < 0) continue;
    const section = groupAxis >= 0 ? clean(at(line, groupAxis).value) : '';
    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const cell = at(line, slot);
      const value = clean(cell.value);
      if (!cell.anchor || (!value && !cell.value?.unsafe) || /^[-*]+$|^(?:lunch(?:\s+(?:time|break))?|recess|break)$/i.test(value)) continue;
      const indices = Array.from({length: Math.min(cell.lastSlot, lastSlot) - slot + 1},
        (_, offset) => periodBySlot.get(slot + offset));
      const spans = [...new Set(indices)].map(index => periods[index]);
      const validSpan = cell.lastSlot <= lastSlot && cell.lastLine === line &&
        spans.every((period, index) => period?.[0] != null && (!index || spans[index - 1][1] === period[0]));
      const classType = /\b(?:lab|practical)\b|\{P\}/i.test(value) ? 'lab'
        : /\b(?:tutorial)\b|\{Tu\}/i.test(value) ? 'tutorial'
        : /\b(?:lecture|theory)\b|\{Th\}/i.test(value) ? 'theory' : config.defaultType || '';
      const batch = /\(\s*batch\s+([\w-]+)\s*\)/i.exec(value)?.[1] ?? '';
      const label = value.replace(/\(\s*batch\s+[\w-]+\s*\)|\{(?:th|tu|p)\}/gi, '').trim()
        .replace(/^([A-Z]+[0-9]+[A-Z0-9.-]*)\s+(?:lab|practical|theory|lecture|tutorial)$/i, '$1');
      const simpleName = /^[\p{L}\p{N}][\p{L}\p{N} .'-]{1,79}$/u.test(label) &&
        !/^[A-Z]{2,4}$|^[A-Z]+[0-9]+[A-Z0-9.-]*$|\s[-–—]\s/.test(label);
      const code = !(config.names && simpleName) && /^[A-Z][A-Z0-9_.-]{1,38}$/i.test(label) ? label : '';
      const complex = /[()/{}]/.test(label);
      records.push({
        day, subjectCode: code, subjectName: cell.value?.unsafe ? cell.value : config.names && simpleName ? label : '',
        start: validSpan ? clock(spans[0][0]) : '', end: validSpan ? clock(spans.at(-1)[1]) : '',
        classType: complex ? '' : classType, batch, section,
        location: colName(cell.column) + (cell.row + 1),
        original: value.slice(0, 180),
      });
      if (records.length > 200) throw new Error('Choose a smaller workbook block. Review at most 200 rows.');
    }
  }
  return records;
}
