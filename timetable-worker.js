/* Local-only OCR worker. Raw documents never cross the scanner's worker boundary. */
'use strict';

importScripts('timetable-parser.js?v=6', 'scanner-assets/tesseract.min.js');
const maxBytes = 5 * 1024 * 1024;
const maxPages = 5;
let ocrPromise;
let ocrWorker;
let ocrFailure;

function getOcr() {
  if (!ocrPromise) {
    const path = (name) => new URL('scanner-assets/' + name, self.location.href).href;
    ocrPromise = Tesseract.createWorker('eng', 1, {
      workerPath: path('worker.min.js'),
      corePath: path(WebAssembly.validate(new Uint8Array([
        0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11,
      ])) ? 'tesseract-core-simd-lstm.wasm.js' : 'tesseract-core-lstm.wasm.js'),
      langPath: path('lang'),
      workerBlobURL: false,
      cacheMethod: 'none',
      errorHandler: (error) => ocrFailure?.(error),
    }).then((worker) => { ocrWorker = worker; return worker; })
      .catch((error) => { ocrPromise = null; throw error; });
  }
  return ocrPromise;
}

function canvasFromImage(image, width, height) {
  const scale = Math.min(1, 1700 / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function skewAngle(pixels, width, height) {
  const points = [];
  const skip = Math.max(3, Math.ceil(Math.max(width, height) / 400));
  for (let y = skip; y < height - skip; y++) {
    for (let x = skip; x < width - skip; x += skip) {
      const at = (y * width + x) * 4;
      const above = at - width * 2 * 4;
      if (pixels[at] + pixels[at + 1] + pixels[at + 2] < 400 &&
          pixels[above] + pixels[above + 1] + pixels[above + 2] > 570) points.push([x, y]);
    }
  }
  if (points.length < 180) return 0;
  let best = 0, bestScore = 0, original = 0;
  for (const angle of [0, -6,-5,-4,-3,-2,-1,1,2,3,4,5,6]) {
    const slope = Math.tan(angle * Math.PI / 180);
    const bins = new Uint32Array(height * 2);
    for (const [x, y] of points) bins[Math.round((y + height / 2 - (x - width / 2) * slope) / 2)]++;
    const score = bins.reduce((n, count) => n + count * count, 0);
    if (!angle) original = score;
    if (score > bestScore) { bestScore = score; best = angle; }
  }
  return bestScore > original * 1.13 ? best : 0;
}

function enhance(source, preserveGeometry = false) {
  let canvas = source;
  const sample = () => canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
  const angle = preserveGeometry ? 0 : skewAngle(sample().data, canvas.width, canvas.height);
  if (angle) {
    // Keep corners in bounds when rotating; scale back to a bounded image.
    const rad = -angle * Math.PI / 180;
    const width = Math.ceil(Math.abs(source.width * Math.cos(rad)) + Math.abs(source.height * Math.sin(rad)));
    const height = Math.ceil(Math.abs(source.height * Math.cos(rad)) + Math.abs(source.width * Math.sin(rad)));
    const tilted = new OffscreenCanvas(width, height);
    const ctx = tilted.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2); ctx.rotate(rad);
    ctx.drawImage(source, -source.width / 2, -source.height / 2);
    canvas = canvasFromImage(tilted, width, height);
  }
  const layout = sample();
  const histogram = new Uint32Array(256);
  for (let i = 0; i < layout.data.length; i += 44) {
    histogram[Math.round((layout.data[i] * 3 + layout.data[i + 1] * 6 + layout.data[i + 2]) / 10)]++;
  }
  const total = histogram.reduce((n, count) => n + count, 0);
  let sum = 0, low = 0, high = 255;
  for (; low < 255 && sum < total * .02; low++) sum += histogram[low];
  sum = 0;
  for (; high > 0 && sum < total * .02; high--) sum += histogram[high];
  // Preserve well-exposed files and use a linear correction only on visibly narrow contrast.
  if (high - low >= 65 && high - low < 176 && low >= 12) {
    const normalized = new ImageData(new Uint8ClampedArray(layout.data), layout.width, layout.height);
    for (let i = 0; i < normalized.data.length; i += 4) for (let c = 0; c < 3; c++) {
      normalized.data[i + c] = (normalized.data[i + c] - low) * 255 / (high - low);
    }
    canvas.getContext('2d').putImageData(normalized, 0, 0);
  }
  return { canvas, layout, angle };
}

const classLabel = /\b(?:theory|tutorial|lecture|lab(?:oratory)?|practical|seminar|studio)\b/i;
const sectionLabel = /\b(?:section|secon)\s+[A-Z]\b/i;
const batchLabel = /\b(?:batch|bach|bah)\s+[A-Z][0-9Il]+\b/i;

async function repairSmallDetails(lines, layout, worker) {
  if (lines.some((line) => (line.text.match(/\d{1,2}:\d{2}/g) || []).length >= 6)) return;
  const repairs = [];
  for (let i = 0; i < lines.length - 2; i++) {
    const header = lines[i], course = lines[i + 1], detail = lines[i + 2];
    if (!/\d{1,2}:\d{2}/.test(header.text) || !/\|/.test(header.text) ||
        !/^\s*[a-z]{2,8}[0-9o][0-9oi]/i.test(course.text) ||
        detail.y - course.y < 8 || detail.y - course.y > 70) continue;
    const anchors = header.words.filter((w) => /^(sun|mon|tue|wed|thu|fri|sat)(day|sday|nesday|rsday|urday)?$/i.test(w.text));
    for (let j = 0; j < anchors.length; j++) {
      const left = Math.max(0, anchors[j].x - 8);
      const right = Math.min(layout.width, anchors[j + 1]?.x ? anchors[j + 1].x - 9 : layout.width);
      const part = detail.words.filter((w) => w.x >= left && w.x < right);
      const current = part.map((w) => w.text).join(' ');
      const hasGroups = /section|secon|batch|bach|bah/i.test(detail.text);
      if (classLabel.test(current) && (!hasGroups || (sectionLabel.test(current) && batchLabel.test(current)))) continue;
      if (right - left < 25) continue;
      repairs.push({ detail, current, left, right });
    }
  }
  if (!repairs.length) return;
  await worker.setParameters({ tessedit_pageseg_mode: '7' });
  try {
    for (const { detail, current, left, right } of repairs.slice(0, 8)) {
      const top = Math.max(0, detail.y - 7);
      const width = Math.min(layout.width - left, right - left);
      const height = Math.min(layout.height - top, Math.max(25, detail.h + 16));
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      ctx.putImageData(layout, -left, -top);
      const enlarged = new OffscreenCanvas(width * 2, height * 2);
      const ec = enlarged.getContext('2d');
      ec.drawImage(canvas, 0, 0, enlarged.width, enlarged.height);
      const picture = ec.getImageData(0, 0, enlarged.width, enlarged.height);
      for (let i = 0; i < picture.data.length; i += 4) {
        const rgb = (picture.data[i] * 3 + picture.data[i + 1] * 6 + picture.data[i + 2]) / 10;
        const level = rgb > 175 ? 255 : Math.max(0, rgb * 1.48 - 75);
        picture.data[i] = picture.data[i + 1] = picture.data[i + 2] = level;
      }
      ec.putImageData(picture, 0, 0);
      const { data } = await worker.recognize(await enlarged.convertToBlob());
      const result = data.text.replace(/\s+/g, ' ').trim();
      const additions = [];
      // Add only positively recognized fields. Keep the first OCR pass for other evidence.
      if (!classLabel.test(current)) additions.push(result.match(classLabel)?.[0]);
      if (!sectionLabel.test(current)) additions.push(result.match(sectionLabel)?.[0]);
      if (!batchLabel.test(current)) additions.push(result.match(batchLabel)?.[0]);
      const text = additions.filter(Boolean).join(' ');
      if (text) detail.words.push({ text, x: left + 4, y: detail.y, w: text.length * 6, confidence: data.confidence });
    }
  } finally { await worker.setParameters({ tessedit_pageseg_mode: '3' }); }
}

async function recognizePage(canvas) {
  const { canvas: corrected, layout, angle } = enhance(canvas);
  const worker = await getOcr();
  const { data } = await worker.recognize(await corrected.convertToBlob(), {}, { text: true, blocks: true });
  const lines = (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((p) => p.lines.map((line) => ({
    text: line.text.trim(), x: line.bbox.x0, y: line.bbox.y0, h: line.bbox.y1 - line.bbox.y0,
    words: line.words.map((word) => ({
      text: word.text, x: word.bbox.x0, y: word.bbox.y0, w: word.bbox.x1 - word.bbox.x0, h: word.bbox.y1 - word.bbox.y0, confidence: word.confidence,
    })),
  }))));
  await repairSmallDetails(lines, layout, worker);
  return { lines, pixels: layout.data, width: layout.width, height: layout.height, angle };
}

class OcrError extends Error {}

async function recognize(canvas) {
  try {
    return await Promise.race([
      new Promise((_, reject) => { ocrFailure = reject; }),
      recognizePage(canvas),
    ]);
  } catch (error) {
    throw new OcrError(String(error));
  } finally {
    ocrFailure = null;
  }
}

function vectorDraft(text) {
  const records = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  // Text without x/y positions is safe only for sequential rows with one day/time header each.
  if (records.some((line) => (line.match(/\d{1,2}:\d\d/g) || []).length >= 5)) return null;
  const count = records.filter((line) => /^\w{3,9}\s*\|\s*(?:\d|start\s+TBA)/i.test(line)).length;
  if (!count) return null;
  const lines = records.map((text, i) => {
    let x = 0;
    const y = i * 26;
    const words = text.split(/\s+/).map((word) => {
      const item = { text: word, x, y, w: word.length * 9 };
      x += item.w + 9;
      return item;
    });
    return { text, y, words };
  });
  const draft = AttendifyTimetableParser.parseTimetable([{ lines }]);
  return draft.entries.length === count && draft.entries.every((row) => row.classType) ? draft : null;
}

function pdfGeometry(page, scale, image) {
  // The bundled PDFium build exposes page objects and their native bounds.
  // Use the axis-aligned path only for unrotated pages with matching raster bounds.
  const engine = page.module;
  if (!engine?._FPDFPageObj_GetBounds || !engine._FPDFPage_GetRotation || engine._FPDFPage_GetRotation(page.pageIdx) !== 0
    || page.getObjectCount() > 3000) return null;
  const { originalWidth, originalHeight } = page.getOriginalSize();
  if (Math.abs(image.width - originalWidth * scale) > 2
    || Math.abs(image.height - originalHeight * scale) > 2) return null;
  const buffer = engine._malloc(16);
  if (!buffer) return null;
  const words = [];
  try {
    for (const object of page.objects()) {
      if (object.type !== 'text') continue;
      const text = object.getText().trim().replace(/\s+/g, ' ');
      if (!text || !engine._FPDFPageObj_GetBounds(object.objectIdx, buffer, buffer + 4, buffer + 8, buffer + 12)) continue;
      const [left, bottom, right, top] = engine.HEAPF32.subarray(buffer / 4, buffer / 4 + 4);
      if (right <= left || top <= bottom) continue;
      words.push({ text, x: left * scale, y: (originalHeight - top) * scale,
        w: (right - left) * scale, h: (top - bottom) * scale });
    }
  } catch (_) { return null; } finally { engine._free(buffer); }

  const lines = [];
  for (const word of words.sort((a, b) => a.y - b.y)) {
    const last = lines.at(-1);
    if (last && word.y - last.y <= Math.min(7, word.h * .5)) last.words.push(word);
    else lines.push({ y: word.y, words: [word] });
  }
  for (const line of lines) line.words.sort((a, b) => a.x - b.x);
  return { lines, pixels: image.data, width: image.width, height: image.height };
}

function quarterTurn(source, direction) {
  const rotated = new OffscreenCanvas(source.height, source.width);
  const ctx = rotated.getContext('2d');
  ctx.translate(rotated.width / 2, rotated.height / 2);
  ctx.rotate(direction * Math.PI / 2);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return rotated;
}

function gridPixels(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] + data[i * 4 + 1] * 2 + data[i * 4 + 2]) / 4;
  const pixel = (x, y) => gray[Math.max(0, Math.min(height - 1, Math.round(y))) * width
    + Math.max(0, Math.min(width - 1, Math.round(x)))];
  return { width, height, pixel };
}

