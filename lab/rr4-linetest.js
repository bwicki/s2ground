// RR4-Leitungstest (S2 Ground Box, Phase P1a): opens the RR4 over Web Serial, sets the control lines
// DTR/RTS state by state and records everything that arrives (hex + text, timestamps).
//
// Safety rules of this page (Balthasar, 29.11.2026):
// * nothing is ever written to the RR4's flash, no flash or bootloader command is sent;
// * the page only sets DTR/RTS and reads – the single exception is test 5, which sends the two
//   read-only text queries "about" and "mac" (ALLOWED_TX, nothing else can be sent);
// * every test runs on its own button, with a plain-language note on what can happen before it.

import { esc, html, onAct, banner, copyText } from '../src/util/dom.js';
import { fmtInt } from '../src/util/format.js';
import {
  VERSION, STATES, stateKey, planSteps, classifyLine, LineSplitter, hasDownloadHint, hasRomHint,
  toHex, visibleText, latin1, localStamp, logFileName, LOG_COLUMNS, logRecord,
} from './rr4-linetest-core.js';

const FILTER = { usbVendorId: 0x303a, usbProductId: 0x1001 };   // Espressif USB-Serial/JTAG (Messung P0)
const ALLOWED_TX = new Set(['about', 'mac']);                   // read-only queries, spec §5.1
const VIEW_MAX = 1000;
const T0 = performance.now();
const now = () => performance.now() - T0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (id) => document.getElementById(id);

const S = {
  port: null, reader: null, open: false, closing: false, readDone: null, session: 0, dlFlagged: false, confirm: null, lastNotes: '',
  lines: { dtr: null, rts: null },
  info: null,
  log: [], saved: true,
  view: [], viewDirty: false,
  splitter: new LineSplitter(),
  rxBytes: 0, lastRxT: null,
  test: null, results: {}, obs: {},
  awaitReply: null,
  msgs: [],
};

// ---- log --------------------------------------------------------------------------------------------

function rec(kind, o = {}) {
  const r = { t: now(), wall: Date.now(), kind, test: S.test ? S.test.def.id : null, dtr: S.lines.dtr, rts: S.lines.rts, ...o };
  S.log.push(r);
  if (kind === 'RX' || kind === 'TX' || kind === 'OBS') S.saved = false;   // new data since the last «Protokoll speichern»
  const time = localStamp(r.wall).slice(11);
  const rel = (r.t / 1000).toFixed(3).padStart(8);
  const io = kind === 'RX' || kind === 'TX';
  S.view.push({ kind, head: `${time} ${rel}  ${kind.padEnd(4)} ${io ? `${String(r.bytes).padStart(4)} B  ${r.text}` : r.text || ''}`, hex: io ? r.hex : '' });
  if (S.view.length > VIEW_MAX) S.view.splice(0, S.view.length - VIEW_MAX);
  if (!S.viewDirty) { S.viewDirty = true; requestAnimationFrame(renderLog); }
  return r;
}

function renderLog() {
  S.viewDirty = false;
  const el = $('log');
  el.innerHTML = S.view.map((v) => `<span class="e ${v.kind}">${esc(v.head)}${v.hex ? `<span class="x">${esc(v.hex)}</span>` : ''}</span>`).join('');
  if ($('autoScroll').checked) el.scrollTop = el.scrollHeight;
}

/** Persistent message (never removed by itself; text can be selected and copied). */
function msg(level, title, sub = '', steps = []) {
  const stamp = localStamp(Date.now()).slice(11, 19);
  S.msgs.unshift({ stamp, level, title, sub, steps });
  rec(level === 'bad' ? 'ERR' : 'INFO', { text: `${title}${sub ? ` – ${sub}` : ''}` });
  const box = $('msgs');
  box.innerHTML = S.msgs.map((m) => banner({
    level: m.level, title: `${esc(m.stamp)} · ${esc(m.title)}`, sub: esc(m.sub), steps: m.steps.map(esc),
  })).join('');
}

// ---- serial port --------------------------------------------------------------------------------------

function lineName(line) { return line === 'dtr' ? 'DTR' : 'RTS'; }

/** Moves the lines to `target` in single-line steps that never pass "DTR aus · RTS an" by accident. */
async function setState(target, why) {
  if (!S.open || !S.port) throw new Error('Port ist nicht offen');
  const steps = planSteps(S.lines, target);
  for (const st of steps) {
    const sig = st.line === 'dtr' ? { dataTerminalReady: st.value } : { requestToSend: st.value };
    await S.port.setSignals(sig);
    S.lines[st.line] = st.value;
    rec('SIG', { text: `${lineName(st.line)} ${st.value ? 'an' : 'aus'} → Zustand ${stateKey(S.lines)}${why ? ` (${why})` : ''}` });
    renderConn();
    await sleep(60);
  }
  if (!steps.length) rec('SIG', { text: `Zustand ${stateKey(S.lines)} bleibt${why ? ` (${why})` : ''}` });
}

