// 허밍 음높이 인식 (YIN 알고리즘) → 음표 목록
'use strict';
const Pitch = (() => {
  const TARGET_SR = 16000;

  // 1) 프레임마다 음높이(midi 실수값), 확신도, 소리 크기 계산
  function track(x, sr) {
    const k = Math.max(1, Math.round(sr / TARGET_SR));
    const fs = sr / k;
    const n = Math.floor(x.length / k);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = 0; j < k; j++) s += x[i * k + j];
      y[i] = s / k;
    }
    const W = Math.round(fs * 0.032);          // 32ms 창
    const hop = Math.round(fs / 100);          // 10ms 간격
    const tauMin = Math.floor(fs / 1100);
    const tauMax = Math.ceil(fs / 62);
    const d = new Float32Array(tauMax + 2);
    const frames = [];
    for (let st = 0; st + W + tauMax + 1 < n; st += hop) {
      let e = 0;
      for (let j = 0; j < W; j++) e += y[st + j] * y[st + j];
      const rms = Math.sqrt(e / W);
      const t = (st + W / 2) / fs;
      if (rms < 0.002) { frames.push({ t, m: NaN, c: 0, rms }); continue; }
      d[0] = 1;
      let run = 0;
      for (let tau = 1; tau <= tauMax + 1; tau++) {
        let s = 0;
        for (let j = 0; j < W; j++) { const df = y[st + j] - y[st + j + tau]; s += df * df; }
        run += s;
        d[tau] = run > 0 ? s * tau / run : 1;
      }
      let tau = -1;
      for (let i = tauMin; i <= tauMax; i++) {
        if (d[i] < 0.2) {
          while (i + 1 <= tauMax && d[i + 1] < d[i]) i++;
          tau = i; break;
        }
      }
      if (tau < 0) {
        let best = tauMin;
        for (let i = tauMin; i <= tauMax; i++) if (d[i] < d[best]) best = i;
        tau = best;
      }
      const a = d[tau - 1], b = d[tau], c = d[tau + 1];
      const den = a - 2 * b + c;
      const tt = tau + (den !== 0 ? (a - c) / (2 * den) : 0);
      const f = fs / tt;
      frames.push({ t, m: 69 + 12 * Math.log2(f / 440), c: 1 - b, rms });
    }
    return { frames, hop: hop / fs };
  }

  function scaleSnapper(keyRoot, minor) {
    const sc = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
    const inScale = m => sc.includes(((m - keyRoot) % 12 + 12) % 12);
    return v => {
      const r = Math.round(v);
      if (inScale(r)) return r;
      const lo = r - 1, hi = r + 1;
      const a = inScale(lo), b = inScale(hi);
      if (a && b) return Math.abs(v - lo) <= Math.abs(v - hi) ? lo : hi;
      return a ? lo : hi;
    };
  }

  // 2) 프레임 → 음표 {t, d, m, v}
  //   opt: {snap, keyRoot, minor, quant, step, loopDur}
  function notes(an, opt) {
    const fr = an.frames, hop = an.hop, N = fr.length;
    if (!N) return [];
    const rs = fr.map(f => f.rms).sort((p, q) => p - q);
    const p90 = rs[Math.floor(rs.length * 0.9)] || 0;
    const gate = Math.max(0.006, p90 * 0.15);
    let m = fr.map(f => (f.rms > gate && f.c > 0.75 && f.m > 33 && f.m < 92) ? f.m : NaN);

    // 중간값 필터 (튀는 값 제거)
    const med = m.slice();
    for (let i = 0; i < N; i++) {
      if (isNaN(m[i])) continue;
      const w = [];
      for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < N && !isNaN(m[j])) w.push(m[j]);
      w.sort((p, q) => p - q);
      med[i] = w[w.length >> 1];
    }
    // 한두 프레임 끊김 메우기
    for (let i = 1; i < N - 1; i++) {
      if (isNaN(med[i]) && !isNaN(med[i - 1])) {
        const nx = !isNaN(med[i + 1]) ? i + 1 : (i + 2 < N && !isNaN(med[i + 2]) ? i + 2 : -1);
        if (nx > 0 && Math.abs(med[nx] - med[i - 1]) < 1) med[i] = med[i - 1];
      }
    }
    const snap = opt.snap ? scaleSnapper(opt.keyRoot, opt.minor) : Math.round;
    let q = med.map(v => isNaN(v) ? NaN : snap(v));

    const runs = arr => {
      const r = [];
      for (let i = 0; i < arr.length;) {
        let j = i;
        while (j + 1 < arr.length && (arr[j + 1] === arr[i] || (isNaN(arr[j + 1]) && isNaN(arr[i])))) j++;
        r.push({ s: i, e: j, v: arr[i] });
        i = j + 1;
      }
      return r;
    };
    // 짧은 흔들림(40ms 미만)은 앞뒤 음에 합치기
    for (let pass = 0; pass < 2; pass++) {
      const r = runs(q);
      r.forEach((run, i) => {
        if (isNaN(run.v) || run.e - run.s + 1 >= 4) return;
        const prev = r[i - 1], next = r[i + 1];
        let v = NaN;
        if (prev && !isNaN(prev.v)) v = prev.v;
        else if (next && !isNaN(next.v)) v = next.v;
        for (let k = run.s; k <= run.e; k++) q[k] = v;
      });
    }
    let out = [];
    runs(q).forEach(run => {
      if (isNaN(run.v)) return;
      let e = 0;
      for (let k = run.s; k <= run.e; k++) e += fr[k].rms;
      out.push({ t: Math.max(0, fr[run.s].t - hop / 2), d: (run.e - run.s + 1) * hop, m: run.v, v: e / (run.e - run.s + 1) });
    });
    // 같은 음 사이의 아주 짧은 틈은 이어 붙이기
    const merged = [];
    out.forEach(n => {
      const p = merged[merged.length - 1];
      if (p && p.m === n.m && n.t - (p.t + p.d) <= hop * 3) { p.d = n.t + n.d - p.t; p.v = Math.max(p.v, n.v); }
      else merged.push({ ...n });
    });
    out = merged.filter(n => n.d >= 0.07);
    const vmax = Math.max(1e-6, ...out.map(n => n.v));
    out.forEach(n => { n.v = 0.55 + 0.45 * Math.min(1, n.v / vmax); });

    if (opt.quant && opt.step) {
      const st = opt.step;
      out.forEach(n => {
        const a = Math.round(n.t / st) * st;
        const b = Math.max(a + st, Math.round((n.t + n.d) / st) * st);
        n.t = a; n.d = b - a;
      });
      out.sort((p, q2) => p.t - q2.t || q2.d - p.d);
      const ded = [];
      out.forEach(n => { const p = ded[ded.length - 1]; if (p && Math.abs(p.t - n.t) < 1e-6) return; ded.push(n); });
      out = ded;
    }
    for (let i = 0; i < out.length - 1; i++) {
      const gap = out[i + 1].t - out[i].t;
      if (out[i].d > gap) out[i].d = gap;
    }
    if (opt.loopDur) {
      out.forEach(n => { if (n.t >= opt.loopDur - 1e-6) n.t -= opt.loopDur; n.d = Math.min(n.d, opt.loopDur - n.t); });
    }
    return out.filter(n => n.d > 0.02).sort((p, q2) => p.t - q2.t);
  }

  return { track, notes, scaleSnapper };
})();
