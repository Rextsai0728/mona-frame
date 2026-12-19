// app.js — 《框界視域》蒙娜麗莎 網頁版：狀態機＋畫面合成。
// 狀態：IDLE 待機 → CAUGHT 被抓到縮回 → ZOOM_IN 鏡頭推近 → LIVE 學觀眾 →（12 秒起慢半拍）→ UNSTABLE 失控 15 秒
//       → DISSOLVE 字雨消逝 → EMPTY 空畫＋細字雨 →（觀眾離開 5 秒）→ RETURN 走回來 → IDLE
//       IDLE 超過 60 秒沒人 → LEAVE 走出畫框 → EMPTY_WAIT → RETURN → IDLE
// 任何影片還沒做好時，會自動用靜態圖暫代，所以整套流程現在就能跑。

import { GL, viewForRect, lerpView } from "./gl.js";
import { Rain } from "./rain.js";
import { Sound } from "./audio.js";
import { Voice } from "./voice.js";
import { loadVision, FaceTracker, Puppet } from "./mimic.js";

const $ = (id) => document.getElementById(id);
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const ramp = (t, a, b) => clamp01((t - a) / (b - a));
const now = () => performance.now() / 1000;

// ---------- 影片片段（缺檔時用秒數暫代） ----------
class Clip {
  constructor(src, fallbackSec, loop = false) {
    const v = this.v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.loop = loop;
    v.setAttribute("playsinline", "");
    this.loop = loop; this.fallback = fallbackSec; this.ok = false; this.failed = false;
    this.from = 0; this.rate = 1; this.t0 = 0;
    v.addEventListener("loadeddata", () => { this.ok = true; });
    v.addEventListener("error", () => { this.failed = true; });
    if (src) v.src = src; else this.failed = true;
  }
  play(from = 0, rate = 1) {
    this.from = from; this.rate = rate; this.t0 = now();
    if (this.ok) {
      try { this.v.currentTime = from; } catch (e) { }
      this.v.playbackRate = rate;
      this.v.play().catch(() => { });
    }
  }
  pause() { if (this.ok) this.v.pause(); }
  dur() { return this.ok && isFinite(this.v.duration) ? this.v.duration : this.fallback; }
  time() {
    if (this.ok) return this.v.currentTime;
    const t = this.from + (now() - this.t0) * this.rate;
    return this.loop ? t % this.fallback : Math.min(t, this.fallback);
  }
  ended() {
    if (this.loop) return false;
    if (this.ok) return this.v.ended || this.v.currentTime >= this.dur() - 0.035;
    return this.time() >= this.fallback - 0.001;
  }
}

function loadImage(src) {
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => res(null);
    im.src = src;
  });
}