const OPEN_OPTS = { baudRate: 38400, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', bufferSize: 16384 };

async function openPort(port, how) {
  S.closing = false;
  try { await port.open(OPEN_OPTS); }
  catch (e) {
    if (e.name !== 'InvalidStateError') throw e;          // still open from before the USB loss
    try { await port.close(); } catch { /* ignore */ }
    await port.open(OPEN_OPTS);
  }
  S.session += 1;
  S.port = port; S.open = true; S.lines = { dtr: null, rts: null }; S.splitter = new LineSplitter(); S.dlFlagged = false;
  const i = port.getInfo ? port.getInfo() : {};
  S.info = { vid: i.usbVendorId, pid: i.usbProductId };
  rec('EVT', { text: `Port geöffnet (${how}) · VID ${hex4(S.info.vid)} PID ${hex4(S.info.pid)} · 38400 8N1` });
  S.readDone = readLoop(port, S.session);
  // Chrome sets both lines itself when opening (probably both on). Make that state known: DTR on first,
  // then RTS on – from any state that is not already a reset this never passes "DTR aus · RTS an".
  await setState(STATES.A, 'Grundzustand nach dem Öffnen');
  renderConn(); renderTests();
}

const hex4 = (n) => (typeof n === 'number' ? n.toString(16).toUpperCase().padStart(4, '0') : '????');

async function readLoop(port, session) {
  const NONFATAL = ['BufferOverrunError', 'FramingError', 'ParityError', 'BreakError'];
  while (port.readable) {
    let reader;
    try { reader = port.readable.getReader(); } catch { break; }
    S.reader = reader;
    let fatal = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) { fatal = true; break; }
        if (value && value.length) onRx(value);
      }
    } catch (e) {
      if (!S.closing) rec('ERR', { text: `Lesefehler ${e.name}: ${e.message}` });
      fatal = !NONFATAL.includes(e.name);
    } finally {
      try { reader.releaseLock(); } catch { /* already released */ }
      S.reader = null;
    }
    if (fatal || S.closing) break;
  }
  // the port was lost (USB gone) – only act if no newer session has opened the port meanwhile
  if (!S.closing && S.session === session) {
    const wasOpen = S.open;
    S.open = false; S.lines = { dtr: null, rts: null };
    if (wasOpen) rec('EVT', { text: 'Lesestrom beendet (Port verloren)' });
    try { await port.close(); } catch { /* the device is gone */ }
    renderConn(); renderTests();
  }
}

function onRx(bytes) {
  const t = now();
  S.rxBytes += bytes.length;
  rec('RX', { bytes: bytes.length, hex: toHex(bytes), text: visibleText(bytes) });
  const st = S.test && S.test.stats;
  if (st) {
    const gap = t - (st.lastRx ?? st.startT);
    if (gap > st.maxGap) st.maxGap = gap;
    st.lastRx = t; if (st.firstRx === null) st.firstRx = t;
    st.bytes += bytes.length;
  }
  S.lastRxT = t;
  for (const line of S.splitter.push(latin1(bytes))) onLine(line);
  // the ROM's "waiting for download" may come without a final newline
  if (hasDownloadHint(S.splitter.rest)) flagDownload(S.splitter.rest);
  renderConn();
}

function onLine(line) {
  const kind = classifyLine(line);
  const st = S.test && S.test.stats;
  if (st) st.kinds[kind] = (st.kinds[kind] || 0) + 1;
  if (kind === 'download') flagDownload(line);
  else if (kind === 'rom' || hasRomHint(line)) flagRom(line);
  if (kind === 'reply' && S.awaitReply) { const r = S.awaitReply; S.awaitReply = null; r(line); }
}

function flagRom(line) {
  const st = S.test && S.test.stats;
  if (st) { if (st.rom) return; st.rom = true; }
  else { if (S.romT !== undefined && now() - S.romT < 5000) return; S.romT = now(); }   // one boot prints several ROM lines
  msg('warn', 'Startmeldung des ESP32 erkannt', `Der RR4 hat neu gestartet. Zeile: ${line.slice(0, 120)}`);
}
function flagDownload(text) {
  const st = S.test && S.test.stats;
  if (st) { if (st.download) return; st.download = true; }
  else if (S.dlFlagged) return;
  S.dlFlagged = true;
  msg('bad', 'Download-Modus erkannt', `Der RR4 wartet auf eine Firmware und empfängt nichts. Die Seite schickt keine Befehle; das ist harmlos. Meldung: ${String(text).trim().slice(0, 120)}`,
    ['USB-Kabel am Laptop abziehen.', 'RR4 ausschalten, 5 Sekunden warten, wieder einschalten.', 'Kabel einstecken und «Wieder verbinden» drücken.']);
}

