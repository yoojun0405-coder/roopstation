// 허밍 루프스테이션 — 화면과 녹음/재생 흐름
'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const mod = (a, m) => ((a % m) + m) % m;
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 저장 못 해도 괜찮아요 */ } },
};

const COLORS = ['#ffb347', '#6cc7f0', '#ff7a9c', '#8ee07a', '#b79cff', '#ffd95e', '#56e0c2', '#ff9a5c'];
const KEYS = ['C', 'C#', 'D', 'E♭', 'E', 'F', 'F#', 'G', 'A♭', 'A', 'B♭', 'B'];
const KEY_KO = ['도', '도#', '레', '미♭', '미', '파', '파#', '솔', '라♭', '라', '시♭', '시'];
const NOTE_KO = ['도', '도#', '레', '레#', '미', '파', '파#', '솔', '솔#', '라', '라#', '시'];
const KIND = { mic: '🎤 녹음', lib: '🥁 소리 모음집', hum: '🎵 허밍 악기', file: '📁 파일', keys: '🎹 건반' };
const APP_VER = '16 (2026-12-09)';

const saved = store.get('loopst-settings', {});
const S = {
  mode: saved.mode || 'beat', bpm: saved.bpm || 90, bars: saved.bars || 2, sec: saved.sec || 8,
  key: saved.key ?? 0, minor: !!saved.minor, metro: saved.metro || 'rec',
  latMs: saved.latMs ?? null, autoGain: saved.autoGain ?? true, lastInst: saved.lastInst || 'piano', ghost: saved.ghost || 'all', countIn: saved.countIn || 4,
  level: saved.level || 'easy', contRec: !!saved.contRec, kbInst: saved.kbInst || 'piano', kbQuant: saved.kbQuant ?? true,
  masterVol: saved.masterVol ?? 1, kbVol: saved.kbVol ?? 1, compact: !!saved.compact,
  micId: saved.micId || 'auto', clean: saved.clean ?? true,
  didTour: false, didExport: false,
  tracks: [], layerView: null, tour: false, locked: null,
  rec: null, undo: [], nextId: 1, review: null, cat: 'drum',
};
function saveSettings() {
  store.set('loopst-settings', { mode: S.mode, bpm: S.bpm, bars: S.bars, sec: S.sec, key: S.key, minor: S.minor, metro: S.metro, latMs: S.latMs, autoGain: S.autoGain, lastInst: S.lastInst, ghost: S.ghost, countIn: S.countIn, level: S.level, contRec: S.contRec, kbInst: S.kbInst, kbQuant: S.kbQuant, masterVol: S.masterVol, kbVol: S.kbVol, compact: S.compact, micId: S.micId, clean: S.clean });
}

// ================= 오디오 기본 =================
let ctx = null, master, metroOut, previewOut, kbOut, tap = null, micLevel = 0;
const T = { playing: false, loopStart: 0, lastLoop: 0, tourAt: -1 };
const M = { next: 0 };
let preview = null;

// 소리 엔진 만들기 (터치 없이도 만들 수는 있어요. 소리는 터치한 뒤부터 나요)
function initAudio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
    master = ctx.createGain(); master.gain.value = 0.9 * S.masterVol;
    master.connect(comp).connect(ctx.destination);
    metroOut = ctx.createGain(); metroOut.gain.value = 0.45; metroOut.connect(ctx.destination);
    previewOut = ctx.createGain(); previewOut.connect(master);
    kbOut = ctx.createGain(); kbOut.gain.value = 0.8 * S.kbVol * S.masterVol; kbOut.connect(ctx.destination);
    setTimeout(showLatency, 300);
  }
  return ctx;
}
async function ensureAudio() {
  initAudio();
  // 폰에서는 터치 전에 깨우면 영원히 기다릴 수 있어서, 잠깐만 기다리고 넘어가요
  if (ctx.state !== 'running') {
    try { await Promise.race([ctx.resume(), new Promise(r => setTimeout(r, 400))]); } catch (e) { /* 다음 터치 때 다시 */ }
  }
  return ctx;
}
function autoLatMs() {
  if (!ctx) return 40;
  return Math.round(((ctx.outputLatency || 0) + (ctx.baseLatency || 0) + 0.012) * 1000);
}
const latSec = () => (S.latMs ?? autoLatMs()) / 1000;

const WORKLET = `
class RecTap extends AudioWorkletProcessor {
  constructor(){ super(); this.on=false; this.n=0; this.pk=0; this.port.onmessage=e=>{ this.on=e.data; }; }
  process(inputs){
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i=0;i<ch.length;i++){ const a=Math.abs(ch[i]); if(a>this.pk) this.pk=a; }
      if (this.on) this.port.postMessage({ f: currentFrame, d: ch.slice(0) });
      if (++this.n % 6 === 0) { this.port.postMessage({ lvl: this.pk }); this.pk = 0; }
    }
    return true;
  }
}
registerProcessor('rec-tap', RecTap);`;

// 블루투스 이어폰의 마이크를 쓰면 폰이 '통화 모드'로 바뀌어 듣는 소리·녹음 소리가 모두 나빠져요.
// 그래서 블루투스 기기가 보이면 녹음은 폰 내장 마이크로 해요.
const BT_RE = /bluetooth|airpods|buds|hands-?free|headset(?! earpiece)|\bbt\b|beats|무선|블루투스|wf-|wh-/i;
let mic = null, workletOk = false, micList = [];
function pickMic() {
  if (S.micId !== 'auto') return micList.some(d => d.deviceId === S.micId) ? S.micId : null;
  if (!micList.some(d => BT_RE.test(d.label))) return null;
  const inner = micList.find(d => !BT_RE.test(d.label) && d.deviceId !== 'default' && d.deviceId !== 'communications' && d.label);
  return inner ? inner.deviceId : null;
}
async function refreshMics() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  try { micList = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch (e) { micList = []; }
  renderMicRow();
}
function micName(d) { return d.label || '마이크'; }
function renderMicRow() {
  const sel = $('#micSel'); if (!sel) return;
  const named = micList.filter(d => d.label && d.deviceId !== 'communications');
  sel.innerHTML = `<option value="auto">자동 (블루투스면 폰 마이크)</option>` +
    named.map(d => `<option value="${d.deviceId.replace(/"/g, '')}">${micName(d).replace(/[<&>"]/g, '')}</option>`).join('');
  sel.value = named.some(d => d.deviceId === S.micId) ? S.micId : 'auto';
  const bt = micList.some(d => BT_RE.test(d.label));
  const cur = mic && mic.label;
  let note = '';
  if (cur) note = `지금 녹음 마이크: ${cur}`;
  if (bt && cur && !BT_RE.test(cur)) note += ' · 블루투스 이어폰은 듣기만 하고, 녹음은 폰 마이크로 해요';
  else if (bt && cur && BT_RE.test(cur)) note += ' · 이어폰 마이크는 통화 음질이라 소리가 먹먹할 수 있어요';
  if (!cur && !named.length) note = '녹음을 한 번 하면 마이크 목록이 나와요';
  $('#micNote').textContent = note;
}
function closeMic() {
  if (!mic) return;
  try { mic.src.disconnect(); mic.node.disconnect(); } catch (e) { /* 이미 끊김 */ }
  mic.stream.getTracks().forEach(t => t.stop());
  mic = null; tap = null;
}
async function openStream(id) {
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  if (id) audio.deviceId = { exact: id };
  return navigator.mediaDevices.getUserMedia({ audio });
}
async function ensureMic() {
  if (tap) return true;
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    ask('이 주소에서는 브라우저가 마이크를 막아요. 컴퓨터에서는 "실행하기.bat"로 열고, 휴대폰은 https 주소로 올린 뒤에 쓸 수 있어요. 대신 소리 모음집과 "내 소리 파일"은 지금도 쓸 수 있어요.', null, '알겠어요');
    return false;
  }
  let stream;
  try {
    let id = pickMic();
    try { stream = await openStream(id); } catch (e) { if (!id || e.name === 'NotAllowedError') throw e; stream = await openStream(null); }
    // 처음 허락받기 전에는 기기 이름을 몰라요 → 허락받은 뒤 다시 보고 블루투스면 폰 마이크로 바꿔요
    await refreshMics();
    const want = pickMic(), now = stream.getAudioTracks()[0];
    if (want && now && now.getSettings && now.getSettings().deviceId !== want) {
      try { const s2 = await openStream(want); stream.getTracks().forEach(t => t.stop()); stream = s2; } catch (e) { /* 그대로 써요 */ }
    }
  } catch (e) {
    const msg = e && e.name === 'NotAllowedError'
      ? '마이크 사용이 막혀 있어요. 주소창 왼쪽의 자물쇠(🔒)를 눌러 마이크를 "허용"으로 바꾼 뒤 다시 눌러 주세요.'
      : e && e.name === 'NotFoundError' ? '연결된 마이크를 찾지 못했어요. 이어폰 마이크나 내장 마이크가 켜져 있는지 확인해 주세요.'
      : '마이크를 켜지 못했어요. 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요.';
    ask(msg, null, '알겠어요');
    return false;
  }
  const src = ctx.createMediaStreamSource(stream);
  const sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
  const track = stream.getAudioTracks()[0];
  mic = { stream, src, node: sink, label: track ? track.label : '' };
  try {
    if (!workletOk) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(url);
      workletOk = true;
    }
    const node = new AudioWorkletNode(ctx, 'rec-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    node.port.onmessage = e => onTap(e.data);
    src.connect(node); node.connect(sink);
    mic.node = node;
    tap = { set: on => node.port.postMessage(on) };
  } catch (err) {
    // 오래된 브라우저용 예비 방법
    const size = 2048, sp = ctx.createScriptProcessor(size, 1, 1);
    let on = false;
    sp.onaudioprocess = e => {
      const d = e.inputBuffer.getChannelData(0);
      let pk = 0; for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
      onTap({ lvl: pk });
      if (on) onTap({ f: Math.round(ctx.currentTime * ctx.sampleRate) - size, d: new Float32Array(d) });
    };
    src.connect(sp); sp.connect(sink);
    mic.node = sp;
    tap = { set: v => { on = v; } };
  }
  renderMicRow();
  return true;
}
function onTap(m) {
  if (m.lvl != null) micLevel = Math.max(m.lvl, micLevel * 0.8);
  if (m.d && S.rec) S.rec.chunks.push(m);
}

// ================= 길이 계산 =================
function plan() {
  if (S.locked) return S.locked;
  let bars, bpm, sec;
  if (S.mode === 'beat') { bars = S.bars; bpm = S.bpm; sec = bars * 240 / bpm; }
  else { sec = S.sec; bars = Math.max(1, Math.min(8, Math.round(sec * 100 / 240))); bpm = bars * 240 / sec; }
  const sr = ctx ? ctx.sampleRate : 48000;
  const Ls = Math.round(sec * sr), Ld = Ls / sr;
  return { bars, bpm, sec, sr, Ls, Ld, beat: Ld / (bars * 4), mode: S.mode };
}
function lock() {
  if (S.locked) return;
  S.locked = plan();
  S.undo = [];
  renderSetup();
}
function unlock() {
  S.locked = null; S.undo = [];
  renderSetup(); renderTracks();
}

// ================= 소리가 시작되는 위치 찾기 =================
// 소리 크기가 갑자기 커지는 곳(박자가 찍힌 곳)을 찾아 {t초, s세기 0~1} 목록으로 돌려줘요.
function detectOnsets(d, sr) {
  const hop = Math.round(sr * 0.01), win = hop * 2, n = Math.floor(d.length / hop);
  if (n < 8) return [];
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < win; j++) { const v = d[(i * hop + j) % d.length]; s += v * v; }
    e[i] = Math.sqrt(s / win);
  }
  let maxE = 0; for (let i = 0; i < n; i++) maxE = Math.max(maxE, e[i]);
  if (maxE < 1e-4) return [];
  const at = i => e[((i % n) + n) % n];
  const nov = new Float32Array(n);
  for (let i = 0; i < n; i++) nov[i] = Math.max(0, at(i) - (at(i - 1) + at(i - 2) + at(i - 3)) / 3);
  let maxN = 0; for (let i = 0; i < n; i++) maxN = Math.max(maxN, nov[i]);
  const nv = i => nov[((i % n) + n) % n];
  const out = [];
  let last = -1e9;
  for (let i = 0; i < n; i++) {
    let loc = 0; for (let k = -25; k <= 25; k++) loc += nv(i + k);
    const thr = (loc / 51) * 1.4 + maxN * 0.035;
    if (nov[i] <= thr) continue;
    let peak = true;
    for (let k = -3; k <= 3; k++) if (k && nv(i + k) > nov[i]) { peak = false; break; }
    if (!peak) continue;
    let pk = 0; for (let k = 0; k < 6; k++) pk = Math.max(pk, at(i + k));
    if (pk < maxE * 0.06) continue;
    if (i - last < 8) continue;           // 80ms 안에 두 번은 하나로
    last = i;
    out.push({ t: ((i + 1) * hop / sr) % (d.length / sr), s: Math.min(1, pk / maxE) });
  }
  return out;
}

// ================= 층 (트랙) =================
function makeTrack({ name, kind, data, notes = null, inst = null }) {
  const P = S.locked;
  const buf = ctx.createBuffer(1, P.Ls, P.sr);
  buf.copyToChannel(data, 0);
  const id = S.nextId++;
  const onsets = notes ? notes.map(n => ({ t: n.t, s: Math.min(1, n.v) })) : detectOnsets(data, P.sr);
  return { id, name, kind, buf, data, notes, inst, onsets, vol: kind === 'lib' ? 0.8 : 1, mute: false, solo: false, color: COLORS[(id - 1) % COLORS.length], gain: null, src: null, peaks: null };
}
function addTrack(tr, idx = S.tracks.length, undoable = true) {
  tr.gain = ctx.createGain(); tr.gain.gain.value = 0; tr.gain.connect(master);
  S.tracks.splice(idx, 0, tr);
  applyGains();
  if (T.playing) startSrcLive(tr); else startTransport(ctx.currentTime + 0.06);
  if (undoable) pushUndo({ t: 'add', tr });
  renderTracks();
}
function removeTrack(tr, undoable = true) {
  const idx = S.tracks.indexOf(tr);
  if (idx < 0) return;
  stopSrc(tr);
  tr.gain.disconnect();
  S.tracks.splice(idx, 1);
  if (undoable) pushUndo({ t: 'del', tr, idx, plan: S.locked });
  if (S.review === tr) closeReview();
  if (S.layerView != null && S.layerView > S.tracks.length) S.layerView = null;
  afterTrackChange();
}
function replaceTrack(oldTr, newTr, undoable = true) {
  const idx = S.tracks.indexOf(oldTr);
  if (idx < 0) { addTrack(newTr); return; }
  removeTrack(oldTr, false);
  addTrack(newTr, idx, false);
  if (undoable) pushUndo({ t: 'swap', oldTr, newTr });
}
function afterTrackChange() {
  if (!S.tracks.length && !S.rec) {
    stopTransport();
    if (S.locked) { S.locked = null; renderSetup(); }   // 층이 하나도 없으면 길이를 다시 정할 수 있어요
  }
  applyGains(); renderTracks(); renderDeck();
}
function pushUndo(u) { S.undo.push(u); if (S.undo.length > 30) S.undo.shift(); renderTracks(); }
function undo() {
  const u = S.undo.pop();
  if (!u) return;
  if (!S.locked && u.plan) S.locked = u.plan;
  if (u.t === 'add') { u.plan = S.locked; removeTrack(u.tr, false); toast(`"${u.tr.name}" 층을 뺐어요`); }
  else if (u.t === 'del') { addTrack(u.tr, Math.min(u.idx, S.tracks.length), false); toast(`"${u.tr.name}" 층을 되살렸어요`); }
  else if (u.t === 'swap') { replaceTrack(u.newTr, u.oldTr, false); toast('악기로 바꾸기 전으로 돌렸어요'); }
  else if (u.t === 'edit') { setTrackData(u.tr, u.data, u.notes); toast(`"${u.tr.name}" 층을 고치기 전으로 돌렸어요`); }
  else if (u.t === 'clear') { S.locked = u.plan; renderSetup(); u.list.forEach(tr => addTrack(tr, S.tracks.length, false)); toast('지운 층을 모두 되살렸어요'); }
  renderTracks(); renderSetup();
}
function clearAll() {
  if (!S.tracks.length) return;
  ask(`쌓인 ${S.tracks.length}개 층을 모두 지울까요? 지운 뒤에는 한 층의 길이를 새로 정할 수 있어요.`, () => {
    const list = S.tracks.slice(), p = S.locked;
    list.forEach(tr => removeTrack(tr, false));
    stopTransport();
    S.locked = null;
    S.undo = [{ t: 'clear', list, plan: p }];
    S.layerView = null;
    renderSetup(); renderTracks(); renderDeck();
    toast('모두 지웠어요. 실수였다면 ↩ 되돌리기를 누르세요.');
  }, '모두 지우기');
}

