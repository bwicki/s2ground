// Playwright check of the RR4 line test page (lab/rr4-leitungstest.html) against a simulated RR4:
// a fake navigator.serial whose port records every DTR/RTS change, answers "about"/"mac", sends radio
// lines while the "sonde" is on and reacts to state D (DTR off, RTS on) like an ESP32 USB-Serial/JTAG.
// Runs all seven tests three times (RR4 restarts on the same port / re-enumerates / hangs in download
// mode) with a fake clock, checks the signal sequence and the saved log file, writes screenshots.
// Run: node tests/lab-rr4-smoke.mjs   (env PLAYWRIGHT_MODULE=/path/to/playwright)
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(new URL('..', import.meta.url).pathname);
const shots = path.resolve(new URL('./shots', import.meta.url).pathname);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try { const data = await readFile(path.join(root, p)); res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' }); res.end(data); }
  catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(shots, { recursive: true });

// ---- the simulated RR4 (runs inside the page before its scripts) ----------------------------------------
function mockSerial(mode) {
  const M = window.__mock = { mode, states: [], tx: [], resets: 0, opens: 0, sonde: false };
  const enc = new TextEncoder();
  class MockPort extends EventTarget {
    constructor() { super(); this.readable = null; this.writable = null; this.dtr = null; this.rts = null; this.ctrl = null; this.iv = null; this.dead = false; }
    getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; }
    async open() {
      if (this.dead) throw new DOMException('Failed to open serial port.', 'NetworkError');
      if (this.readable) throw new DOMException('The port is already open.', 'InvalidStateError');
      M.opens += 1; this.dtr = true; this.rts = true; M.states.push('open:11');
      this.readable = new ReadableStream({ start: (c) => { this.ctrl = c; } });
      this.writable = new WritableStream({ write: (chunk) => this.onTx(chunk) });
      this.iv = setInterval(() => { if (M.sonde && !this.hung) this.emit('[#DAT:id=12345,pr=95210,te=4.8,hu=61,lat=47.4,lon=8.5]\r\n'); }, 1000);
    }
    async close() { clearInterval(this.iv); this.readable = null; this.writable = null; this.ctrl = null; }
    async setSignals(s) {
      if (!this.readable) throw new DOMException('The port is closed.', 'InvalidStateError');
      if ('dataTerminalReady' in s) this.dtr = s.dataTerminalReady;
      if ('requestToSend' in s) this.rts = s.requestToSend;
      const k = `${this.dtr ? 1 : 0}${this.rts ? 1 : 0}`;
      M.states.push(k);
      if (k === '01') this.reset();
    }
    emit(str) { if (this.ctrl) this.ctrl.enqueue(enc.encode(str)); }
    onTx(chunk) {
      const t = new TextDecoder().decode(chunk); M.tx.push(t);
      if (this.hung) return;
      if (t.startsWith('about')) setTimeout(() => this.emit('[about="Sparv RR4 hw=4, fw=6.2, prot=6"]\r\n'), 40);
      if (t.startsWith('mac')) setTimeout(() => this.emit('[MAC=7C2B4E11]\r\n'), 40);
    }
    fire(type) { const ev = new Event(type); Object.defineProperty(ev, 'target', { value: this }); serial.dispatchEvent(ev); }
    reset() {
      M.resets += 1;
      if (M.mode === 'reenum') {
        setTimeout(() => {
          clearInterval(this.iv);
          try { this.ctrl && this.ctrl.error(new DOMException('The device has been lost.', 'NetworkError')); } catch { /* */ }
          this.readable = null; this.writable = null; this.ctrl = null; this.dead = true;
          this.fire('disconnect');
          setTimeout(() => { this.dead = false; this.fire('connect'); setTimeout(() => this.emit('I (210) RR4: boot ok\r\n'), 400); }, 1500);
        }, 20);
      } else if (M.mode === 'download') {
        this.hung = true;
        setTimeout(() => this.emit('ESP-ROM:esp32s3-20210327\r\nBuild:Mar 27 2021\r\nrst:0x15 (USB_UART_CHIP_RESET),boot:0x0 (DOWNLOAD(USB/UART0))\r\nwaiting for download\r\n'), 200);
      } else {
        setTimeout(() => this.emit('ESP-ROM:esp32s3-20210327\r\nBuild:Mar 27 2021\r\nrst:0x15 (USB_UART_CHIP_RESET),boot:0x8 (SPI_FAST_FLASH_BOOT)\r\nI (180) RR4: boot ok\r\n'), 200);
      }
    }
  }
  const port = new MockPort();
  const serial = new EventTarget();
  serial.requestPort = async () => port;
  serial.getPorts = async () => [port];
  Object.defineProperty(navigator, 'serial', { value: serial, configurable: true });
}

const browser = await chromium.launch();
const errors = [];
const DUR = { T1: 30, T2: 120, T3: 30, T4: 30, T5: 35, T6: 180, T7: 47 };