async function closePort() {
  if (!S.port) return;
  const port = S.port;
  if (S.open) {
    // into the rest state first (RTS off, then DTR off), so closing changes no line any more
    try { await setState(STATES.C, 'vor dem Schliessen'); } catch (e) { rec('ERR', { text: `Ruhezustand nicht gesetzt: ${e.message}` }); }
  }
  S.closing = true; S.open = false;
  try { if (S.reader) await S.reader.cancel(); } catch { /* ignore */ }
  try { await S.readDone; } catch { /* ignore */ }
  try { await port.close(); } catch { /* ignore */ }
  rec('EVT', { text: 'Port geschlossen' });
  S.lines = { dtr: null, rts: null };
  renderConn(); renderTests();
}

async function reconnect(reason) {
  const ports = await navigator.serial.getPorts();
  const port = ports.find((p) => { const i = p.getInfo(); return i.usbVendorId === FILTER.usbVendorId && i.usbProductId === FILTER.usbProductId; });
  if (!port) { msg('warn', 'RR4 nicht gefunden', 'Ist das USB-Kabel eingesteckt und der RR4 eingeschaltet? Sonst «RR4 wählen und öffnen» oben noch einmal drücken.'); return false; }
  await openPort(port, reason);
  return true;
}

function setupUsbEvents() {
  const isRR4 = (port) => { const i = port.getInfo(); return i.usbVendorId === FILTER.usbVendorId && i.usbProductId === FILTER.usbProductId; };
  navigator.serial.addEventListener('disconnect', (e) => {
    const port = e.target;
    if (!S.port || (port !== S.port && !isRR4(port))) return;
    S.open = false; S.lines = { dtr: null, rts: null };
    if (S.test) S.test.stats.disconnects += 1;
    rec('EVT', { text: 'USB getrennt: Der RR4 hat sich am Laptop abgemeldet' });
    msg('warn', 'RR4 hat sich am USB abgemeldet', S.test ? 'Das passiert bei einem Neustart des RR4 oder wenn das Kabel gezogen wurde. Kommt er zurück, öffnet die Seite den Port selbst neu.' : 'Kabel eingesteckt und RR4 eingeschaltet? Dann «Wieder verbinden».');
    renderConn(); renderTests();
  });
  navigator.serial.addEventListener('connect', async (e) => {
    const port = e.target;
    if (!isRR4(port)) return;
    if (S.test) S.test.stats.reconnects += 1;
    rec('EVT', { text: 'USB angemeldet: Der RR4 ist wieder da' });
    if (S.test && !S.open) {
      try { await sleep(300); await openPort(port, 'automatisch nach Wiederanmeldung'); }
      catch (err) { msg('bad', 'Port nicht wieder geöffnet', `${err.name}: ${err.message}. Bitte «Wieder verbinden».`); }
    } else if (!S.open) {
      msg('info', 'RR4 ist wieder angeschlossen', 'Drücke «Wieder verbinden».');
    }
    renderConn();
  });
}

/** Sends one of the allowed read-only queries ("about", "mac") with CR LF; nothing else can be sent. */
async function sendQuery(cmd) {
  if (!ALLOWED_TX.has(cmd)) throw new Error(`Befehl «${cmd}» ist auf dieser Seite gesperrt`);
  if (!S.open) throw new Error('Port ist nicht offen');
  const bytes = new TextEncoder().encode(`${cmd}\r\n`);
  const w = S.port.writable.getWriter();
  try { await w.write(bytes); } finally { w.releaseLock(); }
  if (S.test) S.test.stats.tx += 1;
  rec('TX', { bytes: bytes.length, hex: toHex(bytes), text: visibleText(bytes) });
}

function waitReply(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { if (S.awaitReply === done) S.awaitReply = null; resolve(null); }, ms);
    const done = (line) => { clearTimeout(timer); resolve(line); };
    S.awaitReply = done;
  });
}

// ---- tests --------------------------------------------------------------------------------------------

