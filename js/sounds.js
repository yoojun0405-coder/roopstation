// 소리 합성: 드럼, 악기, 소리 모음집 (파일 없이 Web Audio로 직접 만들어요)
'use strict';
const Synth = (() => {
  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
  const noiseCache = new WeakMap();
  function noise(c) {
    if (!noiseCache.has(c)) {
      const b = c.createBuffer(1, c.sampleRate, c.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      noiseCache.set(c, b);
    }
    const s = c.createBufferSource();
    s.buffer = noiseCache.get(c);
    s.loop = true;
    return s;
  }
  function filt(c, type, f, Q = 1, gain = 0) {
    const b = c.createBiquadFilter();
    b.type = type; b.frequency.value = f; b.Q.value = Q; b.gain.value = gain;
    return b;
  }
  function osc(c, type, f) { const o = c.createOscillator(); o.type = type; o.frequency.value = f; return o; }
  function vibrato(c, t, rate, depth, delay, params, stop) {
    const l = osc(c, 'sine', rate), g = c.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.setValueAtTime(0, t + delay);
    g.gain.linearRampToValueAtTime(depth, t + delay + 0.3);
    l.connect(g);
    params.forEach(p => g.connect(p));
    l.start(t); l.stop(stop);
  }

  // ---------- 드럼 ----------
  const drum = {
    kick(c, out, t, v) {
      const o = osc(c, 'sine', 150), g = c.createGain();
      o.frequency.setValueAtTime(160, t);
      o.frequency.exponentialRampToValueAtTime(48, t + 0.11);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.95 * v, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
      o.connect(g).connect(out); o.start(t); o.stop(t + 0.45);
      const n = noise(c), hg = c.createGain(), hp = filt(c, 'highpass', 2500);
      hg.gain.setValueAtTime(0.18 * v, t); hg.gain.exponentialRampToValueAtTime(0.001, t + 0.012);
      n.connect(hp).connect(hg).connect(out); n.start(t); n.stop(t + 0.02);
    },
    snare(c, out, t, v) {
      const n = noise(c), bp = filt(c, 'bandpass', 1900, 0.7), g = c.createGain();
      g.gain.setValueAtTime(0.55 * v, t); g.gain.setTargetAtTime(0, t + 0.005, 0.05);
      n.connect(bp).connect(g).connect(out); n.start(t); n.stop(t + 0.3);
      const o = osc(c, 'triangle', 190), og = c.createGain();
      o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(170, t + 0.05);
      og.gain.setValueAtTime(0.35 * v, t); og.gain.setTargetAtTime(0, t + 0.003, 0.035);
      o.connect(og).connect(out); o.start(t); o.stop(t + 0.2);
    },
    hat(c, out, t, v, open) {
      const n = noise(c), hp = filt(c, 'highpass', 7200), g = c.createGain();
      g.gain.setValueAtTime(0.16 * v, t); g.gain.setTargetAtTime(0, t + 0.002, open ? 0.09 : 0.018);
      n.connect(hp).connect(g).connect(out); n.start(t); n.stop(t + (open ? 0.5 : 0.12));
    },
    clap(c, out, t, v) {
      const n = noise(c), bp = filt(c, 'bandpass', 1150, 1.3), g = c.createGain();
      g.gain.setValueAtTime(0, t);
      [0, 0.011, 0.022].forEach(o => { g.gain.setValueAtTime(0.55 * v, t + o); g.gain.setTargetAtTime(0.05, t + o + 0.001, 0.004); });
      g.gain.setValueAtTime(0.4 * v, t + 0.033); g.gain.setTargetAtTime(0, t + 0.034, 0.07);
      n.connect(bp).connect(g).connect(out); n.start(t); n.stop(t + 0.45);
    },
    shaker(c, out, t, v) {
      const n = noise(c), bp = filt(c, 'bandpass', 6500, 0.9), g = c.createGain();
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.16 * v, t + 0.012); g.gain.setTargetAtTime(0, t + 0.014, 0.025);
      n.connect(bp).connect(g).connect(out); n.start(t); n.stop(t + 0.16);
    },
    rim(c, out, t, v) {
      const o = osc(c, 'triangle', 1700), o2 = osc(c, 'square', 520), g = c.createGain(), hp = filt(c, 'highpass', 400);
      g.gain.setValueAtTime(0.22 * v, t); g.gain.setTargetAtTime(0, t + 0.001, 0.012);
      o.connect(g); o2.connect(g); g.connect(hp).connect(out);
      o.start(t); o2.start(t); o.stop(t + 0.08); o2.stop(t + 0.08);
    },
    snap(c, out, t, v) {
      const n = noise(c), bp = filt(c, 'bandpass', 2600, 3), g = c.createGain();
      g.gain.setValueAtTime(0.9 * v, t); g.gain.setTargetAtTime(0, t + 0.001, 0.018);
      n.connect(bp).connect(g).connect(out); n.start(t); n.stop(t + 0.12);
    },
  };

  // ---------- 악기 (허밍 변환과 소리 모음집에서 같이 써요) ----------
  // 모두 (c, out, t시작, midi, d길이, v세기) 형식
  const inst = {
    piano(c, out, t, m, d, v) {
      const f = mtof(m), end = t + Math.max(d, 0.05);
      const bus = c.createGain(); bus.gain.value = 0.2 * v;
      const lp = filt(c, 'lowpass', Math.min(12000, f * 7 + 1800 * v), 0.5);
      bus.connect(lp).connect(out);
      const dec = 2.6 * Math.pow(0.5, (m - 60) / 18);
      const stop = Math.min(t + dec * 3, end + 0.5) + 0.05;
      const amps = [1, 0.55, 0.3, 0.2, 0.12, 0.08, 0.05];
      amps.forEach((a, i) => {
        const k = i + 1, fk = f * k * Math.sqrt(1 + 0.0003 * k * k);
        if (fk > 15000) return;
        const o = osc(c, 'sine', fk), g = c.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(a, t + 0.004);
        g.gain.setTargetAtTime(0, t + 0.004, dec / (1 + i * 0.7) / 3);
        g.gain.setTargetAtTime(0, end, 0.09);
        o.connect(g).connect(bus); o.start(t); o.stop(stop);
      });
      const n = noise(c), bp = filt(c, 'bandpass', Math.min(f * 4, 6000), 1.5), ng = c.createGain();
      ng.gain.setValueAtTime(0.12 * v, t); ng.gain.setTargetAtTime(0, t + 0.002, 0.006);
      n.connect(bp).connect(ng).connect(bus); n.start(t); n.stop(t + 0.05);
    },
    violin(c, out, t, m, d, v, o = {}) {
      const f = mtof(m), att = o.live ? 0.018 : (o.attack || 0.09), rel = 0.2;
      const end = t + Math.max(d, att + 0.02);
      const bus = c.createGain(), lvl = (o.level || 0.15) * v;
      bus.gain.setValueAtTime(0, t);
      bus.gain.linearRampToValueAtTime(lvl, t + att);
      bus.gain.setValueAtTime(lvl, end);
      bus.gain.linearRampToValueAtTime(0, end + rel);
      const hp = filt(c, 'highpass', o.hp || 180, 0.7);
      const p1 = filt(c, 'peaking', o.f1 || 290, 1.2, 4);
      const p2 = filt(c, 'peaking', o.f2 || 1200, 1, 3);
      const p3 = filt(c, 'peaking', o.f3 || 3000, 1.5, 6);
      const lp = filt(c, 'lowpass', o.lp || 4200, 0.5);
      bus.connect(hp).connect(p1).connect(p2).connect(p3).connect(lp).connect(out);
      const stop = end + rel + 0.05;
      const oscs = [-6, 6].map(dt => { const x = osc(c, 'sawtooth', f); x.detune.value = dt; x.connect(bus); x.start(t); x.stop(stop); return x; });
      vibrato(c, t, 5.6, f * 0.007, 0.16, oscs.map(x => x.frequency), stop);
      const n = noise(c), bp = filt(c, 'bandpass', Math.min(f * 3, 7000), 2), ng = c.createGain();
      ng.gain.value = 0.18;
      n.connect(bp).connect(ng).connect(bus); n.start(t); n.stop(stop);
    },
    cello(c, out, t, m, d, v, o = {}) {
      inst.violin(c, out, t, m, d, v, { live: o.live, attack: 0.13, hp: 55, f1: 200, f2: 700, f3: 2000, lp: 2300, level: 0.2 });
    },
    flute(c, out, t, m, d, v, o = {}) {
      const f = mtof(m), att = o.live ? 0.015 : 0.07, rel = 0.13, end = t + Math.max(d, att + 0.02), stop = end + rel + 0.05;
      const bus = c.createGain(), lvl = 0.22 * v;
      bus.gain.setValueAtTime(0, t); bus.gain.linearRampToValueAtTime(lvl, t + att);
      bus.gain.setValueAtTime(lvl, end); bus.gain.linearRampToValueAtTime(0, end + rel);
      bus.connect(filt(c, 'lowpass', 6000, 0.5)).connect(out);
      const parts = [[1, 1], [2, 0.18], [3, 0.06]].map(([k, a]) => {
        const x = osc(c, 'sine', f * k), g = c.createGain(); g.gain.value = a;
        x.connect(g).connect(bus); x.start(t); x.stop(stop); return x;
      });
      vibrato(c, t, 5, f * 0.005, 0.2, parts.map(x => x.frequency), stop);
      const n = noise(c), bp = filt(c, 'bandpass', Math.min(f * 2, 8000), 0.8), ng = c.createGain();
      ng.gain.setValueAtTime(0.25, t); ng.gain.setTargetAtTime(0.08, t + 0.05, 0.05);
      n.connect(bp).connect(ng).connect(bus); n.start(t); n.stop(stop);
    },
    musicbox(c, out, t, m, d, v) {
      const f = mtof(m), stop = t + 2.6;
      const car = osc(c, 'sine', f), mod = osc(c, 'sine', f * 3.5), mg = c.createGain(), g = c.createGain();
      mg.gain.setValueAtTime(f * 1.4 * v, t); mg.gain.setTargetAtTime(0, t, 0.12);
      mod.connect(mg).connect(car.frequency);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.2 * v, t + 0.002); g.gain.setTargetAtTime(0, t + 0.002, 0.45);
      car.connect(g).connect(out);
      const h = osc(c, 'sine', f * 4.02), hg = c.createGain();
      hg.gain.setValueAtTime(0.05 * v, t); hg.gain.setTargetAtTime(0, t, 0.15);
      h.connect(hg).connect(out);
      [car, mod, h].forEach(x => { x.start(t); x.stop(stop); });
    },
    synth(c, out, t, m, d, v) {
      const f = mtof(m), end = t + Math.max(d, 0.05), stop = end + 0.2;
      const lp = filt(c, 'lowpass', 300, 5), g = c.createGain();
      lp.frequency.setValueAtTime(300, t);
      lp.frequency.linearRampToValueAtTime(900 + 2600 * v, t + 0.02);
      lp.frequency.setTargetAtTime(1300, t + 0.02, 0.15);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.11 * v, t + 0.01);
      g.gain.setValueAtTime(0.11 * v, end); g.gain.linearRampToValueAtTime(0, end + 0.12);
      lp.connect(g).connect(out);
      const xs = [['sawtooth', -7], ['square', 7]].map(([ty, dt]) => { const x = osc(c, ty, f); x.detune.value = dt; x.connect(lp); x.start(t); x.stop(stop); return x; });
      vibrato(c, t, 5.5, f * 0.004, 0.25, xs.map(x => x.frequency), stop);
    },
    clarinet(c, out, t, m, d, v, o = {}) {
      const f = mtof(m), att = o.live ? 0.012 : 0.05, rel = 0.1, end = t + Math.max(d, att + 0.02), stop = end + rel + 0.05;
      const g = c.createGain(), lvl = 0.13 * v;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(lvl, t + att);
      g.gain.setValueAtTime(lvl, end); g.gain.linearRampToValueAtTime(0, end + rel);
      const lp = filt(c, 'lowpass', Math.min(2600, f * 6), 0.7), pk = filt(c, 'peaking', 1500, 1, 3);
      g.connect(lp).connect(pk).connect(out);
      const x = osc(c, 'square', f), x2 = osc(c, 'triangle', f), g2 = c.createGain(); g2.gain.value = 0.6;
      x.connect(g); x2.connect(g2).connect(g);
      [x, x2].forEach(o => { o.start(t); o.stop(stop); });
      vibrato(c, t, 4.8, f * 0.003, 0.3, [x.frequency, x2.frequency], stop);
      const n = noise(c), bp = filt(c, 'bandpass', Math.min(f * 3, 6000), 1.2), ng = c.createGain(); ng.gain.value = 0.04;
      n.connect(bp).connect(ng).connect(g); n.start(t); n.stop(stop);
    },
    trumpet(c, out, t, m, d, v, o = {}) {
      const f = mtof(m), att = o.live ? 0.012 : 0.035, rel = 0.09, end = t + Math.max(d, att + 0.02), stop = end + rel + 0.05;
      const g = c.createGain(), lvl = 0.12 * v;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(lvl, t + att);
      g.gain.setTargetAtTime(lvl * 0.8, t + att, 0.1);
      g.gain.setValueAtTime(lvl * 0.8, end); g.gain.linearRampToValueAtTime(0, end + rel);
      const lp = filt(c, 'lowpass', 400, 1.5), pk = filt(c, 'peaking', 1200, 1.2, 5);
      lp.frequency.setValueAtTime(400, t);
      lp.frequency.linearRampToValueAtTime(1500 + 2500 * v, t + 0.06);
      lp.frequency.setTargetAtTime(1900, t + 0.06, 0.2);
      g.connect(pk).connect(lp).connect(out);
      const xs = [-4, 4].map(dt => { const x = osc(c, 'sawtooth', f); x.detune.setValueAtTime(dt - 35, t); x.detune.linearRampToValueAtTime(dt, t + 0.05); x.connect(g); x.start(t); x.stop(stop); return x; });
      vibrato(c, t, 5.3, f * 0.006, 0.25, xs.map(x => x.frequency), stop);
    },
    bass(c, out, t, m, d, v) {
      const f = mtof(m), end = t + Math.max(d, 0.06), stop = end + 0.12;
      const lp = filt(c, 'lowpass', 600, 1), g = c.createGain();
      lp.frequency.setValueAtTime(1400 * v + 300, t); lp.frequency.setTargetAtTime(500, t, 0.08);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.42 * v, t + 0.006);
      g.gain.setTargetAtTime(0.28 * v, t + 0.006, 0.12);
      g.gain.setTargetAtTime(0, end, 0.03);
      lp.connect(g).connect(out);
      [['triangle', 1], ['sine', 1]].forEach(([ty, k]) => { const x = osc(c, ty, f * k); x.connect(lp); x.start(t); x.stop(stop); });
      const sq = osc(c, 'square', f), sg = c.createGain(); sg.gain.value = 0.25; sq.connect(sg).connect(lp); sq.start(t); sq.stop(stop);
    },
    pad(c, out, t, m, d, v) {
      const f = mtof(m), att = 0.35, rel = 0.6, end = t + Math.max(d, att), stop = end + rel + 0.05;
      const lp = filt(c, 'lowpass', 1100, 0.3), g = c.createGain(), lvl = 0.045 * v;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(lvl, t + att);
      g.gain.setValueAtTime(lvl, end); g.gain.linearRampToValueAtTime(0, end + rel);
      lp.connect(g).connect(out);
      [-9, 0, 9].forEach(dt => { const x = osc(c, 'sawtooth', f); x.detune.value = dt; x.connect(lp); x.start(t); x.stop(stop); });
    },
    pluck(c, out, t, m, d, v) {
      const f = mtof(m), stop = t + 0.7;
      const lp = filt(c, 'lowpass', 4000, 2), g = c.createGain();
      lp.frequency.setValueAtTime(4500, t); lp.frequency.setTargetAtTime(700, t, 0.08);
      g.gain.setValueAtTime(0.16 * v, t); g.gain.setTargetAtTime(0, t + 0.002, 0.13);
      lp.connect(g).connect(out);
      const a = osc(c, 'triangle', f), b = osc(c, 'square', f), bg = c.createGain(); bg.gain.value = 0.3;
      a.connect(lp); b.connect(bg).connect(lp);
      a.start(t); b.start(t); a.stop(stop); b.stop(stop);
    },
  };

  // 허밍 변환에서 고를 수 있는 악기
  // 허밍 변환과 건반에서 고를 수 있는 악기 (oct: 건반을 처음 열 때 높이)
  const HUM_INSTS = [
    { id: 'piano', name: '피아노', center: 67, group: '건반', oct: 4 },
    { id: 'musicbox', name: '오르골', center: 84, group: '건반', oct: 5 },
    { id: 'violin', name: '바이올린', center: 74, group: '현악기', oct: 4 },
    { id: 'cello', name: '첼로', center: 52, group: '현악기', oct: 3 },
    { id: 'flute', name: '플루트', center: 79, group: '관악기', oct: 5 },
    { id: 'clarinet', name: '클라리넷', center: 67, group: '관악기', oct: 4 },
    { id: 'trumpet', name: '트럼펫', center: 70, group: '관악기', oct: 4 },
    { id: 'synth', name: '신스', center: 69, group: '그 밖에', oct: 4 },
    { id: 'bass', name: '베이스', center: 40, group: '그 밖에', oct: 2 },
  ];

  // ---------- 화음 (조성에 맞춰) ----------
  function harmony(P, key, minor) {
    const sc = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
    const base = 60 + key - (key >= 6 ? 12 : 0);
    const prog = P.bars >= 2 ? (minor ? [0, 5, 2, 6] : [0, 5, 3, 4]) : (minor ? [0, 6] : [0, 4]);
    const chords = prog.map(dg => [0, 2, 4].map(k => { const i = dg + k; return base + sc[i % 7] + 12 * Math.floor(i / 7); }));
    const span = P.Ld / chords.length;
    const at = t => chords[Math.min(chords.length - 1, Math.floor(t / span + 1e-6))];
    const bassOf = ch => 36 + (((ch[0] - 36) % 12) + 12) % 12;
    return { chords, span, at, bassOf };
  }

  function pattern(P, pats, fns) {
    const step = P.beat / 4;
    return (c, out) => {
      for (let b = 0; b < P.bars; b++) {
        Object.keys(pats).forEach(name => {
          const s = pats[name];
          for (let i = 0; i < 16; i++) {
            const ch = s[i];
            if (!ch || ch === '.') continue;
            fns[name](c, out, (b * 16 + i) * step, ch === 'o' ? 0.45 : 1, ch === 'O');
          }
        });
      }
    };
  }

  // ---------- 소리 모음집 ----------
  const D = drum;
  const LIB = [
    { cat: 'drum', id: 'rock', name: '기본 비트', desc: '쿵 · 탁 · 칫, 어디에나 어울려요',
      make: P => pattern(P, { kick: 'x.......x.x.....', snare: '....x.......x...', hat: 'x.o.x.o.x.o.x.o.' }, D) },
    { cat: 'drum', id: 'hiphop', name: '힙합 비트', desc: '살짝 밀고 당기는 킥',
      make: P => pattern(P, { kick: 'x......x..x.....', snare: '....x.......x...', hat: 'x.x.x.x.x.x.xox.' }, D) },
    { cat: 'drum', id: 'house', name: '댄스 비트', desc: '네 박 모두 쿵, 신나는 리듬',
      make: P => pattern(P, { kick: 'x...x...x...x...', clap: '....x.......x...', hat: '..O...O...O...O.' }, D) },
    { cat: 'drum', id: 'half', name: '느린 비트', desc: '여유 있게 깔리는 하프타임',
      make: P => pattern(P, { kick: 'x.........x.....', snare: '........x.......', hat: 'x.o.x.o.x.o.x.o.' }, D) },
    { cat: 'perc', id: 'shaker', name: '셰이커', desc: '사각사각 16비트',
      make: P => pattern(P, { shaker: 'xoooxoooxoooxooo' }, D) },
    { cat: 'perc', id: 'clap', name: '박수', desc: '2박과 4박에 짝!',
      make: P => pattern(P, { clap: '....x.......x...' }, D) },
    { cat: 'perc', id: 'rim', name: '림샷 리듬', desc: '딱 딱 딱, 라틴 느낌',
      make: P => pattern(P, { rim: 'x..x..x...x..x..' }, D) },
    { cat: 'perc', id: 'snap', name: '핑거스냅', desc: '손가락 딱, 가볍게',
      make: P => pattern(P, { snap: '....x.......x...' }, D) },
    { cat: 'bass', id: 'bass8', name: '베이스 8비트', desc: '코드 근음을 또박또박',
      make: (P, H) => (c, out) => {
        const st = P.beat / 2, n = Math.round(P.Ld / st);
        for (let i = 0; i < n; i++) { const t = i * st; inst.bass(c, out, t, H.bassOf(H.at(t)), st * 0.8, i % 2 ? 0.7 : 1); }
      } },
    { cat: 'bass', id: 'bassbounce', name: '통통 베이스', desc: '튀어 오르는 그루브',
      make: (P, H) => (c, out) => {
        const st = P.beat / 4, pat = 'x.....x.x...x...';
        for (let b = 0; b < P.bars; b++) for (let i = 0; i < 16; i++) {
          if (pat[i] !== 'x') continue;
          const t = (b * 16 + i) * st, r = H.bassOf(H.at(t));
          inst.bass(c, out, t, i === 8 ? r + 7 : r, st * 1.6, i === 0 ? 1 : 0.8);
        }
      } },
    { cat: 'chord', id: 'pianochord', name: '피아노 코드', desc: '따뜻한 코드 반주',
      make: (P, H) => (c, out) => {
        H.chords.forEach((ch, i) => {
          const t0 = i * H.span, hits = H.span >= P.beat * 2 ? [0, 0.5] : [0];
          hits.forEach((h, j) => {
            const t = t0 + h * H.span, d = H.span * (hits.length > 1 ? 0.5 : 1);
            ch.forEach(m => inst.piano(c, out, t, m, d, j ? 0.55 : 0.8));
            if (!j) inst.piano(c, out, t, ch[0] - 12, d * 2, 0.5);
          });
        });
      } },
    { cat: 'chord', id: 'pad', name: '부드러운 패드', desc: '배경에 깔리는 몽글한 화음',
      make: (P, H) => (c, out) => { H.chords.forEach((ch, i) => ch.forEach(m => inst.pad(c, out, i * H.span, m, H.span - 0.3, 1))); } },
    { cat: 'chord', id: 'arp', name: '반짝 아르페지오', desc: '화음을 한 음씩 톡톡',
      make: (P, H) => (c, out) => {
        const st = P.beat / 2, n = Math.round(P.Ld / st), ord = [0, 1, 2, 1];
        for (let i = 0; i < n; i++) { const t = i * st, ch = H.at(t); inst.pluck(c, out, t, ch[ord[i % 4]] + 12, st, i % 4 ? 0.75 : 1); }
      } },
    { cat: 'chord', id: 'boxchord', name: '오르골 화음', desc: '맑게 울리는 오르골',
      make: (P, H) => (c, out) => {
        const st = P.beat, n = Math.round(P.Ld / st);
        for (let i = 0; i < n; i++) { const t = i * st, ch = H.at(t); inst.musicbox(c, out, t, ch[i % 3] + 12, st, 0.8); }
      } },
  ];
  const CATS = [
    { id: 'drum', name: '드럼' }, { id: 'perc', name: '타악기' },
    { id: 'bass', name: '베이스' }, { id: 'chord', name: '화음' },
  ];

  // 한 바퀴 길이(Ls 샘플)에 맞춰 그리기. 끝에서 넘친 꼬리는 앞쪽에 겹쳐서 끊김 없이 돌게 해요.
  async function renderLoop(P, fn, tail = 2.5) {
    const len = P.Ls + Math.round(tail * P.sr);
    const oc = new OfflineAudioContext(1, len, P.sr);
    const out = oc.createGain();
    out.connect(oc.destination);
    fn(oc, out);
    const buf = await oc.startRendering();
    const d = buf.getChannelData(0);
    const res = new Float32Array(P.Ls);
    res.set(d.subarray(0, P.Ls));
    for (let i = P.Ls; i < len; i++) res[(i - P.Ls) % P.Ls] += d[i];
    let pk = 0;
    for (let i = 0; i < res.length; i++) pk = Math.max(pk, Math.abs(res[i]));
    if (pk > 0.9) { const k = 0.9 / pk; for (let i = 0; i < res.length; i++) res[i] *= k; }
    return res;
  }

  return { mtof, drum, inst, HUM_INSTS, harmony, LIB, CATS, renderLoop };
})();
