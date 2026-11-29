// node --test: helpers of the RR4 line test page (lab/rr4-leitungstest.html, S2 Ground Box P1a).
// The important property: no planned line change passes "DTR aus · RTS an" (state D = chip reset on the
// Espressif USB-Serial/JTAG) unless D is the target.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STATES, stateKey, planSteps, walk, classifyLine, LineSplitter, hasDownloadHint, toHex, visibleText, logRecord, logFileName, VERSION,
} from '../lab/rr4-linetest-core.js';

const BOOLS = [true, false, null];

test('state keys', () => {
  assert.equal(stateKey({ dtr: true, rts: true }), 'A');
  assert.equal(stateKey({ dtr: true, rts: false }), 'B');
  assert.equal(stateKey({ dtr: false, rts: false }), 'C');
  assert.equal(stateKey({ dtr: false, rts: true }), 'D');
  assert.equal(stateKey({ dtr: null, rts: true }), '?');
});

test('no step sequence passes D unless D is the target', () => {
  for (const dtr of BOOLS) for (const rts of BOOLS) {
    const from = { dtr, rts };
    if (stateKey(from) === 'D') continue;                     // already in reset – never planned from there
    for (const to of Object.values(STATES)) {
      const steps = planSteps(from, to);
      // unknown lines: try every real starting value they could have
      const starts = [];
      for (const d of dtr === null ? [true, false] : [dtr]) for (const r of rts === null ? [true, false] : [rts]) starts.push({ dtr: d, rts: r });
      for (const s of starts) {
        if (stateKey(s) === 'D') continue;
        const path = walk(s, steps);
        const end = path.length ? path[path.length - 1] : s;
        assert.equal(stateKey(end), to.key, `from ${JSON.stringify(from)}/${JSON.stringify(s)} to ${to.key}`);
        const inner = path.slice(0, -1).map(stateKey);
        assert.ok(!inner.includes('D'), `intermediate D from ${stateKey(s)} to ${to.key}: ${inner}`);
        if (to.key !== 'D') assert.ok(!path.map(stateKey).includes('D'), `D reached on the way to ${to.key}`);
      }
    }
  }
});

test('typical transitions of the test page', () => {
  assert.deepEqual(planSteps({ dtr: null, rts: null }, STATES.A), [{ line: 'dtr', value: true }, { line: 'rts', value: true }]);
  assert.deepEqual(planSteps(STATES.A, STATES.B), [{ line: 'rts', value: false }]);
  assert.deepEqual(planSteps(STATES.B, STATES.C), [{ line: 'dtr', value: false }]);
  assert.deepEqual(planSteps(STATES.A, STATES.C), [{ line: 'rts', value: false }, { line: 'dtr', value: false }]);   // via B, not via D
  assert.deepEqual(planSteps(STATES.C, STATES.A), [{ line: 'dtr', value: true }, { line: 'rts', value: true }]);    // via B, not via D
  assert.deepEqual(planSteps(STATES.C, STATES.D), [{ line: 'rts', value: true }]);
  assert.deepEqual(planSteps(STATES.D, STATES.C), [{ line: 'rts', value: false }]);
  assert.deepEqual(planSteps(STATES.C, STATES.C), []);
});

test('line classification incl. ESP32 ROM messages', () => {
  assert.equal(classifyLine('[#DAT:id=1,pr=95000]'), 'radio');
  assert.equal(classifyLine('[MAC=1A2B]'), 'reply');
  assert.equal(classifyLine('>0x01120d'), 'ssp');
  assert.equal(classifyLine('ESP-ROM:esp32s3-20210327'), 'rom');
  assert.equal(classifyLine('rst:0x15 (USB_UART_CHIP_RESET),boot:0x8 (SPI_FAST_FLASH_BOOT)'), 'rom');
  assert.equal(classifyLine('rst:0x15 (USB_UART_CHIP_RESET),boot:0x0 (DOWNLOAD(USB/UART0))'), 'download');
  assert.equal(classifyLine('waiting for download'), 'download');
  assert.equal(classifyLine('I (312) app: hello'), 'other');
  assert.ok(hasDownloadHint('...waiting for download'));
});

test('line splitter keeps the unfinished rest', () => {
  const sp = new LineSplitter();
  assert.deepEqual(sp.push('[#DAT:a]\r\n[#DA'), ['[#DAT:a]']);
  assert.equal(sp.rest, '[#DA');
  assert.deepEqual(sp.push('T:b]\n\r\n'), ['[#DAT:b]']);
});

test('hex, visible text and log record', () => {
  const b = Uint8Array.from([0x5b, 0x41, 0x5d, 0x0d, 0x0a, 0x00, 0x09, 0x5c]);
  assert.equal(toHex(b), '5B 41 5D 0D 0A 00 09 5C');
  assert.equal(visibleText(b), '[A]\\r\\n\\x00\\t\\\\');
  const line = logRecord({ t: 1234.6, wall: new Date(2026, 10, 30, 19, 12, 3, 45).getTime(), kind: 'RX', test: 'T2', dtr: true, rts: false, bytes: 3, hex: '5B 41 5D', text: 'a\tb' });
  assert.equal(line, '1.235\t2026-11-30 19:12:03.045\tRX\tT2\t1\t0\t3\t5B 41 5D\ta b');
  assert.equal(logFileName(new Date(2026, 10, 30, 19, 12).getTime()), `RR4-Leitungstest_v${VERSION}_2026-11-30_1912.txt`);
});