async function runAll(mode) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 1000 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${mode} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_|fonts/.test(m.text())) errors.push(`${mode} console: ${m.text()}`); });
  await page.clock.install({ time: new Date('2026-11-30T19:00:00+01:00') });
  await page.addInitScript(mockSerial, mode);
  await page.goto(`${base}/lab/rr4-leitungstest.html`);
  await page.clock.runFor(500);
  if (mode === 'stay') await page.screenshot({ path: path.join(shots, 'lab-rr4-0-start.png'), fullPage: true });

  assert.ok(await page.locator('#btnConnect').isDisabled(), 'connect must wait for the checklist');
  for (const b of await page.locator('[data-prep]').all()) await b.check();
  assert.ok(await page.locator('#btnConnect').isEnabled());
  await page.click('#btnConnect');
  await page.clock.runFor(1000);
  assert.match(await page.locator('#stateVal').textContent(), /^A /);

  for (const id of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']) {
    const card = page.locator(`[data-test="${id}"]`);
    if (id === 'T7') {
      await card.locator('[data-act="confirm"]').click();
      await page.clock.runFor(100);
      if (mode === 'stay') await page.screenshot({ path: path.join(shots, 'lab-rr4-7-confirm.png') });
    }
    if (id === 'T7') await page.evaluate(() => { window.__mock.t7start = window.__mock.states.length; });
    await card.locator('[data-act="go"]').click();
    if (id === 'T2') { await page.clock.runFor(3000); await page.evaluate(() => { window.__mock.sonde = true; }); }
    if (id === 'T2' && mode === 'stay') { await page.clock.runFor(20000); await page.screenshot({ path: path.join(shots, 'lab-rr4-2-running.png'), fullPage: true }); }
    await page.clock.runFor((DUR[id] + 6) * 1000);
    await card.locator('.t-result').waitFor({ timeout: 2000 });
    await card.locator('[data-act="obs"][data-v="normal"]').click();
  }
  await page.clock.runFor(500);
  await page.fill('#notes', 'Testlauf mit simuliertem RR4');
  if (mode !== 'download') await page.screenshot({ path: path.join(shots, `lab-rr4-9-end-${mode}.png`), fullPage: true });

  const M = await page.evaluate(() => window.__mock);
  // 1) D ('01') only inside test 7
  const before = M.states.slice(0, M.t7start);
  assert.ok(!before.includes('01'), `state D before test 7: ${before.join(' ')}`);
  assert.equal(M.resets, 1, 'exactly one reset (test 7)');
  // 2) only the two read-only queries were sent
  assert.deepEqual([...new Set(M.tx)].sort(), ['about\r\n', 'mac\r\n']);

  // 3) the saved file
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnSave')]);
  const file = await readFile(await dl.path(), 'utf8');
  await page.clock.runFor(200);
  assert.equal(await page.locator('#saveHint').textContent(), '', 'saved hint cleared after saving');
  assert.match(dl.suggestedFilename(), /^RR4-Leitungstest_v1\.0_2026-11-30_19\d\d\.txt$/);
  assert.match(file, /^# RR4-Leitungstest v1\.0/);
  assert.match(file, /\nt_s\tzeit\tart\ttest\tdtr\trts\tbytes\thex\ttext\n/);
  assert.match(file, /\tRX\tT2\t1\t1\t\d+\t5B 23 44 41 54/);
  assert.match(file, /\tTX\tT5\t0\t0\t7\t61 62 6F 75 74 0D 0A\tabout\\r\\n/);
  assert.match(file, /Antwort auf about \(Zustand C\): \[about="Sparv RR4/);
  assert.match(file, /# Bemerkungen: Testlauf mit simuliertem RR4/);
  const t7 = file.split('\n').find((l) => l.startsWith('# Test 7'));
  const t1 = file.split('\n').find((l) => l.startsWith('# Test 1'));
  const t2 = file.split('\n').find((l) => l.startsWith('# Test 2'));
  console.log(`--- ${mode}\n${t1}\n${t2}\n${t7}`);
  assert.match(t1, /Funk 0/);
  assert.match(t2, /Funk (1\d\d|9\d)/);
  if (mode === 'stay') assert.match(t7, /Neustart: Startmeldung/);
  if (mode === 'reenum') { assert.match(t7, /USB 1× getrennt/); assert.equal(M.opens, 2, 'reopened automatically'); assert.match(file, /Port geöffnet \(automatisch nach Wiederanmeldung\)/); }
  if (mode === 'download') {
    assert.match(t7, /Neustart: Download-Modus/);
    assert.match(await page.locator('#msgs').textContent(), /Download-Modus erkannt/);
    await page.screenshot({ path: path.join(shots, 'lab-rr4-9-end-download.png'), fullPage: true });
  }
  // 4) closing goes to the rest state C first
  await page.click('#btnClose');
  await page.clock.runFor(1000);
  const M2 = await page.evaluate(() => window.__mock);
  if (mode !== 'download') assert.equal(M2.states[M2.states.length - 1], '00');
  await ctx.close();
}

try {
  for (const mode of ['stay', 'reenum', 'download']) await runAll(mode);
  assert.deepEqual(errors, []);
  console.log('lab-rr4-smoke: OK');
} finally {
  await browser.close();
  server.close();
}