function audible(tr, i) {
  if (S.layerView != null && i >= S.layerView) return false;
  if (tr.mute) return false;
  if (S.tracks.some(t => t.solo) && !tr.solo) return false;
  return true;
}
function applyGains(at) {
  if (!ctx) return;
  const t = at ?? ctx.currentTime;
  S.tracks.forEach((tr, i) => {
    const v = audible(tr, i) ? tr.vol : 0;
    if (at) tr.gain.gain.setValueAtTime(v, t);
    else tr.gain.gain.setTargetAtTime(v, t, 0.012);
  });
}

// ================= 재생 =================
function startSrc(tr, when, offset) {
  stopSrc(tr);
  const s = ctx.createBufferSource();
  s.buffer = tr.buf; s.loop = true;
  s.connect(tr.gain);
  s.start(when, offset);
  tr.src = s;
}
function stopSrc(tr) { if (tr.src) { try { tr.src.stop(); } catch (e) { /* 이미 멈춤 */ } tr.src.disconnect(); tr.src = null; } }
function startSrcLive(tr) {
  const when = ctx.currentTime + 0.03;
  if (when < T.loopStart) startSrc(tr, T.loopStart, 0);
  else startSrc(tr, when, mod(when - T.loopStart, S.locked.Ld));
}
function startTransport(at) {
  S.tracks.forEach(stopSrc);
  T.loopStart = at; T.playing = true; T.lastLoop = 0; T.tourAt = -1;
  S.tracks.forEach(tr => startSrc(tr, at, 0));
  resetMetro(); wake(true); renderDeck();
}
function stopTransport() {
  S.tracks.forEach(stopSrc);
  T.playing = false;
  stopPreview();
  if (S.rec) cancelRecord(true);
  if (S.tour) endTour(false);
  wake(false); renderDeck();
}
async function togglePlay() {
  await ensureAudio();
  if (S.rec && ctx.currentTime >= S.rec.recStart) { finishEarly(true); return; }
  if (T.playing) { stopTransport(); return; }
  if (!S.tracks.length) { toast('먼저 녹음하거나 소리 모음집에서 층을 하나 쌓아 주세요.'); return; }
  startTransport(ctx.currentTime + 0.06);
}

// 메트로놈
function resetMetro() {
  if (!ctx || !S.locked) return;
  const b = S.locked.beat;
  M.next = T.loopStart + Math.ceil((ctx.currentTime + 0.005 - T.loopStart) / b) * b;
}
function metroOn(t) {
  if (S.rec && t < S.rec.recStart - 1e-4) return true;            // 준비 신호는 항상
  if (S.metro === 'always') return true;
  if (S.metro === 'rec' && S.rec && t < S.rec.end - 1e-4) return true;
  return false;
}
function goSound(t) {
  [[1568, 0], [2093, 0.07]].forEach(([f, d]) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + d);
    g.gain.exponentialRampToValueAtTime(0.7, t + d + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.22);
    o.connect(g).connect(metroOut); o.start(t + d); o.stop(t + d + 0.25);
  });
}
function click(t, accent, countIn) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = 'sine'; o.frequency.value = countIn ? (accent ? 1760 : 1320) : (accent ? 1500 : 1000);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(countIn ? 0.9 : 0.6, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
  o.connect(g).connect(metroOut); o.start(t); o.stop(t + 0.07);
}
function scheduleMetro(now) {
  if (!T.playing || !S.locked) return;
  const b = S.locked.beat;
  let guard = 0;
  while (M.next < now + 0.12 && guard++ < 64) {
    const t = M.next; M.next += b;
    if (t < now - 0.01) continue;
    if (S.rec && !S.rec.pass && Math.abs(t - S.rec.recStart) < 1e-4) { goSound(t); continue; }   // 녹음 시작 신호
    if (metroOn(t)) {
      const bi = mod(Math.round((t - T.loopStart) / b), 4);
      click(t, bi === 0, S.rec && t < S.rec.recStart - 1e-4);
    }
  }
}

// ================= 녹음 =================
async function beginRecord(kind, replaceIdx = null) {
  if (S.rec) { cancelRecord(); return; }
  await ensureAudio();
  if (kind !== 'keys' && !(await ensureMic())) return;
  if (kind === 'hum') Pitch.preload();                   // 녹음하는 동안 음높이 AI를 미리 불러 둬요
  closeReview();
  if (S.tour) endTour(false);
  stopPreview();
  lock();
  const P = S.locked, now = ctx.currentTime, lead = P.beat * S.countIn;
  let recStart;
  if (!T.playing) {
    recStart = now + 0.15 + lead;
    startTransport(recStart);
  } else if (kind === 'keys') {
    // 건반은 바퀴 끝까지 기다릴 필요 없이 2박 뒤 바로 시작해요 (친 음은 루프 안 제 위치에 들어가요)
    recStart = T.loopStart + Math.ceil((now + P.beat * 2 - 0.05 - T.loopStart) / P.beat) * P.beat;
  } else {
    const k = Math.ceil((now + lead - P.beat * 0.5 - T.loopStart) / P.Ld);
    recStart = T.loopStart + k * P.Ld;
  }
  S.rec = { kind, recStart, end: recStart + P.Ld, chunks: [], replaceIdx, pass: 0, loopOff: mod(recStart - T.loopStart, P.Ld),
    continuous: kind === 'mic' && S.level === 'pro' && S.contRec, notes: [], open: {}, inst: KB.inst };
  if (kind !== 'keys') tap.set(true);
  resetMetro();
  renderDeck();
}
function finishEarly(stopAfter) {
  const r = S.rec;
  if (!r || r.early) return;
  r.end = Math.max(r.recStart, ctx.currentTime);
  r.early = true; r.stopAfter = stopAfter;
  renderDeck();
}
function onRecButton(kind) {
  if (!S.rec) { beginRecord(kind); return; }
  if (S.rec.kind !== kind) return;                       // 다른 녹음이 진행 중이에요
  if (ctx.currentTime < S.rec.recStart) cancelRecord();
  else finishEarly(false);
}
function cancelRecord(silent) {
  if (!S.rec) return;
  if (tap) tap.set(false);
  S.rec = null;
  if (!S.tracks.length) { T.playing = false; wake(false); S.locked = null; renderSetup(); }
  if (!silent) toast('녹음을 취소했어요');
  renderDeck();
}
function assemble(chunks, startF, len) {
  const out = new Float32Array(len);
  for (const c of chunks) {
    const off = c.f - startF;
    if (off >= len || off + c.d.length <= 0) continue;
    for (let i = 0; i < c.d.length; i++) { const j = off + i; if (j >= 0 && j < len) out[j] = c.d[i]; }
  }
  return out;
}
function polish(d) {
  let pk = 0;
  for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
  if (S.autoGain && pk > 0.003 && pk < 0.5) { const k = Math.min(6, 0.6 / pk); for (let i = 0; i < d.length; i++) d[i] *= k; }
  const f = Math.min(256, d.length >> 4);     // 이음새 '틱' 소리 방지
  for (let i = 0; i < f; i++) { const g = i / f; d[i] *= g; d[d.length - 1 - i] *= g; }
  return pk;
}
// ✨ 녹음 소리 다듬기: 낮은 웅웅거림을 걸러 내고(90Hz 아래), 소리 사이의 '쉬~' 잡음을 줄이고,
// 조금 또렷하게(3kHz 위를 살짝 올림) 만들어요. 층을 많이 쌓아도 잡음이 덜 쌓여요.
function biquad(d, b0, b1, b2, a1, a2) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < d.length; i++) {
    const x = d[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y; d[i] = y;
  }
}
function cleanMic(d, sr) {
  { // 고역 통과 90Hz
    const w = 2 * Math.PI * 90 / sr, c = Math.cos(w), al = Math.sin(w) / (2 * Math.SQRT1_2), a0 = 1 + al;
    biquad(d, (1 + c) / 2 / a0, -(1 + c) / a0, (1 + c) / 2 / a0, -2 * c / a0, (1 - al) / a0);
  }
  { // 고역 셸프 +3dB @3kHz
    const A = Math.pow(10, 3 / 40), w = 2 * Math.PI * 3000 / sr, c = Math.cos(w), sn = Math.sin(w), al = sn / 2 * Math.SQRT2, sq = 2 * Math.sqrt(A) * al;
    const a0 = (A + 1) - (A - 1) * c + sq;
    biquad(d, A * ((A + 1) + (A - 1) * c + sq) / a0, -2 * A * ((A - 1) + (A + 1) * c) / a0, A * ((A + 1) + (A - 1) * c - sq) / a0,
      2 * ((A - 1) - (A + 1) * c) / a0, ((A + 1) - (A - 1) * c - sq) / a0);
  }
  // 잡음 문: 10ms 마디마다 크기를 재서 바닥 잡음보다 충분히 클 때만 열어요
  const hop = Math.round(sr * 0.01), n = Math.floor(d.length / hop);
  if (n < 10) return d;
  const e = new Float32Array(n);
  let pk = 0;
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < hop; j++) { const v = d[i * hop + j]; s += v * v; pk = Math.max(pk, Math.abs(v)); } e[i] = Math.sqrt(s / hop); }
  const live = [...e].filter(v => v > 1e-6).sort((a, b) => a - b);
  if (live.length < 10) return d;
  const floor = live[Math.floor(live.length * 0.15)];
  const thr = Math.max(floor * 3, pk * 0.015);
  const open = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (e[i] > thr) for (let k = -2; k <= 6; k++) { const j = i + k; if (j >= 0 && j < n) open[j] = 1; } // 앞 20ms·뒤 60ms 여유
  const low = 0.12, att = 1 - Math.exp(-1 / (sr * 0.003)), rel = 1 - Math.exp(-1 / (sr * 0.12));
  let g = open[0] ? 1 : low;
  for (let i = 0; i < d.length; i++) {
    const t = open[Math.min(n - 1, Math.floor(i / hop))] ? 1 : low;
    g += (t - g) * (t > g ? att : rel);
    d[i] *= g;
  }
  return d;
}
function finishRecord() {
  const r = S.rec;
  if (r.kind === 'keys') { S.rec = null; finishKeys(r); return; }
  const P = S.locked;
  const startF = Math.round((r.recStart + latSec()) * P.sr);
  const data = assemble(r.chunks, startF, P.Ls);
  const cont = r.continuous && !r.early;
  if (cont) {
    // 연속 쌓기: 바로 다음 바퀴를 이어서 녹음해요
    const nextF = startF + P.Ls - Math.round(P.sr * 0.05);
    S.rec = { ...r, recStart: r.end, end: r.end + P.Ld, pass: r.pass + 1, chunks: r.chunks.filter(c => c.f + c.d.length > nextF) };
  } else { S.rec = null; tap.set(false); }
  r.chunks = null;
  if (r.early) {
    const cut = Math.round((r.end - r.recStart) * P.sr);
    if (cut < P.sr * 0.3) {
      toast('너무 짧게 녹음돼서 저장하지 않았어요');
      if (!S.tracks.length) { T.playing = false; S.locked = null; renderSetup(); }
      if (r.stopAfter) stopTransport();
      renderDeck(); return;
    }
    const f = Math.min(512, cut);
    for (let i = 0; i < f; i++) data[cut - f + i] *= 1 - i / f;
    data.fill(0, cut);
  }
  if (r.kind === 'mic' && S.clean) cleanMic(data, P.sr);
  const pk = polish(data);
  if (pk < 0.003 && (cont || r.pass > 0)) {            // 연속 쌓기에서 조용한 바퀴는 그냥 건너뛰어요
    if (r.stopAfter) stopTransport();
    renderDeck(); return;
  }
  if (pk < 0.003) {
    toast('소리가 거의 들어오지 않았어요. 마이크 막대가 움직이는지 확인하고 다시 해 보세요.');
    if (!S.tracks.length) { T.playing = false; S.locked = null; renderSetup(); }
    renderDeck(); return;
  }
  if (r.early) toast(`${((r.end - r.recStart)).toFixed(1)}초까지 저장했어요. 남은 부분은 조용하게 채웠어요`);
  if (r.kind === 'hum') {
    if (r.stopAfter) stopTransport();
    renderDeck();
    openHum({ data, fromRec: true });
    return;
  }
  const n = S.tracks.filter(t => t.kind === 'mic').length + 1;
  const tr = makeTrack({ name: `목소리 ${n}`, kind: 'mic', data });
  addTrack(tr, r.replaceIdx ?? S.tracks.length);
  if (r.stopAfter) stopTransport();
  if (r.continuous) toast(`${S.tracks.length}층까지 쌓였어요 · 그만하려면 "그만 쌓기"`);
  else openReview(tr);
  renderDeck();
}

// 악기마다 크기가 달라서, 건반·허밍 층은 다른 층과 비슷하게 들리도록 맞춰요
function levelTo(d, rmsTarget = 0.09, peakMax = 0.9) {
  let s = 0, pk = 0;
  for (let i = 0; i < d.length; i++) { s += d[i] * d[i]; pk = Math.max(pk, Math.abs(d[i])); }
  const rms = Math.sqrt(s / d.length);
  if (!rms || !pk) return d;
  const k = Math.min(rmsTarget / rms, peakMax / pk, 4);
  for (let i = 0; i < d.length; i++) d[i] *= k;
  return d;
}
// 건반 녹음 끝: 친 음을 악기 소리로 만들어 층으로 쌓아요
async function finishKeys(r) {
  const P = S.locked, len = r.end - r.recStart;
  Object.values(r.open).forEach(n => { n.d = Math.max(0.06, len - n.t); r.notes.push(n); });
  r.open = {};
  let notes = r.notes.filter(n => n.t < len);
  if (!notes.length) {
    toast('건반을 누르지 않아서 층을 만들지 않았어요. "시작!"이 뜬 뒤에 눌러 보세요.');
    if (!S.tracks.length) { T.playing = false; S.locked = null; renderSetup(); }
    if (r.stopAfter) stopTransport();
    renderDeck(); return;
  }
  if (S.kbQuant) {
    const st = P.beat / 4;
    notes = notes.map(n => {
      const a = Math.round(n.t / st) * st, b = Math.max(a + st, Math.round((n.t + n.d) / st) * st);
      return { ...n, t: a, d: b - a };
    });
  }
  notes.forEach(n => {
    n.t = mod(n.t + (r.loopOff || 0), P.Ld);
    if (n.t > P.Ld - 1e-6) n.t = 0;
    n.d = Math.min(n.d, P.Ld * 0.98);
  });
  notes.sort((a, b) => a.t - b.t);
  const fn = Synth.inst[r.inst];
  const data = levelTo(await Synth.renderLoop(P, (c, o) => notes.forEach(n => fn(c, o, n.t, n.m, n.d, n.v))));
  const inst = Synth.HUM_INSTS.find(i => i.id === r.inst);
  const tr = makeTrack({ name: `${inst ? inst.name : '건반'} 연주`, kind: 'keys', data, notes, inst: r.inst });
  addTrack(tr, r.replaceIdx ?? S.tracks.length);
  if (r.stopAfter) stopTransport();
  toast(`음 ${notes.length}개로 층을 만들었어요`);
  openReview(tr);
  renderDeck();
}

// 방금 녹음 확인
function openReview(tr) { S.review = tr; tr.fresh = true; $('#reviewName').textContent = `"${tr.name}"`; $('#review').hidden = false; renderTracks(); }
function closeReview() {
  if (S.review) {
    S.review.fresh = false;
    if (S.review.solo && S.review._reviewSolo) { S.review.solo = false; S.review._reviewSolo = false; applyGains(); }
  }
  S.review = null; $('#review').hidden = true; renderTracks();
}

// ================= 층별 확인 / 차례로 듣기 =================
function setLayerView(n) {
  S.layerView = n;
  if (S.tour) endTour(false);
  applyGains(); renderTracks();
}
async function startTour() {
  await ensureAudio();
  if (S.tour) { endTour(true); return; }
  if (S.tracks.length < 2) return;
  stopPreview();
  S.tour = true; S.layerView = 1; S.didTour = true; renderMission();
  startTransport(ctx.currentTime + 0.08);
  T.tourAt = 0;          // 첫 바퀴는 1층만
  applyGains(); renderTracks();
  toast('한 바퀴마다 한 층씩 더해져요');
}
function endTour(msg) {
  S.tour = false; S.layerView = null;
  applyGains(); renderTracks();
  if (msg) toast('차례로 듣기를 끝냈어요');
}

// ================= 미리 듣기 (소리 모음집·허밍) =================
function playPreview(data, tag) {
  stopPreview();
  const P = S.locked || plan();
  const buf = ctx.createBuffer(1, data.length, P.sr);
  buf.copyToChannel(data, 0);
  const s = ctx.createBufferSource(); s.buffer = buf;
  const g = ctx.createGain(); g.gain.value = 0.85;
  s.connect(g).connect(previewOut);
  const now = ctx.currentTime + 0.03;
  let dur;
  if (T.playing && S.locked && data.length === S.locked.Ls) {
    s.loop = true;
    const off = now < T.loopStart ? 0 : mod(now - T.loopStart, S.locked.Ld);
    s.start(Math.max(now, T.loopStart), off);
    dur = S.locked.Ld * (S.locked.Ld < 4 ? 2 : 1);
  } else {
    s.loop = true; s.start(now, 0);
    dur = buf.duration * (buf.duration < 4 ? 2 : 1);
  }
  preview = { s, g, tag, end: now + dur };
  renderLib();
}
function stopPreview() {
  if (!preview) return;
  try { preview.s.stop(); } catch (e) { /* 이미 멈춤 */ }
  preview.s.disconnect();
  const tag = preview.tag; preview = null;
  if (tag === 'hum') $('#humPreview').textContent = '▶ 미리 듣기';
  renderLib();
}

