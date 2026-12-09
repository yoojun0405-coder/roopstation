// 허밍 음높이 인식 → 음표 목록
//  1) 음높이: AI 모델(CREPE tiny, TF.js)로 10ms마다 음높이를 들어요. 못 불러오면 YIN 알고리즘으로 대신해요.
//  2) 음 나누기: 소리 크기가 꺼졌다 다시 커지는 곳(같은 음 반복)과 음높이가 확실히 옮겨 간 곳(다른 음)에서 자르고,
//     음표마다 가운데 부분 음높이의 중간값으로 음을 정해요. 사람마다 다른 기준 음(몇 센트 어긋남)도 보정해요.
'use strict';
const Pitch = (() => {
  const SR = 16000, HOP = 160, WIN = 1024;          // 16kHz, 10ms 간격, AI 창 64ms
  const MODEL_URL = 'models/crepe/model.json';
  const TF_URL = 'js/vendor/tf.min.js?v=4.22.0';

  // ---------- 16kHz로 바꾸기 (거르개 + 선형 보간) ----------
  function resample(x, sr) {
    if (Math.abs(sr - SR) < 1) return Float32Array.from(x);
    const ratio = sr / SR;
    let src = x;
    if (ratio > 1.05) {                              // 8kHz 위를 걸러서 접힘 잡음을 막아요
      const fc = 0.45 * SR / sr, taps = 2 * Math.ceil(4 * ratio) + 1, h = new Float32Array(taps), mid = (taps - 1) / 2;
      let sum = 0;
      for (let i = 0; i < taps; i++) {
        const k = i - mid, sinc = k === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * k) / (Math.PI * k);
        h[i] = sinc * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (taps - 1))); sum += h[i];
      }
      for (let i = 0; i < taps; i++) h[i] /= sum;
      src = new Float32Array(x.length);
      for (let i = 0; i < x.length; i++) {
        let s = 0;
        const a = Math.max(0, i - mid), b = Math.min(x.length - 1, i + mid);
        for (let j = a; j <= b; j++) s += x[j] * h[j - i + mid];
        src[i] = s;
      }
    }
    const n = Math.floor(x.length / ratio), y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * ratio, j = Math.floor(p), f = p - j;
      y[i] = src[j] * (1 - f) + (j + 1 < src.length ? src[j + 1] : 0) * f;
    }
    return y;
  }

  // ---------- 프레임 뼈대: 시각과 소리 크기 ----------
  function frameGrid(y) {
    const n = Math.floor(y.length / HOP) + 1, frames = new Array(n), half = 256;
    for (let i = 0; i < n; i++) {
      const c = i * HOP;
      let e = 0, cnt = 0;
      for (let j = Math.max(0, c - half); j < Math.min(y.length, c + half); j++) { e += y[j] * y[j]; cnt++; }
      frames[i] = { t: c / SR, m: NaN, c: 0, rms: cnt ? Math.sqrt(e / cnt) : 0 };
    }
    return frames;
  }
  const SILENT = 0.002;

  // ---------- YIN (예비용) ----------
  function yinFill(y, frames) {
    const W = 512, tauMin = Math.floor(SR / 1100), tauMax = Math.ceil(SR / 62);
    const d = new Float32Array(tauMax + 2);
    frames.forEach((fr, i) => {
      if (fr.rms < SILENT) return;
      const st = i * HOP - W / 2;
      if (st < 0 || st + W + tauMax + 1 >= y.length) return;
      d[0] = 1;
      let run = 0;
      for (let tau = 1; tau <= tauMax + 1; tau++) {
        let s = 0;
        for (let j = 0; j < W; j++) { const df = y[st + j] - y[st + j + tau]; s += df * df; }
        run += s;
        d[tau] = run > 0 ? s * tau / run : 1;
      }
      let tau = -1;
      for (let k = tauMin; k <= tauMax; k++) {
        if (d[k] < 0.2) { while (k + 1 <= tauMax && d[k + 1] < d[k]) k++; tau = k; break; }
      }
      if (tau < 0) { tau = tauMin; for (let k = tauMin; k <= tauMax; k++) if (d[k] < d[tau]) tau = k; }
      const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c;
      const tt = tau + (den !== 0 ? (a - c) / (2 * den) : 0);
      fr.m = 69 + 12 * Math.log2(SR / tt / 440);
      fr.c = 1 - b;
    });
  }

  // ---------- AI 모델 (CREPE) ----------
  let loadP = null, model = null, aiErr = null;
  function loadScript(src) {
    return new Promise((ok, no) => {
      const sc = document.createElement('script');
      sc.src = src; sc.onload = ok; sc.onerror = () => no(new Error('script ' + src));
      document.head.appendChild(sc);
    });
  }
  // 허밍 녹음을 시작할 때 미리 불러 두면 기다리지 않아요
  function preload() {
    if (!loadP) loadP = (async () => {
      if (!window.tf) await loadScript(TF_URL);
      try { await tf.setBackend('webgl'); } catch (e) { await tf.setBackend('cpu'); }
      await tf.ready();
      model = await tf.loadLayersModel(MODEL_URL);
      tf.tidy(() => model.predict(tf.zeros([1, WIN])).dataSync());     // 한 번 돌려서 데워 둬요
      return true;
    })().catch(e => { aiErr = e; loadP = null; model = null; return false; });
    return loadP;
  }
  const CENTS0 = 1997.3794084376191, A440 = 1200 * Math.log2(440 / 10);
  async function crepeFill(y, frames, onProgress) {
    const idx = [];
    frames.forEach((f, i) => { if (f.rms >= SILENT) idx.push(i); });
    const B = 64, buf = new Float32Array(B * WIN);
    for (let s = 0; s < idx.length; s += B) {
      const cnt = Math.min(B, idx.length - s);
      buf.fill(0);
      for (let b = 0; b < cnt; b++) {
        const c = idx[s + b] * HOP, o = b * WIN;
        let mean = 0;
        for (let j = 0; j < WIN; j++) { const k = c - WIN / 2 + j; const v = k >= 0 && k < y.length ? y[k] : 0; buf[o + j] = v; mean += v; }
        mean /= WIN;
        let sd = 0;
        for (let j = 0; j < WIN; j++) { buf[o + j] -= mean; sd += buf[o + j] * buf[o + j]; }
        sd = Math.max(1e-8, Math.sqrt(sd / WIN));
        for (let j = 0; j < WIN; j++) buf[o + j] /= sd;
      }
      const act = tf.tidy(() => model.predict(tf.tensor2d(buf.subarray(0, cnt * WIN), [cnt, WIN])));
      const a = await act.data();
      act.dispose();
      for (let b = 0; b < cnt; b++) {
        const o = b * 360;
        let best = 0;
        for (let k = 1; k < 360; k++) if (a[o + k] > a[o + best]) best = k;
        let ws = 0, cs = 0;
        for (let k = Math.max(0, best - 4); k <= Math.min(359, best + 4); k++) { ws += a[o + k]; cs += a[o + k] * (CENTS0 + 20 * k); }
        const fr = frames[idx[s + b]];
        fr.m = 69 + (cs / ws - A440) / 100;
        fr.c = a[o + best];
      }
      if (onProgress) onProgress(Math.min(1, (s + cnt) / idx.length));
      await new Promise(r => setTimeout(r, 0));      // 화면이 멈추지 않게 숨 돌리기
    }
  }

  // 녹음 → 프레임 분석. useAI=false면 YIN만 써요.
  async function analyze(x, sr, opt = {}) {
    const t0 = performance.now();
    const y = resample(x, sr), frames = frameGrid(y);
    let src = 'yin';
    if (opt.useAI !== false && await preload()) {
      try { await crepeFill(y, frames, opt.onProgress); src = 'ai'; }
      catch (e) { aiErr = e; frames.forEach(f => { f.m = NaN; f.c = 0; }); }
    }
    if (src === 'yin') yinFill(y, frames);
    return { frames, hop: HOP / SR, src, vth: src === 'ai' ? 0.5 : 0.75, ms: performance.now() - t0 };
  }
  // 예전처럼 바로(동기) 분석: YIN
  function track(x, sr) {
    const y = resample(x, sr), frames = frameGrid(y);
    yinFill(y, frames);
    return { frames, hop: HOP / SR, src: 'yin', vth: 0.75 };
  }

  // ---------- 음계 ----------
  const MAJ = [0, 2, 4, 5, 7, 9, 11], MIN = [0, 2, 3, 5, 7, 8, 10];
  const inScaleOf = (root, minor) => m => (minor ? MIN : MAJ).includes(((m - root) % 12 + 12) % 12);
  // 예전 방식(항상 가까운 음계 음으로): 다른 곳에서 쓸 수 있게 남겨 둬요
  function scaleSnapper(keyRoot, minor) {
    const inScale = inScaleOf(keyRoot, minor);
    return v => {
      const r = Math.round(v);
      if (inScale(r)) return r;
      const lo = r - 1, hi = r + 1, a = inScale(lo), b = inScale(hi);
      if (a && b) return Math.abs(v - lo) <= Math.abs(v - hi) ? lo : hi;
      return a ? lo : hi;
    };
  }
  // 부른 음들로 조를 추측해요. 지금 설정한 조가 거의 비슷하게 맞으면 그 조를 써요.
  function guessKey(notes, root, minor) {
    const tot = notes.reduce((s, n) => s + n.d, 0) || 1;
    const fit = (r, mi) => { const f = inScaleOf(r, mi); return notes.reduce((s, n) => s + (f(n.m) ? n.d : 0), 0) / tot; };
    let best = { root, minor, fit: fit(root, minor) };
    const mine = best.fit;
    for (let r = 0; r < 12; r++) for (const mi of [false, true]) {
      const v = fit(r, mi);
      if (v > best.fit + 1e-9) best = { root: r, minor: mi, fit: v };
    }
    if (mine >= best.fit - 0.04) return { root, minor, fit: mine, mine: true };
    return { ...best, mine: false };
  }

  // ---------- 작은 도구 ----------
  const median = a => { if (!a.length) return NaN; const s = a.slice().sort((p, q) => p - q), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
  const db = r => 20 * Math.log10(r + 1e-7);

  // 2) 프레임 → 음표 {t, d, m, v}
  //   opt: {snap, keyRoot, minor, quant, step, loopDur}
  //   결과 배열에 .tune(센트), .key({root, minor, mine}) 를 붙여 줘요
  function notes(an, opt) {
    const fr = an.frames, hop = an.hop, N = fr.length, vth = an.vth || 0.75;
    const done = a => { a.tune = 0; a.key = null; return a; };
    if (!N) return done([]);
    const rs = fr.map(f => f.rms).sort((p, q) => p - q);
    const p95 = rs[Math.floor(rs.length * 0.95)] || 0;
    const gate = Math.max(0.004, p95 * 0.1);                           // 가장 큰 소리보다 20dB 작으면 쉬는 곳
    const v = fr.map(f => f.rms > gate && f.c >= vth && f.m > 33 && f.m < 92);
    let m = fr.map((f, i) => v[i] ? f.m : NaN);

    // 옥타브 튐 고치기: 주변(±150ms) 음높이 중간값과 한 옥타브 차이 나면 되돌려요
    const m0 = m.slice();
    for (let i = 0; i < N; i++) {
      if (isNaN(m0[i])) continue;
      const w = [];
      for (let j = Math.max(0, i - 15); j <= Math.min(N - 1, i + 15); j++) if (!isNaN(m0[j])) w.push(m0[j]);
      const ref = median(w), dd = m0[i] - ref;
      if (Math.abs(dd - 12) < 2) m[i] -= 12; else if (Math.abs(dd + 12) < 2) m[i] += 12;
      else if (Math.abs(dd - 19) < 1.5) m[i] -= 19;                   // 3배음(옥타브+5도)으로 잘못 들은 경우
    }
    // 짧은 끊김(40ms 이하) 메우기: 소리 크기가 그대로이고 앞뒤 음높이가 비슷하면 이어요
    const es = fr.map(f => db(f.rms));
    for (let i = 1; i < N - 1; i++) {
      if (!isNaN(m[i]) || isNaN(m[i - 1])) continue;
      let j = i;
      while (j < N && isNaN(m[j]) && j - i < 5) j++;
      if (j >= N || isNaN(m[j])) continue;
      let lowE = Infinity;
      for (let k = i; k < j; k++) lowE = Math.min(lowE, es[k]);
      if (Math.abs(m[j] - m[i - 1]) < 1.5 && lowE > Math.min(es[i - 1], es[j]) - 5 && fr[i].rms > gate) {
        for (let k = i; k < j; k++) { m[k] = m[i - 1] + (m[j] - m[i - 1]) * (k - i + 1) / (j - i + 1); v[k] = true; }
      }
      i = j - 1;
    }

    // 기준 음 보정: 프레임들이 반음 칸에서 얼마나 한쪽으로 쏠렸는지(원형 평균)
    let sx = 0, sy = 0, sw = 0;
    for (let i = 0; i < N; i++) {
      if (isNaN(m[i])) continue;
      const w = fr[i].rms, a = 2 * Math.PI * m[i];
      sx += w * Math.cos(a); sy += w * Math.sin(a); sw += w;
    }
    const R = sw ? Math.hypot(sx, sy) / sw : 0;
    const tune = R > 0.2 ? Math.atan2(sy, sx) / (2 * Math.PI) : 0;    // 반음 단위, -0.5 ~ 0.5
    const pc = m.map(x => x - tune);

    // 부드럽게 (중간값 7프레임)
    const sp = pc.map((x, i) => {
      if (isNaN(x)) return NaN;
      const w = [];
      for (let j = i - 3; j <= i + 3; j++) if (j >= 0 && j < N && !isNaN(pc[j])) w.push(pc[j]);
      return median(w);
    });
    // 소리 크기 곡선 (3프레임 평균)
    const se = es.map((_, i) => { let s = 0, c = 0; for (let j = i - 1; j <= i + 1; j++) if (j >= 0 && j < N) { s += es[j]; c++; } return s / c; });

    // 소리가 나는 구간
    const segs = [];
    for (let i = 0; i < N;) {
      if (isNaN(sp[i])) { i++; continue; }
      let j = i;
      while (j + 1 < N && !isNaN(sp[j + 1])) j++;
      segs.push([i, j]);
      i = j + 1;
    }

    const pieces = [];   // {s, e, split:'e'|'p'}  split = 앞 음표와 나뉜 이유
    const DIP = 4, LOOK = 15, MINE = 6;
    segs.forEach(([s0, e0]) => {
      // (가) 소리 크기가 꺼졌다 다시 커지는 곳 → 새 음 (같은 음을 다시 부른 경우)
      const cands = [];
      for (let i = s0 + MINE; i <= e0 - MINE; i++) {
        let isMin = true;
        for (let k = i - 3; k <= i + 3; k++) if (k !== i && se[k] < se[i]) { isMin = false; break; }
        if (!isMin) continue;
        let lm = -Infinity, rm = -Infinity;
        for (let k = Math.max(s0, i - LOOK); k <= i; k++) lm = Math.max(lm, se[k]);
        for (let k = i; k <= Math.min(e0, i + LOOK); k++) rm = Math.max(rm, se[k]);
        const depth = Math.min(lm, rm) - se[i];
        if (depth >= DIP) cands.push({ i, depth });
      }
      cands.sort((p, q) => q.depth - p.depth);
      const cuts = [];
      cands.forEach(c => { if (cuts.every(k => Math.abs(k - c.i) >= 8)) cuts.push(c.i); });
      cuts.sort((p, q) => p - q);
      const bounds = [s0, ...cuts, e0 + 1];
      for (let b = 0; b < bounds.length - 1; b++) {
        const a = bounds[b], z = bounds[b + 1] - 1;
        // (나) 음높이가 확실히(0.6반음 넘게) 옮겨 가 50ms 넘게 머무르면 → 새 음
        let st = a;
        const sub = [];
        let center = sp[a];
        for (let i = a + 1; i <= z; i++) {
          const ref = median(sp.slice(st, i).slice(-20));
          center = ref;
          if (Math.abs(sp[i] - center) <= 0.5) continue;
          // i부터 5프레임 이상, 서로 비슷한 높이에 머무르는지
          let k = i, okRun = 0;
          while (k <= z && Math.abs(sp[k] - center) > 0.5 && Math.abs(sp[k] - sp[Math.min(z, i + 4)]) < 0.6) { k++; okRun++; if (okRun >= 5) break; }
          if (okRun >= 5) {
            // 가장 가파르게 바뀐 곳에서 자르기 (i 앞쪽 몇 프레임도 살펴요)
            let cut = i, steep = 0;
            for (let q = Math.max(st + 1, i - 4); q <= i; q++) { const g = Math.abs(sp[q] - sp[q - 1]); if (g > steep) { steep = g; cut = q; } }
            sub.push([st, cut - 1]);
            st = cut;
          }
        }
        sub.push([st, z]);
        sub.forEach((p, k) => pieces.push({ s: p[0], e: p[1], split: k === 0 ? (b === 0 ? 'g' : 'e') : 'p' }));
      }
    });

    // 음표 하나의 음높이: 가운데 부분의 중간값
    const pitchOf = p => {
      const len = p.e - p.s + 1, trim = len >= 8 ? Math.floor(len * 0.2) : 0;
      const w = [];
      for (let i = p.s + trim; i <= p.e - trim; i++) if (!isNaN(sp[i])) w.push(sp[i]);
      return median(w);
    };
    pieces.forEach(p => { p.pf = pitchOf(p); p.m = Math.round(p.pf); });

    // 음높이 때문에 나뉜 조각 정리: 너무 짧은 것(90ms 미만, 미끄러짐)은 옆 음에 붙이고, 같은 음이면 합쳐요
    const MINP = 9;
    for (let changed = true; changed;) {
      changed = false;
      for (let k = 0; k < pieces.length; k++) {
        const p = pieces[k], nx = pieces[k + 1];
        if (nx && nx.split === 'p' && nx.m === p.m) {
          p.e = nx.e; pieces.splice(k + 1, 1); p.pf = pitchOf(p); p.m = Math.round(p.pf); changed = true; break;
        }
        const len = p.e - p.s + 1;
        if (len >= MINP) continue;
        const pv = p.split === 'p' ? pieces[k - 1] : null;
        const nn = nx && nx.split === 'p' ? nx : null;
        if (!pv && !nn) continue;
        let into;
        if (pv && nn) into = Math.abs(pv.pf - p.pf) <= Math.abs(nn.pf - p.pf) ? pv : nn;
        else into = pv || nn;
        if (into === pv) { pv.e = p.e; pieces.splice(k, 1); }
        else { nn.s = p.s; nn.split = p.split; pieces.splice(k, 1); }
        into.pf = pitchOf(into); into.m = Math.round(into.pf);
        changed = true; break;
      }
    }

    let out = pieces.map(p => {
      let e = 0;
      for (let k = p.s; k <= p.e; k++) e += fr[k].rms;
      return { t: Math.max(0, fr[p.s].t - hop / 2), d: (p.e - p.s + 1) * hop, m: p.m, pf: p.pf, split: p.split, v: e / (p.e - p.s + 1) };
    }).filter(n => n.d >= 0.06);
    const vmax = Math.max(1e-6, ...out.map(n => n.v));
    out.forEach(n => { n.v = 0.55 + 0.45 * Math.min(1, n.v / vmax); });

    // 음계 보정: 조를 추측하고, 음계 밖 음이 음계 음 쪽으로 기울어 불렸을 때만 옮겨요
    let key = null;
    if (opt.snap && out.length) {
      key = guessKey(out, opt.keyRoot || 0, !!opt.minor);
      const inScale = inScaleOf(key.root, key.minor);
      out.forEach(n => {
        if (inScale(n.m)) return;
        const lo = n.m - 1, hi = n.m + 1;
        const dl = inScale(lo) ? n.pf - lo : 9, dh = inScale(hi) ? hi - n.pf : 9;
        if (Math.min(dl, dh) <= 0.75) n.m = dl <= dh ? lo : hi;
      });
      // 옮긴 뒤 같은 음이 된 이웃 조각(음높이로 나뉜 것)은 합쳐요
      const mg = [];
      out.forEach(n => {
        const p = mg[mg.length - 1];
        if (p && n.split === 'p' && p.m === n.m && n.t - (p.t + p.d) < hop * 1.5) { p.d = n.t + n.d - p.t; p.v = Math.max(p.v, n.v); }
        else mg.push(n);
      });
      out = mg;
    }

    if (opt.quant && opt.step) {
      const st = opt.step;
      out.forEach(n => {
        const a = Math.round(n.t / st) * st;
        const b = Math.max(a + st, Math.round((n.t + n.d) / st) * st);
        n.t = a; n.d = b - a;
      });
      out.sort((p, q2) => p.t - q2.t);
      // 같은 칸에 두 음이 몰리면 뒤 음을 다음 칸으로 밀어요 (자리가 없으면 짧은 음을 빼요)
      const ded = [];
      out.forEach(n => {
        const p = ded[ded.length - 1];
        if (p && n.t < p.t + st - 1e-6) {
          const nt = p.t + st, end = n.t + n.d;
          if (end - nt >= st - 1e-6) { n.d = end - nt; n.t = nt; }
          else if (p.d >= 2 * st) { n.t = p.t + p.d - st; n.d = st; }
          else return;
        }
        ded.push(n);
      });
      out = ded;
    }
    for (let i = 0; i < out.length - 1; i++) {
      const gap = out[i + 1].t - out[i].t;
      if (out[i].d > gap) out[i].d = gap;
    }
    if (opt.loopDur) {
      out.forEach(n => { if (n.t >= opt.loopDur - 1e-6) n.t -= opt.loopDur; n.d = Math.min(n.d, opt.loopDur - n.t); });
    }
    const res = out.filter(n => n.d > 0.02).sort((p, q2) => p.t - q2.t).map(({ t, d, m, v }) => ({ t, d, m, v }));
    res.tune = tune; res.key = key;
    return res;
  }

  return { analyze, track, notes, preload, scaleSnapper, guessKey, get aiError() { return aiErr; }, get aiReady() { return !!model; } };
})();