/** Waits `sec` seconds (or until «Abbrechen») while the read loop collects data. */
function observe(sec) {
  return new Promise((resolve) => {
    const end = performance.now() + sec * 1000;
    const tick = () => {
      if (!S.test) { clearInterval(iv); resolve(); return; }
      S.test.left = Math.max(0, end - performance.now());
      renderRunning();
      if (S.test.left <= 0 || S.test.abort) { clearInterval(iv); resolve(); }
    };
    const iv = setInterval(tick, 250);
    tick();
  });
}

async function queryPair(label) {
  const out = {};
  for (const cmd of ['about', 'mac']) {
    const wait = waitReply(2000);
    await sendQuery(cmd);
    const reply = await wait;
    out[cmd] = reply;
    rec('EVT', { text: `Antwort auf ${cmd} (${label}): ${reply === null ? 'keine innert 2 s' : reply}` });
    await sleep(300);
  }
  return out;
}

const TESTS = [
  {
    id: 'T1', n: 1, title: 'Mitlesen ohne Sonde', state: 'A', dur: 30,
    does: 'Stellt Zustand A ein (DTR an, RTS an; so öffnet Chrome den Port) und liest 30 Sekunden mit. Sendet nichts.',
    before: 'Die S2 bleibt ausgeschaltet.',
    risk: 'Nichts Besonderes erwartet. Kommt gar nichts an, ist das auch ein Ergebnis.',
    asks: 'Sendet der RR4 von sich aus etwas, solange keine Sonde funkt?',
    run: async () => { await setState(STATES.A, 'Test 1'); await observe(30); },
  },
  {
    id: 'T2', n: 2, title: 'Mitlesen mit Sonde', state: 'A', dur: 120,
    does: 'Bleibt in Zustand A und liest 2 Minuten mit. Sendet nichts.',
    before: 'Drücke «Test 2 starten» und schalte gleich danach die S2 ein. Sie bleibt neben dem RR4 liegen.',
    risk: 'Nichts Besonderes erwartet. Die S2 braucht etwas Zeit, bis sie funkt. Kommen keine Funkmeldungen («[#…»), hältst Du das unten fest.',
    asks: 'Liefert der RR4 Funkmeldungen der Sonde, ohne dass der Laptop ihn anspricht?',
    run: async () => { await setState(STATES.A, 'Test 2'); msg('info', 'Jetzt die S2 einschalten', 'Die Seite liest 2 Minuten mit.'); await observe(120); },
  },
  {
    id: 'T3', n: 3, title: 'Zustand B: DTR an, RTS aus (wie Windsond)', state: 'B', dur: 30,
    does: 'Schaltet RTS aus, DTR bleibt an. Liest 30 Sekunden mit. So setzt Windsond die Leitungen voraussichtlich (RTS aus laut Protokollspezifikation, DTR an als Vorgabe beim Öffnen).',
    before: 'Die S2 bleibt eingeschaltet.',
    risk: 'Kein Neustart erwartet. Beim ESP32 merkt dieser Zustand nur den Download-Modus für einen späteren Neustart vor; ausgelöst wird nichts.',
    asks: 'Läuft der Datenfluss in diesem Zustand normal weiter?',
    run: async () => { await setState(STATES.B, 'Test 3'); await observe(30); },
  },
  {
    id: 'T4', n: 4, title: 'Zustand C: DTR aus, RTS aus (Ruhezustand)', state: 'C', dur: 30,
    does: 'Schaltet DTR aus. Liest 30 Sekunden mit.',
    before: 'Die S2 bleibt eingeschaltet.',
    risk: 'Kein Neustart erwartet. So steht der RR4 voraussichtlich an der Brücke, wenn deren Firmware die Leitungen gar nicht setzt.',
    asks: 'Sendet der RR4 auch, wenn DTR aus ist?',
    run: async () => { await setState(STATES.C, 'Test 4'); await observe(30); },
  },
  {
    id: 'T5', n: 5, title: 'Abfragen «about» und «mac»', state: 'C (sonst B)', dur: 35,
    does: 'Sendet die zwei Abfragen «about» (Gerät und Firmware) und «mac» (Kennnummer des RR4). Antwortet der RR4 im Zustand C nicht, wiederholt die Seite beides im Zustand B. Danach 30 Sekunden mitlesen.',
    before: 'Die S2 bleibt eingeschaltet.',
    risk: 'Beide Befehle lesen nur (Protokollspezifikation, Abschnitt 5.1). Kein Einstellbefehl, kein Flash- oder Bootloader-Befehl. Andere Befehle kann die Seite gar nicht senden.',
    asks: 'Antwortet der RR4? Ändert sich danach der Datenfluss?',
    run: async () => {
      await setState(STATES.C, 'Test 5');
      let r = await queryPair('Zustand C');
      S.test.stats.replies = { C: r };
      if (r.about === null && r.mac === null) {
        await setState(STATES.B, 'Test 5, keine Antwort in C');
        r = await queryPair('Zustand B');
        S.test.stats.replies.B = r;
      }
      await observe(30);
    },
  },
  {
    id: 'T6', n: 6, title: 'Dauerlauf ohne Ansprache', state: 'wie vorher', dur: 180,
    does: 'Lässt die Leitungen, wie sie sind, sendet nichts und liest 3 Minuten mit. Du kannst früher abbrechen.',
    before: 'Die S2 bleibt eingeschaltet.',
    risk: 'Nichts erwartet.',
    asks: 'Braucht es ein Keep-alive? Liefert der RR4 weiter Daten, wenn der Laptop minutenlang schweigt?',
    run: async () => { rec('SIG', { text: `Zustand ${stateKey(S.lines)} bleibt (Test 6)` }); await observe(180); },
  },
  {
    id: 'T7', n: 7, title: 'Neustart-Test: DTR aus, RTS an', state: 'D', dur: 47, risky: true,
    does: 'Stellt Zustand C ein, wartet 1 Sekunde, schaltet RTS für 0.25 Sekunden an (Zustand D) und wieder aus. Danach 45 Sekunden mitlesen. Meldet sich der RR4 am USB ab und wieder an, öffnet die Seite den Port selbst neu.',
    before: 'Die S2 bleibt eingeschaltet. Schau während des Tests auf die LEDs des RR4.',
    risk: 'Der RR4 startet dabei voraussichtlich neu. Er kann auch im Download-Modus hängen bleiben: Das ist harmlos, weil die Seite keine Befehle schickt, er empfängt dann aber nichts mehr. Zurückholen wie im Kasten «RR4 zurückholen».',
    asks: 'Löst Zustand D wirklich einen Neustart aus? Dann muss die Brücke ihn vermeiden.',
    run: async () => {
      await setState(STATES.C, 'Test 7, Ausgangslage');
      await sleep(1000);
      await setState(STATES.D, 'Test 7, Neustart-Puls');
      await sleep(250);
      try { await setState(STATES.C, 'Test 7, Puls Ende'); }
      catch (e) { rec('EVT', { text: `RTS konnte nicht zurückgesetzt werden (${e.message}); der Port ist vermutlich durch den Neustart weg` }); }
      await observe(45);
    },
  },
];