// ================= 소리 모음집 =================
const libCache = new Map();
async function libData(item) {
  const P = S.locked || plan();
  const key = `${item.id}|${P.Ls}|${P.sr}|${P.bars}|${S.key}|${S.minor}`;
  if (!libCache.has(key)) {
    const H = Synth.harmony(P, S.key, S.minor);
    const d = await Synth.renderLoop(P, item.make(P, H));
    // 종류마다 크기를 비슷하게 맞춰요
    const target = { drum: 0.9, perc: 0.5, bass: 0.75, chord: 0.55 }[item.cat] || 0.6;
    let pk = 0; for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i]));
    if (pk > 0) { const k = target / pk; for (let i = 0; i < d.length; i++) d[i] *= k; }
    libCache.set(key, d);
  }
  return libCache.get(key);
}
async function libPreview(item) {
  await ensureAudio();
  if (preview && preview.tag === item.id) { stopPreview(); return; }
  const d = await libData(item);
  playPreview(d, item.id);
}
async function libAdd(item) {
  await ensureAudio();
  if (S.rec) { toast('녹음이 끝난 뒤에 쌓을 수 있어요'); return; }
  stopPreview();
  lock();
  const d = await libData(item);
  const tr = makeTrack({ name: item.name, kind: 'lib', data: d.slice() });
  addTrack(tr);
  toast(`"${item.name}" 층을 쌓았어요`);
}

// 내 소리 파일 불러오기 (화면 녹화 영상도 돼요) → 맞추기 창
let IMP = null;
// 소리가 몇 초마다 되풀이되는지 찾아요 (소리 크기 흐름의 자기상관)
function detectPeriod(x, sr) {
  const hop = Math.round(sr * 0.01), n = Math.floor(x.length / hop);
  if (n < 300) return null;
  const e = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < hop; j += 2) { const v = x[i * hop + j]; s += v * v; } e[i] = Math.sqrt(s / (hop / 2)); }
  let mean = 0; for (let i = 0; i < n; i++) mean += e[i]; mean /= n;
  for (let i = 0; i < n; i++) e[i] -= mean;
  const lo = 120, hi = Math.min(2000, Math.floor(n / 2));
  if (hi <= lo) return null;
  const c = new Float32Array(hi + 2);
  let best = 0;
  for (let L = lo; L <= hi + 1; L++) {
    let s = 0, a = 0, b = 0;
    for (let i = 0; i + L < n; i++) { s += e[i] * e[i + L]; a += e[i] * e[i]; b += e[i + L] * e[i + L]; }
    c[L] = a && b ? s / Math.sqrt(a * b) : 0;
    if (L <= hi && c[L] > best) best = c[L];
  }
  if (best < 0.3) return null;
  for (let L = lo + 1; L <= hi; L++) {
    if (c[L] >= 0.88 * best && c[L] >= c[L - 1] && c[L] >= c[L + 1]) {
      const den = c[L - 1] - 2 * c[L] + c[L + 1];
      const off = den ? (c[L - 1] - c[L + 1]) / (2 * den) : 0;
      return { sec: (L + off) * 0.01, conf: c[L] };
    }
  }
  return null;
}
// 소리 모양(파형)까지 비교해서 정확한 길이를 찾고, 두 배·네 배 길이가 더 잘 맞는지도 봐요
// (드럼은 1마디마다 같아도 화음·멜로디는 2마디마다 되풀이될 수 있어서)
function refinePeriod(x, sr, approx) {
  const k = Math.max(1, Math.round(sr / 11025)), fs = sr / k, n = Math.floor(x.length / k);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < k; j++) s += x[i * k + j]; y[i] = s / k; }
  const score = sec => {
    const c0 = Math.round(sec * fs), span = Math.round(0.012 * fs);
    const win = Math.min(n - c0 - span - 1, Math.round(6 * fs));
    if (win < fs * 0.8) return null;
    let best = { c: -1, lag: c0 };
    for (let L = c0 - span; L <= c0 + span; L++) {
      let s = 0, a = 0, b = 0;
      for (let i = 0; i < win; i += 2) { const p = y[i], q = y[i + L]; s += p * q; a += p * p; b += q * q; }
      const c = a && b ? s / Math.sqrt(a * b) : 0;
      if (c > best.c) best = { c, lag: L };
    }
    return { c: best.c, sec: best.lag / fs };
  };
  let cur = score(approx);
  if (!cur) return approx;
  for (const mul of [2, 4]) {
    const nx = score(approx * mul);
    if (nx && nx.c > cur.c + 0.05) cur = nx;
  }
  return cur.sec;
}
// 그 길이에 맞는 빠르기·마디 수 찾기
function matchTempo(sec) {
  let best = null;
  for (const bars of [1, 2, 4, 8]) for (let bpm = 50; bpm <= 200; bpm++) {
    const err = Math.abs(bars * 240 / bpm - sec) / sec + (bpm < 70 || bpm > 150 ? 0.004 : 0);
    if (!best || err < best.err) best = { bpm, bars, err };
  }
  return best;
}
function impPlan() {
  if (S.locked) return S.locked;
  const sr = ctx.sampleRate, sec = IMP.bars * 240 / IMP.bpm, Ls = Math.round(sec * sr), Ld = Ls / sr;
  return { bars: IMP.bars, bpm: IMP.bpm, sec, sr, Ls, Ld, beat: Ld / (IMP.bars * 4), mode: 'beat' };
}
function impSlice() {
  const P = impPlan(), d = new Float32Array(P.Ls), s0 = Math.round(IMP.start * P.sr);
  for (let i = 0; i < P.Ls; i++) { const j = s0 + i; d[i] = j < IMP.full.length ? IMP.full[j] : 0; }
  return d;
}
async function importFile(file) {
  await ensureAudio();
  if (S.rec) { toast('녹음이 끝난 뒤에 불러올 수 있어요'); return; }
  if (file.size > 400 * 1048576) { toast('파일이 너무 커요. 1~2분 정도로 짧게 녹화한 걸 골라 주세요.'); return; }
  toast('파일을 여는 중…');
  let ab;
  try { ab = await ctx.decodeAudioData(await file.arrayBuffer()); }
  catch (e) { toast('이 파일에서 소리를 꺼내지 못했어요. mp3, wav, m4a 또는 화면 녹화 영상(mp4)을 골라 주세요.'); return; }
  const chs = ab.numberOfChannels, full = new Float32Array(ab.length);
  for (let c = 0; c < chs; c++) { const src = ab.getChannelData(c); for (let i = 0; i < src.length; i++) full[i] += src[i] / chs; }
  let pk = 0; for (let i = 0; i < full.length; i++) pk = Math.max(pk, Math.abs(full[i]));
  if (pk < 0.002) { toast('이 파일에는 소리가 거의 없어요. 화면 녹화할 때 "미디어 소리"를 켰는지 확인해 주세요.'); return; }
  // 처음 소리가 나는 곳
  let first = 0; for (let i = 0; i < full.length; i++) if (Math.abs(full[i]) > pk * 0.15) { first = i; break; }
  IMP = { full, sr: ab.sampleRate, dur: ab.duration, name: file.name.replace(/\.[^.]+$/, '').slice(0, 24) || '내 소리', start: Math.max(0, first / ab.sampleRate - 0.01), bpm: S.bpm, bars: S.bars, found: null };
  if (!S.locked) {
    const per = detectPeriod(full.subarray(first, Math.min(full.length, first + ab.sampleRate * 60)), ab.sampleRate);
    if (per) {
      const seg = full.subarray(first, Math.min(full.length, first + ab.sampleRate * 60));
      const sec = refinePeriod(seg, ab.sampleRate, per.sec);
      const m = matchTempo(sec); IMP.bpm = m.bpm; IMP.bars = m.bars; IMP.found = sec;
    }
  }
  $('#impModal').hidden = false;
  renderImp();
}
function renderImp() {
  const P = impPlan();
  const maxStart = Math.max(0, IMP.dur - P.Ld);
  IMP.start = Math.max(0, Math.min(maxStart, IMP.start));
  $('#impStart').max = maxStart.toFixed(3); $('#impStart').value = IMP.start;
  $('#impStartOut').textContent = `${IMP.start.toFixed(2)}초부터`;
  $('#impTempo').hidden = !!S.locked;
  if (!S.locked) {
    $('#impTempoText').innerHTML = (IMP.found ? `이 소리는 약 <b>${IMP.found.toFixed(2)}초</b>마다 되풀이돼요. ` : '되풀이 길이를 찾지 못했어요. ') +
      `한 층을 <b>${IMP.bars}마디 · ${IMP.bpm} BPM (${P.Ld.toFixed(2)}초)</b>로 맞출게요.`;
  }
  $('#impInfo').textContent = `${IMP.name} · 전체 ${IMP.dur.toFixed(1)}초 중 노란 부분(${P.Ld.toFixed(2)}초)이 한 층이 돼요. ` +
    (IMP.dur < P.Ld ? '파일이 한 층보다 짧아서 뒤는 조용하게 채워요.' : '노란 부분을 끌거나 아래 막대로 시작 위치를 맞춰 보세요.');
  drawImp();
  if (preview && preview.tag === 'imp') impPreview(true);
}
function drawImp() {
  const cv = $('#impWave'), dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 500, h = cv.clientHeight || 90;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement), col = k => css.getPropertyValue(k).trim();
  const P = impPlan(), d = IMP.full, sr = ctx.sampleRate, per = d.length / w;
  const x0 = IMP.start / IMP.dur * w, x1 = Math.min(w, (IMP.start + P.Ld) / IMP.dur * w);
  g.fillStyle = col('--accent'); g.globalAlpha = 0.18; g.fillRect(x0, 0, x1 - x0, h); g.globalAlpha = 1;
  // 박자 줄 (한 층 안)
  g.fillStyle = col('--accent'); g.globalAlpha = 0.5;
  for (let k = 0; k <= P.bars * 4; k++) { const x = (IMP.start + k * P.beat) / IMP.dur * w; if (x <= w) g.fillRect(x, 0, k % 4 ? 1 : 2, h); }
  g.globalAlpha = 1; g.fillStyle = col('--fg');
  let pk = 0; for (let i = 0; i < d.length; i += 16) pk = Math.max(pk, Math.abs(d[i]));
  for (let x = 0; x < w; x++) {
    let m = 0; const s = Math.floor(x * per), e = Math.floor((x + 1) * per);
    for (let i = s; i < e; i += 8) m = Math.max(m, Math.abs(d[i]));
    const bh = Math.max(1, m / (pk || 1) * (h - 8));
    g.globalAlpha = x >= x0 && x <= x1 ? 0.9 : 0.35;
    g.fillRect(x, (h - bh) / 2, 1, bh);
  }
  g.globalAlpha = 1;
}
async function impPreview(force) {
  if (!force && preview && preview.tag === 'imp') { stopPreview(); $('#impPreview').textContent = '▶ 미리 듣기'; return; }
  const d = impSlice();
  playPreview(d, 'imp');
  $('#impPreview').textContent = '■ 멈추기';
}
function impAdd() {
  stopPreview();
  if (!S.locked) { S.mode = 'beat'; S.bpm = IMP.bpm; S.bars = IMP.bars; saveSettings(); lock(); }
  const d = impSlice();
  polish(d);
  addTrack(makeTrack({ name: IMP.name, kind: 'file', data: d }));
  toast(`"${IMP.name}" 층을 쌓았어요`);
  closeImp();
}
function closeImp() { if (preview && preview.tag === 'imp') stopPreview(); $('#impModal').hidden = true; $('#impPreview').textContent = '▶ 미리 듣기'; IMP = null; }
$('#impClose').addEventListener('click', closeImp);
$('#impStart').addEventListener('input', e => { IMP.start = +e.target.value; renderImp(); });
$('#impBack').addEventListener('click', () => { IMP.start -= 0.02; renderImp(); });
$('#impFwd').addEventListener('click', () => { IMP.start += 0.02; renderImp(); });
$('#impBeatBack').addEventListener('click', () => { IMP.start -= impPlan().beat; renderImp(); });
$('#impBeatFwd').addEventListener('click', () => { IMP.start += impPlan().beat; renderImp(); });
$('#impHalf').addEventListener('click', () => { if (IMP.bars > 1) IMP.bars /= 2; else IMP.bpm = Math.min(200, IMP.bpm * 2); renderImp(); });
$('#impDouble').addEventListener('click', () => { if (IMP.bars < 8) IMP.bars *= 2; else IMP.bpm = Math.max(50, Math.round(IMP.bpm / 2)); renderImp(); });
$('#impBpmDown').addEventListener('click', () => { IMP.bpm = Math.max(50, IMP.bpm - 1); renderImp(); });
$('#impBpmUp').addEventListener('click', () => { IMP.bpm = Math.min(200, IMP.bpm + 1); renderImp(); });
$('#impPreview').addEventListener('click', () => impPreview(false));
$('#impAdd').addEventListener('click', impAdd);
{
  const cv = $('#impWave');
  const setFrom = e => { const r = cv.getBoundingClientRect(); const P = impPlan(); IMP.start = (e.clientX - r.left) / r.width * IMP.dur - P.Ld / 2; renderImp(); };
  let drag = false;
  cv.addEventListener('pointerdown', e => { if (!IMP) return; drag = true; try { cv.setPointerCapture(e.pointerId); } catch (err) { /* 괜찮아요 */ } setFrom(e); });
  cv.addEventListener('pointermove', e => { if (drag && IMP) setFrom(e); });
  ['pointerup', 'pointercancel'].forEach(ev => cv.addEventListener(ev, () => { drag = false; }));
}

