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
const KIND = { mic: '🎤 녹음', lib: '🥁 소리 모음집', hum: '🎵 허밍 악기', file: '📁 파일' };

const saved = store.get('loopst-settings', {});
const S = {
  mode: saved.mode || 'beat', bpm: saved.bpm || 90, bars: saved.bars || 2, sec: saved.sec || 8,
  key: saved.key ?? 0, minor: !!saved.minor, metro: saved.metro || 'rec',
  latMs: saved.latMs ?? null, autoGain: saved.autoGain ?? true, lastInst: saved.lastInst || 'piano', ghost: saved.ghost || 'all', countIn: saved.countIn || 4,
  tracks: [], layerView: null, tour: false, locked: null,
  rec: null, undo: [], nextId: 1, review: null, cat: 'drum',
};
function saveSettings() {
  store.set('loopst-settings', { mode: S.mode, bpm: S.bpm, bars: S.bars, sec: S.sec, key: S.key, minor: S.minor, metro: S.metro, latMs: S.latMs, autoGain: S.autoGain, lastInst: S.lastInst, ghost: S.ghost, countIn: S.countIn });
}

// ================= 오디오 기본 =================
let ctx = null, master, metroOut, previewOut, tap = null, micLevel = 0;
const T = { playing: false, loopStart: 0, lastLoop: 0, tourAt: -1 };
const M = { next: 0 };
let preview = null;

async function ensureAudio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
    master = ctx.createGain(); master.gain.value = 0.9;
    master.connect(comp).connect(ctx.destination);
    metroOut = ctx.createGain(); metroOut.gain.value = 0.45; metroOut.connect(ctx.destination);
    previewOut = ctx.createGain(); previewOut.connect(master);
  }
  if (ctx.state !== 'running') { try { await ctx.resume(); } catch (e) { /* 다음 터치 때 다시 */ } }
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

