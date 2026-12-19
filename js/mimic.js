// mimic.js — 臉部偵測（攝影機）＋「畫中的臉學觀眾」的網格變形。
//
// 原理（網頁版簡化模仿）：
//   1. 開場時對高解析原畫跑一次 FaceLandmarker，得到畫中臉的 478 個點 S（含深度 z）。
//   2. S 加上兩圈固定不動的外框點與畫作四角，做 Delaunay 三角化 → 一張蓋住整幅畫的網格。
//   3. 每一格讀觀眾的 478 點，扣掉「位置、大小、歪頭」只留表情變化 D（相對於觀眾自己的中性臉），
//      再加上頭的左右轉（yaw）、上下點（pitch）、歪頭（roll），套到畫中臉的點上 → 網格頂點移動 → 臉跟著動。
//   4. 外圈點不動，所以只有臉在動，畫的其他地方不變形。
// 角度刻意限制在小範圍（設定檔 mimic.max_*_deg），大於這個會穿幫。

const EYE_L = 33, EYE_R = 263;

function mean(pts, n) {
  let x = 0, y = 0;
  for (let i = 0; i < n; i++) { x += pts[i * 3]; y += pts[i * 3 + 1]; }
  return [x / n, y / n];
}

export async function loadVision(cfg) {
  let mod = null, lastErr = null;
  for (const url of cfg.mediapipe.bundle) {
    try { mod = await import(new URL(url, location.href).href); break; } catch (e) { lastErr = e; }
  }
  if (!mod) throw new Error("載入臉部偵測程式庫失敗：" + lastErr);
  let fileset = null;
  for (const w of cfg.mediapipe.wasm) {
    try { fileset = await mod.FilesetResolver.forVisionTasks(new URL(w, location.href).href); break; } catch (e) { lastErr = e; }
  }
  if (!fileset) throw new Error("載入 wasm 失敗：" + lastErr);
  const make = async (mode, numFaces) => {
    for (const m of cfg.mediapipe.model) {
      for (const delegate of ["GPU", "CPU"]) {
        try {
          return await mod.FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: new URL(m, location.href).href, delegate },
            runningMode: mode, numFaces,
            outputFaceBlendshapes: false,
            outputFacialTransformationMatrixes: true,
            minFaceDetectionConfidence: 0.4, minFacePresenceConfidence: 0.4, minTrackingConfidence: 0.4,
          });
        } catch (e) { lastErr = e; console.warn(`[mimic] 模型 ${m}（${delegate}）載入失敗：`, e); }
      }
    }
    throw new Error("載入臉部模型失敗：" + lastErr);
  };
  return { make };
}

// 從 4x4（column-major）取 yaw / pitch（度）
function anglesFromMatrix(m) {
  const r = (row, col) => m[col * 4 + row];
  const yaw = Math.asin(Math.max(-1, Math.min(1, -r(2, 0)))) * 180 / Math.PI;
  const pitch = Math.atan2(r(2, 1), r(2, 2)) * 180 / Math.PI;
  return [yaw, pitch];
}

// ---------------- 攝影機 ----------------
export class FaceTracker {
  constructor(landmarker) {
    this.lm = landmarker;
    this.video = document.createElement("video");
    this.video.playsInline = true; this.video.muted = true;
    this.ok = false;
    this.faces = [];      // 每張臉 {pts: Float32Array(478*3) 像素座標, cx, cy, w, yaw, pitch}
    this.lastT = -1;
  }

  async start() {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }, audio: false,
    });
    this.video.srcObject = stream;
    await this.video.play();
    this.ok = true;
  }

  update(nowMs) {
    if (!this.ok || this.video.readyState < 2) return;
    const t = this.video.currentTime;
    if (t === this.lastT) return;
    this.lastT = t;
    const W = this.video.videoWidth, H = this.video.videoHeight;
    let res;
    try { res = this.lm.detectForVideo(this.video, nowMs); } catch (e) { return; }
    const out = [];
    (res.faceLandmarks || []).forEach((lms, k) => {
      const pts = new Float32Array(lms.length * 3);
      let minx = 1e9, maxx = -1e9, cx = 0, cy = 0;
      lms.forEach((p, i) => {
        pts[i * 3] = p.x * W; pts[i * 3 + 1] = p.y * H; pts[i * 3 + 2] = p.z * W;
        cx += p.x; cy += p.y; minx = Math.min(minx, p.x); maxx = Math.max(maxx, p.x);
      });
      let yaw = 0, pitch = 0;
      const mt = res.facialTransformationMatrixes && res.facialTransformationMatrixes[k];
      if (mt && mt.data) [yaw, pitch] = anglesFromMatrix(mt.data);
      out.push({ pts, n: lms.length, cx: cx / lms.length, cy: cy / lms.length, w: maxx - minx, yaw, pitch });
    });
    // 最大（最近）的臉排第一
    out.sort((a, b) => b.w - a.w);
    this.faces = out;
  }
}