function ruledLines(image, horizontal, from, to, support) {
  const span = horizontal ? image.height : image.width;
  const along = horizontal ? image.width : image.height;
  const step = Math.max(horizontal ? 7 : 3, Math.round((to - from) / 108));
  const mid = along / 2;
  const groups = [];
  for (let at = 5; at < span - 5; at++) {
    let best = null;
    for (let skew = -5; skew <= 5; skew++) {
      const slope = skew / 200;
      let votes = 0, contrast = 0, count = 0;
      for (let b = from; b <= to; b += step) {
        const a = Math.round(at + slope * (b - mid));
        if (a < 4 || a >= span - 4) continue;
        const level = (offset) => horizontal ? image.pixel(b, a + offset) : image.pixel(a + offset, b);
        const strength = Math.max(Math.min(level(-3), level(-4)), Math.min(level(3), level(4)))
          - Math.min(level(-1), level(0), level(1));
        votes += strength >= 10;
        contrast += Math.max(0, Math.min(40, strength));
        count++;
      }
      if (count && votes / count >= support) {
        const score = votes / count * 2 + contrast / (count * 200);
        if (!best || score > best.score) best = { at, slope, score };
      }
    }
    if (best) {
      const previous = groups.at(-1);
      if (previous && at - previous.last <= 5) {
        previous.last = at;
        if (best.score > previous.best.score) previous.best = best;
      } else groups.push({ last: at, best });
    }
  }
  return groups.map(({ best }) => (position) => best.at + best.slope * (position - mid));
}

