// audio.js — 用 WebAudio 即時合成聲音，不需要音檔：
//   低頻嗡鳴（drone）＋數位雜訊（bitcrush 噪音）＋偶發的故障嗶聲（glitch）＋空畫時的細風聲。
// 規格：數位雜訊＋低頻，不要心跳；展場可能只有筆電喇叭（筆電喇叭低頻弱，所以低頻加了一點泛音）。

export class Sound {
  constructor(master = 0.8) {
    this.masterLevel = master;
    this.ctx = null;
    this.muted = false;
  }

  // 必須在使用者點擊時呼叫（瀏覽器規定）
  start() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain(); this.master.gain.value = this.masterLevel;
    this.master.connect(ctx.destination);

    // 低頻嗡鳴：41 Hz、55 Hz 加 110/165 Hz 泛音（筆電喇叭才聽得到），經過低通
    this.droneGain = ctx.createGain(); this.droneGain.gain.value = 0;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 380;
    this.droneLP = lp;
    for (const [f, g] of [[41.2, 0.5], [55, 0.45], [110.3, 0.18], [164.8, 0.08]]) {
      const o = ctx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f;
      const og = ctx.createGain(); og.gain.value = g;
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07 + Math.random() * 0.1;
      const lg = ctx.createGain(); lg.gain.value = f * 0.006;
      lfo.connect(lg); lg.connect(o.frequency); lfo.start();
      o.connect(og); og.connect(lp); o.start();
    }
    lp.connect(this.droneGain); this.droneGain.connect(this.master);

    // 數位雜訊：預先做好「降取樣＋降位元」的噪音迴圈
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    let hold = 0, v = 0;
    for (let i = 0; i < len; i++) {
      if (hold-- <= 0) { v = Math.round((Math.random() * 2 - 1) * 6) / 6; hold = 2 + Math.floor(Math.random() * 30); }
      d[i] = v;
    }
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 2400; bp.Q.value = 0.7;
    this.noiseBP = bp;
    this.noiseGain = ctx.createGain(); this.noiseGain.gain.value = 0;
    src.connect(bp); bp.connect(this.noiseGain); this.noiseGain.connect(this.master); src.start();

    // 風聲（空畫時）：白噪音經低通
    const wbuf = ctx.createBuffer(1, len, ctx.sampleRate), wd = wbuf.getChannelData(0);
    for (let i = 0; i < len; i++) wd[i] = Math.random() * 2 - 1;
    const ws = ctx.createBufferSource(); ws.buffer = wbuf; ws.loop = true;
    const wl = ctx.createBiquadFilter(); wl.type = "lowpass"; wl.frequency.value = 500;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    ws.connect(wl); wl.connect(this.windGain); this.windGain.connect(this.master); ws.start();

    this.level = { drone: 0, noise: 0, wind: 0, glitch: 0 };
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : this.masterLevel, this.ctx.currentTime, 0.05);
    return this.muted;
  }

  // 每一格呼叫：設定目標音量（0..1），glitch＝每秒故障嗶聲次數
  set({ drone = 0, noise = 0, wind = 0, glitch = 0, bright = 0 }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.droneGain.gain.setTargetAtTime(drone * 0.5, t, 0.3);
    this.noiseGain.gain.setTargetAtTime(noise * 0.25, t, 0.15);
    this.windGain.gain.setTargetAtTime(wind * 0.12, t, 0.5);
    this.droneLP.frequency.setTargetAtTime(380 + bright * 1400, t, 0.3);
    this.noiseBP.frequency.setTargetAtTime(1800 + bright * 3000, t, 0.2);
    this.level.glitch = glitch;
  }

  tick(dt) {
    if (!this.ctx || this.level.glitch <= 0) return;
    if (Math.random() < this.level.glitch * dt) this.blip();
  }

  blip() {
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = "square";
    o.frequency.setValueAtTime(200 + Math.random() * 2400, t);
    o.frequency.exponentialRampToValueAtTime(60 + Math.random() * 300, t + 0.08);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09 + Math.random() * 0.1);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.25);
  }
}
