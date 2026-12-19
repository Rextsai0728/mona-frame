// rain.js — 數位雨（文字流）：失控時沿著人物往上滲透、後期蓋到風景、紅字變多；
// 消逝時人物身上的字像雨往下掉、散落；空畫時留細細的字雨。
// 畫在 2D canvas（舞台 1920x1080 座標），人物範圍由遮罩決定。

const CS = 14;          // 一格字的大小（舞台 px）
const MW = 192, MH = 108; // 遮罩取樣解析度（舞台的 1/10）

export class Rain {
  constructor(canvas, cfg) {
    this.cv = canvas;
    this.ctx = canvas.getContext("2d");
    this.W = cfg.stage[0]; this.H = cfg.stage[1];
    this.rect = cfg.paint_rect;
    const green = (cfg.text.green || ["數位雨"]).join("　");
    this.gChars = Array.from(green.replace(/\s/g, ""));
    this.rWords = cfg.text.red && cfg.text.red.length ? cfg.text.red : ["痛"];
    this.font = '"PingFang TC","Heiti TC","Microsoft JhengHei","Noto Sans TC",sans-serif';
    this.p = { front: 0, landscape: 0, red: 0, intensity: 0, thin: 0 };
    this.mask = new Uint8Array(MW * MH);
    this.fallbackMask();
    this.maskCv = document.createElement("canvas");
    this.maskCv.width = MW; this.maskCv.height = MH;
    this.maskCtx = this.maskCv.getContext("2d", { willReadFrequently: true });
    const [rx, ry, rw, rh] = this.rect;
    this.cols = Math.ceil(rw / CS); this.rows = Math.ceil(rh / CS);
    // 每一欄兩串字（比較密）
    this.col = Array.from({ length: this.cols * 2 }, (_, k) => Object.assign(this._newCol(true), { ci: k % this.cols }));
    this.parts = [];
    this.faceC = [rx + rw * 0.5, ry + rh * 0.33];  // 臉中心（之後由原畫偵測結果覆蓋）
    this.faceR = rw * 0.22;
  }

  _newCol(rand) {
    return {
      y: rand ? Math.random() * this.rows * 1.5 - this.rows * 0.5 : -Math.random() * 10,
      v: 7 + Math.random() * 14,
      len: 8 + Math.floor(Math.random() * 16),
      off: Math.floor(Math.random() * 1000),
      red: null,
    };
  }

  // 沒有遮罩影片時，用畫作範圍內的大略人形（頭＋身體）
  fallbackMask() {
    const [rx, ry, rw, rh] = this.rect;
    for (let j = 0; j < MH; j++) for (let i = 0; i < MW; i++) {
      const x = (i + 0.5) * this.W / MW, y = (j + 0.5) * this.H / MH;
      const u = (x - rx) / rw, v = (y - ry) / rh;
      const head = ((u - 0.5) / 0.17) ** 2 + ((v - 0.30) / 0.17) ** 2 < 1;
      const body = v > 0.42 && v < 1 && Math.abs(u - 0.5) < 0.18 + (v - 0.42) * 0.55;
      this.mask[j * MW + i] = head || body ? 255 : 0;
    }
  }

  // 從遮罩影片（與主影片同步、同構圖）讀這一格的人物範圍
  readMask(video) {
    if (!video || video.readyState < 2) return;
    try {
      this.maskCtx.drawImage(video, 0, 0, MW, MH);
      const d = this.maskCtx.getImageData(0, 0, MW, MH).data;
      for (let i = 0; i < MW * MH; i++) this.mask[i] = d[i * 4];
    } catch (e) { /* 跨網域或尚未解碼：沿用上一格 */ }
  }

  inMask(x, y) {
    const i = Math.floor(x / this.W * MW), j = Math.floor(y / this.H * MH);
    if (i < 0 || j < 0 || i >= MW || j >= MH) return false;
    return this.mask[j * MW + i] > 127;
  }

  set(p) { Object.assign(this.p, p); }

  setFace(cx, cy, r) { this.faceC = [cx, cy]; this.faceR = r; }