function dividerVisible(image, edge, top, bottom) {
  const middle = image.width / 2;
  const begin = top(middle), end = bottom(middle);
  for (let shift = -4; shift <= 4; shift++) {
    let votes = 0, probes = 0;
    for (let y = Math.ceil(begin + (end - begin) * .15); y <= end - (end - begin) * .15; y++) {
      const x = edge(y) + shift;
      const level = (offset) => image.pixel(x + offset, y);
      votes += Math.min(level(-5), level(5)) - Math.min(level(-1), level(0), level(1)) >= 12;
      probes++;
    }
    if (probes && votes / probes >= .78) return true;
  }
  return false;
}

async function readGridTiles(image, tiles, whitelist = '', mode = '6') {
  const columns = Math.min(3, tiles.length), pitch = 530, band = 86;
  const sheet = new OffscreenCanvas(columns * pitch, Math.ceil(tiles.length / columns) * band);
  const context = sheet.getContext('2d');
  const output = context.createImageData(sheet.width, sheet.height);
  output.data.fill(255);
  for (const [i, tile] of tiles.entries()) {
    const { left, right, top, bottom } = tile;
    const x = (i % columns) * pitch + 16, y = Math.floor(i / columns) * band + 9;
    const yMid = (top(image.width / 2) + bottom(image.width / 2)) / 2;
    const xMid = (left(yMid) + right(yMid)) / 2;
    const sourceWidth = right(yMid) - left(yMid) - 12;
    const sourceHeight = bottom(xMid) - top(xMid) - 7;
    if (sourceWidth <= 0 || sourceHeight <= 0) continue;
    const scale = Math.min(3.0, (pitch - 28) / sourceWidth, (band - 18) / sourceHeight);
    const w = Math.floor(sourceWidth * scale), h = Math.floor(sourceHeight * scale);
    const pixels = new Uint8Array(w * h);
    const histogram = new Uint32Array(256);
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const sx = left(yMid) + 6 + dx / scale;
        const sy = top(sx) + 3.5 + dy / h * (bottom(sx) - top(sx) - 7);
        const shiftedX = left(sy) + 6 + dx / w * (right(sy) - left(sy) - 12);
        const x0 = Math.floor(shiftedX), y0 = Math.floor(sy);
        const fx = shiftedX - x0, fy = sy - y0;
        const first = image.pixel(x0, y0) * (1 - fx) + image.pixel(x0 + 1, y0) * fx;
        const last = image.pixel(x0, y0 + 1) * (1 - fx) + image.pixel(x0 + 1, y0 + 1) * fx;
        const value = Math.round(first * (1 - fy) + last * fy);
        pixels[dy * w + dx] = value;
        histogram[value]++;
      }
    }
    let low = 0, high = 255, darkCount = 0, lightCount = 0;
    while (low < 255 && darkCount < pixels.length * .06) darkCount += histogram[low++];
    while (high > 0 && lightCount < pixels.length * .18) lightCount += histogram[high--];
    if (high - low < 32) continue;
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
      const index = ((y + dy) * sheet.width + x + dx) * 4;
      const normalized = (pixels[dy * w + dx] - low) / (high - low);
      const value = normalized < .42 ? 0 : 255;
      output.data[index] = output.data[index + 1] = output.data[index + 2] = value;
    }
  }
  if (tiles.length === 1 && !output.data.some((value, index) => index % 4 === 0 && value < 128)) {
    return [{ text: '', confidence: 0 }];
  }
  context.putImageData(output, 0, 0);
  const worker = await getOcr();
  await worker.setParameters({ tessedit_pageseg_mode: mode, tessedit_char_whitelist: whitelist });
  try {
    const { data } = await worker.recognize(await sheet.convertToBlob(), {}, { blocks: true, text: true });
    const recognized = tiles.map(() => []);
    for (const block of data.blocks ?? []) for (const paragraph of block.paragraphs) for (const line of paragraph.lines) {
      for (const word of line.words) {
        const col = Math.floor((word.bbox.x0 + word.bbox.x1) / (2 * pitch));
        const row = Math.floor((word.bbox.y0 + word.bbox.y1) / (2 * band));
        recognized[row * columns + col]?.push(word);
      }
    }
    return recognized.map((words) => ({
      text: words.map((word) => word.text).join(' ').trim(),
      confidence: words.length ? Math.min(...words.map((word) => word.confidence)) : 0,
    }));
  } finally { await worker.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' }); }
}