function newStats() {
  return { startT: now(), endT: null, bytes: 0, firstRx: null, lastRx: null, maxGap: 0, kinds: {}, disconnects: 0, reconnects: 0, rom: false, download: false, tx: 0, replies: null };
}

async function runTest(def) {
  if (S.test) return;
  if (!S.open) { msg('warn', 'Erst verbinden', 'Der Port ist nicht offen.'); return; }
  S.test = { def, stats: newStats(), left: def.dur * 1000, abort: false };
  S.saved = false;
  S.confirm = null;
  rec('EVT', { text: `${def.id} Start: ${def.title}` });
  renderTests();
  try { await def.run(); }
  catch (e) { msg('bad', `Test ${def.n}: Fehler`, `${e.name || 'Error'}: ${e.message}`); }
  const st = S.test.stats;
  st.endT = now();
  const tail = st.endT - (st.lastRx ?? st.startT);
  if (tail > st.maxGap) st.maxGap = tail;
  const res = { id: def.id, n: def.n, title: def.title, stateAfter: stateKey(S.lines), aborted: S.test.abort, ...st };
  S.results[def.id] = res;
  rec('EVT', { text: `${def.id} Ende: ${resultText(res)}` });
  S.test = null;
  renderTests(); renderSummary(); renderConn();
}

function kindsText(k) {
  const n = (x) => k[x] || 0;
  return `Funk ${n('radio')} · Antworten ${n('reply')} · SSP ${n('ssp')} · Start ${n('rom') + n('download')} · sonstige ${n('other')}`;
}

function restartText(r) {
  const parts = [];
  if (r.download) parts.push('Download-Modus');
  if (r.rom) parts.push('Startmeldung');
  if (r.disconnects) parts.push(`USB ${r.disconnects}× getrennt`);
  return parts.length ? parts.join(', ') : 'nichts erkannt';
}