// ================= 층 고치기 (소리 위치·크기) =================
// 녹음한 층: 소리가 시작하는 곳마다 덩어리로 나눠 옮기거나 크기를 바꿔요.
// 건반·허밍 층: 음표 하나하나를 옮기고, 높이·세기를 바꿔요.
let ED = null;
const SNAPS = { q16: ['16분음표', 1 / 4], q8: ['8분음표', 1 / 2], q4: ['1박', 1], free: ['자유롭게', 0] };
function edStep() { const f = SNAPS[ED.snap][1]; return f ? ED.P.beat * f : 0.01; }
function makeSegs(d, P) {
  const L = d.length, sr = P.sr, pre = Math.round(sr * 0.012);
  let on = detectOnsets(d, sr).map(o => mod(Math.round(o.t * sr) - pre, L)).sort((a, b) => a - b);
  const keep = [];
  on.forEach(x => { if (!keep.length || x - keep[keep.length - 1] > sr * 0.05) keep.push(x); });
  if (keep.length > 1 && keep[0] + L - keep[keep.length - 1] < sr * 0.05) keep.pop();
  if (!keep.length) keep.push(0);
  return keep.map((b, i) => {
    const next = i < keep.length - 1 ? keep[i + 1] : keep[0] + L;
    return { b0: b, len: next - b, pos: b, gain: 1, pre };
  });
}
function renderSegs() {
  const d = ED.orig, L = d.length, out = new Float32Array(L), h = 64;
  ED.segs.forEach(sg => {
    if (sg.gain <= 0) return;
    const start = sg.b0 - h, n = sg.len + 2 * h, dst = sg.pos - h + ED.shift;
    for (let k = 0; k < n; k++) {
      let w = 1;
      if (k < 2 * h) w = k / (2 * h); else if (k >= n - 2 * h) w = (n - k) / (2 * h);
      const si = ((start + k) % L + L) % L, di = ((dst + k) % L + L) % L;
      out[di] += d[si] * w * sg.gain;
    }
  });
  return out;
}
function rmsOf(d) { let s = 0; for (let i = 0; i < d.length; i++) s += d[i] * d[i]; return Math.sqrt(s / d.length); }
async function renderEdNotes() {
  const fn = Synth.inst[ED.tr.inst];
  const notes = ED.notes.filter(n => !n.del).map(n => ({ ...n, t: mod(n.t + ED.shiftT, ED.P.Ld) }));
  const raw = await Synth.renderLoop(ED.P, (c, o) => notes.forEach(n => fn(c, o, n.t, n.m, n.d, n.v)));
  for (let i = 0; i < raw.length; i++) raw[i] *= ED.k;
  return { data: raw, notes };
}
function setTrackData(tr, data, notes) {
  tr.data = data;
  const b = ctx.createBuffer(1, data.length, S.locked.sr); b.copyToChannel(data, 0); tr.buf = b;
  tr.notes = notes || null;
  tr.onsets = notes ? notes.map(n => ({ t: n.t, s: Math.min(1, n.v) })) : detectOnsets(data, S.locked.sr);
  tr._stored = false;
  if (T.playing && tr.src) startSrcLive(tr);
  const el = document.querySelector(`#tracks .track[data-id="${tr.id}"] canvas`);
  if (el) drawWave(el, tr);
  layoutGhost(); scheduleSave();
}
async function openEditor(tr) {
  if (S.rec) { toast('녹음이 끝난 뒤에 고칠 수 있어요'); return; }
  await ensureAudio();
  const P = S.locked;
  const isNotes = !!(tr.notes && tr.notes.length && tr.inst && Synth.inst[tr.inst]);
  ED = { tr, P, isNotes, snap: store.get('loopst-snap', 'q16'), sel: -1, shift: 0, shiftT: 0, changed: false,
    before: { data: tr.data, notes: tr.notes ? tr.notes.map(n => ({ ...n })) : null } };
  if (isNotes) {
    ED.notes = tr.notes.map(n => ({ ...n, v: n.v ?? 0.85, _o: { ...n, v: n.v ?? 0.85 } }));
    ED.k = 1;
    const fn = Synth.inst[tr.inst];
    const raw = await Synth.renderLoop(P, (c, o) => tr.notes.forEach(n => fn(c, o, n.t, n.m, n.d, n.v ?? 0.85)));
    const r0 = rmsOf(raw); ED.k = r0 ? rmsOf(tr.data) / r0 : 1;
  } else {
    ED.orig = tr.data;
    ED.segs = makeSegs(tr.data, P);
  }
  $('#edTitle').textContent = `${S.tracks.indexOf(tr) + 1}층 · ${tr.name} 고치기`;
  $('#edHint').textContent = isNotes
    ? '음표를 눌러 고른 뒤 끌어서 옮기거나(위아래로 끌면 높이), 아래 버튼으로 바꿔요. 바꾸는 대로 바로 들려요.'
    : `이 층에서 소리 덩어리 ${ED.segs.length}개를 찾았어요. 덩어리를 눌러 고른 뒤 끌어서 옮기거나 아래 버튼으로 크기를 바꿔요. 바꾸는 대로 바로 들려요.`;
  $$('.ed-note-only').forEach(el => { el.hidden = !isNotes; });
  $('#edSnap').value = ED.snap;
  $('#edSolo').classList.toggle('on', tr.solo);
  $('#edModal').hidden = false;
  if (!T.playing && S.tracks.length) startTransport(ctx.currentTime + 0.06);
  edDraw(); edInfo();
}
let edApplyT = 0;
function edChanged() { ED.changed = true; edDraw(); edInfo(); clearTimeout(edApplyT); edApplyT = setTimeout(edApply, 60); }
async function edApply() {
  if (!ED) return;
  const E = ED;
  if (E.isNotes) { const r = await renderEdNotes(); if (ED === E) setTrackData(E.tr, r.data, r.notes); }
  else setTrackData(E.tr, renderSegs(), null);
}
function edItems() { return ED.isNotes ? ED.notes : ED.segs; }
function posLabel(t) {
  const P = ED.P, x = mod(t, P.Ld), b = Math.floor(x / P.beat + 1e-6);
  const sub = Math.round((x - b * P.beat) / (P.beat / 4));
  return `${Math.floor(b / 4) + 1}마디 ${b % 4 + 1}박${sub > 0 && sub < 4 ? ` + ${sub}/4박` : ''}`;
}
function edInfo() {
  const it = edItems()[ED.sel];
  const has = !!it;
  $$('#edTools [data-ed]').forEach(b => { if (b.dataset.ed !== 'solo') b.disabled = !has; });
  if (!has) { $('#edSel').textContent = '소리를 눌러 골라 주세요'; $('#edGain').textContent = ''; return; }
  if (ED.isNotes) {
    $('#edSel').textContent = `${NOTE_KO[mod(it.m, 12)]} (${NOTE_EN[mod(it.m, 12)]}${Math.floor(it.m / 12) - 1}) · ${posLabel(it.t + ED.shiftT)}${it.del ? ' · 지움' : ''}`;
    $('#edGain').textContent = `${Math.round(it.v / 0.85 * 100)}%`;
  } else {
    $('#edSel').textContent = `${ED.sel + 1}번째 소리 · ${posLabel((it.pos + it.pre + ED.shift) / ED.P.sr)}${it.gain <= 0 ? ' · 지움' : ''}`;
    $('#edGain').textContent = `${Math.round(it.gain * 100)}%`;
  }
}
function edDraw() {
  const cv = $('#edCanvas'), dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 560, h = cv.clientHeight || 150;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement), col = k => css.getPropertyValue(k).trim();
  const P = ED.P, tr = ED.tr;
  g.clearRect(0, 0, w, h);
  const sub = P.bars * 16;
  for (let i = 0; i <= sub; i++) {
    g.fillStyle = col('--line');
    g.globalAlpha = i % 16 === 0 ? 1 : i % 4 === 0 ? 0.6 : 0.2;
    g.fillRect(Math.round(i / sub * w), 0, i % 16 === 0 ? 2 : 1, h);
  }
  g.globalAlpha = 1; g.fillStyle = col('--muted'); g.font = '600 10px "JetBrains Mono", monospace';
  for (let b = 0; b < P.bars; b++) g.fillText(String(b + 1), b / P.bars * w + 4, 11);
  if (ED.isNotes) {
    const live = ED.notes.filter(n => !n.del);
    const ms = (live.length ? live : ED.notes).map(n => n.m);
    const lo = Math.min(...ms) - 3, hi = Math.max(...ms) + 3, span = Math.max(10, hi - lo);
    ED.lane = (h - 16) / span; ED.lo = lo; ED.hi = hi;
    const y = m => 14 + (hi - m) * ED.lane;
    ED.notes.forEach((n, i) => {
      const t = mod(n.t + ED.shiftT, P.Ld), x = t / P.Ld * w, nw = Math.max(6, n.d / P.Ld * w - 1), ny = y(n.m) - ED.lane / 2, nh = Math.max(8, ED.lane * 0.85);
      g.globalAlpha = n.del ? 0.15 : 0.35 + 0.65 * Math.min(1, n.v);
      g.fillStyle = tr.color;
      [0, -w].forEach(off => g.fillRect(x + off, ny, nw, nh));
      if (i === ED.sel) { g.globalAlpha = 1; g.strokeStyle = col('--fg'); g.lineWidth = 2; g.strokeRect(x, ny, nw, nh); }
      if (nw > 22 && !n.del) { g.globalAlpha = 1; g.fillStyle = col('--bg'); g.font = '700 10px "IBM Plex Sans KR", sans-serif'; g.fillText(NOTE_KO[mod(n.m, 12)], x + 3, ny + nh / 2 + 4); }
    });
  } else {
    const d = ED.orig, L = d.length;
    let pk = 0; for (let i = 0; i < L; i += 8) pk = Math.max(pk, Math.abs(d[i]));
    const mid = 16 + (h - 20) / 2, amp = (h - 24) / 2;
    ED.segs.forEach((sg, i) => {
      const x0 = mod(sg.pos + ED.shift, L) / L * w, sw = Math.max(3, sg.len / L * w);
      [0, -w].forEach(off => {
        const xs = x0 + off;
        if (xs > w || xs + sw < 0) return;
        g.globalAlpha = i === ED.sel ? 0.32 : 0.12; g.fillStyle = tr.color; g.fillRect(xs, 15, sw, h - 16);
        g.globalAlpha = sg.gain <= 0 ? 0.15 : 0.9;
        const per = sg.len / sw;
        for (let px = 0; px < sw; px++) {
          let m = 0; const s0 = sg.b0 + Math.floor(px * per), s1 = sg.b0 + Math.floor((px + 1) * per);
          for (let k = s0; k < s1; k += 4) m = Math.max(m, Math.abs(d[((k % L) + L) % L]));
          const bh = Math.max(1, m / (pk || 1) * amp * Math.min(2, sg.gain));
          g.fillRect(xs + px, mid - bh, 1, bh * 2);
        }
        // 덩어리 시작 표시
        g.globalAlpha = 0.9; g.fillStyle = tr.color;
        g.beginPath(); g.moveTo(xs, 15); g.lineTo(xs + 7, 15); g.lineTo(xs, 23); g.closePath(); g.fill();
        g.fillRect(xs, 15, 1.5, h - 16);
        if (i === ED.sel) { g.globalAlpha = 1; g.strokeStyle = col('--fg'); g.lineWidth = 2; g.strokeRect(xs + 1, 16, sw - 2, h - 18); }
      });
      g.globalAlpha = 1;
    });
  }
  g.globalAlpha = 1;
}
function edHit(x, yy) {
  const w = $('#edCanvas').clientWidth, P = ED.P;
  if (ED.isNotes) {
    let best = -1, bd = 1e9;
    ED.notes.forEach((n, i) => {
      const t = mod(n.t + ED.shiftT, P.Ld), x0 = t / P.Ld * w, x1 = x0 + Math.max(10, n.d / P.Ld * w);
      const ny = 14 + (ED.hi - n.m) * ED.lane;
      const inX = x >= x0 - 6 && x <= x1 + 6, dy = Math.abs(yy - ny);
      if (inX && dy < Math.max(14, ED.lane) && dy < bd) { bd = dy; best = i; }
    });
    return best;
  }
  const L = ED.orig.length, t = x / w * L;
  let best = -1;
  ED.segs.forEach((sg, i) => { const p = mod(sg.pos + ED.shift, L); const rel = mod(t - p, L); if (rel <= sg.len && (best < 0 || rel < mod(t - mod(ED.segs[best].pos + ED.shift, L), L))) best = i; });
  return best;
}
function edMove(dir) {
  const it = edItems()[ED.sel]; if (!it) return;
  const st = edStep();
  if (ED.isNotes) it.t = mod(it.t + dir * st, ED.P.Ld);
  else it.pos = mod(it.pos + Math.round(dir * st * ED.P.sr), ED.orig.length);
  edChanged();
}
{
  const cv = $('#edCanvas');
  let drag = null;
  cv.addEventListener('pointerdown', e => {
    if (!ED) return;
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const i = edHit(x, y);
    ED.sel = i; edDraw(); edInfo();
    if (i < 0) return;
    try { cv.setPointerCapture(e.pointerId); } catch (err) { /* 괜찮아요 */ }
    const it = edItems()[i];
    drag = { x, y, t: ED.isNotes ? it.t : it.pos, m: it.m, moved: false };
  });
  cv.addEventListener('pointermove', e => {
    if (!drag || !ED) return;
    const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, w = r.width;
    const it = edItems()[ED.sel], P = ED.P, st = edStep();
    if (Math.abs(x - drag.x) < 4 && Math.abs(y - drag.y) < 4 && !drag.moved) return;
    drag.moved = true;
    const dt = (x - drag.x) / w * P.Ld;
    if (ED.isNotes) {
      it.t = mod(Math.round((drag.t + dt) / st) * st, P.Ld);
      it.m = Math.max(24, Math.min(100, drag.m + Math.round(-(y - drag.y) / Math.max(6, ED.lane))));
    } else {
      const onset = (drag.t + it.pre) / P.sr + dt;
      it.pos = mod(Math.round((Math.round(onset / st) * st) * P.sr) - it.pre, ED.orig.length);
    }
    ED.changed = true; edDraw(); edInfo();
  });
  ['pointerup', 'pointercancel'].forEach(ev => cv.addEventListener(ev, () => { if (drag && drag.moved) edChanged(); drag = null; }));
}
$('#edTools').addEventListener('click', e => {
  const b = e.target.closest('[data-ed]'); if (!b || !ED) return;
  const a = b.dataset.ed, it = edItems()[ED.sel];
  if (a === 'solo') { ED.tr.solo = !ED.tr.solo; b.classList.toggle('on', ED.tr.solo); applyGains(); renderTracks(); return; }
  if (!it) return;
  if (a === 'left') edMove(-1);
  else if (a === 'right') edMove(1);
  else if (a === 'up' && ED.isNotes) { it.m = Math.min(100, it.m + 1); edChanged(); }
  else if (a === 'down' && ED.isNotes) { it.m = Math.max(24, it.m - 1); edChanged(); }
  else if (a === 'quiet' || a === 'loud') {
    const d = a === 'loud' ? 1 : -1;
    if (ED.isNotes) { it.del = false; it.v = Math.max(0.1, Math.min(1.7, Math.round((it.v + d * 0.17) * 100) / 100)); }
    else it.gain = Math.max(0, Math.min(2, Math.round((it.gain + d * 0.2) * 10) / 10));
    edChanged();
  }
  else if (a === 'del') { if (ED.isNotes) it.del = !it.del; else it.gain = it.gain > 0 ? 0 : 1; edChanged(); }
  else if (a === 'reset') { if (ED.isNotes) { Object.assign(it, it._o); it.del = false; } else { it.pos = it.b0; it.gain = 1; } edChanged(); }
});
$('#edShift').addEventListener('click', e => {
  const b = e.target.closest('[data-shift]'); if (!b || !ED) return;
  const a = b.dataset.shift, st = edStep();
  if (a === 'reset') {
    ED.shift = 0; ED.shiftT = 0;
    if (ED.isNotes) ED.notes.forEach(n => { Object.assign(n, n._o); n.del = false; });
    else ED.segs.forEach(sg => { sg.pos = sg.b0; sg.gain = 1; });
  } else {
    const dir = a === 'left' ? -1 : 1;
    if (ED.isNotes) ED.shiftT = mod(ED.shiftT + dir * st, ED.P.Ld);
    else ED.shift = mod(ED.shift + Math.round(dir * st * ED.P.sr), ED.orig.length);
  }
  edChanged();
});
$('#edSnap').addEventListener('change', e => { if (!ED) return; ED.snap = e.target.value; store.set('loopst-snap', ED.snap); });
async function closeEditor(keep) {
  if (!ED) return;
  clearTimeout(edApplyT);
  const E = ED;
  if (keep && E.changed) {
    await edApply();
    pushUndo({ t: 'edit', tr: E.tr, data: E.before.data, notes: E.before.notes });
    toast('고친 대로 저장했어요. ↩ 되돌리기로 되돌릴 수 있어요');
  } else if (E.changed) {
    setTrackData(E.tr, E.before.data, E.before.notes);
  }
  ED = null;
  $('#edModal').hidden = true;
  renderTracks();
}
$('#edDone').addEventListener('click', () => closeEditor(true));
$('#edCancel').addEventListener('click', () => closeEditor(false));
$('#edClose').addEventListener('click', () => closeEditor(true));

