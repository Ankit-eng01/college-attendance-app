const MAX_FILES = 768;
const MAX_XML_BYTES = 16 * 1024 * 1024;
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const xmlName = (node) => node.localName;
function attribute(node, name) {
  return Array.from(node.attributes).find((attr) => attr.localName === name)?.value;
}
function children(node, name) {
  return Array.from(node.children).filter((item) => xmlName(item) === name);
}
function xml(buffer) {
  const source = textDecoder.decode(buffer);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Workbook XML must not contain external definitions.');
  const tree = new DOMParser().parseFromString(source, 'application/xml');
  if (tree.getElementsByTagName('parsererror').length) throw new Error('The workbook XML is malformed.');
  return tree.documentElement;
}
function checksum(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
async function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at) => view.getUint16(at, true);
  const u32 = (at) => view.getUint32(at, true);
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) &&
         (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < 0 || end < bytes.length - 65557 || u16(end + 4) || u16(end + 6)) throw new Error('Invalid Excel ZIP archive.');
  const count = u16(end + 10);
  const endDirectory = u32(end + 16) + u32(end + 12);
  let record = u32(end + 16);
  if (!count || count > MAX_FILES || count !== u16(end + 8) || endDirectory !== end) throw new Error('Unsupported Excel archive directory.');
  const entries = new Map();
  let declared = 0;
  for (let i = 0; i < count; i++) {
    if (record + 46 > end || u32(record) !== 0x02014b50) throw new Error('Invalid Excel archive record.');
    const method = u16(record + 10), flags = u16(record + 8), crc = u32(record + 16);
    const compressed = u32(record + 20), raw = u32(record + 24), offset = u32(record + 42);
    const nameSize = u16(record + 28), next = record + 46 + nameSize + u16(record + 30) + u16(record + 32);
    if (next > end || flags & 1 || ![0, 8].includes(method)) throw new Error('Encrypted or unusual Excel compression is unsupported.');
    const name = textDecoder.decode(bytes.subarray(record + 46, record + 46 + nameSize));
    if (/vbaProject|macroSheets/i.test(name)) throw new Error('Choose a workbook without macros.');
    if (entries.has(name) || name.split('/').includes('..') || offset + 30 > end || u32(offset) !== 0x04034b50) {
      throw new Error('Invalid Excel archive entry.');
    }
    if (u16(offset + 8) !== method || u16(offset + 6) & 1 ||
        textDecoder.decode(bytes.subarray(offset + 30, offset + 30 + u16(offset + 26))) !== name) {
      throw new Error('Inconsistent Excel archive entry.');
    }
    const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
    if (start + compressed > u32(end + 16) || (declared += raw) > MAX_XML_BYTES) throw new Error('The expanded workbook exceeds the local size limit.');
    entries.set(name, { start, compressed, raw, method, crc });
    record = next;
  }
  if (record !== endDirectory) throw new Error('Unexpected Excel archive directory data.');
  return async (name, optional = false) => {
    const entry = entries.get(name);
    if (!entry) {
      if (optional) return null;
      throw new Error('The workbook is missing worksheet data.');
    }
    let result = bytes.subarray(entry.start, entry.start + entry.compressed);
    if (entry.method === 8) {
      const reader = new Blob([result]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      result = new Uint8Array(entry.raw);
      let offset = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (offset + value.length > result.length) throw new Error('Invalid expanded workbook size.');
          result.set(value, offset);
          offset += value.length;
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (offset !== result.length) throw new Error('Incomplete workbook data.');
    }
    if (result.length !== entry.raw || checksum(result) !== entry.crc) throw new Error('Workbook integrity check failed.');
    return xml(result);
  };
}
function sheetPath(target) {
  if (!target || target.includes('\\') || target.includes(':') || target.split('/').includes('..')) return null;
  const value = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
  return /^xl\/(?:[^/]+\/)*[^/]+\.xml$/i.test(value) ? value : null;
}
function cellString(node) {
  return Array.from(node.getElementsByTagNameNS('*', 't'))
    .filter((item) => item.parentElement.localName !== 'rPh').map((item) => item.textContent).join('');
}
function coordinate(value) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value ?? '');
  if (!match) throw new Error('A workbook cell reference is invalid.');
  return [Number(match[2]) - 1,
    [...match[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1];
}
export async function readExcel(bytes) {
  const read = await unzip(bytes);
  const book = await read('xl/workbook.xml');
  const relations = await read('xl/_rels/workbook.xml.rels');
  const shared = await read('xl/sharedStrings.xml', true);
  const strings = shared ? children(shared, 'si').map(cellString) : [];
  const targets = new Map(children(relations, 'Relationship').filter((node) =>
    attribute(node, 'TargetMode') !== 'External' && attribute(node, 'Type')?.endsWith('/worksheet'))
    .map((node) => [attribute(node, 'Id'), sheetPath(attribute(node, 'Target'))]));
  const sheets = children(children(book, 'sheets')[0] ?? book, 'sheet')
    .filter((sheet) => !['hidden', 'veryHidden'].includes(attribute(sheet, 'state')));
  if (!sheets.length || sheets.length > 24) throw new Error('Choose a workbook with 1 to 24 visible sheets.');
  const result = [];
  let rowCount = 0;
  for (const sheet of sheets) {
    const target = targets.get(attribute(sheet, 'id'));
    if (!target) continue;
    const content = await read(target);
    const source = children(content, 'sheetData')[0];
    const rows = [];
    const gridRows = Object.create(null);
    for (const row of source ? children(source, 'row') : []) {
      if (++rowCount > 1200) throw new Error('The workbook exceeds 1,200 populated worksheet lines.');
      const values = [];
      let position;
      for (const cell of children(row, 'c')) {
        const [rowIndex, index] = coordinate(attribute(cell, 'r'));
        if (position !== undefined && position !== rowIndex) throw new Error('Inconsistent worksheet coordinates.');
        position = rowIndex;
        if (index >= 64) throw new Error('The workbook exceeds 64 columns.');
        const value = children(cell, 'v')[0]?.textContent ?? '';
        const type = attribute(cell, 't');
        if (children(cell, 'f').length || type === 'e') values[index] = { unsafe: true };
        else if (type === 'inlineStr') values[index] = cellString(cell);
        else if (type === 's') {
          if (!/^\d+$/.test(value) || strings[Number(value)] === undefined) throw new Error('A workbook shared string is invalid.');
          values[index] = strings[Number(value)];
        } else if (!type || type === 'n') values[index] = value ? Number(value) : '';
        else values[index] = value;
      }
      if (values.some((value) => value !== '' && value !== undefined)) {
        if (Object.hasOwn(gridRows, position)) throw new Error('Repeated worksheet row.');
        gridRows[position] = values;
        rows.push(values);
      }
    }
    const merged = children(children(content, 'mergeCells')[0] ?? content, 'mergeCell');
    if (merged.length > 1600) throw new Error('The workbook exceeds the merged-cell limit.');
    const merges = merged.map(node => {
      const [first, last, extra] = (attribute(node, 'ref') ?? '').split(':');
      const [r1, c1] = coordinate(first), [r2, c2] = coordinate(last);
      if (extra || r2 < r1 || c2 < c1) throw new Error('Invalid worksheet merge.');
      return {r1, c1, r2, c2};
    });
    if (rows.length) result.push({ name: attribute(sheet, 'name') || 'Worksheet', rows, grid: {rows: gridRows, merges} });
  }
  if (!result.length) throw new Error('No readable worksheet was found.');
  return result;
}
