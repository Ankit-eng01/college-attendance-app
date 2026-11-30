/* OCR and PDF geometry to review-only timetable rows. */
(function (root) {
  'use strict';

  const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const dayNames = {
    sun: 0, sunday: 0,
    mon: 1, monday: 1,
    tue: 2, tues: 2, tuesday: 2,
    wed: 3, wednesday: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4,
    fri: 5, friday: 5,
    sat: 6, saturday: 6,
  };
  const dayIndex = (text) => {
    const word = String(text ?? '').toLowerCase().replace(/[^a-z]/g, '');
    return Object.prototype.hasOwnProperty.call(dayNames, word) ? dayNames[word] : -1;
  };

  const timeSource = "(?:[01]?\\d|2[0-3])(?::[0-5]\\d|\\.[0-5]\\d)?(?:\\s*[ap]\\.?m\\.?)?";
  const rangePattern = new RegExp('(' + timeSource + ')\\s*(?:[-–—]|to|until|till)\\s*(' + timeSource + ')', 'gi');
  const typePattern = /\b(theory|tutorial|lecture|lab(?:oratory)?|practical|seminar|studio)\b/i;
  const breakPattern = /^(?:lunch|break|free|recess|holiday|off)(?:\s|$)/i;
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const center = (word) => word.x + (word.w || 1) / 2;
  const join = (words) => words.map((word) => word.text).join(' ').replace(/\s+/g, ' ').trim();

  function normalizeTime(value) {
    const raw = String(value ?? '').trim();
    const match = raw.match(/^(\d{1,2})(?::([0-5]\d)|\.([0-5]\d))?\s*([ap])?\.?m?\.?$/i);
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2] ?? match[3] ?? 0);
    if (minute > 59 || hour > 23) return null;
    if (match[4]) {
      if (hour < 1 || hour > 12) return null;
      hour = hour % 12 + (match[4].toLowerCase() === 'p' ? 12 : 0);
    }
    return String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
  }

  function courseCode(value) {
    const text = String(value ?? '')
      .replace(/^[\s[({"']+|[\s\])},"':;]+$/g, '')
      .replace(/\/+$/, '')
      .toUpperCase();
    // Course prefixes may contain O; only the numeric suffix is OCR-normalized.
    const match = text.match(/^([A-Z]{2,8})[- ]?([O0-9Z][0-9OIlZ]{1,7})$/);
    if (!match) return null;
    let number = match[2].replace(/[OQ]/g, '0').replace(/[IL]/g, '1').replace(/Z/g, '2');
    if (!/\d/.test(number)) return null;
    let prefix = match[1];
    // In SYN/… codes, a trailing O in OCR is a zero, not part of the prefix.
    if (prefix.endsWith('O') && prefix.length > 3) {
      prefix = prefix.slice(0, -1);
      if (!number.startsWith('0')) number = '0' + number;
    }
    return prefix + number;
  }

  function findCourseCode(value) {
    const text = String(value ?? '').toUpperCase();
    const tokens = text.split(/[\s,;:()[\]{}]+/).filter(Boolean);
    for (const token of tokens) {
      const code = courseCode(token.replace(/[.]+$/, '').split('/')[0]);
      if (code) return code;
    }
    return courseCode(text);
  }

  function cleanSubjectName(value) {
    let text = String(value ?? '');
    const code = findCourseCode(text);
    if (code) {
      const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(new RegExp('\\b' + escaped + '\\b', 'i'), ' ');
      // Remove an uncorrected OCR spelling of the code only when it is numeric.
      text = text.replace(/\b[A-Z]{2,8}[- ]?(?=[A-Z0-9]*\d)[O0-9Il]{1,8}\b/gi, ' ');
    }
    return text.replace(/[.]+$/g, '').replace(/\s+/g, ' ').trim();
  }

  function details(text) {
    const type = typePattern.exec(text)?.[1]?.toLowerCase();
    const recoveredLab = !type && (/\b(?:LAG|LA8|LAB\.?)$/i.test(text) || /^tab\s*$/i.test(text));
    const section = /\b(?:section|secon|sec)\W+([A-Z0-9]+)\b/i.exec(text)?.[1]?.toUpperCase() ?? null;
    const rawBatch = /\b(?:batch|bach|bah|group)\W+([A-Z][0-9Il]+)\b/i.exec(text)?.[1];
    const room = /\b(?:R|RM|ROOM)\s*[-:.]?\s*(\d{1,4}[A-Z]?)\b/i.exec(text)?.[1] ?? null;
    const alternate = /\b(?:alternate\s+weeks|every\s+other\s+week|biweekly)\b/i.test(text);
    return {
      recoveredLab,
      classType: recoveredLab ? 'lab' : type === 'lecture' ? 'theory' : /^(?:lab|laboratory|practical)$/.test(type || '') ? 'lab'
        : type === 'seminar' || type === 'studio' ? 'other' : type ?? null,
      section,
      batch: rawBatch?.replace(/[Il]/g, '1').toUpperCase() ?? null,
      room,
      pattern: alternate ? 'alternate weeks' : 'weekly',
    };
  }

  function draft(data, evidence = []) {
    const uncertain = ['start', 'end', 'classType', 'subjectCode'].filter((field) => !data[field]);
    if (data.start && data.end && data.start >= data.end) {
      data = { ...data, start: null, end: null };
      uncertain.push('start', 'end');
    }
    if (data.pattern && data.pattern.toLowerCase() !== 'weekly') uncertain.push('pattern');
    const warnings = [];
    if (data.recoveredLab) uncertain.push('classType');
    if (uncertain.length) warnings.push('Check the fields the scanner could not read.');
    const scored = evidence.filter((word) => Number.isFinite(word.confidence)).map((word) => Number(word.confidence));
    const confidence = scored.length ? Math.round(scored.reduce((sum, value) => sum + value, 0) / scored.length) : null;
    if (scored.length && confidence < 65) warnings.push('Some words have low recognition confidence. Compare this row with the document.');
    if (confidence !== null && confidence < 80) uncertain.push('recognition');
    return {
      ...data,
      room: data.room ? 'R-' + data.room : null,
      uncertain: [...new Set(uncertain)],
      warnings: [...new Set(warnings)],
      confidence,
    };
  }

  function headerPeriods(line) {
    let at = 0;
    const offsets = (line.words || []).map((word) => {
      const item = { word, index: at };
      at += word.text.length + 1;
      return item;
    });
    const text = join(line.words || []);
    return Array.from(text.matchAll(rangePattern)).map((match) => {
      const startWord = offsets.findLast((item) => item.index <= match.index)?.word;
      const endWord = offsets.findLast((item) => item.index <= match.index + match[1].length)?.word;
      return {
        x: startWord?.x,
        xEnd: (endWord?.x ?? startWord?.x ?? 0) + (endWord?.w ?? startWord?.w ?? 1),
        start: normalizeTime(match[1]),
        end: normalizeTime(match[2]),
      };
    }).filter((period) => Number.isFinite(period.x) && period.start && period.end && period.start < period.end);
  }

  function sample(page, x, y, predicate, dx = 1, dy = 1) {
    const { pixels, width, height } = page;
    if (!pixels || x < 0 || y < 0 || x >= width || y >= height) return false;
    let yes = 0;
    let total = 0;
    for (let j = -dy; j <= dy; j++) for (let i = -dx; i <= dx; i++) {
      const xx = Math.round(x + i);
      const yy = Math.round(y + j);
      if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
      const p = (yy * width + xx) * 4;
      if (predicate(pixels[p], pixels[p + 1], pixels[p + 2])) yes++;
      total++;
    }
    return total > 0 && yes / total >= 0.6;
  }

  const hasFill = (r, g, b) => Math.max(r, g, b) < 235 && Math.max(r, g, b) - Math.min(r, g, b) > 35;
  const isLine = (r, g, b) => Math.max(r, g, b) < 150;

  function lineNear(low, high, probes, pixel) {
    for (let at = Math.round(low); at <= high; at++) {
      if (probes.filter((other) => pixel(at, other)).length >= Math.ceil(probes.length * 0.65)) return at;
    }
    return null;
  }

  function extractClass(page, day, chunks, first, last, periods, stride, entries, evidence, labelOverride = null) {
    if (!chunks.length) return false;
    const texts = chunks.map(join);
    let codeAt = chunks.findIndex((words) => words.some((word) => findCourseCode(word.text.split('/')[0])));
    const filled = evidence.some((word) => Number.isFinite(word.confidence)) || Boolean(page.pixels);
    if (codeAt < 0 && filled && chunks.length >= 2 && !breakPattern.test(texts[0]) && /[a-z]{2}/i.test(texts[1])) codeAt = 1;
    if (codeAt < 0) return false;

    const codeWord = chunks[codeAt].find((word) => findCourseCode(word.text.split('/')[0]));
    const subjectCode = findCourseCode(codeWord?.text?.split('/')[0]) || findCourseCode(texts[codeAt]);

    let label = labelOverride ?? (codeAt > 0 ? texts[codeAt - 1]
      : join(chunks[codeAt].slice(chunks[codeAt].indexOf(codeWord) + 1)).split(/\//)[0]);
    if (!/[A-Za-z]{2}/.test(label)) label = texts[codeAt];
    const subjectName = cleanSubjectName(label || texts[codeAt]);
    if (!/[A-Za-z]{2}/.test(subjectName) || breakPattern.test(subjectName)) return false;

    const rowText = texts.slice(codeAt).join(' ');
    entries.push(draft({
      day,
      subjectName,
      subjectCode,
      start: periods[first].start,
      end: periods[last].end,
      ...details(rowText),
    }, evidence));
    return true;
  }

  function parseGrid(page, header, periods, entries, warnings) {
    const sortedPeriods = [...periods].sort((a, b) => a.x - b.x);
    const widths = sortedPeriods.slice(1).map((p, i) => p.x - sortedPeriods[i].x);
    const stride = median(widths);
    if (!stride || stride < 12 || widths.some((s) => s < stride / 2 || s > stride * 1.7)) {
      warnings.push('Time columns could not be aligned. Enter the grid manually.');
      return 0;
    }

    const periodsForMap = sortedPeriods;
    const rows = page.lines.filter((line) => line.y > header.y + 15)
      .map((line) => ({ line, day: line.words.find((w) => w.x < periodsForMap[0].x - stride * 0.24 && dayIndex(w.text) >= 0) }))
      .filter((row) => row.day)
      .sort((a, b) => a.day.y - b.day.y);

    if (!rows.length) {
      warnings.push('Day rows could not be aligned. Enter the grid manually.');
      return 0;
    }
    const gaps = rows.slice(1).map((r, i) => r.day.y - rows[i].day.y);
    const gap = gaps.length ? median(gaps) : Math.max(24, (header.h || 12) + 16);
    if (!gap || gap < 16) {
      warnings.push('Day rows could not be aligned. Enter the grid manually.');
      return 0;
    }

    let added = 0;
    rows.forEach(({ day }) => {
      const top = day.y - gap * 0.65;
      const bottom = day.y + gap * 0.31;
      const across = periodsForMap.map((p) => p.x + stride * 0.5);
      const rowTop = lineNear(top - gap * 0.16, top + gap * 0.19, across, (y, x) => sample(page, x, y, isLine, 3, 0)) ?? top;
      const rowBottom = lineNear(bottom - gap * 0.16, bottom + gap * 0.19, across, (y, x) => sample(page, x, y, isLine, 3, 0)) ?? bottom;
      const yProbes = [0.20, 0.36, 0.52, 0.68, 0.83].map((f) => rowTop + (rowBottom - rowTop) * f);
      const boundaries = periodsForMap.map((p, i) => {
        const expected = p.x - stride * 0.06;
        if (!i) return { x: expected, ruled: false };
        const line = lineNear(expected - stride * 0.13, expected + stride * 0.16, yProbes, (x, y) => sample(page, x, y, isLine, 0, 2));
        return { x: line ?? expected, ruled: line !== null };
      });
      const ruledRow = boundaries.slice(1).filter((boundary) => boundary.ruled).length >= Math.max(2, periodsForMap.length - 2);
      const sameCell = (i) => {
        const boundary = boundaries[i];
        if (!boundary || boundary.ruled || periodsForMap[i - 1].end !== periodsForMap[i].start) return false;
        if (ruledRow && i > 1 && (i === periodsForMap.length - 1 || boundaries[i + 1]?.ruled)) return true;
        for (let x = boundary.x - stride * 0.12; x <= boundary.x + stride * 0.15; x += Math.max(1, stride / 45)) {
          if (!yProbes.some((y) => sample(page, x, y, hasFill, 0, 1))) return false;
        }
        return Boolean(page.pixels);
      };

      for (let i = 0; i < periodsForMap.length;) {
        let end = i;
        while (end + 1 < periodsForMap.length && sameCell(end + 1)) end++;
        const first = i;
        const x0 = boundaries[i].x;
        const x1 = boundaries[end + 1]?.x ?? periodsForMap[end].x + stride * 0.94;
        i = end + 1;
        const chunks = page.lines.filter((line) => line.y >= rowTop - 3 && line.y <= rowBottom)
          .map((line) => line.words.filter((w) => center(w) >= x0 && center(w) < x1))
          .filter((words) => words.length);
        const evidence = chunks.flat();
        if (extractClass(page, dayIndex(day.text), chunks, first, end, periodsForMap, stride, entries, evidence)) added++;
      }
    });
    return added;
  }

  function parseTransposedGrid(page, header, entries, warnings) {
    const dayColumns = (header.words || [])
      .map((word) => ({ word, day: dayIndex(word.text) }))
      .filter((item) => item.day >= 0)
      .sort((a, b) => a.word.x - b.word.x);
    if (dayColumns.length < 2) return 0;

    const columnWidths = dayColumns.slice(1).map((p, i) => p.word.x - dayColumns[i].word.x);
    const stride = median(columnWidths);
    if (!stride || stride < 12) {
      warnings.push('Day columns could not be aligned. Enter the grid manually.');
      return 0;
    }

    const periodRows = page.lines.filter((line) => line.y > header.y + 12)
      .map((line) => {
        const match = Array.from(join(line.words || []).matchAll(rangePattern))[0];
        if (!match) return null;
        const start = normalizeTime(match[1]);
        const end = normalizeTime(match[2]);
        return start && end && start < end ? { line, start, end, y: line.y } : null;
      })
      .filter(Boolean)
      .sort((a, b) => a.y - b.y);
    if (!periodRows.length) return 0;

    let added = 0;
    periodRows.forEach((period, rowIndex) => {
      const rowTop = period.y - 4;
      const rowBottom = (periodRows[rowIndex + 1]?.y ?? period.y + Math.max(24, (period.line.h || 12) + 16)) - 4;
      for (let col = 0; col < dayColumns.length; col++) {
        const day = dayColumns[col].day;
        const x0 = dayColumns[col].word.x - stride * 0.5;
        const x1 = dayColumns[col + 1]?.word.x ? dayColumns[col + 1].word.x - stride * 0.5 : Infinity;
        const chunks = page.lines.filter((line) => line.y >= rowTop - 3 && line.y < rowBottom)
          .map((line) => line.words.filter((w) => center(w) >= x0 && center(w) < x1 && !new RegExp(rangePattern.source, 'i').test(w.text)))
          .filter((words) => words.length);
        const evidence = chunks.flat();
        if (extractClass(page, day, chunks, 0, 0,
          [{ start: period.start, end: period.end }], stride, entries, evidence)) added++;
      }
    });
    return added;
  }

  function parseRows(page, entries, warnings) {
    const { lines } = page;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const headers = (line.words || []).filter((word) => dayIndex(word.text) >= 0);
      if (!headers.length || !(/\||TBA|\d[:.]\d/.test(line.text))) continue;
      const courseLine = lines[i + 1];
      const detailLine = lines[i + 2];
      if (!courseLine || courseLine.y - line.y > Math.max(65, (line.h || 12) * 4)) continue;
      for (let j = 0; j < headers.length; j++) {
        const anchor = headers[j];
        const left = anchor.x - 15;
        const right = headers[j + 1]?.x ? headers[j + 1].x - 15 : Infinity;
        const wordsIn = (candidate) => candidate?.words.filter((w) => w.x >= left && w.x < right) ?? [];
        const words = wordsIn(courseLine);
        const code = findCourseCode(words[0]?.text) || findCourseCode(join(words));
        if (!code || words.length < 2) {
          warnings.push('Could not identify a course in an OCR row.');
          continue;
        }
        const caption = join(wordsIn(line));
        const range = Array.from(caption.matchAll(rangePattern))[0];
        const unknown = /unspecified|ambiguous|unmarked/i.test(caption);
        const startsLater = /\bstart\s+(?:TBA|TBD|unknown)\b/i.test(caption);
        const endOnly = new RegExp('ends?\\s+(' + timeSource + ')', 'i').exec(caption)?.[1];
        const extra = detailLine && detailLine.y - courseLine.y <= 90 ? wordsIn(detailLine) : [];
        const subjectName = cleanSubjectName(join(words.slice(1)));
        if (!/[A-Za-z]{2}/.test(subjectName)) { warnings.push('Could not identify a subject name in an OCR row.'); continue; }
        entries.push(draft({
          day: dayIndex(anchor.text),
          subjectName,
          subjectCode: code,
          start: unknown || startsLater ? null : normalizeTime(range?.[1]),
          end: unknown ? null : normalizeTime(range?.[2] ?? endOnly),
          ...details(join(extra)),
        }, [...wordsIn(line), ...words, ...extra]));
      }
    }
  }

  function parseTimetable(pages) {
    const entries = [];
    const warnings = [];
    for (const page of pages) {
      const lines = page.lines || [];
      const timeCandidates = lines.map((line) => ({ line, periods: headerPeriods(line) }))
        .filter(({ line, periods }) => periods.length >= 3 && !line.words.some((word) => dayIndex(word.text) >= 0));
      const transposedCandidates = lines.map((line) => ({
        line,
        days: (line.words || []).filter((word) => dayIndex(word.text) >= 0).length,
      })).filter((item) => item.days >= 2 && headerPeriods(item.line).length === 0);

      if (timeCandidates.length) {
        const { line, periods } = timeCandidates.sort((a, b) => b.periods.length - a.periods.length)[0];
        parseGrid(page, line, periods, entries, warnings);
      } else if (transposedCandidates.length) {
        const { line } = transposedCandidates.sort((a, b) => b.days - a.days)[0];
        parseTransposedGrid(page, line, entries, warnings);
      } else {
        parseRows(page, entries, warnings);
      }
    }
    return { entries: entries.slice(0, 100), warnings: [...new Set(warnings)] };
  }

  if (typeof module === 'object' && module.exports) module.exports = { parseTimetable, courseCode, normalizeTime };
  else root.AttendifyTimetableParser = { parseTimetable };
})(globalThis);