function detectPhotoGrid(image) {
  const { width, height } = image;
  if (width < 560 || width / height < 1.65) return null;
  const horizontal = ruledLines(image, true, Math.round(width * .055), Math.round(width * .945), .60);
  if (horizontal.length < 9 || horizontal.length > 23) return null;
  const ys = horizontal.map((line) => line(width / 2));
  const top = Math.round(ys[0] + 5);
  const bottom = Math.round(ys[Math.min(7, ys.length - 2)] - 4);
  if (bottom - top < height * .22) return null;
  const vertical = ruledLines(image, false, top, bottom, .70);
  if (vertical.length < 5 || vertical.length > 15) return null;
  const coords = (lines, across, axis) => lines.map((line) => [line(0) / axis, line(across) / axis]);
  return { rows: coords(horizontal, width, height), columns: coords(vertical, height, width) };
}

function photoGridLines(image, grid) {
  function unpack(lines, min, max, across, axis) {
    if (!Array.isArray(lines) || lines.length < min || lines.length > max) return null;
    if (lines.some((line, i) => !Array.isArray(line) || line.length !== 2 ||
      line.some((point, edge) => !Number.isFinite(point) || point < 0 || point > 1
        || (i > 0 && (point - lines[i - 1][edge]) * axis < 9)))) return null;
    return lines.map(([a, b]) => (position) => (a + (b - a) * position / across) * axis);
  }
  const horizontal = unpack(grid.rows, 4, 23, image.width, image.height);
  const vertical = unpack(grid.columns, 4, 15, image.height, image.width);
  return horizontal && vertical ? { horizontal, vertical } : null;
}

