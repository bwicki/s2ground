// RR4-Leitungstest (S2 Ground Box, Phase P1a) – pure helpers, no DOM and no Web Serial, so the node
// tests can check them. The page itself is lab/rr4-linetest.js.
//
// Background (docs/protocol/ssp-windsond-protocol.md §1.1, Konzept S2 Ground Box v0.3, Risiko 1):
// the RR4 enumerates as the Espressif USB-Serial/JTAG (VID 303A, PID 1001). On that interface the host's
// DTR/RTS lines drive the chip's reset and boot-mode logic (the sequence esptool uses):
//   DTR off + RTS on  -> chip reset (state D)
//   DTR on  + RTS off -> download mode armed for the next reset (state B; harmless on its own)
// Chrome on Windows changes DTR and RTS one after the other, never both at once, so every change is
// planned as single-line steps whose intermediate state is never D unless D is the target.

export const VERSION = '1.0';

export const STATES = {
  A: { key: 'A', dtr: true, rts: true, label: 'DTR an · RTS an' },
  B: { key: 'B', dtr: true, rts: false, label: 'DTR an · RTS aus' },
  C: { key: 'C', dtr: false, rts: false, label: 'DTR aus · RTS aus' },
  D: { key: 'D', dtr: false, rts: true, label: 'DTR aus · RTS an' },
};

/** State key for a dtr/rts pair; '?' while a line is unknown (just after opening the port). */
export function stateKey(s) {
  if (!s || s.dtr === null || s.dtr === undefined || s.rts === null || s.rts === undefined) return '?';
  if (s.dtr && s.rts) return 'A';
  if (s.dtr && !s.rts) return 'B';
  if (!s.dtr && !s.rts) return 'C';
  return 'D';
}

export const isReset = (s) => stateKey(s) === 'D';

/**
 * Single-line steps from `from` to state `to` (a STATES entry). `from` may have unknown lines (null):
 * then the line that can never produce D is changed first (DTR on before RTS, or RTS off before DTR).
 * Returns [{ line: 'dtr'|'rts', value: boolean }]. No intermediate state is D.
 */
export function planSteps(from, to) {
  const f = { dtr: from ? from.dtr ?? null : null, rts: from ? from.rts ?? null : null };
  const steps = [];
  const known = f.dtr !== null && f.rts !== null;
  if (!known) {
    // DTR on can never give D; RTS off can never give D. Do that line first, then the other one.
    if (to.dtr) { steps.push({ line: 'dtr', value: true }); steps.push({ line: 'rts', value: to.rts }); }
    else { steps.push({ line: 'rts', value: false }); steps.push({ line: 'dtr', value: false }); if (to.rts) steps.push({ line: 'rts', value: true }); }
    return steps;
  }
  const dDiff = f.dtr !== to.dtr, rDiff = f.rts !== to.rts;
  if (!dDiff && !rDiff) return steps;
  if (dDiff && !rDiff) return [{ line: 'dtr', value: to.dtr }];
  if (!dDiff && rDiff) return [{ line: 'rts', value: to.rts }];
  // both lines change: pick the order whose intermediate state is not D
  const dtrFirst = { dtr: to.dtr, rts: f.rts };
  if (!isReset(dtrFirst)) return [{ line: 'dtr', value: to.dtr }, { line: 'rts', value: to.rts }];
  return [{ line: 'rts', value: to.rts }, { line: 'dtr', value: to.dtr }];
}

/** Apply steps to a state and return every state passed through (for the log and the tests). */
export function walk(from, steps) {
  const out = []; let s = { ...from };
  for (const st of steps) { s = { ...s, [st.line]: st.value }; out.push({ ...s }); }
  return out;
}

// ---- received data -----------------------------------------------------------------------------------

const ROM_RE = /ESP-ROM|rst:0x[0-9a-f]+|boot:0x[0-9a-f]+/i;
const DL_RE = /waiting for download|DOWNLOAD\((USB|UART)/i;

/** Kind of one received line (spec §1.2) plus the ESP32 ROM boot messages. */
export function classifyLine(line) {
  const t = String(line).replace(/^[\s>\0]+/, '');
  if (DL_RE.test(t)) return 'download';
  if (ROM_RE.test(t)) return 'rom';
  if (/^0x[0-9a-f]/i.test(t)) return 'ssp';
  if (t.startsWith('[#')) return 'radio';
  if (t.startsWith('[')) return 'reply';
  if (t === '') return 'empty';
  return 'other';
}

/** Splits incoming text into complete lines; keeps the unfinished rest. */
export class LineSplitter {
  constructor() { this.buf = ''; }
  push(text) {
    this.buf += text;
    if (this.buf.length > 65536) this.buf = this.buf.slice(-4096);
    const lines = [];
    let i;
    while ((i = this.buf.search(/[\r\n]/)) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (line.trim() !== '') lines.push(line);
    }
    return lines;
  }
  /** Text not yet ended by a newline (the ROM prints "waiting for download" without a final newline). */
  get rest() { return this.buf; }
}

export const hasDownloadHint = (text) => DL_RE.test(text);
export const hasRomHint = (text) => ROM_RE.test(text);

/** Bytes as "5B 23 44 41". */
export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

/** Latin-1 text with control characters made visible: \r \n \t, other ones as \xNN. */
export function visibleText(bytes) {
  let s = '';
  for (const b of bytes) {
    if (b === 0x0d) s += '\\r';
    else if (b === 0x0a) s += '\\n';
    else if (b === 0x09) s += '\\t';
    else if (b === 0x5c) s += '\\\\';
    else if (b < 0x20 || b === 0x7f) s += `\\x${b.toString(16).toUpperCase().padStart(2, '0')}`;
    else s += String.fromCharCode(b);
  }
  return s;
}

/** Text as it would be read by a line splitter (latin-1, nothing escaped). */
export function latin1(bytes) { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return s; }

// ---- log file ---------------------------------------------------------------------------------------

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** "2026-11-30 19:12:03.123" in local time. */
export function localStamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** "RR4-Leitungstest_v1.0_2026-11-30_1912.txt" */
export function logFileName(ms) {
  const d = new Date(ms);
  return `RR4-Leitungstest_v${VERSION}_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.txt`;
}

export const LOG_COLUMNS = ['t_s', 'zeit', 'art', 'test', 'dtr', 'rts', 'bytes', 'hex', 'text'];

/** One tab-separated log line; tabs and newlines inside the text are already escaped by visibleText. */
export function logRecord(r) {
  const yn = (v) => (v === null || v === undefined ? '?' : v ? '1' : '0');
  const clean = (v) => String(v ?? '').replace(/[\t\r\n]/g, ' ');
  return [
    (r.t / 1000).toFixed(3), localStamp(r.wall), r.kind, r.test || '-', yn(r.dtr), yn(r.rts),
    r.bytes ?? '', r.hex ?? '', clean(r.text),
  ].join('\t');
}