// ---------------- 畫中臉的網格 ----------------
export class Puppet {
  constructor(cfg) {
    this.cfg = cfg.mimic;
    this.ready = false;
    this.history = [];   // 給「慢半拍」用
    this.out = null;     // 平滑後輸出的臉點（畫作像素）
    this.freezeUntil = 0;
  }

  // img：高解析原畫；landmarker：IMAGE 模式
  init(img, landmarker, Delaunator) {
    const iw = img.naturalWidth, ih = img.naturalHeight;
    this.iw = iw; this.ih = ih;
    let res;
    try { res = landmarker.detect(img); } catch (e) { res = null; }
    const lms = res && res.faceLandmarks && res.faceLandmarks[0];
    if (!lms) { console.warn("[mimic] 原畫上偵測不到臉，即時模仿停用"); return false; }
    const n = lms.length;
    this.n = n;
    const S = new Float32Array(n * 3);
    let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    lms.forEach((p, i) => {
      S[i * 3] = p.x * iw; S[i * 3 + 1] = p.y * ih; S[i * 3 + 2] = p.z * iw;
      minx = Math.min(minx, S[i * 3]); maxx = Math.max(maxx, S[i * 3]);
      miny = Math.min(miny, S[i * 3 + 1]); maxy = Math.max(maxy, S[i * 3 + 1]);
    });
    this.S = S;
    const [cx, cy] = mean(S, n);
    const ex = S[EYE_R * 3] - S[EYE_L * 3], ey = S[EYE_R * 3 + 1] - S[EYE_L * 3 + 1];
    this.cS = [cx, cy];
    this.sS = Math.hypot(ex, ey);
    this.thS = Math.atan2(ey, ex);
    // 正規化的畫中臉 Sn（去掉歪頭）＋深度
    const c = Math.cos(-this.thS), s = Math.sin(-this.thS);
    this.Sn = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x = (S[i * 3] - cx) / this.sS, y = (S[i * 3 + 1] - cy) / this.sS;
      this.Sn[i * 3] = x * c - y * s; this.Sn[i * 3 + 1] = x * s + y * c; this.Sn[i * 3 + 2] = S[i * 3 + 2] / this.sS;
    }
    // 固定點：兩圈橢圓＋畫作四邊
    const fx = (minx + maxx) / 2, fy = (miny + maxy) / 2, rx = (maxx - minx) / 2, ry = (maxy - miny) / 2;
    const fixed = [];
    for (const k of [1.45, 2.1]) {
      for (let a = 0; a < 24; a++) {
        const t = a / 24 * Math.PI * 2;
        fixed.push([Math.max(0, Math.min(iw, fx + Math.cos(t) * rx * k)), Math.max(0, Math.min(ih, fy + Math.sin(t) * ry * k))]);
      }
    }
    for (const [u, v] of [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]]) fixed.push([u * iw, v * ih]);
    this.fixed = fixed;
    const all = new Float64Array((n + fixed.length) * 2);
    for (let i = 0; i < n; i++) { all[i * 2] = S[i * 3]; all[i * 2 + 1] = S[i * 3 + 1]; }
    fixed.forEach((p, j) => { all[(n + j) * 2] = p[0]; all[(n + j) * 2 + 1] = p[1]; });
    this.idx = Array.from(new Delaunator(all).triangles);
    this.uv = new Float32Array(all.length);
    for (let i = 0; i < all.length / 2; i++) { this.uv[i * 2] = all[i * 2] / iw; this.uv[i * 2 + 1] = all[i * 2 + 1] / ih; }
    this.rest = Float32Array.from(all);
    this.out = Float32Array.from(all);
    this.ready = true;
    console.log(`[mimic] 原畫臉部網格：${n} 個臉部點、${fixed.length} 個固定點、${this.idx.length / 3} 個三角形`);
    return true;
  }

  // 觀眾的臉 → 表情差 D 與角度（相對中性臉）
  measure(face) {
    const n = Math.min(face.n, this.n), P = face.pts;
    const [cx, cy] = mean(P, n);
    const ex = P[EYE_R * 3] - P[EYE_L * 3], ey = P[EYE_R * 3 + 1] - P[EYE_L * 3 + 1];
    const sc = Math.hypot(ex, ey) || 1, th = Math.atan2(ey, ex);
    const c = Math.cos(-th), s = Math.sin(-th);
    const L = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const x = (P[i * 3] - cx) / sc, y = (P[i * 3 + 1] - cy) / sc;
      L[i * 2] = x * c - y * s; L[i * 2 + 1] = x * s + y * c;
    }
    return { L, th, yaw: face.yaw, pitch: face.pitch };
  }

  resetNeutral() { this.neutral = null; this.neutralN = 0; this.history = []; }

  // face：FaceTracker 的臉（或 null＝回到原畫）；delay：慢半拍秒數；t：現在秒數
  update(face, t, delay = 0, synthetic = null) {
    if (!this.ready) return;
    const C = this.cfg;
    let sample = null;
    if (synthetic) {
      sample = { D: null, yaw: synthetic.yaw, pitch: synthetic.pitch, droll: synthetic.roll };
    } else if (face) {
      const m = this.measure(face);
      if (!this.neutral) { this.neutral = { L: Float32Array.from(m.L), th: m.th, yaw: m.yaw, pitch: m.pitch }; this.neutralN = 1; }
      else if (this.neutralN < 20) {   // 前 20 格平均成中性臉
        const k = 1 / (++this.neutralN);
        for (let i = 0; i < m.L.length; i++) this.neutral.L[i] += (m.L[i] - this.neutral.L[i]) * k;
        this.neutral.th += (m.th - this.neutral.th) * k;
        this.neutral.yaw += (m.yaw - this.neutral.yaw) * k;
        this.neutral.pitch += (m.pitch - this.neutral.pitch) * k;
      }
      const D = new Float32Array(m.L.length);
      for (let i = 0; i < D.length; i++) D[i] = Math.max(-0.35, Math.min(0.35, m.L[i] - this.neutral.L[i]));
      sample = { D, yaw: m.yaw - this.neutral.yaw, pitch: m.pitch - this.neutral.pitch, droll: (m.th - this.neutral.th) * 180 / Math.PI };
    }
    if (sample) {
      this.history.push({ t, ...sample });
      while (this.history.length && this.history[0].t < t - 1.5) this.history.shift();
    }
    // 慢半拍：取 delay 秒前的那一格
    let use = sample;
    if (delay > 0 && this.history.length) {
      use = this.history[0];
      for (const h of this.history) { if (h.t <= t - delay) use = h; else break; }
    }
    if (t < this.freezeUntil) return;   // 卡一下：輸出不更新
    const target = this._targets(use);
    const a = C.smooth;
    for (let i = 0; i < target.length; i++) this.out[i] += (target[i] - this.out[i]) * a;
  }

  freeze(t, dur) { this.freezeUntil = t + dur; }

  _targets(sm) {
    const T = Float32Array.from(this.rest);
    if (!sm) return T;
    const C = this.cfg, n = this.n, mir = C.mirror ? -1 : 1;
    const clamp = (v, m) => Math.max(-m, Math.min(m, v));
    const yaw = clamp(sm.yaw * C.rot_gain * mir * (C.yaw_sign ?? 1), C.max_yaw_deg) * Math.PI / 180;
    const pitch = clamp(sm.pitch * C.rot_gain * (C.pitch_sign ?? 1), C.max_pitch_deg) * Math.PI / 180;
    const roll = clamp(sm.droll * C.rot_gain * mir, C.max_roll_deg) * Math.PI / 180;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const th = this.thS + roll, ct = Math.cos(th), st = Math.sin(th);
    const g = C.expr_gain;
    for (let i = 0; i < n; i++) {
      let x = this.Sn[i * 3], y = this.Sn[i * 3 + 1], z = this.Sn[i * 3 + 2];
      if (sm.D && i * 2 + 1 < sm.D.length) { x += sm.D[i * 2] * g * mir; y += sm.D[i * 2 + 1] * g; }
      const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
      const y1 = y * cp - z1 * sp;
      T[i * 2] = this.cS[0] + (x1 * ct - y1 * st) * this.sS;
      T[i * 2 + 1] = this.cS[1] + (x1 * st + y1 * ct) * this.sS;
    }
    return T;
  }

  // 輸出成舞台座標
  stagePositions(rect) {
    const [rx, ry, rw, rh] = rect, kx = rw / this.iw, ky = rh / this.ih;
    const p = new Float32Array(this.out.length);
    for (let i = 0; i < p.length; i += 2) { p[i] = rx + this.out[i] * kx; p[i + 1] = ry + this.out[i + 1] * ky; }
    return p;
  }
}