async function ensureMic() {
  if (tap) return true;
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    ask('이 주소에서는 브라우저가 마이크를 막아요. 컴퓨터에서는 "실행하기.bat"로 열고, 휴대폰은 https 주소로 올린 뒤에 쓸 수 있어요. 대신 소리 모음집과 "내 소리 파일"은 지금도 쓸 수 있어요.', null, '알겠어요');
    return false;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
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
  try {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(url);
    const node = new AudioWorkletNode(ctx, 'rec-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    node.port.onmessage = e => onTap(e.data);
    src.connect(node); node.connect(sink);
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
    tap = { set: v => { on = v; } };
  }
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
    if (S.rec && Math.abs(t - S.rec.recStart) < 1e-4) { goSound(t); continue; }   // 녹음 시작 신호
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
  if (!(await ensureMic())) return;
  closeReview();
  if (S.tour) endTour(false);
  stopPreview();
  lock();
  const P = S.locked, now = ctx.currentTime, lead = P.beat * S.countIn;
  let recStart;
  if (!T.playing) {
    recStart = now + 0.15 + lead;
    startTransport(recStart);
  } else {
    const k = Math.ceil((now + lead - P.beat * 0.5 - T.loopStart) / P.Ld);
    recStart = T.loopStart + k * P.Ld;
  }
  S.rec = { kind, recStart, end: recStart + P.Ld, chunks: [], replaceIdx };
  tap.set(true);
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
function finishRecord() {
  const r = S.rec; S.rec = null; tap.set(false);
  const P = S.locked;
  const data = assemble(r.chunks, Math.round((r.recStart + latSec()) * P.sr), P.Ls);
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
  const pk = polish(data);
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
  S.tour = true; S.layerView = 1;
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

// 내 소리 파일 불러오기
async function importFile(file) {
  await ensureAudio();
  if (S.rec) { toast('녹음이 끝난 뒤에 불러올 수 있어요'); return; }
  let ab;
  try { ab = await ctx.decodeAudioData(await file.arrayBuffer()); }
  catch (e) { toast('이 파일은 열 수 없어요. mp3, wav, m4a 같은 소리 파일을 골라 주세요.'); return; }
  lock();
  const P = S.locked, d = new Float32Array(P.Ls), chs = ab.numberOfChannels;
  for (let c = 0; c < chs; c++) {
    const src = ab.getChannelData(c), n = Math.min(src.length, P.Ls);
    for (let i = 0; i < n; i++) d[i] += src[i] / chs;
  }
  polish(d);
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 24) || '내 소리';
  addTrack(makeTrack({ name, kind: 'file', data: d }));
  if (ab.duration > P.Ld + 0.05) toast(`파일이 한 층보다 길어서 앞의 ${P.Ld.toFixed(1)}초만 썼어요`);
  else if (ab.duration < P.Ld - 0.05) toast('파일이 한 층보다 짧아서 뒤는 조용하게 채웠어요');
  else toast(`"${name}" 층을 쌓았어요`);
}

// ================= 허밍 → 악기 =================
let H = null;
function openHum({ data, fromRec = false, srcTrack = null }) {
  const P = S.locked;
  const t0 = performance.now();
  const an = Pitch.track(data, P.sr);
  H = { data, an, fromRec, srcTrack, inst: S.lastInst, octAdj: 0, notes: [], rendered: null, ms: performance.now() - t0 };
  $('#optSnap').checked = true; $('#optQuant').checked = true;
  $('#optKeep').checked = false;
  $('#keepVoiceRow').lastChild.textContent = srcTrack ? ' 원래 목소리 층도 남기기' : ' 내 목소리 층도 같이 남기기';
  renderInstChips();
  $('#humModal').hidden = false;
  rebuildHum();
}
function humBase() {
  const P = S.locked;
  return Pitch.notes(H.an, { snap: $('#optSnap').checked, keyRoot: S.key, minor: S.minor, quant: $('#optQuant').checked, step: P.beat / 4, loopDur: P.Ld });
}
function rebuildHum() {
  const base = humBase();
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
    $('#humInfo').textContent = `음표 ${base.length}개를 찾았어요: ${names}${H.notes.length > 8 ? ' …' : ''}. 악기를 바꿔 가며 미리 들어 보세요.`;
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
  H.rendered = await Synth.renderLoop(P, (c, out) => notes.forEach(n => fn(c, out, n.t, n.m, n.d, n.v)));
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
  const P = S.locked, shift = 12 * (H.autoOct + H.octAdj);
  const curve = H.an.frames.map(f => ({ t: f.t, m: isNaN(f.m) || f.c < 0.75 ? NaN : f.m + shift }));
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
function wavName() {
  const d = new Date(), pad = v => String(v).padStart(2, '0');
  return `내루프_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.wav`;
}
async function shareWav() {
  if (!S.tracks.length) return;
  const btn = $('#shareBtn'); btn.disabled = true; btn.textContent = '만드는 중…';
  try {
    const blob = await mixWav();
    const file = new File([blob], wavName(), { type: 'audio/wav' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: '내 루프' });
    } else { toast('이 브라우저는 파일 공유를 지원하지 않아요. 저장하기를 써 주세요.'); }
  } catch (e) {
    if (e && e.name !== 'AbortError') toast('공유하지 못했어요. 저장하기를 써 주세요.');
  } finally { btn.disabled = !S.tracks.length; btn.textContent = '📤 공유하기'; }
}
async function exportWav() {
  if (!S.tracks.length) return;
  const btn = $('#exportBtn'); btn.disabled = true; btn.textContent = '만드는 중…';
  try {
    const blob = await mixWav();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = wavName();
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast(`${+$('#repSel').value}바퀴짜리 WAV 파일을 저장했어요`);
  } finally {
    btn.disabled = !S.tracks.length; btn.textContent = '💾 WAV 파일로 저장';
  }
}
async function mixWav() {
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
    return wavBlob(out.getChannelData(0), P.sr);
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
  $('#recBtn').disabled = !!humOn; $('#humBtn').disabled = !!recOn;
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
  layoutGhost();
  $('#layerCount').textContent = n;
  $('#emptyTracks').hidden = n > 0;
  $('#undoBtn').disabled = !S.undo.length;
  $('#clearBtn').disabled = !n;
  $('#exportBtn').disabled = !n;
  $('#shareBtn').disabled = !n;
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
    <div class="tk-wave"><canvas></canvas><i class="ph"></i></div>
    <div class="tk-ctl">
      <button type="button" class="chip mute" data-act="mute">끄기</button>
      <button type="button" class="chip" data-act="solo">이것만 듣기</button>
      <input type="range" class="vol" id="tkvol-${tr.id}" data-act="vol" min="0" max="1.5" step="0.01" aria-label="소리 크기">
      ${tr.kind === 'mic' || tr.kind === 'file' ? '<button type="button" class="chip" data-act="inst">🎹 악기로 바꾸기</button>' : ''}
      <button type="button" class="chip" data-act="del">지우기</button>
    </div>`;
  el.querySelector('.tk-name').value = tr.name;
  el.querySelector('.vol').value = tr.vol;
  requestAnimationFrame(() => drawWave(el.querySelector('canvas'), tr));
  return el;
}
function updateTrackEl(el, tr, i) {
  el.querySelector('.tk-no').textContent = `${i + 1}층`;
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

let recPhase = '';
function frame() {
  requestAnimationFrame(frame);
  $('#micFill').style.width = `${Math.min(100, micLevel * 140)}%`;
  micLevel *= 0.96;
  const pill = $('#statusPill'), bar = $('#loopBar'), big = $('#countBig'), msg = $('#deckMsg');
  if (!ctx || !T.playing || !S.locked) {
    pill.className = 'pill'; pill.textContent = '대기 중';
    $('#loopFill').style.width = '0'; $('#loopHead').style.left = '0';
    $('#posText').textContent = S.locked ? `0 / ${S.locked.Ld.toFixed(1)}초` : '—';
    big.hidden = true; bar.classList.remove('rec');
    msg.textContent = S.tracks.length ? '멈춰 있어요' : '';
    $$('#loopTicks .beat').forEach(b => b.classList.remove('now'));
    drawGhost(null);
    return;
  }
  const P = S.locked, vnow = ctx.currentTime - (ctx.outputLatency || 0);
  const r = S.rec;
  const rel = vnow - T.loopStart;
  const pos = mod(rel, P.Ld), frac = pos / P.Ld;
  const beatI = Math.floor(pos / P.beat + 1e-6);
  if (rel < 0) {
    $('#loopFill').style.width = '0'; $('#loopHead').style.left = '0';
  } else {
    $('#loopFill').style.width = `${frac * 100}%`; $('#loopHead').style.left = `${frac * 100}%`;
  }
  $$('#loopTicks .beat').forEach((b, i) => b.classList.toggle('now', rel >= 0 && i === beatI));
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
  const idx = S.tracks.indexOf(tr), kind = tr.kind === 'hum' ? 'hum' : 'mic';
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
  applyGains(); renderTracks();
});
$('#tracks').addEventListener('input', e => {
  const el = e.target, card = el.closest('.track'); if (!card) return;
  const tr = S.tracks.find(t => t.id === +card.dataset.id); if (!tr) return;
  if (el.dataset.act === 'vol') { tr.vol = +el.value; applyGains(); }
  else if (el.classList.contains('tk-name')) { tr.name = el.value || `${card.querySelector('.tk-no').textContent}`; }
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
$('#exportBtn').addEventListener('click', exportWav);
$('#shareBtn').addEventListener('click', shareWav);
try { $('#shareBtn').hidden = !(navigator.canShare && navigator.canShare({ files: [new File([''], 'a.wav', { type: 'audio/wav' })] })); } catch (e) { /* 공유 미지원 */ }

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
  $('#latRange').value = S.latMs ?? autoLatMs();
  $('#latOut').textContent = S.latMs == null ? `자동 (${autoLatMs()}ms)` : `${S.latMs}ms`;
}
$('#latRange').addEventListener('input', e => { S.latMs = +e.target.value; saveSettings(); renderLat(); });
$('#latAuto').addEventListener('click', () => { S.latMs = null; saveSettings(); renderLat(); });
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
$('#guideOk').addEventListener('click', () => { $('#guideModal').hidden = true; store.set('loopst-guided', true); ensureAudio().then(renderLat); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (!$('#humModal').hidden) closeHum(); $('#askModal').hidden = true; $('#guideModal').hidden = true; }
  if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)) { e.preventDefault(); togglePlay(); }
});
window.addEventListener('resize', () => {
  $$('#tracks .track').forEach(el => { const tr = S.tracks.find(t => t.id === +el.dataset.id); if (tr) drawWave(el.querySelector('canvas'), tr); });
  if (H) drawRoll();
});

// 시작
renderSetup(); renderDeck(); renderTracks(); renderLib(); renderLat();
if (!store.get('loopst-guided', false)) $('#guideModal').hidden = false;

// 테스트용 내부 접근 (화면에는 영향 없음)
window.__ls = { S, T, plan, lock, ensureAudio, makeTrack, addTrack, libAdd, openHum, finishRecord, get ctx() { return ctx; }, get H() { return H; } };