  // 消逝：把人物身上的字變成會往下掉的粒子；colorSrc＝當下畫面（取色用）
  explode(colorSrc) {
    const [rx, ry, rw, rh] = this.rect;
    let pix = null;
    if (colorSrc) {
      try {
        const c = document.createElement("canvas"); c.width = MW; c.height = MH;
        const cx = c.getContext("2d"); cx.drawImage(colorSrc, 0, 0, MW, MH);
        pix = cx.getImageData(0, 0, MW, MH).data;
      } catch (e) { pix = null; }
    }
    this.parts = [];
    for (let j = 0; j < this.rows; j++) for (let i = 0; i < this.cols; i++) {
      const x = rx + i * CS + CS / 2, y = ry + j * CS + CS / 2;
      if (!this.inMask(x, y)) continue;
      let col = [60, 255, 110];
      if (pix) {
        const k = (Math.floor(y / this.H * MH) * MW + Math.floor(x / this.W * MW)) * 4;
        col = [pix[k] * 0.5 + 30, Math.min(255, pix[k + 1] * 0.5 + 140), pix[k + 2] * 0.5 + 40];
      }
      const red = Math.random() < this.p.red * 0.8;
      this.parts.push({
        x, y, vx: (Math.random() - 0.5) * 40, vy: 0,
        delay: Math.random() * 1.4 + (1 - j / this.rows) * 0.4,
        life: 2.2 + Math.random() * 1.5, age: 0,
        ch: red ? this._redChar(i + j) : this.gChars[(i * 7 + j * 3) % this.gChars.length],
        col: red ? [255, 40, 40] : col,
      });
    }
  }

  _redChar(k) {
    const w = this.rWords[k % this.rWords.length];
    const a = Array.from(w);
    return a[k % a.length];
  }

  step(dt, t, view) {
    const ctx = this.ctx, P = this.p;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    if (P.intensity <= 0.001 && P.thin <= 0.001 && !this.parts.length) return;
    ctx.setTransform(view[0], 0, 0, view[0], view[1], view[2]);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const [rx, ry, rw, rh] = this.rect;
    const frontY = ry + rh * (1 - P.front);   // 往上爬的前緣（舞台 y）
    const fc = this.faceC, fr2 = this.faceR * this.faceR;

    // 1) 文字流
    if (P.intensity > 0.001 || P.thin > 0.001) {
      for (const c of this.col) {
        const i = c.ci;
        c.y += c.v * dt * (P.thin > 0 && P.intensity < 0.01 ? 0.5 : 1);
        if (c.y - c.len > this.rows) Object.assign(c, this._newCol(false), { ci: c.ci });
        const x = rx + i * CS + CS / 2;
        for (let k = 0; k < c.len; k++) {
          const j = Math.floor(c.y) - k;
          if (j < 0 || j >= this.rows) continue;
          const y = ry + j * CS + CS / 2;
          const m = this.inMask(x, y);
          let a = 0;
          if (m && y >= frontY) a = P.intensity;
          else if (!m) a = Math.max(P.landscape * P.intensity, P.thin * 0.35);
          if (a <= 0.01) continue;
          const tail = 1 - k / c.len;
          const d2 = (x - fc[0]) ** 2 + (y - fc[1]) ** 2;
          const near = m ? Math.exp(-d2 / (fr2 * 1.2)) : 0;   // 臉中心最亮、字最大
          const size = CS * (0.9 + near * 0.9);
          const isRed = (((c.off + j) * 2654435761) >>> 0) % 1000 < P.red * 1000;
          const ch = isRed ? this._redChar(c.off + j) : this.gChars[(c.off + j) % this.gChars.length];
          ctx.font = `${size.toFixed(0)}px ${this.font}`;
          const al = Math.min(1, a * tail * (0.55 + near * 0.6));
          if (isRed) ctx.fillStyle = `rgba(255,${k === 0 ? 120 : 30},${k === 0 ? 120 : 30},${al})`;
          else ctx.fillStyle = k === 0 ? `rgba(210,255,220,${al})` : `rgba(40,255,110,${al})`;
          ctx.fillText(ch, x, y);
        }
      }
    }

    // 2) 消逝粒子
    if (this.parts.length) {
      ctx.font = `${CS}px ${this.font}`;
      let alive = 0;
      for (const p of this.parts) {
        if (p.delay > 0) { p.delay -= dt; }
        else { p.age += dt; p.vy += 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
        const a = p.delay > 0 ? 1 : Math.max(0, 1 - p.age / p.life);
        if (a <= 0 || p.y > this.H + 40) continue;
        alive++;
        ctx.fillStyle = `rgba(${p.col[0] | 0},${p.col[1] | 0},${p.col[2] | 0},${a})`;
        ctx.fillText(p.ch, p.x, p.y);
      }
      if (!alive) this.parts = [];
    }
  }
}
