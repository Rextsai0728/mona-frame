// voice.js — 她說中文：播放 tools/make_voice.py 預先產生的 mp3（經過 WebAudio，所以 Meet 分享分頁音訊也收得到）。
// 失控時聲音會變慢、變低、加故障；字幕顯示在畫面下方（config.voice.subtitles，按 C 開關）。
export class Voice {
  constructor(cfg, sound, subEl) {
    this.cfg = cfg || {}; this.sound = sound; this.sub = subEl;
    this.enabled = this.cfg.enabled !== false; this.subOn = this.cfg.subtitles !== false;
    this.buf = {}; this.cur = null; this.loaded = 0; this.total = 0; this.last = {};
  }
  // 在 sound.start() 之後呼叫
  async load() {
    const ctx = this.sound.ctx; if (!ctx || !this.enabled) return;
    this.out = ctx.createGain(); this.out.gain.value = this.cfg.gain ?? 1; this.out.connect(this.sound.master);
    const jobs = [];
    for (const [k, lines] of Object.entries(this.cfg.lines || {})) lines.forEach((text, i) => {
      this.total++;
      jobs.push(fetch(`assets/voice/${k}_${i}.mp3`).then(r => r.ok ? r.arrayBuffer() : Promise.reject(r.status))
        .then(a => new Promise((res, rej) => ctx.decodeAudioData(a, res, rej)))
        .then(b => { (this.buf[k] ||= [])[i] = { b, text }; this.loaded++; })
        .catch(() => { (this.buf[k] ||= [])[i] = { b: null, text }; }));
    });
    await Promise.all(jobs);
  }
  has(k) { return !!(this.buf[k] && this.buf[k].length); }
  speaking() { return !!this.cur; }
  // mode: "normal" | "broken"（失控）
  say(k, mode = "normal") {
    if (!this.enabled || !this.has(k)) return false;
    const list = this.buf[k];
    let i = Math.floor(Math.random() * list.length);
    if (list.length > 1 && i === this.last[k]) i = (i + 1) % list.length;   // 不連續重複同一句
    this.last[k] = i;
    const { b, text } = list[i];
    this.stop();
    this.showSub(text, mode, b ? b.duration : 2.5);
    if (!b) return true;
    const ctx = this.sound.ctx, src = ctx.createBufferSource(); src.buffer = b;
    let node = src;
    if (mode === "broken") {
      src.playbackRate.value = 0.86;                      // 變慢變低
      const lfo = ctx.createOscillator(), lg = ctx.createGain();   // 音高抖動
      lfo.frequency.value = 7; lg.gain.value = 0.04; lfo.connect(lg); lg.connect(src.playbackRate); lfo.start();
      const ws = ctx.createWaveShaper(), n = 256, curve = new Float32Array(n);   // 降位元失真
      for (let j = 0; j < n; j++) { const x = j / (n - 1) * 2 - 1; curve[j] = Math.round(x * 5) / 5; }
      ws.curve = curve; node.connect(ws); node = ws;
      src.onended = () => lfo.stop();
    }
    node.connect(this.out); src.start();
    this.cur = src; src.addEventListener("ended", () => { if (this.cur === src) { this.cur = null; this.hideSub(); } });
    return true;
  }
  stop() { if (this.cur) { try { this.cur.stop(); } catch (e) { } this.cur = null; } this.hideSub(); }
  showSub(text, mode, dur) {
    if (!this.sub) return;
    this.sub.textContent = text; this.sub.classList.toggle("broken", mode === "broken");
    this.sub.classList.toggle("on", this.subOn);
    clearTimeout(this.subT); this.subT = setTimeout(() => this.hideSub(), (dur + 0.8) * 1000);
  }
  hideSub() { if (this.sub) this.sub.classList.remove("on"); }
  toggleSub() { this.subOn = !this.subOn; if (!this.subOn) this.hideSub(); return this.subOn; }
}