async function main() {
  const cfg = await (await fetch("config.json", { cache: "no-store" })).json();
  const [W, H] = cfg.stage, R = cfg.paint_rect, T = cfg.timing;
  const gl = new GL($("gl"), W, H);
  const rain = new Rain($("fx"), cfg);
  const sound = new Sound(cfg.audio?.master ?? 0.8);
  const voice = new Voice(cfg.voice, sound, $("sub"));
  const VI = cfg.voice?.idle_every_s || [14, 24];
  let said = new Set(), nextIdleSay = 0;
  const sayOnce = (k, mode) => { if (said.has(k)) return; if (voice.say(k, mode)) said.add(k); };
  const status = (s) => { $("load").textContent = s; };

  // ---- 素材 ----
  status("載入畫作…");
  const [imK0, imEmpty, imPaint] = await Promise.all([cfg.assets.k0, cfg.assets.k_empty, cfg.assets.painting].map(loadImage));
  const texK0 = gl.texture(), texEmpty = gl.texture(), texPaint = gl.texture(), texVid = gl.texture();
  if (imK0) gl.upload(texK0, imK0);
  if (imEmpty) gl.upload(texEmpty, imEmpty);
  if (imPaint) gl.upload(texPaint, imPaint);
  const A = cfg.assets, PS = cfg.placeholder_seconds;
  const clips = {
    idle: new Clip(A.idle, PS.idle, true),
    idle_rev: new Clip(A.idle_rev, PS.idle),
    unstable: new Clip(A.unstable, PS.unstable),
    mask: new Clip(A.unstable_mask, PS.unstable),
    leave: new Clip(A.leave, PS.leave),
    ret: new Clip(A.return, PS.return),
  };

  // ---- 臉部偵測（背景載入，失敗就進展示模式） ----
  const puppet = new Puppet(cfg);
  let tracker = null, visionErr = null;
  const visionReady = (async () => {
    try {
      status("載入臉部偵測…");
      const vision = await loadVision(cfg);
      if (imPaint && window.Delaunator) {
        const imgLm = await vision.make("IMAGE", 1);
        if (puppet.init(imPaint, imgLm, window.Delaunator)) {
          // 讓字雨知道畫中臉的位置（臉中心最亮、字最大）
          const kx = R[2] / puppet.iw, ky = R[3] / puppet.ih;
          rain.setFace(R[0] + puppet.cS[0] * kx, R[1] + puppet.cS[1] * ky, puppet.sS * kx * 1.4);
        }
        imgLm.close && imgLm.close();
      }
      tracker = new FaceTracker(await vision.make("VIDEO", 2));
      status("準備好了");
    } catch (e) {
      visionErr = String(e);
      console.error(e);
      status("臉部偵測載入失敗（會用展示模式）");
    }
  })();

  // ---- 狀態 ----
  let state = "BOOT", st0 = now(), simPresent = false, autoDemo = false, debug = false;
  let present = false, seenSince = -1, lastSeen = -999, prevCount = 0, lastFaceC = null, twoSince = -1;
  let liveT0 = 0, caughtMode = "", caughtDur = 0, idleFrozenAt = 0;
  let view = [1, 0, 0];
  const zoomView = viewForRect(R, W, H, 0.04);
  const ID = [1, 0, 0];

  function go(s) {
    state = s; st0 = now(); said = new Set();
    if (s === "CAUGHT") voice.say("caught");
    if (s === "RETURN") voice.say("return");
    if (s === "DISSOLVE") voice.say("dissolve", "broken");
    if (s === "IDLE") nextIdleSay = now() + 4 + Math.random() * 4;
    if (s === "IDLE") clips.idle.play(0, 1);
    if (s === "LEAVE") clips.leave.play(0, 1);
    if (s === "RETURN") clips.ret.play(0, present ? 2 : 1);
    if (s === "UNSTABLE") { clips.unstable.play(0, 1); clips.mask.play(0, 1); }
    if (s === "LIVE") { liveT0 = now(); puppet.resetNeutral(); }
    if (s === "DISSOLVE") {
      clips.unstable.pause(); clips.mask.pause();
      rain.readMask(clips.mask.ok ? clips.mask.v : null);
      rain.explode(clips.unstable.ok ? clips.unstable.v : imK0);
    }
    if (s !== "IDLE") clips.idle.pause();
  }

  function enterCaught() {
    const t = clips.idle.time();
    const back = t / 4;
    if (t < 0.3 || !clips.idle.ok) { caughtMode = "cut"; caughtDur = 0.25; }
    else if (clips.idle_rev.ok && back <= 0.6) {
      caughtMode = "rev"; caughtDur = back;
      clips.idle_rev.play(Math.max(0, clips.idle_rev.dur() - t), 4);
    } else { caughtMode = "fade"; caughtDur = 0.35; idleFrozenAt = t; }
    clips.idle.pause();
    go("CAUGHT");
  }

  // ---- 觀眾在不在 ----
  function updatePresence(t) {
    let faces = tracker ? tracker.faces : [];
    let count = faces.length;
    if (autoDemo) simPresent = (t % 70) < 30;
    if (simPresent) count = Math.max(count, 1);
    if (count > 0) { if (seenSince < 0) seenSince = t; lastSeen = t; } else seenSince = -1;
    present = seenSince >= 0 && t - seenSince >= T.detect_on_s;
    // 新的第二個人 → LIVE 重新計時
    let newPerson = false;
    if (count >= 2 && prevCount === 1) twoSince = t;
    if (count < 2) twoSince = -1;
    if (twoSince > 0 && t - twoSince > 0.3) { newPerson = true; twoSince = 1e9; }
    if (faces[0] && lastFaceC) {
      const d = Math.hypot(faces[0].cx - lastFaceC[0], faces[0].cy - lastFaceC[1]);
      if (d > 0.25) newPerson = true;
    }
    lastFaceC = faces[0] ? [faces[0].cx, faces[0].cy] : null;
    if (count > 0) prevCount = Math.min(count, 2); else if (t - lastSeen > 1) prevCount = 0;
    return { faces, newPerson };
  }

  // ---- 每一格 ----
  let lastT = now(), fpsAcc = 0, fpsN = 0, fps = 0;
  function frame() {
    const t = now(), dt = Math.min(0.1, t - lastT); lastT = t;
    fpsAcc += dt; fpsN++; if (fpsAcc > 0.5) { fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0; }
    const s = t - st0;
    if (tracker) tracker.update(performance.now());
    const { faces, newPerson } = updatePresence(t);
    gl.time = t; gl.glitch = 0;
    let base = null, baseAlpha = 1, drawPaint = 0, warp = false, over = null, overAlpha = 0, vidSrc = null;
    let rainP = { front: 0, landscape: 0, red: 0, intensity: 0, thin: 0 };
    let snd = { drone: 0.06, noise: 0, wind: 0, glitch: 0, bright: 0 };

    switch (state) {
      case "IDLE": {
        if (clips.idle.ok) { vidSrc = clips.idle; view = ID; }
        else {   // 暫代：原畫輕微呼吸
          const b = 0.004 * Math.sin(t * 0.8);
          base = texK0; view = [1 + b, -b * W / 2, -b * H / 2];
        }
        if (!present && t > nextIdleSay && !voice.speaking()) { voice.say("idle"); nextIdleSay = t + VI[0] + Math.random() * (VI[1] - VI[0]); }
        if (present) enterCaught();
        else if (t - Math.max(lastSeen, st0) > T.idle_alone_s) go("LEAVE");
        break;
      }
      case "CAUGHT": {
        view = ID;
        if (caughtMode === "rev") vidSrc = clips.idle_rev;
        else if (caughtMode === "fade") { vidSrc = clips.idle; over = texK0; overAlpha = ease(s / caughtDur); }
        else base = texK0;
        if (s >= caughtDur) go("ZOOM_IN");
        break;
      }
      case "ZOOM_IN": {
        const k = ease(s / T.zoom_in_s);
        view = lerpView(ID, zoomView, k);
        base = texK0; drawPaint = 1;
        snd.drone = 0.08;
        if (s >= T.zoom_in_s) go("LIVE");
        if (!present && t - lastSeen > T.live_lost_s) go("ZOOM_OUT");
        break;
      }
      case "LIVE": {
        view = zoomView; base = texK0; drawPaint = 1; warp = true;
        const lt = t - liveT0;
        if (newPerson) { liveT0 = t; puppet.resetNeutral(); said = new Set(); }
        if (lt > 0.6) sayOnce("live_0");
        if (lt > 4.5 && !voice.speaking()) sayOnce("live_4");
        if (lt > 8.5 && !voice.speaking()) sayOnce("live_8");
        if (lt > T.omen_start_s) sayOnce("omen");
        // 預兆：12 秒起慢半拍、偶爾卡一下
        const omen = ramp(lt, T.omen_start_s, T.unstable_at_s);
        if (omen > 0 && Math.random() < dt * (0.6 + omen * 1.5)) puppet.freeze(t, 0.08 + Math.random() * 0.15 * omen);
        const syn = (simPresent || autoDemo) && !faces[0] ? { yaw: 10 * Math.sin(t * 0.9), pitch: 5 * Math.sin(t * 0.6 + 1), roll: 6 * Math.sin(t * 0.5) } : null;
        puppet.update(faces[0] || null, t, omen * T.omen_max_delay_s, syn);
        snd.drone = 0.08 + omen * 0.15; snd.glitch = omen * 1.5; snd.noise = omen * 0.05;
        gl.glitch = omen > 0.5 ? (Math.random() < 0.04 ? 0.4 : 0) : 0;
        if (lt >= T.unstable_at_s) go("UNSTABLE");
        else if (!present && t - lastSeen > T.live_lost_s) go("ZOOM_OUT");
        break;
      }
      case "ZOOM_OUT": {
        const k = ease(s / 0.7);
        view = lerpView(zoomView, ID, k);
        base = texK0; drawPaint = 1 - k;
        if (s >= 0.7) go("IDLE");
        break;
      }
      case "UNSTABLE": {
        const u = clips.unstable.time();
        view = lerpView(zoomView, ID, ease(s / 1.2));
        if (clips.unstable.ok) vidSrc = clips.unstable; else base = texK0;
        drawPaint = 1 - ease(s / 0.5);
        if (clips.mask.ok) {
          if (Math.abs(clips.mask.v.currentTime - u) > 0.06) { try { clips.mask.v.currentTime = u; } catch (e) { } }
          rain.readMask(clips.mask.v);
        }
        rainP = {
          front: ramp(u, 0.8, 2) * 0.35 + ramp(u, 2, 5) * 0.35 + ramp(u, 5, 7.5) * 0.3,
          intensity: ramp(u, 0.5, 7.5) * 0.9 + 0.1 * ramp(u, 0.5, 1),
          landscape: ramp(u, 7.5, 10) * 0.7,
          red: ramp(u, 10, 13) * 0.45,
          thin: 0,
        };
        gl.glitch = ramp(u, 7.5, 13) * 0.6;
        snd = { drone: 0.25 + ramp(u, 0, 10) * 0.65, noise: 0.05 + ramp(u, 2, 13) * 0.65, wind: 0, glitch: 0.5 + ramp(u, 2, 13) * 6, bright: ramp(u, 5, 13) };
        if (u >= 13) { snd.noise *= 0.6; }
        if (u >= 1) sayOnce("unstable_1", "broken");
        if (u >= 8) sayOnce("unstable_8", "broken");
        if (voice.speaking()) { snd.noise *= 0.45; snd.drone *= 0.7; }   // 她說話時壓低雜訊，聽得清楚
        if (clips.unstable.ended()) go("DISSOLVE");
        break;
      }
      case "DISSOLVE": {
        view = ID;
        const k = ease(s / (T.dissolve_s * 0.6));
        if (clips.unstable.ok) vidSrc = clips.unstable; else base = texK0;
        over = texEmpty; overAlpha = k;
        rainP = { front: 1, intensity: 0.9 * (1 - ramp(s, 0, 1.0)), landscape: 0.7, red: 0.45, thin: ramp(s, 1.5, T.dissolve_s) };
        gl.glitch = 0.6 * (1 - ramp(s, 0, 1.5));
        snd = { drone: 0.6 * (1 - ramp(s, 0, T.dissolve_s)) + 0.05, noise: 0.5 * (1 - ramp(s, 0, 2)), wind: ramp(s, 1, T.dissolve_s), glitch: 3 * (1 - ramp(s, 0, 2)), bright: 0.3 };
        if (s >= T.dissolve_s) go("EMPTY");
        break;
      }
      case "EMPTY": {
        view = ID; base = texEmpty;
        rainP.thin = 1;
        snd = { drone: 0.04, noise: 0, wind: 0.8, glitch: 0.05, bright: 0 };
        if (s > 3) sayOnce("empty");
        if (!present && t - lastSeen > T.empty_lost_s) go("RETURN");
        break;
      }
      case "LEAVE": {
        view = ID;
        if (clips.leave.ok) vidSrc = clips.leave; else { base = texK0; over = texEmpty; overAlpha = ease(s / clips.leave.dur()); }
        if (present) go("RETURN");
        else if (clips.leave.ended()) go("EMPTY_WAIT");
        break;
      }
      case "EMPTY_WAIT": {
        view = ID; base = texEmpty;
        snd = { drone: 0.03, noise: 0, wind: 0.6, glitch: 0, bright: 0 };
        if (present || s >= T.empty_hold_s) go("RETURN");
        break;
      }
      case "RETURN": {
        view = ID;
        if (clips.ret.ok) vidSrc = clips.ret; else { base = texEmpty; over = texK0; overAlpha = ease(clips.ret.time() / clips.ret.dur()); }
        snd.wind = 0.4;
        if (clips.ret.ended()) go("IDLE");
        break;
      }
      default: base = texK0; view = ID;
    }

    // ---- 合成 ----
    gl.clear();
    if (vidSrc && vidSrc.ok) {   // 影片還在跳轉（seek）時沿用上一格，不閃黑
      if (vidSrc.v.readyState >= 2) gl.upload(texVid, vidSrc.v);
      gl.drawRect(texVid, 0, 0, W, H, baseAlpha, view);
    }
    else if (base) gl.drawRect(base, 0, 0, W, H, baseAlpha, view);
    else gl.drawRect(texK0, 0, 0, W, H, 1, view);
    if (over && overAlpha > 0) gl.drawRect(over, 0, 0, W, H, overAlpha, view);
    if (drawPaint > 0 && imPaint) {
      const g0 = gl.glitch;
      if (state !== "LIVE") gl.glitch = 0;
      if (puppet.ready) {
        if (!warp && state !== "UNSTABLE") puppet.update(null, t, 0, null);   // 回到原畫姿勢
        gl.drawMesh(texPaint, puppet.stagePositions(R), puppet.uv, puppet.idx, drawPaint, view);
      } else gl.drawRect(texPaint, R[0], R[1], R[2], R[3], drawPaint, view);
      gl.glitch = g0;
    }
    rain.set(rainP);
    rain.step(dt, t, view);
    sound.set(snd); sound.tick(dt);

    if (debug) {
      $("hud").textContent =
        `狀態 ${state}  ${s.toFixed(1)}s | fps ${fps.toFixed(0)} | 臉 ${faces.length} | 有人 ${present ? "是" : "否"}` +
        `${simPresent ? "（模擬）" : ""}${autoDemo ? "（自動展示）" : ""}` +
        (state === "LIVE" ? ` | 互動 ${(t - liveT0).toFixed(1)}s` : "") +
        ` | 攝影機 ${tracker && tracker.ok ? "開" : "關"} | 模仿 ${puppet.ready ? "可" : "不可"}` +
        `\n影片：` + Object.entries(clips).map(([k, c]) => `${k}${c.ok ? "✓" : "（暫代）"}`).join(" ") +
        `\n語音 ${voice.loaded}/${voice.total}${voice.speaking() ? "（說話中）" : ""}` +
        (visionErr ? `\n偵測錯誤：${visionErr}` : "");
    }
    requestAnimationFrame(frame);
  }

  // ---- 開始畫面 ----
  status("點一下開始");
  $("start").disabled = false;
  $("start").addEventListener("click", async () => {
    $("intro").classList.add("hide");
    sound.start();
    voice.load().then(() => console.log(`voice ${voice.loaded}/${voice.total}`));
    try { await document.documentElement.requestFullscreen?.(); } catch (e) { }
    await visionReady;
    if (tracker) {
      try { await tracker.start(); }
      catch (e) { visionErr = "攝影機沒開（" + e.name + "），改用自動展示"; autoDemo = true; }
    } else autoDemo = true;
    if (autoDemo) toast("沒有攝影機：自動展示模式（按 A 關閉）");
    go("IDLE");
  }, { once: true });

  function toast(msg) {
    const el = $("toast"); el.textContent = msg; el.classList.add("on");
    clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.remove("on"), 3500);
  }

  // ---- 鍵盤（展示時給講者控制） ----
  addEventListener("keydown", (e) => {
    const k = e.key.toLowerCase();
    if (k === "f") { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => { }); }
    else if (k === "d") { debug = !debug; $("hud").classList.toggle("on", debug); }
    else if (k === "c") toast(voice.toggleSub() ? "字幕：開" : "字幕：關");
    else if (k === "m") toast(sound.toggleMute() ? "靜音" : "聲音開");
    else if (k === "s") { simPresent = !simPresent; toast(simPresent ? "模擬：有人" : "模擬：沒人"); }
    else if (k === "a") { autoDemo = !autoDemo; if (!autoDemo) simPresent = false; toast(autoDemo ? "自動展示：開" : "自動展示：關"); }
    else if (state !== "BOOT") {
      if (k === "1") go("IDLE");
      else if (k === "2") go("ZOOM_IN");
      else if (k === "3") go("UNSTABLE");
      else if (k === "4") go("LEAVE");
      else if (k === "5") go("RETURN");
      else if (k === "6") go("DISSOLVE");
    }
  });

  // 滑鼠不動 3 秒就隱藏游標
  let hideT = 0;
  addEventListener("mousemove", () => { document.body.classList.remove("nocursor"); clearTimeout(hideT); hideT = setTimeout(() => document.body.classList.add("nocursor"), 3000); });

  requestAnimationFrame(frame);
}

main().catch((e) => {
  console.error(e);
  const el = document.getElementById("load");
  if (el) el.textContent = "啟動失敗：" + e.message + "（請用 http(s) 網址開，不要直接雙擊檔案）";
});