function resultText(r) {
  const lines = Object.values(r.kinds).reduce((a, b) => a + b, 0);
  const dur = ((r.endT - r.startT) / 1000).toFixed(0);
  let s = `${dur} s, ${fmtInt(r.bytes)} Bytes in ${fmtInt(lines)} Zeilen (${kindsText(r.kinds)}); grösste Pause ${(r.maxGap / 1000).toFixed(1)} s; Neustart: ${restartText(r)}; Zustand danach ${r.stateAfter}`;
  if (r.replies) {
    const q = (o) => `about ${o.about === null ? 'keine Antwort' : 'beantwortet'}, mac ${o.mac === null ? 'keine Antwort' : 'beantwortet'}`;
    s += `; in C: ${q(r.replies.C)}${r.replies.B ? `; in B: ${q(r.replies.B)}` : ''}`;
  }
  if (r.aborted) s += '; vorzeitig abgebrochen';
  return s;
}

const OBS = [
  { v: 'normal', label: 'RR4 lief normal weiter' },
  { v: 'neustart', label: 'RR4 hat neu gestartet' },
  { v: 'anders', label: 'LEDs anders / unsicher' },
];

// ---- rendering ----------------------------------------------------------------------------------------

function renderConn() {
  const pill = $('connPill');
  const lost = !S.open && S.port;
  pill.innerHTML = S.open ? '<span class="dot g"></span>verbunden' : lost ? '<span class="dot y"></span>getrennt' : '<span class="dot x"></span>nicht verbunden';
  $('portInfo').textContent = S.info ? `${hex4(S.info.vid)}:${hex4(S.info.pid)}` : '–';
  const yn = (v) => (v === null || v === undefined ? '–' : v ? 'an' : 'aus');
  $('dtrVal').textContent = S.open ? yn(S.lines.dtr) : '–';
  $('rtsVal').textContent = S.open ? yn(S.lines.rts) : '–';
  const k = S.open ? stateKey(S.lines) : '–';
  $('stateVal').textContent = STATES[k] ? `${k} (${STATES[k].label})` : k;
  $('rxVal').textContent = `${fmtInt(S.rxBytes)} B`;
  $('lastVal').textContent = S.lastRxT === null ? '–' : `vor ${((now() - S.lastRxT) / 1000).toFixed(1)} s`;
  $('btnClose').disabled = !S.open || !!S.test;
  const prep = Array.from(document.querySelectorAll('[data-prep]'));
  const missing = prep.filter((b) => !b.checked).length;
  $('btnConnect').disabled = missing > 0 || S.open || !('serial' in navigator);
  $('prepHint').textContent = missing ? `Noch ${missing} ${missing === 1 ? 'Punkt' : 'Punkte'} abhaken.` : '';
  $('btnReconnect').disabled = S.open || !S.port;
}

function testCard(def) {
  const running = S.test && S.test.def.id === def.id;
  const res = S.results[def.id];
  const busy = !!S.test;
  const cls = ['card', 'test', running ? 'running' : '', res ? 'done' : '', def.risky ? 'risky' : ''].join(' ');
  const startLabel = res ? `Test ${def.n} wiederholen` : `Test ${def.n} starten`;
  const confirming = S.confirm === def.id;
  let runBox = '';
  if (running) {
    const left = Math.ceil(S.test.left / 1000);
    runBox = `<div class="t-run"><span class="t-count" data-count>${left} s</span><span class="t-live" data-live></span><button class="btn sm" type="button" data-act="abort">Abbrechen</button></div>`;
  } else if (confirming) {
    runBox = `<div class="confirm-strip bad"><strong>Neustart auslösen?</strong><span class="txt">Der RR4 startet dabei voraussichtlich neu oder bleibt im Download-Modus. Zurückholen: Kabel ab, Schiebeschalter aus und ein, Kabel ein, «Wieder verbinden».</span><button class="btn danger" type="button" data-act="go" data-id="${def.id}">Ja, Test ${def.n} starten</button><button class="btn" type="button" data-act="cancel">Abbrechen</button></div>`;
  } else {
    runBox = `<div class="t-run"><button class="btn ${def.risky ? 'danger' : 'primary'}" type="button" data-act="${def.risky ? 'confirm' : 'go'}" data-id="${def.id}" ${busy || !S.open ? 'disabled' : ''}>${esc(startLabel)}</button><span class="small muted">Dauer ca. ${def.dur} s</span></div>`;
  }
  let resBox = '';
  if (res && !running) {
    const chosen = S.obs[def.id];
    resBox = `<div class="t-result"><div class="r"><span class="k">Ergebnis</span><br>${esc(resultText(res))}</div>
      <div class="obs"><span class="small muted">Wie hat sich der RR4 verhalten?</span>${OBS.map((o) => `<button type="button" class="btn sm ${chosen === o.v ? 'on' : ''}" data-act="obs" data-id="${def.id}" data-v="${o.v}">${esc(o.label)}</button>`).join('')}</div></div>`;
  }
  return `<section class="${cls}" data-test="${def.id}">
    <div class="t-head"><span class="t-num">${def.n}</span><span class="t-title">${esc(def.title)}</span><span class="tag">Zustand ${esc(def.state)}</span></div>
    <div class="t-grid">
      <span class="k">Was die Seite tut</span><span>${esc(def.does)}</span>
      <span class="k">Vorher</span><span>${esc(def.before)}</span>
      <span class="k">Was passieren kann</span><span>${esc(def.risk)}</span>
      <span class="k">Frage</span><span>${esc(def.asks)}</span>
    </div>
    ${runBox}${resBox}
  </section>`;
}