// ================= 허밍 → 악기 =================
let H = null;
async function openHum({ data, fromRec = false, srcTrack = null }) {
  const P = S.locked;
  const me = H = { data, an: null, fromRec, srcTrack, inst: S.lastInst, octAdj: 0, autoOct: 0, notes: [], rendered: null };
  $('#optSnap').checked = true; $('#optQuant').checked = true;
  $('#optKeep').checked = false;
  $('#keepVoiceRow').lastChild.textContent = srcTrack ? ' 원래 목소리 층도 남기기' : ' 내 목소리 층도 같이 남기기';
  renderInstChips();
  $('#humAdd').disabled = true; $('#humPreview').disabled = true;
  $('#humInfo').textContent = Pitch.aiReady ? '🤖 AI가 음을 듣는 중… 0%' : '🤖 음높이 AI를 불러오는 중… (처음 한 번만 조금 걸려요)';
  $('#humModal').hidden = false;
  const cv = $('#roll'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
  const an = await Pitch.analyze(data, P.sr, {
    onProgress: f => { if (H === me) $('#humInfo').textContent = `🤖 AI가 음을 듣는 중… ${Math.round(f * 100)}%`; },
  });
  if (H !== me) return;                                   // 기다리는 동안 창을 닫았어요
  me.an = an;
  rebuildHum();
}
function humBase() {
  const P = S.locked;
  return Pitch.notes(H.an, { snap: $('#optSnap').checked, keyRoot: S.key, minor: S.minor, quant: $('#optQuant').checked, step: P.beat / 4, loopDur: P.Ld });
}
function rebuildHum() {
  if (!H || !H.an) return;
  const base = humBase();
  H.tune = base.tune;
  const inst = Synth.HUM_INSTS.find(i => i.id === H.inst);
  let shift = 0;
  if (base.length) {
    const ms = base.map(n => n.m).sort((a, b) => a - b), medm = ms[ms.length >> 1];
    shift = Math.max(-3, Math.min(3, Math.round((inst.center - medm) / 12)));
  }
  H.autoOct = shift;
  H.notes = base.map(n => ({ ...n, m: n.m + 12 * (shift + H.octAdj) }));
  H.rendered = null;
  const sign = H.octAdj > 0 ? '+' : '';
  $('#octOut').textContent = H.octAdj ? `${sign}${H.octAdj}` : '자동';
  if (base.length) {
    const names = H.notes.slice(0, 8).map(n => NOTE_KO[mod(n.m, 12)]).join(' ');
    const how = H.an.src === 'ai' ? '🤖 AI로 ' : '';
    const k = base.key && !base.key.mine ? ` 부른 음들이 ${NOTE_KO[base.key.root]} ${base.key.minor ? '단조' : '장조'}에 더 잘 맞아서 그 음계로 맞췄어요.` : '';
    $('#humInfo').textContent = `${how}음표 ${base.length}개를 찾았어요: ${names}${H.notes.length > 8 ? ' …' : ''}.${k} 악기를 바꿔 가며 미리 들어 보세요.`;
  } else {
    $('#humInfo').textContent = '음을 찾지 못했어요. "음~" 또는 "루~" 하고 또렷하게, 조금 크게 흥얼거려 다시 녹음해 보세요.';
  }
  $('#humAdd').disabled = !base.length;
  $('#humPreview').disabled = !base.length;
  drawRoll();
  if (preview && preview.tag === 'hum') humPreview(true);
}
async function humRender() {
  if (H.rendered) return H.rendered;
  const P = S.locked, fn = Synth.inst[H.inst], notes = H.notes;
  H.rendered = levelTo(await Synth.renderLoop(P, (c, out) => notes.forEach(n => fn(c, out, n.t, n.m, n.d, n.v))));
  return H.rendered;
}
async function humPreview(force) {
  await ensureAudio();
  if (!force && preview && preview.tag === 'hum') { stopPreview(); return; }
  const btn = $('#humPreview');
  btn.textContent = '만드는 중…';
  const d = await humRender();
  playPreview(d, 'hum');
  btn.textContent = '■ 멈추기';
}
async function humAdd() {
  const d = await humRender();
  stopPreview();
  const inst = Synth.HUM_INSTS.find(i => i.id === H.inst);
  const tr = makeTrack({ name: `${inst.name} 멜로디`, kind: 'hum', data: d.slice(), notes: H.notes, inst: H.inst });
  const keep = $('#optKeep').checked;
  if (H.srcTrack) {
    if (keep) addTrack(tr, S.tracks.indexOf(H.srcTrack) + 1);
    else replaceTrack(H.srcTrack, tr);
  } else {
    if (keep) {
      const n = S.tracks.filter(t => t.kind === 'mic').length + 1;
      addTrack(makeTrack({ name: `흥얼거림 ${n}`, kind: 'mic', data: H.data }));
    }
    addTrack(tr);
  }
  S.lastInst = H.inst; saveSettings();
  closeHum();
  openReview(tr);
}
function closeHum() {
  if (preview && preview.tag === 'hum') stopPreview();
  $('#humModal').hidden = true;
  H = null;
}
function renderInstChips() {
  $('#instChips').innerHTML = Synth.HUM_INSTS.map(i => `<button type="button" class="chip${i.id === H.inst ? ' on' : ''}" data-inst="${i.id}">${i.name}</button>`).join('');
}
function drawRoll() {
  const cv = $('#roll'), dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth || 560, h = cv.clientHeight || 170;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const col = k => css.getPropertyValue(k).trim();
  if (!H || !H.an) return;
  const P = S.locked, shift = 12 * (H.autoOct + H.octAdj) - (H.tune || 0), vth = H.an.vth || 0.75;
  const curve = H.an.frames.map(f => ({ t: f.t, m: isNaN(f.m) || f.c < vth ? NaN : f.m + shift }));
  const vals = H.notes.length ? H.notes.map(n => n.m) : curve.filter(c => !isNaN(c.m)).map(c => c.m);
  const lo = vals.length ? Math.floor(Math.min(...vals)) - 3 : 55;
  const hi = vals.length ? Math.ceil(Math.max(...vals)) + 3 : 79;
  const span = Math.max(12, hi - lo);
  const y = m => h - ((m - lo) / span) * h;
  const x = t => (t / P.Ld) * w;
  g.clearRect(0, 0, w, h);
  // 박자 줄
  for (let i = 0; i <= P.bars * 4; i++) {
    g.fillStyle = col('--line');
    g.globalAlpha = i % 4 === 0 ? 1 : 0.4;
    g.fillRect(Math.round(x(i * P.beat)), 0, 1, h);
  }
  g.globalAlpha = 1;
  // 부른 음높이 곡선
  g.strokeStyle = col('--cool'); g.globalAlpha = 0.55; g.lineWidth = 2; g.beginPath();
  let pen = false;
  curve.forEach(c => {
    if (isNaN(c.m) || c.m < lo - 2 || c.m > hi + 2) { pen = false; return; }
    if (!pen) { g.moveTo(x(c.t), y(c.m)); pen = true; } else g.lineTo(x(c.t), y(c.m));
  });
  g.stroke(); g.globalAlpha = 1;
  // 음표
  const nh = Math.max(5, h / span * 0.8);
  g.font = '600 11px "IBM Plex Sans KR", sans-serif'; g.textBaseline = 'middle';
  H.notes.forEach(n => {
    const nx = x(n.t), nw = Math.max(3, x(n.d) - 1), ny = y(n.m) - nh / 2;
    g.fillStyle = col('--accent'); g.fillRect(nx, ny, nw, nh);
    if (nw > 22) { g.fillStyle = col('--accent-ink'); g.fillText(NOTE_KO[mod(n.m, 12)], nx + 3, ny + nh / 2); }
  });
}

// ================= 내보내기 =================
function fileName(ext) {
  const d = new Date(), pad = v => String(v).padStart(2, '0');
  return `내루프_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
}
let lameP = null;
function loadLame() {
  if (window.lamejs) return Promise.resolve();
  if (!lameP) lameP = new Promise((ok, no) => {
    const sc = document.createElement('script');
    sc.src = 'js/vendor/lame.min.js?v=1';
    sc.onload = () => ok(); sc.onerror = () => { lameP = null; no(new Error('MP3 변환기를 불러오지 못했어요. 인터넷 연결을 확인하거나 WAV로 저장해 주세요.')); };
    document.head.appendChild(sc);
  });
  return lameP;
}
async function mp3Blob(d, sr, onProgress) {
  await loadLame();
  const enc = new lamejs.Mp3Encoder(1, sr, 160);
  const parts = [], N = 1152;
  for (let i = 0; i < d.length; i += N) {
    const n = Math.min(N, d.length - i), b = new Int16Array(n);
    for (let j = 0; j < n; j++) { const s = Math.max(-1, Math.min(1, d[i + j])); b[j] = s < 0 ? s * 0x8000 : s * 0x7fff; }
    const out = enc.encodeBuffer(b);
    if (out.length) parts.push(new Uint8Array(out));
    if ((i / N) % 300 === 299) { if (onProgress) onProgress(i / d.length); await new Promise(r => setTimeout(r)); }
  }
  const last = enc.flush();
  if (last.length) parts.push(new Uint8Array(last));
  return new Blob(parts, { type: 'audio/mpeg' });
}
// 파일 만들기 → 저장 창 (휴대폰은 내려받기가 막히는 경우가 많아서 공유로도 저장할 수 있게 해요)
let saved_ = null;
async function makeFile() {
  if (!S.tracks.length) return;
  const btn = $('#exportBtn'), fmt = $('#fmtSel').value;
  btn.disabled = true; btn.textContent = '소리 합치는 중…';
  try {
    const { data, sr } = await mixData();
    let blob;
    if (fmt === 'mp3') blob = await mp3Blob(data, sr, p => { btn.textContent = `MP3로 바꾸는 중… ${Math.round(p * 100)}%`; });
    else blob = wavBlob(data, sr);
    openSaveSheet(blob, fileName(fmt), data.length / sr, fmt);
  } catch (e) {
    toast((e && e.message) || '파일을 만들지 못했어요');
  } finally { btn.disabled = !S.tracks.length; btn.textContent = '💾 파일 만들기'; }
}
function openSaveSheet(blob, name, sec, fmt) {
  closeSaveSheet();
  const file = new File([blob], name, { type: blob.type });
  const url = URL.createObjectURL(blob);
  saved_ = { file, url };
  $('#savePreview').src = url;
  const mb = blob.size / 1048576;
  $('#saveInfo').textContent = `${name} · ${sec.toFixed(1)}초 · ${mb >= 1 ? mb.toFixed(1) + 'MB' : Math.round(blob.size / 1024) + 'KB'}`;
  let canShare = false;
  try { canShare = !!(navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { canShare = false; }
  $('#saveShare').hidden = !canShare;
  const isAndroid = /Android/i.test(navigator.userAgent);
  $('#saveHelp').textContent = isIOS
    ? '📤 저장·공유를 누르고 "파일에 저장"을 고르면 파일 앱에 저장돼요. 카카오톡이나 메시지로 바로 보낼 수도 있어요.'
    : isAndroid
      ? '📤 저장·공유를 누르면 드라이브나 카카오톡 등으로 저장하거나 보낼 수 있어요. ⬇ 내려받기는 휴대폰의 "다운로드" 폴더에 저장돼요.'
      : '⬇ 내려받기를 누르면 컴퓨터의 다운로드 폴더에 저장돼요.';
  $('#saveModal').hidden = false;
}
function closeSaveSheet() {
  $('#saveModal').hidden = true;
  const p = $('#savePreview'); p.pause(); p.removeAttribute('src');
  if (saved_) { const u = saved_.url; setTimeout(() => URL.revokeObjectURL(u), 60000); saved_ = null; }
}
$('#saveClose').addEventListener('click', closeSaveSheet);
$('#saveShare').addEventListener('click', async () => {
  if (!saved_) return;
  try {
    await navigator.share({ files: [saved_.file], title: '내 루프' });
    S.didExport = true; renderMission(); toast('보냈어요');
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('공유 창을 열지 못했어요. ⬇ 내려받기를 눌러 보세요.');
  }
});
$('#saveDl').addEventListener('click', () => {
  if (!saved_) return;
  const a = document.createElement('a');
  a.href = saved_.url; a.download = saved_.file.name;
  document.body.appendChild(a); a.click(); a.remove();
  S.didExport = true; renderMission();
  toast('내려받기를 시작했어요. 다운로드 폴더를 확인해 주세요. 안 보이면 📤 저장·공유를 써 보세요.');
});
async function mixData() {
  await ensureAudio();
  const P = S.locked, reps = +$('#repSel').value;
  {
    const oc = new OfflineAudioContext(1, P.Ls * reps, P.sr);
    const comp = oc.createDynamicsCompressor();
    comp.threshold.value = -10; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
    const m = oc.createGain(); m.gain.value = 0.9; m.connect(comp).connect(oc.destination);
    S.tracks.forEach((tr, i) => {
      if (!audible(tr, i)) return;
      const s = oc.createBufferSource(), g = oc.createGain();
      s.buffer = tr.buf; s.loop = true; g.gain.value = tr.vol;
      s.connect(g).connect(m); s.start(0);
    });
    const out = await oc.startRendering();
    return { data: out.getChannelData(0), sr: P.sr };
  }
}
function wavBlob(d, sr) {
  const n = d.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, d[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([buf], { type: 'audio/wav' });
}

// ================= 화면 그리기 =================
function bpmWord(b) {
  return b < 70 ? '느리게 (발라드)' : b < 95 ? '보통 빠르기 (걷는 정도)' : b < 120 ? '조금 빠르게 (팝)' : b < 145 ? '빠르게 (댄스)' : '아주 빠르게';
}
function renderSetup() {
  const L = !!S.locked, P = plan();
  $$('#modeSeg button').forEach(b => { b.classList.toggle('on', b.dataset.mode === S.mode); b.disabled = L; });
  $('#beatPanel').hidden = S.mode !== 'beat';
  $('#timePanel').hidden = S.mode !== 'time';
  $('#bpm').value = S.bpm; $('#bpmOut').textContent = S.bpm; $('#bpmWord').textContent = bpmWord(S.bpm);
  $$('#barChips .chip').forEach(b => { b.classList.toggle('on', +b.dataset.bars === S.bars); b.disabled = L; });
  $$('#easyBpm .chip').forEach(b => { b.classList.toggle('on', +b.dataset.bpm === S.bpm); b.disabled = L; });
  $$('#easyBars .chip').forEach(b => { b.classList.toggle('on', +b.dataset.bars === S.bars); b.disabled = L; });
  $('#secRange').value = S.sec; $('#secOut').textContent = `${(+S.sec).toFixed(1)}초`;
  $$('#secChips .chip').forEach(b => { b.classList.toggle('on', +b.dataset.sec === +S.sec); b.disabled = L; });
  ['#bpm', '#bpmUp', '#bpmDown', '#tapBtn', '#secRange'].forEach(s => { $(s).disabled = L; });
  $('#lockBadge').hidden = !L; $('#lockNote').hidden = !L;
  const sum = P.mode === 'beat'
    ? `한 층 = <b>${P.bars}마디</b> (${P.bars * 4}박) = <b>${P.Ld.toFixed(2)}초</b> · ${Math.round(P.bpm)} BPM`
    : `한 층 = <b>${P.Ld.toFixed(1)}초</b> · 메트로놈은 ${P.bars}마디(${P.bars * 4}박)로 나눠서 약 ${Math.round(P.bpm)} BPM`;
  $('#summary').innerHTML = sum;
  $('#keySel').value = S.key;
  $$('#scaleSeg button').forEach(b => b.classList.toggle('on', (b.dataset.minor === '1') === S.minor));
  buildTicks();
}
let ticksKey = '';
function buildTicks() {
  const P = plan(), k = `${P.bars}`;
  if (k === ticksKey) return;
  ticksKey = k;
  $('#loopTicks').innerHTML = Array.from({ length: P.bars }, (_, b) =>
    `<div class="bar">${P.bars <= 4 ? `<span>${b + 1}</span>` : ''}${'<div class="beat"><i></i></div>'.repeat(4)}</div>`).join('');
}

function renderDeck() {
  const r = S.rec;
  $('#playBtn').textContent = T.playing ? '■ 멈추기' : '▶ 재생';
  $('#playBtn').classList.toggle('on', T.playing);
  const recOn = r && r.kind === 'mic', humOn = r && r.kind === 'hum';
  const going = r && ctx && ctx.currentTime >= r.recStart;
  const busy = r && r.early;
  $('#recBtn').classList.toggle('on', !!recOn);
  $('#recBtn').innerHTML = !recOn ? '<span class="dot"></span>녹음해서 쌓기' : busy ? '저장하는 중…' : going ? '■ 여기까지 저장' : '<span class="dot"></span>녹음 취소';
  $('#humBtn').classList.toggle('on', !!humOn);
  $('#humBtn').textContent = !humOn ? '🎵 흥얼거려서 악기로' : busy ? '저장하는 중…' : going ? '■ 여기까지 저장' : '■ 흥얼거림 녹음 취소';
  if (r) recPhase = going ? 'go' : 'wait';
  const keysOn = r && r.kind === 'keys';
  if (recOn && going && !busy && r.continuous) $('#recBtn').innerHTML = `■ 그만 쌓기 <small>(${r.pass + 1}바퀴째)</small>`;
  $('#recBtn').disabled = !!(r && !recOn); $('#humBtn').disabled = !!(r && !humOn);
  const kbr = $('#kbRec');
  kbr.disabled = !!(r && !keysOn); kbr.classList.toggle('on', !!keysOn);
  kbr.innerHTML = !keysOn ? '<span class="dot"></span>건반 녹음해서 쌓기' : busy ? '저장하는 중…' : going ? '■ 여기까지 저장' : '<span class="dot"></span>녹음 취소';
  renderHint();
}
function renderHint() {
  const n = S.tracks.length;
  let h;
  if (S.rec) h = '🎧 녹음하는 동안 이미 쌓인 소리가 같이 들려요. 이어폰을 끼면 더 깨끗하게 녹음돼요.';
  else if (!n) h = '<b>시작하기:</b> ① 위에서 한 층의 길이를 정하고 ② <b>녹음해서 쌓기</b>를 누르면 "4, 3, 2, 1" 신호 뒤에 딱 그 길이만큼 녹음돼요. 소리 모음집에서 비트를 먼저 깔아도 좋아요.';
  else if (!T.playing) h = '<b>▶ 재생</b>을 눌러 쌓인 소리를 들어 보세요. 재생 중에 녹음을 누르면 다음 바퀴 시작에 맞춰 녹음돼요.';
  else if (n === 1) h = '좋아요! 이제 그 위에 목소리나 흥얼거린 멜로디를 한 층 더 쌓아 보세요.';
  else h = `층이 ${n}개 쌓였어요. 오른쪽 <b>쌓인 소리 중간 확인</b>에서 1층부터 차례로 들으며 어떻게 쌓였는지 확인할 수 있어요.`;
  $('#nextHint').innerHTML = h;
}

// ================= 이전 층 소리 위치 (흐린 표시) =================
function ghostList() {
  if (S.ghost === 'off' || !S.locked) return { list: [], latestId: -1 };
  const vis = S.tracks.map((tr, i) => ({ tr, i })).filter(o => audible(o.tr, o.i) && o.tr.onsets && o.tr.onsets.length);
  if (!vis.length) return { list: [], latestId: -1 };
  const latest = vis.reduce((a, b) => (b.tr.id > a.tr.id ? b : a));
  const list = S.ghost === 'last' ? [latest] : vis.slice(-8);
  return { list, latestId: latest.tr.id };
}
let ghostKey = '';
function layoutGhost() {
  const { list } = ghostList();
  const n = S.tracks.length;
  $('#ghostRow').hidden = !n;
  $$('#ghostSeg button').forEach(b => b.classList.toggle('on', b.dataset.ghost === S.ghost));
  const lanes = list.length, laneH = lanes <= 3 ? 11 : 8;
  $('#loopBar').style.height = lanes ? `${46 + lanes * laneH + 4}px` : '';
  const note = $('#ghostNote');
  note.hidden = !lanes;
  if (lanes > 1) note.textContent = '진한 줄은 바로 전에 쌓은 층, 흐린 줄은 그 전 층들이에요. 색은 아래 층 카드 색과 같아요. 빈 곳에 새 소리를 넣어 보세요.';
  else if (lanes === 1) note.textContent = `"${list[0].tr.name}" 층에서 소리가 난 위치예요. 빈 곳에 새 소리를 넣어 보세요.`;
  ghostKey = '';
}
function drawGhost(frac, recording) {
  const cv = $('#ghostMap');
  const { list, latestId } = ghostList();
  if (!list.length) { if (cv.width) { cv.width = 0; } return; }
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  const key = `${w}x${h}x${dpr}`;
  if (key !== ghostKey) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); ghostKey = key; }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const Ld = S.locked.Ld, laneH = (h - 2) / list.length;
  const nowT = frac == null ? null : frac * Ld;
  list.forEach((o, li) => {
    const y = 1 + li * laneH, lh = Math.max(3, laneH - 2), latest = o.tr.id === latestId;
    g.globalAlpha = latest ? 0.13 : 0.06;
    g.fillStyle = o.tr.color;
    g.fillRect(0, y, w, lh);
    o.tr.onsets.forEach(on => {
      const x = on.t / Ld * w;
      const near = nowT != null && Math.abs(mod(nowT - on.t + Ld / 2, Ld) - Ld / 2) < 0.06;
      g.globalAlpha = near ? 1 : (latest ? 0.85 : 0.3) * (0.45 + 0.55 * on.s);
      const bw = near ? 4 : 2.5;
      g.fillRect(x - bw / 2, y, bw, lh);
    });
  });
  g.globalAlpha = 1;
}

function renderTracks() {
  const box = $('#tracks'), n = S.tracks.length;
  scheduleSave();
  layoutGhost();
  renderMission();
  $('#layerCount').textContent = n;
  $('#emptyTracks').hidden = n > 0;
  $('#undoBtn').disabled = !S.undo.length;
  $('#clearBtn').disabled = !n;
  $('#exportBtn').disabled = !n;
  // 층별 확인
  $('#layerView').hidden = n < 2;
  if (n >= 2) {
    const chips = [];
    for (let i = 1; i <= n; i++) chips.push(`<button type="button" class="chip${S.layerView === i ? ' on' : ''}" data-lv="${i}">${i === 1 ? '1층만' : `1~${i}층`}</button>`);
    chips[n - 1] = `<button type="button" class="chip${S.layerView == null ? ' on' : ''}" data-lv="all">전체 ${n}층</button>`;
    $('#lvChips').innerHTML = chips.join('');
    $('#tourBtn').textContent = S.tour ? '■ 차례로 듣기 멈추기' : '▶ 1층부터 차례로 듣기';
    $('#tourBtn').classList.toggle('on', S.tour);
    $('#lvNote').textContent = S.layerView != null
      ? `지금 1~${S.layerView}층만 들려요. ${S.tour ? '한 바퀴마다 한 층씩 더해져요.' : '"전체"를 누르면 다시 모두 들려요.'}`
      : '층을 골라 그 층까지 쌓였을 때 어떤 소리였는지 들어 보세요.';
  }
  // 층 카드 (기존 카드는 다시 쓰고, 순서만 맞춰요)
  const existing = new Map([...box.children].map(el => [+el.dataset.id, el]));
  S.tracks.forEach((tr, i) => {
    let el = existing.get(tr.id);
    if (!el) { el = trackEl(tr); }
    existing.delete(tr.id);
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
    updateTrackEl(el, tr, i);
  });
  existing.forEach(el => el.remove());
}
function trackEl(tr) {
  const el = document.createElement('article');
  el.className = 'track'; el.dataset.id = tr.id;
  el.style.setProperty('--c', tr.color);
  el.innerHTML = `
    <div class="tk-head">
      <span class="tk-no"></span>
      <input class="tk-name" id="tkname-${tr.id}" aria-label="층 이름" maxlength="24">
      <span class="tk-state"></span>
      <span class="tk-kind">${KIND[tr.kind]}</span>
    </div>
    <div class="tk-wave" data-act="edit" title="눌러서 고치기"><canvas></canvas><i class="ph"></i></div>
    <div class="volrow">
      <button type="button" class="vbtn" data-act="vdown" aria-label="작게">🔉</button>
      <input type="range" class="vol" id="tkvol-${tr.id}" data-act="vol" min="0" max="1.5" step="0.05" aria-label="${esc(tr.name)} 소리 크기">
      <button type="button" class="vbtn" data-act="vup" aria-label="크게">🔊</button>
      <output class="vpct num"></output>
    </div>
    <div class="tk-ctl">
      <button type="button" class="chip mute" data-act="mute">끄기</button>
      <button type="button" class="chip" data-act="solo">이것만 듣기</button>
      ${tr.kind === 'mic' || tr.kind === 'file' ? '<button type="button" class="chip" data-act="inst">🎹 악기로 바꾸기</button>' : ''}
      <button type="button" class="chip" data-act="edit">✏️ 고치기</button>
      <button type="button" class="chip" data-act="del">지우기</button>
    </div>`;
  el.querySelector('.tk-name').value = tr.name;
  el.querySelector('.vol').value = tr.vol;
  requestAnimationFrame(() => drawWave(el.querySelector('canvas'), tr));
  return el;
}
function updateTrackEl(el, tr, i) {
  el.querySelector('.tk-no').textContent = `${i + 1}층`;
  const vs = el.querySelector('.vol');
  if (document.activeElement !== vs) vs.value = tr.vol;
  el.querySelector('.vpct').textContent = `${Math.round(tr.vol * 100)}%`;
  el.querySelector('[data-act=mute]').classList.toggle('on', tr.mute);
  el.querySelector('[data-act=solo]').classList.toggle('on', tr.solo);
  const on = audible(tr, i);
  el.classList.toggle('off', !on);
  el.classList.toggle('fresh', !!tr.fresh);
  el.querySelector('.tk-state').textContent = on ? '' : (S.layerView != null && i >= S.layerView ? '잠시 꺼짐' : '안 들림');
}
function drawWave(cv, tr) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 300, h = cv.clientHeight || 56;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const P = S.locked;
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--line').trim();
  for (let b = 1; b < P.bars; b++) g.fillRect(Math.round(w * b / P.bars), 0, 1, h);
  g.fillStyle = tr.color;
  if (tr.notes && tr.notes.length) {
    const ms = tr.notes.map(n => n.m), lo = Math.min(...ms) - 2, hi = Math.max(...ms) + 2, sp = Math.max(8, hi - lo);
    const nh = Math.max(3, h / sp * 0.8);
    tr.notes.forEach(n => g.fillRect(w * n.t / P.Ld, h - (n.m - lo) / sp * h - nh / 2, Math.max(2, w * n.d / P.Ld - 1), nh));
    return;
  }
  const d = tr.data, cols = Math.max(1, Math.floor(w)), per = d.length / cols;
  let pk = 0;
  for (let i = 0; i < d.length; i += 4) pk = Math.max(pk, Math.abs(d[i]));
  const k = pk > 0 ? 1 / pk : 1;
  for (let x = 0; x < cols; x++) {
    let m = 0;
    const s = Math.floor(x * per), e = Math.floor((x + 1) * per);
    for (let i = s; i < e; i += 2) m = Math.max(m, Math.abs(d[i]));
    const bh = Math.max(1, m * k * (h - 6));
    g.fillRect(x, (h - bh) / 2, 1, bh);
  }
}

function renderLib() {
  if (!$('#catSeg').children.length) {
    $('#catSeg').innerHTML = Synth.CATS.map(c => `<button type="button" data-cat="${c.id}">${c.name}</button>`).join('');
  }
  $$('#catSeg button').forEach(b => b.classList.toggle('on', b.dataset.cat === S.cat));
  $('#libList').innerHTML = Synth.LIB.filter(i => i.cat === S.cat).map(i => {
    const on = preview && preview.tag === i.id;
    return `<div class="libitem"><div class="txt"><b>${esc(i.name)}</b><span>${esc(i.desc)}</span></div>
      <button type="button" class="${on ? 'playing' : ''}" data-prev="${i.id}" aria-label="${esc(i.name)} 미리 듣기">${on ? '■' : '▶'}</button>
      <button type="button" class="add" data-add="${i.id}" aria-label="${esc(i.name)} 쌓기">+</button></div>`;
  }).join('');
}

// ================= 실시간 =================
function tick() {
  if (!ctx) return;
  const now = ctx.currentTime;
  scheduleMetro(now);
  if (S.rec && now > S.rec.end + latSec() + 0.12) finishRecord();
  if (T.playing && S.locked) {
    const Ld = S.locked.Ld;
    const n = Math.floor((now - T.loopStart) / Ld);
    // 차례로 듣기: 다음 바퀴 시작에 딱 맞춰 층을 하나 더해요
    if (S.tour) {
      const nb = T.loopStart + (n + 1) * Ld;
      if (nb - now < 0.1 && T.tourAt !== n + 1) {
        T.tourAt = n + 1;
        if (S.layerView >= S.tracks.length) { endTourAt(nb); }
        else { S.layerView++; applyGains(nb); setTimeout(renderTracks, Math.max(0, (nb - now) * 1000)); }
      }
    }
    T.lastLoop = n;
  }
  if (preview && now > preview.end) stopPreview();
}
function endTourAt(t) {
  S.tour = false; S.layerView = null; applyGains(t);
  setTimeout(() => { renderTracks(); toast('1층부터 끝까지 다 들었어요'); }, Math.max(0, (t - ctx.currentTime) * 1000));
}
setInterval(tick, 20);

let recPhase = '', idleKey = '', lastBeat = -2;
function frame() {
  requestAnimationFrame(frame);
  $('#micFill').style.width = `${Math.min(100, micLevel * 140)}%`;
  micLevel *= 0.96;
  const pill = $('#statusPill'), bar = $('#loopBar'), big = $('#countBig'), msg = $('#deckMsg');
  if (!ctx || !T.playing || !S.locked) {
    const ik = [S.tracks.length, S.locked && S.locked.Ld, S.ghost, S.layerView, S.tracks.map(t => +t.mute + '' + +t.solo).join('')].join('|');
    kbFrame(null);
    if (ik === idleKey) return;
    idleKey = ik; lastBeat = -2;
    pill.className = 'pill'; pill.textContent = '대기 중';
    $('#loopFill').style.width = '0'; $('#loopHead').style.left = '0';
    $('#posText').textContent = S.locked ? `0 / ${S.locked.Ld.toFixed(1)}초` : '—';
    big.hidden = true; bar.classList.remove('rec');
    msg.textContent = S.tracks.length ? '멈춰 있어요' : '';
    $$('#loopTicks .beat').forEach(b => b.classList.remove('now'));
    drawGhost(null);
    return;
  }
  idleKey = '';
  const P = S.locked, vnow = ctx.currentTime - (S.latMs != null ? S.latMs / 1000 : (ctx.outputLatency || 0));
  const r = S.rec;
  const rel = vnow - T.loopStart;
  const pos = mod(rel, P.Ld), frac = pos / P.Ld;
  const beatI = Math.floor(pos / P.beat + 1e-6);
  if (rel < 0) {
    $('#loopFill').style.width = '0'; $('#loopHead').style.left = '0';
  } else {
    $('#loopFill').style.width = `${frac * 100}%`; $('#loopHead').style.left = `${frac * 100}%`;
  }
  const bNow = rel >= 0 ? beatI : -1;
  if (bNow !== lastBeat) { lastBeat = bNow; $$('#loopTicks .beat').forEach((b, i) => b.classList.toggle('now', i === bNow)); }
  $('#tracks').style.setProperty('--ph', rel < 0 ? 0 : frac);
  drawGhost(rel < 0 ? null : frac, !!r);
  $('#posText').textContent = rel < 0 ? '준비' : `${Math.floor(beatI / 4) + 1}마디 ${beatI % 4 + 1}박 · ${pos.toFixed(1)} / ${P.Ld.toFixed(1)}초`;

  if (r) {
    const left = r.recStart - vnow;
    if (left > 0) {
      const beats = Math.ceil(left / P.beat - 1e-6);
      pill.className = 'pill wait'; pill.textContent = '준비';
      bar.classList.remove('rec');
      big.classList.remove('go');
      if (beats <= 4) { big.hidden = false; big.textContent = beats; }
      else big.hidden = true;
      msg.textContent = beats <= 4
        ? `${beats}박 뒤에 녹음이 시작돼요. 신호에 맞춰 ${r.kind === 'hum' ? '흥얼거릴' : '부를'} 준비!`
        : `이번 바퀴가 끝나면 녹음을 시작해요 (${beats}박 남음)`;
    } else {
      const done = Math.min(1, -left / P.Ld);
      pill.className = 'pill rec'; pill.textContent = '● 녹음 중';
      bar.classList.add('rec');
      if (-left < 0.8 && !r.early) { if (big.hidden || big.textContent !== '시작!') { big.textContent = '시작!'; big.classList.add('go'); big.hidden = false; } }
      else { big.hidden = true; big.classList.remove('go'); }
      if (recPhase !== 'go') renderDeck();
      msg.textContent = `${r.kind === 'hum' ? '흥얼거리는 중' : '녹음 중'} · ${Math.max(0, P.Ld - done * P.Ld).toFixed(1)}초 남음 (끝나면 저절로 멈춰요)`;
    }
  } else {
    pill.className = 'pill play'; pill.textContent = S.tour ? `▶ 1~${S.layerView}층 듣는 중` : '▶ 재생 중';
    bar.classList.remove('rec'); big.hidden = true;
    msg.textContent = S.tour ? '한 바퀴마다 한 층씩 더해져요' : `${S.tracks.length}개 층이 돌고 있어요`;
  }
  kbFrame(r, P, vnow);
}
const KB_STATUS = '누르면 소리가 나고 음 이름이 보여요. 녹음 버튼을 누르면 "시작!"부터 한 층 길이 동안 친 음이 그대로 층이 돼요.';
function kbFrame(r, P, vnow) {
  const kc = $('#kbCount'), st = $('#kbStatus');
  if (!r || r.kind !== 'keys') {
    if (!kc.hidden) kc.hidden = true;
    if (st.textContent !== KB_STATUS) st.textContent = KB_STATUS;
    return;
  }
  const left = r.recStart - vnow;
  if (left > 0) {
    const beats = Math.ceil(left / P.beat - 1e-6);
    kc.classList.remove('go');
    kc.hidden = beats > 4; kc.textContent = beats;
    st.textContent = beats <= 4 ? `${beats}박 뒤에 시작해요. "시작!"에 맞춰 누르세요` : `이번 바퀴가 끝나면 시작해요 (${beats}박 남음)`;
  } else {
    if (-left < 0.8 && !r.early) { if (kc.textContent !== '시작!') { kc.textContent = '시작!'; kc.classList.add('go'); } kc.hidden = false; }
    else kc.hidden = true;
    st.textContent = `● 녹음 중 · ${Math.max(0, r.end - vnow).toFixed(1)}초 남음 · 지금 치는 음이 층이 돼요`;
  }
}
requestAnimationFrame(frame);

// 화면 꺼짐 방지
let wakeLock = null;
async function wake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* 지원 안 하면 그냥 넘어가요 */ }
}

// ================= 알림, 확인 창 =================
let toastT = 0;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 2800);
}
let askFn = null;
function ask(text, onYes, yesLabel = '확인') {
  $('#askText').textContent = text;
  $('#askYes').textContent = yesLabel;
  $('#askNo').hidden = !onYes;
  askFn = onYes;
  $('#askModal').hidden = false;
}

// ================= 이벤트 =================
function setBpm(v) { S.bpm = Math.max(50, Math.min(200, Math.round(v))); saveSettings(); renderSetup(); }
$('#bpm').addEventListener('input', e => setBpm(+e.target.value));
$('#bpmUp').addEventListener('click', () => setBpm(S.bpm + 1));
$('#bpmDown').addEventListener('click', () => setBpm(S.bpm - 1));
let taps = [];
$('#tapBtn').addEventListener('click', () => {
  const t = performance.now();
  taps = taps.filter(x => t - x < 2500); taps.push(t);
  if (taps.length >= 3) {
    const iv = []; for (let i = 1; i < taps.length; i++) iv.push(taps[i] - taps[i - 1]);
    setBpm(60000 / (iv.reduce((a, b) => a + b, 0) / iv.length));
    $('#tapBtn').textContent = `👆 ${S.bpm} BPM (계속 탭하면 더 정확해요)`;
  } else $('#tapBtn').textContent = `👆 박자에 맞춰 ${3 - taps.length}번 더 탭`;
});
$('#modeSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || S.locked) return; S.mode = b.dataset.mode; saveSettings(); renderSetup(); });
$('#barChips').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || S.locked) return; S.bars = +b.dataset.bars; saveSettings(); renderSetup(); });
$('#secChips').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || S.locked) return; S.sec = +b.dataset.sec; saveSettings(); renderSetup(); });
$('#secRange').addEventListener('input', e => { S.sec = +e.target.value; saveSettings(); renderSetup(); });
$('#keySel').innerHTML = KEYS.map((k, i) => `<option value="${i}">${k} (${KEY_KO[i]})</option>`).join('');
$('#keySel').addEventListener('change', e => { S.key = +e.target.value; saveSettings(); renderSetup(); if (H) rebuildHum(); });
$('#scaleSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.minor = b.dataset.minor === '1'; saveSettings(); renderSetup(); if (H) rebuildHum(); });
$('#resetLen').addEventListener('click', clearAll);

$('#playBtn').addEventListener('click', togglePlay);
$('#recBtn').addEventListener('click', () => onRecButton('mic'));
$('#humBtn').addEventListener('click', () => onRecButton('hum'));
$('#countSel').value = String(S.countIn);
$('#countSel').addEventListener('change', e => { S.countIn = +e.target.value; saveSettings(); });
$('#metroSel').value = S.metro;
$('#metroSel').addEventListener('change', e => { S.metro = e.target.value; saveSettings(); });

$('#reviewOk').addEventListener('click', () => { closeReview(); toast('좋아요! 다음 층을 쌓아 보세요'); });
$('#reviewSolo').addEventListener('click', () => {
  const tr = S.review; if (!tr) return;
  tr.solo = !tr.solo; tr._reviewSolo = tr.solo;
  $('#reviewSolo').classList.toggle('on', tr.solo);
  applyGains(); renderTracks();
});
$('#reviewRetry').addEventListener('click', () => {
  const tr = S.review; if (!tr) return;
  const idx = S.tracks.indexOf(tr), kind = tr.kind === 'hum' ? 'hum' : tr.kind === 'keys' ? 'keys' : 'mic';
  closeReview();
  removeTrack(tr, false);
  if (!S.locked) lock();
  beginRecord(kind, idx);
});

$('#tracks').addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || b.type === 'range') return;
  const tr = S.tracks.find(t => t.id === +b.closest('.track').dataset.id); if (!tr) return;
  const act = b.dataset.act;
  if (act === 'mute') { tr.mute = !tr.mute; }
  else if (act === 'solo') { tr.solo = !tr.solo; tr._reviewSolo = false; }
  else if (act === 'del') { removeTrack(tr); toast(`"${tr.name}" 층을 지웠어요. ↩ 되돌리기로 살릴 수 있어요`); return; }
  else if (act === 'inst') { if (S.rec) return; openHum({ data: tr.data, srcTrack: tr }); return; }
  else if (act === 'edit') { openEditor(tr); return; }
  else if (act === 'vdown' || act === 'vup') {
    tr.vol = Math.max(0, Math.min(1.5, Math.round((tr.vol + (act === 'vup' ? 0.1 : -0.1)) * 100) / 100));
  }
  applyGains(); renderTracks();
});
$('#tracks').addEventListener('input', e => {
  const el = e.target, card = el.closest('.track'); if (!card) return;
  const tr = S.tracks.find(t => t.id === +card.dataset.id); if (!tr) return;
  if (el.dataset.act === 'vol') { tr.vol = +el.value; applyGains(); card.querySelector('.vpct').textContent = `${Math.round(tr.vol * 100)}%`; scheduleSave(); }
  else if (el.classList.contains('tk-name')) { tr.name = el.value || `${card.querySelector('.tk-no').textContent}`; scheduleSave(); }
});
$('#undoBtn').addEventListener('click', undo);
$('#clearBtn').addEventListener('click', clearAll);
$('#lvChips').addEventListener('click', async e => {
  const b = e.target.closest('[data-lv]'); if (!b) return;
  await ensureAudio();
  setLayerView(b.dataset.lv === 'all' ? null : +b.dataset.lv);
  if (!T.playing && S.tracks.length) startTransport(ctx.currentTime + 0.06);
});
$('#tourBtn').addEventListener('click', startTour);
$('#ghostSeg').addEventListener('click', e => { const b = e.target.closest('[data-ghost]'); if (!b) return; S.ghost = b.dataset.ghost; saveSettings(); layoutGhost(); });

$('#catSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; S.cat = b.dataset.cat; renderLib(); });
$('#libList').addEventListener('click', e => {
  const p = e.target.closest('[data-prev]'), a = e.target.closest('[data-add]');
  if (p) libPreview(Synth.LIB.find(i => i.id === p.dataset.prev));
  if (a) libAdd(Synth.LIB.find(i => i.id === a.dataset.add));
});
$('#fileIn').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); });
$('#exportBtn').addEventListener('click', makeFile);

// ================= 휴대폰 앱처럼 쓰기 =================
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
$('#iosTip').hidden = !isIOS;
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('#installBtn').hidden = false; });
$('#installBtn').addEventListener('click', async () => {
  if (installEvt) { installEvt.prompt(); await installEvt.userChoice.catch(() => null); installEvt = null; $('#installBtn').hidden = true; }
  else if (isIOS) { $('#guideModal').hidden = false; }
});
if (isIOS && !standalone) $('#installBtn').hidden = false;
window.addEventListener('appinstalled', () => { $('#installBtn').hidden = true; toast('홈 화면에 설치했어요'); });
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* 오프라인 저장 없이도 동작해요 */ });
}
// 휴대폰에서 다른 앱에 다녀오면 소리가 멈춰 있을 수 있어서 다시 깨워요
document.addEventListener('visibilitychange', () => { if (!document.hidden && ctx && ctx.state !== 'running' && T.playing) ctx.resume().catch(() => {}); });

function renderLat() {
  if ($('#calCur')) $('#calCur').textContent = S.latMs == null ? `자동 (${autoLatMs()}ms)` : `${S.latMs}ms`;
  $('#latRange').value = S.latMs ?? autoLatMs();
  $('#latOut').textContent = S.latMs == null ? `자동 (${autoLatMs()}ms)` : `${S.latMs}ms`;
}
$('#latRange').addEventListener('input', e => { S.latMs = +e.target.value; saveSettings(); renderLat(); });
$('#latAuto').addEventListener('click', () => { S.latMs = null; saveSettings(); renderLat(); });
// 🎤 마이크 고르기, ✨ 다듬기
$('#micSel').addEventListener('change', async e => {
  S.micId = e.target.value; saveSettings();
  if (mic && !S.rec) { closeMic(); await ensureAudio(); if (await ensureMic()) toast(`녹음 마이크: ${mic.label || '바꿨어요'}`); }
  else renderMicRow();
});
$('#cleanChk').checked = S.clean;
$('#cleanChk').addEventListener('change', e => { S.clean = e.target.checked; saveSettings(); toast(S.clean ? '다음 녹음부터 잡음을 줄이고 또렷하게 다듬어요' : '다음 녹음부터 원음 그대로 저장해요'); });
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', refreshMics);
refreshMics();

// 🎧 박자 맞추기 보정: 이어폰에서 들리는 '틱'에 맞춰 누르면, 소리가 얼마나 늦게 들리는지 재요
const CAL = { on: false, clicks: [], taps: [], timer: 0 };
function calRender(text) { $('#calMsg').textContent = text; }
async function calStart() {
  if (S.rec) { toast('녹음이 끝난 뒤에 해 주세요'); return; }
  await ensureAudio(); if (!ctx) return;
  if (T.playing) stopTransport();
  const iv = 60 / 90, t0 = ctx.currentTime + 0.6, N = 14;
  CAL.on = true; CAL.taps = []; CAL.clicks = [];
  for (let i = 0; i < N; i++) {
    const t = t0 + i * iv; CAL.clicks.push(t);
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = i % 4 === 0 ? 1500 : 1000;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.6, t + 0.002); g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.08);
  }
  $('#calStart').disabled = true; $('#calTap').disabled = false;
  calRender('들리는 "틱"에 맞춰 큰 버튼을 계속 눌러 주세요…');
  clearTimeout(CAL.timer);
  CAL.timer = setTimeout(calDone, (N * iv + 1.3) * 1000);
}
function calTap(ev) {
  if (!CAL.on) return;
  ev.preventDefault();
  const lag = ev.timeStamp ? Math.max(0, Math.min(0.2, (performance.now() - ev.timeStamp) / 1000)) : 0;
  CAL.taps.push(ctx.currentTime - lag);
  const b = $('#calTap'); b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 90);
}
function calDone() {
  CAL.on = false; $('#calStart').disabled = false; $('#calTap').disabled = true;
  const iv = 60 / 90, offs = [];
  for (const t of CAL.taps) {
    let best = null;
    CAL.clicks.forEach((c, i) => { if (i < 2) return; const o = t - c; if (o > -0.15 && o < iv - 0.1 && (best == null || Math.abs(o) < Math.abs(best))) best = o; });
    if (best != null) offs.push(best);
  }
  if (offs.length < 6) { calRender(`${offs.length}번만 맞았어요. "시작"을 다시 눌러 틱 소리에 맞춰 8번 이상 눌러 주세요.`); return; }
  offs.sort((a, b) => a - b);
  const med = offs[offs.length >> 1];
  const spread = offs[Math.floor(offs.length * 0.8)] - offs[Math.floor(offs.length * 0.2)];
  if (spread > 0.12) { calRender('누른 박자가 들쭉날쭉해요. 한 번 더 해 볼까요? 틱 소리를 몇 번 듣고 리듬을 탄 뒤 누르면 잘 돼요.'); return; }
  const ms = Math.max(0, Math.min(600, Math.round(med * 1000 / 5) * 5));
  S.latMs = ms; saveSettings(); renderLat();
  calRender(`소리가 약 ${ms}ms 늦게 들려요. 앞으로 녹음과 건반 연주를 그만큼 앞당겨서 박자에 맞출게요. ✔ 저장했어요`);
}
$('#calBtn').addEventListener('click', () => { $('#calModal').hidden = false; calRender('이어폰을 낀 상태에서 "시작"을 누르고, 들리는 "틱" 소리에 맞춰 큰 버튼을 눌러 주세요.'); $('#calCur').textContent = S.latMs == null ? `자동 (${autoLatMs()}ms)` : `${S.latMs}ms`; });
$('#calStart').addEventListener('click', calStart);
$('#calTap').addEventListener('pointerdown', calTap);
$('#calReset').addEventListener('click', () => { S.latMs = null; saveSettings(); renderLat(); calRender(`자동 값(${autoLatMs()}ms)으로 돌렸어요. 유선 이어폰이나 스피커면 이걸로 충분해요.`); });
$('#calClose').addEventListener('click', () => { CAL.on = false; clearTimeout(CAL.timer); $('#calModal').hidden = true; });
$('#autoGain').checked = S.autoGain;
$('#autoGain').addEventListener('change', e => { S.autoGain = e.target.checked; saveSettings(); });

$('#humClose').addEventListener('click', closeHum);
$('#instChips').addEventListener('click', e => { const b = e.target.closest('[data-inst]'); if (!b) return; H.inst = b.dataset.inst; H.octAdj = 0; renderInstChips(); rebuildHum(); });
['#optSnap', '#optQuant'].forEach(s => $(s).addEventListener('change', rebuildHum));
$('#octUp').addEventListener('click', () => { if (H.octAdj < 2) { H.octAdj++; rebuildHum(); } });
$('#octDown').addEventListener('click', () => { if (H.octAdj > -2) { H.octAdj--; rebuildHum(); } });
$('#humPreview').addEventListener('click', () => humPreview(false));
$('#humAdd').addEventListener('click', humAdd);

$('#askYes').addEventListener('click', () => { $('#askModal').hidden = true; const f = askFn; askFn = null; if (f) f(); });
$('#askNo').addEventListener('click', () => { $('#askModal').hidden = true; askFn = null; });
$('#helpBtn').addEventListener('click', () => { $('#guideModal').hidden = false; });
function chooseLevel(lv) { $('#guideModal').hidden = true; store.set('loopst-guided2', true); S.level = lv; saveSettings(); applyLevel(); ensureAudio().then(renderLat); }
$('#guideOk').addEventListener('click', () => chooseLevel('easy'));
$('#guidePro').addEventListener('click', () => chooseLevel('pro'));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (!$('#humModal').hidden) closeHum(); $('#askModal').hidden = true; $('#guideModal').hidden = true; }
  if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) { e.preventDefault(); togglePlay(); }
});
window.addEventListener('resize', () => {
  $$('#tracks .track').forEach(el => { const tr = S.tracks.find(t => t.id === +el.dataset.id); if (tr) drawWave(el.querySelector('canvas'), tr); });
  if (H) drawRoll();
});

// ================= 쉬운 모드 / 전체 기능 =================
function applyLevel() {
  const easy = S.level !== 'pro';
  document.body.classList.toggle('lvl-easy', easy);
  $$('#levelSeg button').forEach(b => b.classList.toggle('on', b.dataset.level === (easy ? 'easy' : 'pro')));
  if (easy && !S.locked) {
    S.mode = 'beat';
    if (![75, 95, 120].includes(S.bpm)) S.bpm = 95;
    if (![1, 2, 4].includes(S.bars)) S.bars = 2;
  }
  renderSetup(); renderMission(); renderDeck(); kbBuild();
}
$('#levelSeg').addEventListener('click', e => {
  const b = e.target.closest('[data-level]'); if (!b) return;
  S.level = b.dataset.level; saveSettings(); applyLevel();
  toast(S.level === 'pro' ? '전체 기능을 켰어요. 세부 설정이 모두 보여요' : '쉬운 모드예요. 꼭 필요한 것만 보여요');
});
$('#easyBpm').addEventListener('click', e => { const b = e.target.closest('[data-bpm]'); if (!b || S.locked) return; S.mode = 'beat'; setBpm(+b.dataset.bpm); });
$('#easyBars').addEventListener('click', e => { const b = e.target.closest('[data-bars]'); if (!b || S.locked) return; S.mode = 'beat'; S.bars = +b.dataset.bars; saveSettings(); renderSetup(); });
$('#contRec').checked = S.contRec;
$('#contRec').addEventListener('change', e => { S.contRec = e.target.checked; saveSettings(); if (S.contRec) toast('녹음을 한 번 누르면 "그만 쌓기"를 누를 때까지 바퀴마다 새 층이 생겨요'); });

// 따라 하기 (쉬운 모드)
const goTo = sel => { const el = $(sel); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
let missionActs = [];
function missionSteps() {
  const t = S.tracks;
  return [
    { title: '비트 깔기', done: t.length > 0,
      text: '먼저 계속 반복될 바탕을 깔아요. 버튼을 누르면 기본 비트가 깔리고 멈출 때까지 빙글빙글 반복돼요.',
      acts: [['🥁 기본 비트 깔기', () => libAdd(Synth.LIB[0]), 'primary'], ['다른 소리 고르기', () => goTo('#libCard')]] },
    { title: '내 소리 한 층 쌓기', done: t.some(x => x.kind === 'mic' || x.kind === 'file'),
      text: '녹음 버튼을 누르면 "4, 3, 2, 1" 다음에 "시작!"이 떠요. 그때부터 비트에 맞춰 박수를 치거나 입으로 "둥 둥 탁" 소리를 내 보세요. 한 층 길이가 지나면 저절로 멈추고, 방금 낸 소리가 비트와 같이 반복돼요.',
      acts: [['● 녹음해서 쌓기', () => { goTo('#deck'); onRecButton('mic'); }, 'primary']] },
    { title: '멜로디 올리기', done: t.some(x => x.kind === 'keys' || x.kind === 'hum'),
      text: '건반을 눌러 마음에 드는 음을 찾은 뒤 "건반 녹음"으로 쌓거나, 흥얼거린 멜로디를 피아노·바이올린 소리로 바꿔 쌓아요.',
      acts: [['🎹 건반으로 가기', () => goTo('#kbCard'), 'primary'], ['🎵 흥얼거려서 쌓기', () => { goTo('#deck'); onRecButton('hum'); }]] },
    { title: '층별로 들어 보기', done: S.didTour,
      text: '1층만 → 1~2층 → 1~3층… 순서로 한 바퀴씩 들려줘요. 내 음악이 어떻게 쌓였는지 확인해 보세요.',
      acts: [['👂 1층부터 차례로 듣기', () => { goTo('#layersCard'); startTour(); }, 'primary']] },
    { title: '저장하거나 보내기', done: S.didExport,
      text: '완성한 루프를 파일로 저장하거나 친구에게 보내요.',
      acts: [['💾 저장하러 가기', () => goTo('#saveCard'), 'primary']] },
  ];
}
function renderMission() {
  const steps = missionSteps(), cur = steps.findIndex(x => !x.done);
  const doneN = steps.filter(x => x.done).length;
  $('#missionCount').textContent = `${doneN} / ${steps.length}`;
  missionActs = [];
  const html = steps.map((st, i) => {
    const cls = st.done ? 'done' : i === cur ? 'now' : 'later';
    const acts = st.acts.map(([label, fn, kind]) => { missionActs.push(fn); return `<button type="button" class="btn small${kind ? ' ' + kind : ''}" data-mact="${missionActs.length - 1}">${label}</button>`; }).join('');
    return `<li class="step ${cls}"><span class="no">${st.done ? '✓' : i + 1}</span><div><div class="t">${st.title}</div><p>${st.text}</p><div class="acts">${acts}</div></div></li>`;
  }).join('');
  $('#steps').innerHTML = html + (cur < 0 ? '<li class="finale">🎉 첫 루프 완성! 이제 자유롭게 층을 더 쌓아 보세요. 익숙해지면 위의 <b>전체 기능</b>을 눌러 빠르기, 조성, 연속 쌓기 같은 세부 기능도 써 보세요.</li>' : '');
}
$('#steps').addEventListener('click', e => { const b = e.target.closest('[data-mact]'); if (b) missionActs[+b.dataset.mact](); });

// ================= 건반 =================
const KB = { inst: S.kbInst, oct: 4, voices: new Map(), ptr: new Map(), held: {}, keys: new Map(), lo: 60 };
{ const i = Synth.HUM_INSTS.find(x => x.id === KB.inst); if (!i) KB.inst = 'piano'; KB.oct = i ? i.oct : 4; }
const NOTE_EN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteLabel = m => `${NOTE_KO[mod(m, 12)]} · ${NOTE_EN[mod(m, 12)]}${Math.floor(m / 12) - 1}`;
function kbBuild() {
  const box = $('#kbKeys');
  const w = box.clientWidth || 360;
  const nW = Math.max(8, Math.min(22, Math.floor(w / 40)));
  const start = 12 * (KB.oct + 1);
  const whites = [];
  for (let m = start; whites.length < nW; m++) if (![1, 3, 6, 8, 10].includes(mod(m, 12))) whites.push(m);
  const ww = 100 / nW;
  let html = whites.map(m => `<div class="w${mod(m, 12) === 0 ? ' home' : ''}" data-m="${m}">${NOTE_KO[mod(m, 12)]}${mod(m, 12) === 0 ? `<small>C${Math.floor(m / 12) - 1}</small>` : ''}</div>`).join('');
  whites.forEach((m, i) => {
    if (i < whites.length - 1 && [0, 2, 5, 7, 9].includes(mod(m, 12))) {
      html += `<div class="b" data-m="${m + 1}" style="left:calc(${((i + 1) * ww).toFixed(3)}% - ${(ww * 0.3).toFixed(3)}%);width:${(ww * 0.6).toFixed(3)}%">${NOTE_KO[mod(m + 1, 12)]}</div>`;
    }
  });
  box.innerHTML = html;
  KB.keys = new Map([...box.querySelectorAll('[data-m]')].map(el => [+el.dataset.m, el]));
  KB.lo = start;
  $('#kbOct').textContent = KB.oct;
  KB.voices.forEach((_, m) => KB.keys.get(m)?.classList.add('on'));
}
function renderKbInsts() {
  const groups = [...new Set(Synth.HUM_INSTS.map(i => i.group))];
  $('#kbInsts').innerHTML = groups.map(g => `<div class="grp"><span>${g}</span>${Synth.HUM_INSTS.filter(i => i.group === g)
    .map(i => `<button type="button" class="chip${i.id === KB.inst ? ' on' : ''}" data-kbinst="${i.id}">${i.name}</button>`).join('')}</div>`).join('');
}
const outLat = () => S.latMs != null ? S.latMs / 1000 : (ctx.outputLatency || 0) + 0.015;
const keyPos = r => ctx.currentTime - outLat() - r.recStart;
function kbOn(m) {
  if (!ctx) ensureAudio();
  if (!ctx) return;
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  if (KB.voices.has(m)) kbOff(m);
  const out = ctx.createGain(); out.connect(kbOut);
  Synth.inst[KB.inst](ctx, out, ctx.currentTime, m, 6, 0.85, { live: true });
  KB.voices.set(m, out);
  KB.keys.get(m)?.classList.add('on');
  $('#kbNow').textContent = noteLabel(m);
  const r = S.rec;
  if (r && r.kind === 'keys') {
    const pos = keyPos(r);
    if (pos >= -0.2 && pos < r.end - r.recStart) r.open[m] = { t: Math.max(0, pos), m, v: 0.85 };
  }
}
function kbOff(m) {
  const out = KB.voices.get(m); if (!out) return;
  KB.voices.delete(m);
  out.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
  setTimeout(() => out.disconnect(), 800);
  KB.keys.get(m)?.classList.remove('on');
  const r = S.rec;
  if (r && r.kind === 'keys' && r.open[m]) {
    const n = r.open[m]; delete r.open[m];
    n.d = Math.max(0.06, Math.min(keyPos(r), r.end - r.recStart) - n.t);
    r.notes.push(n);
  }
}
const kbEl = $('#kbKeys');
kbEl.addEventListener('pointerdown', e => {
  const el = e.target.closest('[data-m]'); if (!el) return;
  e.preventDefault();
  try { kbEl.setPointerCapture(e.pointerId); } catch (err) { /* 괜찮아요 */ }
  const m = +el.dataset.m; KB.ptr.set(e.pointerId, m); kbOn(m);
});
kbEl.addEventListener('pointermove', e => {
  if (!KB.ptr.has(e.pointerId)) return;
  const hit = document.elementFromPoint(e.clientX, e.clientY);
  const el = hit && hit.closest ? hit.closest('#kbKeys [data-m]') : null;
  const m = el ? +el.dataset.m : null, cur = KB.ptr.get(e.pointerId);
  if (m !== cur) { if (cur != null) kbOff(cur); if (m != null) kbOn(m); KB.ptr.set(e.pointerId, m); }
});
['pointerup', 'pointercancel'].forEach(ev => kbEl.addEventListener(ev, e => {
  const cur = KB.ptr.get(e.pointerId); KB.ptr.delete(e.pointerId); if (cur != null) kbOff(cur);
}));
kbEl.addEventListener('contextmenu', e => e.preventDefault());
const KEYMAP = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14 };
document.addEventListener('keydown', e => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const k = e.key.toLowerCase();
  if (k in KEYMAP && !KB.held[k] && $('#humModal').hidden) { const m = KB.lo + KEYMAP[k]; KB.held[k] = m; kbOn(m); }
});
document.addEventListener('keyup', e => { const k = e.key.toLowerCase(); if (KB.held[k] != null) { kbOff(KB.held[k]); delete KB.held[k]; } });
$('#kbInsts').addEventListener('click', e => {
  const b = e.target.closest('[data-kbinst]'); if (!b) return;
  KB.inst = b.dataset.kbinst; S.kbInst = KB.inst; saveSettings();
  KB.oct = Synth.HUM_INSTS.find(i => i.id === KB.inst).oct;
  renderKbInsts(); kbBuild();
  $('#kbNow').textContent = `${b.textContent} 골랐어요`;
});
$('#kbUp').addEventListener('click', () => { if (KB.oct < 6) { KB.oct++; kbBuild(); } });
$('#kbDown').addEventListener('click', () => { if (KB.oct > 1) { KB.oct--; kbBuild(); } });
$('#kbRec').addEventListener('click', () => onRecButton('keys'));
$('#kbQuant').checked = S.kbQuant;
$('#kbQuant').addEventListener('change', e => { S.kbQuant = e.target.checked; saveSettings(); });
let kbResizeT = 0;
window.addEventListener('resize', () => { clearTimeout(kbResizeT); kbResizeT = setTimeout(kbBuild, 150); });

// 새 버전이 오면 알아서 바꿔요
if ('serviceWorker' in navigator) {
  const hadCtl = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadCtl || reloaded) return;
    if (!S.tracks.length && !S.rec) { reloaded = true; location.reload(); }
    else if (!S.rec) {
      clearTimeout(saveT);
      saveSession().then(ok => {
        if (ok) { reloaded = true; location.reload(); }
        else toast('새 버전이 나왔어요. 지금 작업을 저장한 뒤 앱을 다시 열면 바뀌어요');
      });
    }
    else toast('새 버전이 나왔어요. 지금 작업을 저장한 뒤 앱을 다시 열면 바뀌어요');
  });
}

// ================= 전체 크기 / 건반 크기 / 간단히 보기 =================
function applyOutVol() {
  $('#masterVol').value = S.masterVol; $('#masterPct').textContent = `${Math.round(S.masterVol * 100)}%`;
  $('#kbVol').value = S.kbVol; $('#kbVolPct').textContent = `${Math.round(S.kbVol * 100)}%`;
  if (!ctx) return;
  master.gain.setTargetAtTime(0.9 * S.masterVol, ctx.currentTime, 0.02);
  kbOut.gain.setTargetAtTime(0.8 * S.kbVol * S.masterVol, ctx.currentTime, 0.02);
}
$('#masterVol').addEventListener('input', e => { S.masterVol = +e.target.value; saveSettings(); applyOutVol(); });
$('#kbVol').addEventListener('input', e => { S.kbVol = +e.target.value; saveSettings(); applyOutVol(); });
function applyCompact() {
  $('#tracks').classList.toggle('compact', S.compact);
  $('#compactBtn').textContent = S.compact ? '자세히 보기' : '간단히 보기';
  if (!S.compact) $$('#tracks .track').forEach(el => { const tr = S.tracks.find(t => t.id === +el.dataset.id); if (tr) drawWave(el.querySelector('canvas'), tr); });
}
$('#compactBtn').addEventListener('click', () => { S.compact = !S.compact; saveSettings(); applyCompact(); });

// ================= 작업 자동 보관 (폰 안에 저장) =================
// 층을 쌓거나 바꿀 때마다 이 기기의 저장 공간(IndexedDB)에 보관하고, 다음에 열면 그대로 불러와요.
const DB = {
  _db: null,
  open() {
    if (this._db) return this._db;
    this._db = new Promise((ok, no) => {
      const r = indexedDB.open('loopstation', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    return this._db;
  },
  async run(mode, fn) {
    const db = await this.open();
    return new Promise((ok, no) => {
      const tx = db.transaction('kv', mode), st = tx.objectStore('kv');
      const req = fn(st);
      tx.oncomplete = () => ok(req && req.result);
      tx.onerror = () => no(tx.error);
      tx.onabort = () => no(tx.error);
    });
  },
  get(k) { return this.run('readonly', st => st.get(k)); },
  put(k, v) { return this.run('readwrite', st => st.put(v, k)); },
  del(k) { return this.run('readwrite', st => st.delete(k)); },
  keys() { return this.run('readonly', st => st.getAllKeys()); },
};
let restoring = true, saveT = 0, persistAsked = false;
function scheduleSave() {
  if (restoring) return;
  clearTimeout(saveT);
  saveT = setTimeout(() => { saveT = 0; saveSession(); }, 500);
}
async function saveSession() {
  try {
    for (const tr of S.tracks) {
      if (!tr._stored) { await DB.put('trk:' + tr.id, tr.data); tr._stored = true; }
    }
    const meta = {
      v: 1, savedAt: Date.now(), nextId: S.nextId,
      locked: S.locked ? { ...S.locked } : null,
      tracks: S.tracks.map(t => ({ id: t.id, name: t.name, kind: t.kind, notes: t.notes, inst: t.inst, vol: t.vol, mute: t.mute, solo: t.solo, color: t.color })),
    };
    await DB.put('session', meta);
    showSaved(meta.savedAt, S.tracks.length);
    // 이제 안 쓰는 층 데이터 정리 (되돌리기로 살릴 수 있는 층은 남겨요)
    const keep = new Set(S.tracks.map(t => 'trk:' + t.id));
    S.undo.forEach(u => [u.tr, u.oldTr, u.newTr, ...(u.list || [])].forEach(t => { if (t) keep.add('trk:' + t.id); }));
    const ks = await DB.keys();
    for (const k of ks) if (String(k).startsWith('trk:') && !keep.has(k)) { await DB.del(k); }
    S.undo.forEach(u => [u.tr, u.oldTr, u.newTr, ...(u.list || [])].forEach(t => { if (t && !keep.has('trk:' + t.id)) t._stored = false; }));
    if (!persistAsked && S.tracks.length && navigator.storage && navigator.storage.persist) { persistAsked = true; navigator.storage.persist().catch(() => {}); }
    return true;
  } catch (e) { return false; /* 저장 공간을 못 쓰는 브라우저면 그냥 넘어가요 */ }
}
function showSaved(t, n) {
  const el = $('#savedAt'); if (!el) return;
  if (!n) { el.textContent = ''; return; }
  const d = new Date(t), pad = v => String(v).padStart(2, '0');
  el.textContent = `💾 자동 보관됨 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
// 앱을 내리거나 닫을 때는 바로 저장해요
function flushSave() { if (restoring) return; if (saveT) { clearTimeout(saveT); saveT = 0; saveSession(); } }
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
window.addEventListener('pagehide', flushSave);
function resample(d, n) {
  if (d.length === n) return d;
  const out = new Float32Array(n), k = d.length / n;
  for (let i = 0; i < n; i++) { const x = i * k, a = Math.floor(x), f = x - a; out[i] = (d[a] || 0) * (1 - f) + (d[(a + 1) % d.length] || 0) * f; }
  return out;
}
async function restoreSession() {
  try {
    const meta = await DB.get('session');
    if (!meta || !meta.tracks || !meta.tracks.length || !meta.locked) return;
    initAudio();
    let P = meta.locked;
    if (P.sr !== ctx.sampleRate) {               // 이어폰을 바꾸면 기기 샘플레이트가 달라질 수 있어요
      const sr = ctx.sampleRate, Ls = Math.round(P.Ld * sr), Ld = Ls / sr;
      P = { ...P, sr, Ls, Ld, beat: Ld / (P.bars * 4) };
    }
    S.locked = P;
    let n = 0;
    for (const m of meta.tracks) {
      let data = await DB.get('trk:' + m.id);
      if (!data) continue;
      const fresh = data.length !== P.Ls;
      data = resample(data, P.Ls);
      const tr = makeTrack({ name: m.name, kind: m.kind, data, notes: m.notes, inst: m.inst });
      Object.assign(tr, { id: m.id, color: m.color, vol: m.vol, mute: m.mute, solo: m.solo, _stored: !fresh });
      tr.onsets = m.notes ? m.notes.map(x => ({ t: x.t, s: Math.min(1, x.v) })) : detectOnsets(data, P.sr);
      tr.gain = ctx.createGain(); tr.gain.gain.value = 0; tr.gain.connect(master);
      S.tracks.push(tr); n++;
    }
    S.nextId = Math.max(meta.nextId || 1, ...S.tracks.map(t => t.id + 1));
    if (!n) { S.locked = null; return; }
    applyGains(); renderSetup(); renderTracks(); renderDeck();
    showSaved(meta.savedAt, n);
    const when = new Date(meta.savedAt), pad = v => String(v).padStart(2, '0');
    toast(`지난번(${when.getMonth() + 1}/${when.getDate()} ${pad(when.getHours())}:${pad(when.getMinutes())})에 쌓던 ${n}개 층을 불러왔어요. ▶ 재생을 눌러 이어서 하세요`);
  } catch (e) { /* 불러오지 못하면 새로 시작해요 */ }
  finally { restoring = false; scheduleSave(); }
}

// ================= 카카오톡 같은 앱 안 브라우저 안내 =================
const inApp = /KAKAOTALK|Instagram|NAVER\(inapp|FBAN|FBAV|Line\/|everytimeApp|DaumApps/i.test(navigator.userAgent);
if (inApp && !standalone) {
  $('#inappBar').hidden = false;
  $('#inappHow').textContent = isIOS
    ? '오른쪽 아래 공유(또는 ⋯) 버튼 → "Safari로 열기"를 눌러도 돼요.'
    : '오른쪽 위 ⋮ 버튼 → "다른 브라우저로 열기"를 눌러도 돼요.';
}
$('#inappOpen').addEventListener('click', () => {
  const go = () => { location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(location.href.split('#')[0]); };
  if (S.tracks.length) ask('카카오톡 안에서 쌓은 층은 바깥 브라우저로 옮겨지지 않아요. 먼저 화면 녹화로 남겨 두셨나요?', go, '네, 열게요');
  else go();
});

// 처음 아무 데나 터치하면 소리 엔진을 미리 깨워 둬서 첫 건반이 늦지 않게 해요
document.addEventListener('pointerdown', () => { ensureAudio(); }, { once: true, capture: true });
function showLatency() {
  if (!ctx) return;
  const ms = Math.round(((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000);
  const el = $('#kbLat'); if (!el || !ms) return;
  el.hidden = false;
  el.textContent = ms > 120
    ? `이 기기는 누른 뒤 소리가 나기까지 약 ${ms}ms 걸려요. 블루투스 이어폰이라면 빼고 폰 스피커나 유선 이어폰으로 쓰면 훨씬 빨라져요.`
    : `이 기기의 소리 지연: 약 ${ms}ms`;
}

// 시작
$('#verText').textContent = APP_VER;
renderKbInsts();
applyOutVol(); applyCompact();
applyLevel();
renderDeck(); renderTracks(); renderLib(); renderLat();
if (!store.get('loopst-guided2', false)) $('#guideModal').hidden = false;
restoreSession();

// 테스트용 내부 접근 (화면에는 영향 없음)
window.__ls = { S, T, KB, kbOn, kbOff, openEditor, levelTo, get ED() { return ED; }, plan, lock, ensureAudio, makeTrack, addTrack, libAdd, openHum, finishRecord, get ctx() { return ctx; }, get H() { return H; }, ensureMic, cleanMic, get mic() { return mic; }, get micList() { return micList; }, CAL, calStart, calDone };