async function scanRuledPhoto(canvas, adjusted) {
  const image = gridPixels(canvas);
  const { width, height } = image;
  const grid = adjusted ?? detectPhotoGrid(image);
  if (!grid) return null;
  const lines = photoGridLines(image, grid);
  if (!lines) return null;
  const { horizontal, vertical } = lines;
  const ys = horizontal.map((line) => line(width / 2));
  const footerRow = Number.isInteger(grid.footer) && grid.footer >= 3 && grid.footer < horizontal.length - 1
    ? grid.footer : null;
  let tiles = [];
  const rows = [];
  const push = (r, first, last, columns) => {
    tiles.push({ top: horizontal[r], bottom: horizontal[r + 1], left: columns[first], right: columns[last + 1] });
    return { tile: tiles.length - 1, first, last };
  };
  // Preserve OCR context at the footer boundary. Apply the selected split
  // after reading, so marking a footer does not silently change the main atlas.
  const rowLimit = Math.min(horizontal.length - 1, Math.max(9, footerRow ?? 0));
  for (let r = 0; r < rowLimit; r++) {
    const row = [];
    for (let first = 0; first < vertical.length - 1;) {
      let last = first;
      while (r && first && last + 1 < vertical.length - 1
        && !dividerVisible(image, vertical[last + 1], horizontal[r], horizontal[r + 1])) last++;
      row.push(push(r, first, last, vertical));
      first = last + 1;
    }
    rows.push(row);
  }
  const reads = await readGridTiles(image, tiles);
  async function reread(tile, whitelist) {
    return (await readGridTiles(image, [tile], whitelist, '7'))[0];
  }
  const resolved = [];
  let remainingRepairs = 36;
  for (const [index, row] of rows.entries()) {
    const cells = [];
    for (const [col, cell] of row.entries()) {
      const read = reads[cell.tile];
      let repair;
      if (index === 0 || col === 0) {
        repair = await reread(tiles[cell.tile], col ? '0123456789:.-APM ' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz ');
      } else if (remainingRepairs > 0 && (!/^[A-Z]{2,6}$/.test(read.text) || read.confidence < 86)) {
        remainingRepairs--;
        repair = await reread(tiles[cell.tile], 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789() /');
      }
      cells.push({ ...cell, ...read, alternatives: repair?.text ? [repair.text] : [] });
    }
    resolved.push(cells);
  }
  const boundary = footerRow ?? resolved.findIndex((row, index) => index >= 3
    && [row[0].text, ...row[0].alternatives].some((text) => /code\s*$/i.test(text)));
  if (boundary < 0) return { rows: resolved, legend: [] };

  const legendColumns = ruledLines(image, false, Math.round(ys[boundary] + 5), Math.round(ys.at(-1) - 5), .91);
  if (legendColumns.length < 4 || legendColumns.length > 10) return { rows: resolved.slice(0, boundary), legend: [] };
  tiles = [];
  const legend = [];
  for (let r = boundary; r < horizontal.length - 1; r++) {
    legend.push(legendColumns.slice(1).map((_, c) => push(r, c, c, legendColumns)));
  }
  const legendReads = await readGridTiles(image, tiles);
  const header = legend[0].map((cell) => legendReads[cell.tile].text);
  const footer = [];
  let footerRepairs = 24;
  for (const [r, row] of legend.entries()) {
    const cells = [];
    for (const [col, cell] of row.entries()) {
      const read = legendReads[cell.tile];
      const isCode = /code/i.test(header[col]);
      const isName = col > 0 && /code/i.test(header[col - 1]);
      const repair = r && (isCode || isName) && footerRepairs-- > 0
        ? await reread(tiles[cell.tile], isCode ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ' : '') : null;
      cells.push({ ...cell, ...read, alternatives: repair?.text ? [repair.text] : [] });
    }
    footer.push(cells);
  }
  return { rows: resolved.slice(0, boundary), legend: footer };
}

async function scanImage(canvas) {
  const layout = await recognize(canvas);
  const direct = AttendifyTimetableParser.parseTimetable([layout]);
  const result = { ...direct, modes: ['ocr'], deskewDegrees: layout.angle };
  if (!direct.entries.length) {
    const grid = await scanRuledPhoto(canvas);
    const mapped = grid && AttendifyTimetableParser.parsePhotoGrid(grid);
    if (mapped?.entries.length) return { ...mapped, modes: ['ocr-grid'] };
  }
  if (direct.entries.length || canvas.height < canvas.width * 1.12) return result;

  const alternatives = [];
  for (const direction of [-1, 1]) {
    const rotated = await recognize(quarterTurn(canvas, direction));
    const draft = AttendifyTimetableParser.parseTimetable([rotated]);
    const reliable = draft.entries.filter((row) => row.subjectCode && row.start && row.end && row.confidence >= 80);
    if (!draft.warnings.length && new Set(reliable.map((row) => row.day)).size >= 2) {
      alternatives.push({ ...draft, modes: ['ocr'], deskewDegrees: rotated.angle, rotationDegrees: direction * 90 });
    }
  }
  return alternatives.length === 1 ? alternatives[0] : result;
}

async function scan(file, adjusted, geometryOnly) {
  if (!file || !file.size || file.size > maxBytes) throw new Error('Choose a file up to 5 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = String.fromCharCode(...bytes.slice(0, 12));
  if (header.startsWith('%PDF-')) {
    const { PDFiumLibrary } = await import('./scanner-assets/pdfium.mjs');
    const library = await PDFiumLibrary.init({ disableBase64Warning: true });
    const results = [], modes = [];
    try {
      const document = await library.loadDocument(bytes);
      try {
        if (!document.getPageCount() || document.getPageCount() > maxPages) throw new Error('Use a PDF of up to five pages.');
        for (const page of document.pages()) {
          try {
            const direct = vectorDraft(page.getText());
            if (direct) { results.push(direct); modes.push('pdf-text'); continue; }
            const { originalWidth, originalHeight } = page.getOriginalSize();
            if (!Number.isFinite(originalWidth + originalHeight) || originalWidth < 1 || originalHeight < 1) {
              throw new Error('This PDF has invalid page dimensions.');
            }
            const scale = Math.min(2, 1700 / Math.max(originalWidth, originalHeight));
            const image = await page.render({
              scale,
              colorSpace: 'RGBA', renderFormFields: false, transparent: false,
            });
            const geometry = pdfGeometry(page, scale, image);
            const grid = geometry && AttendifyTimetableParser.parseRuledPdf(geometry);
            if (grid) { results.push(grid); modes.push('pdf-grid'); continue; }
            const canvas = new OffscreenCanvas(image.width, image.height);
            canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
            results.push(AttendifyTimetableParser.parseTimetable([await recognize(canvas)]));
            modes.push('ocr');
          } finally { page.close(); }
        }
      } finally { document.destroy(); }
    } finally { library.destroy(); }
    return { entries: results.flatMap((item) => item.entries).slice(0, 100),
      warnings: [...new Set(results.flatMap((item) => item.warnings))], modes };
  }

  const png = bytes[0] === 137 && header.slice(1, 4) === 'PNG';
  const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  const webp = header.startsWith('RIFF') && header.endsWith('WEBP');
  if (!png && !jpeg && !webp) throw new Error('Choose a JPG, PNG, WEBP or PDF.');
  const image = await createImageBitmap(new Blob([bytes], { type: png ? 'image/png' : jpeg ? 'image/jpeg' : 'image/webp' }));
  try {
    if (image.width * image.height > 35_000_000) throw new Error('Use a smaller image.');
    const canvas = canvasFromImage(image, image.width, image.height);
    if (adjusted || geometryOnly) enhance(canvas, true);
    if (geometryOnly) return { grid: detectPhotoGrid(gridPixels(canvas)) };
    if (adjusted) {
      const grid = await scanRuledPhoto(canvas, adjusted);
      const parsed = grid && AttendifyTimetableParser.parsePhotoGrid(grid);
      return { entries: parsed?.entries ?? [], subjectLegend: parsed?.subjectLegend, timeColumns: parsed?.timeColumns,
        warnings: parsed?.entries.length ? parsed.warnings :
          ['The adjusted grid did not yield readable classes. Check its boundaries or enter classes manually.'],
        modes: ['ocr-grid'] };
    }
    return await scanImage(canvas);
  } finally { image.close(); }
}

self.onmessage = async ({ data }) => {
  let response;
  try {
    response = { result: await scan(data.file, data.grid, data.geometryOnly) };
  } catch (error) {
    response = {
      error: 'Could not read this document on this device. Try a clearer image, or enter the classes manually.',
      retryable: error instanceof OcrError,
    };
  } finally {
    const worker = ocrWorker;
    ocrWorker = null;
    ocrPromise = null;
    // A failed OCR call must not prevent the outer worker from reporting a result.
    try { await worker?.terminate(); } catch (_) { /* Outer worker is also terminated by the caller. */ }
  }
  self.postMessage(response);
};