function renderTests() {
  $('tests').innerHTML = TESTS.map(testCard).join('');
}

function renderRunning() {
  if (!S.test) return;
  const card = document.querySelector(`[data-test="${S.test.def.id}"]`);
  if (!card) return;
  const c = card.querySelector('[data-count]');
  if (c) c.textContent = `${Math.ceil(S.test.left / 1000)} s`;
  const live = card.querySelector('[data-live]');
  const st = S.test.stats;
  if (live) {
    const lines = Object.values(st.kinds).reduce((a, b) => a + b, 0);
    live.textContent = `${fmtInt(st.bytes)} Bytes · ${fmtInt(lines)} Zeilen · ${kindsText(st.kinds)}${st.disconnects ? ` · USB ${st.disconnects}× getrennt` : ''}${S.open ? '' : ' · Port zu'}`;
  }
  renderConn();
}

function renderSummary() {
  const head = '<tr><th>Test</th><th>Dauer</th><th>Bytes</th><th>Zeilen</th><th>Grösste Pause</th><th>Neustart</th><th>Zustand danach</th><th>Deine Beobachtung</th></tr>';
  const rows = TESTS.map((d) => {
    const r = S.results[d.id];
    if (!r) return `<tr><td>${d.n} · ${esc(d.title)}</td><td colspan="7" class="muted">noch nicht gelaufen</td></tr>`;
    const lines = Object.values(r.kinds).reduce((a, b) => a + b, 0);
    const o = OBS.find((x) => x.v === S.obs[d.id]);
    return `<tr><td>${d.n} · ${esc(d.title)}</td><td class="mono">${((r.endT - r.startT) / 1000).toFixed(0)} s</td><td class="mono">${fmtInt(r.bytes)}</td><td>${esc(kindsText(r.kinds))} (${fmtInt(lines)})</td><td class="mono">${(r.maxGap / 1000).toFixed(1)} s</td><td>${esc(restartText(r))}</td><td class="mono">${esc(r.stateAfter)}</td><td>${o ? esc(o.label) : '<span class="muted">offen</span>'}</td></tr>`;
  }).join('');
  $('sumTable').innerHTML = head + rows;
  $('saveHint').textContent = S.saved ? '' : 'Noch nicht gespeichert.';
}

function summaryLines() {
  const out = [];
  for (const d of TESTS) {
    const r = S.results[d.id];
    const o = OBS.find((x) => x.v === S.obs[d.id]);
    out.push(`Test ${d.n} (${d.title}): ${r ? resultText(r) : 'nicht gelaufen'}${r ? `; Beobachtung: ${o ? o.label : 'offen'}` : ''}`);
  }
  const notes = $('notes').value.trim();
  if (notes) out.push(`Bemerkungen: ${notes.replace(/\s*\n\s*/g, ' / ')}`);
  return out;
}

function buildFile() {
  const head = [
    `# RR4-Leitungstest v${VERSION} (S2 Ground Box, Phase P1a)`,
    `# Gespeichert: ${localStamp(Date.now())} (Ortszeit, ${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
    `# Seite: ${location.href}`,
    `# Browser: ${navigator.userAgent}`,
    `# Port: ${S.info ? `VID ${hex4(S.info.vid)} PID ${hex4(S.info.pid)}` : 'nie geöffnet'}`,
    '# Zustände: A = DTR an/RTS an · B = DTR an/RTS aus · C = DTR aus/RTS aus · D = DTR aus/RTS an',
    '# Spalten: t_s = Sekunden seit dem Laden der Seite; art: RX empfangen, TX gesendet, SIG Leitung gesetzt, EVT Ereignis, OBS Beobachtung, INFO/ERR Meldung',
    '# dtr/rts = Leitungszustand beim Eintrag (1 an, 0 aus, ? unbekannt); text: \\r \\n \\t \\\\ und \\xNN für Steuerzeichen',
    '#',
    ...summaryLines().map((l) => `# ${l}`),
    '#',
    LOG_COLUMNS.join('\t'),
  ];
  return `${head.join('\n')}\n${S.log.map(logRecord).join('\n')}\n`;
}

function save() {
  const notes = $('notes').value.trim();
  if (notes && notes !== S.lastNotes) { rec('OBS', { text: `Bemerkungen: ${notes.replace(/\s*\n\s*/g, ' / ')}` }); S.lastNotes = notes; }
  const blob = new Blob([buildFile()], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = logFileName(Date.now());
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  msg('ok', 'Protokoll gespeichert', `Datei ${a.download} im Download-Ordner. Schick sie im Chat an Claude.`);
  S.saved = true;
  renderSummary();
}

// ---- wiring -------------------------------------------------------------------------------------------

function init() {
  $('version').textContent = `RR4-Leitungstest v${VERSION}`;
  $('version').title = `RR4-Leitungstest ${VERSION}`;
  renderTests(); renderSummary(); renderConn();
  rec('EVT', { text: `Seite geladen · RR4-Leitungstest v${VERSION}` });

  if (!('serial' in navigator)) {
    $('support').appendChild(html(banner({ level: 'bad', title: 'Dieser Browser kann kein Web Serial', sub: 'Öffne die Seite in Chrome oder Edge am Windows-Laptop.' })));
    $('btnConnect').disabled = true;
    return;
  }
  setupUsbEvents();

  const updatePrep = () => renderConn();
  document.querySelectorAll('[data-prep]').forEach((b) => b.addEventListener('change', updatePrep));
  updatePrep();

  $('btnConnect').addEventListener('click', async () => {
    try {
      if (S.open) await closePort();
      const port = await navigator.serial.requestPort({ filters: [FILTER] });
      await openPort(port, 'gewählt');
      msg('ok', 'RR4 verbunden', `Port ${hex4(S.info.vid)}:${hex4(S.info.pid)} offen, Zustand A. Weiter mit Test 1.`);
    } catch (e) {
      if (e.name === 'NotFoundError') msg('warn', 'Kein Port gewählt', 'Im Auswahlfenster stand kein RR4? Kabel prüfen, RR4 einschalten und noch einmal versuchen.');
      else if (e.name === 'InvalidStateError' || e.name === 'NetworkError') msg('bad', 'Port lässt sich nicht öffnen', `${e.name}: ${e.message}. Ist Windsond Desktop noch offen? Schliessen und noch einmal versuchen.`);
      else msg('bad', 'Verbinden fehlgeschlagen', `${e.name}: ${e.message}`);
    }
    updatePrep();
  });
  $('btnClose').addEventListener('click', async () => { await closePort(); msg('info', 'Getrennt', 'Port ist im Ruhezustand geschlossen.'); updatePrep(); });
  $('btnReconnect').addEventListener('click', async () => {
    try { if (await reconnect('wieder verbunden')) msg('ok', 'Wieder verbunden', 'Port offen, Zustand A.'); }
    catch (e) { msg('bad', 'Wieder verbinden fehlgeschlagen', `${e.name}: ${e.message}`); }
    updatePrep();
  });

  onAct($('tests'), {
    go: (b) => { const d = TESTS.find((t) => t.id === b.dataset.id); if (d) runTest(d); },
    confirm: (b) => { S.confirm = b.dataset.id; renderTests(); },
    cancel: () => { S.confirm = null; renderTests(); },
    abort: () => { if (S.test) { S.test.abort = true; rec('EVT', { text: `${S.test.def.id} abgebrochen` }); } },
    obs: (b) => {
      S.obs[b.dataset.id] = b.dataset.v;
      const o = OBS.find((x) => x.v === b.dataset.v);
      rec('OBS', { test: b.dataset.id, text: `${b.dataset.id}: ${o.label}` });
      renderTests(); renderSummary();
    },
  });

  $('btnSave').addEventListener('click', save);
  $('btnCopySum').addEventListener('click', async () => {
    const ok = await copyText(summaryLines().join('\n'));
    msg(ok ? 'ok' : 'warn', ok ? 'Zusammenfassung kopiert' : 'Kopieren nicht möglich', ok ? 'Du kannst sie im Chat einfügen.' : 'Bitte die Tabelle markieren und von Hand kopieren.');
  });
  $('btnCopyMsgs').addEventListener('click', async () => {
    const txt = S.msgs.map((m) => `${m.stamp} ${m.title}${m.sub ? ` – ${m.sub}` : ''}`).join('\n');
    await copyText(txt);
  });

  setInterval(() => { if (!S.test) renderConn(); }, 1000);
  window.addEventListener('beforeunload', (e) => {
    if (!S.saved || S.open) { e.preventDefault(); e.returnValue = ''; }
  });
}

init();
