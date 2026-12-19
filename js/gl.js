// gl.js — 小型 WebGL 繪圖器：把貼圖（影片、靜態圖、原畫）畫成「網格」，
// 網格頂點用舞台座標（1920x1080），整體再套一個鏡頭變換（放大／平移）。
// 一般全畫面就是 2 個三角形；LIVE 模式的臉部變形就是很多三角形。

const VS = `
attribute vec2 a_pos;   // 舞台座標 px
attribute vec2 a_uv;
uniform vec2 u_stage;   // 1920,1080
uniform vec3 u_view;    // scale, tx, ty（舞台 px）
varying vec2 v_uv;
void main(){
  vec2 p = a_pos * u_view.x + u_view.yz;
  vec2 c = p / u_stage * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
  v_uv = a_uv;
}`;

const FS = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
uniform float u_glitch;   // 0..1 失控時的色偏
uniform float u_time;
void main(){
  vec2 uv = v_uv;
  if (u_glitch > 0.0) {
    float band = step(0.985 - u_glitch * 0.05, fract(sin(floor(uv.y * 60.0 + u_time * 7.0) * 43758.5453)));
    uv.x += band * u_glitch * 0.02;
  }
  vec4 c = texture2D(u_tex, uv);
  if (u_glitch > 0.0) {
    c.r = texture2D(u_tex, uv + vec2(0.003 * u_glitch, 0.0)).r;
    c.b = texture2D(u_tex, uv - vec2(0.003 * u_glitch, 0.0)).b;
  }
  gl_FragColor = vec4(c.rgb, c.a * u_alpha);
}`;

export class GL {
  constructor(canvas, stageW, stageH) {
    const gl = canvas.getContext("webgl", { premultipliedAlpha: false, antialias: true, alpha: false });
    if (!gl) throw new Error("這台電腦的瀏覽器不支援 WebGL");
    this.gl = gl;
    this.W = stageW; this.H = stageH;
    const prog = this._program(VS, FS);
    this.prog = prog;
    this.loc = {
      pos: gl.getAttribLocation(prog, "a_pos"),
      uv: gl.getAttribLocation(prog, "a_uv"),
      stage: gl.getUniformLocation(prog, "u_stage"),
      view: gl.getUniformLocation(prog, "u_view"),
      tex: gl.getUniformLocation(prog, "u_tex"),
      alpha: gl.getUniformLocation(prog, "u_alpha"),
      glitch: gl.getUniformLocation(prog, "u_glitch"),
      time: gl.getUniformLocation(prog, "u_time"),
    };
    this.bufPos = gl.createBuffer();
    this.bufUV = gl.createBuffer();
    this.bufIdx = gl.createBuffer();
    this.extUint = gl.getExtension("OES_element_index_uint");
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    this.view = [1, 0, 0];
    this.glitch = 0;
    this.time = 0;
  }

  _program(vs, fs) {
    const gl = this.gl;
    const mk = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  texture() {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    return t;
  }

  upload(tex, source) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      return true;
    } catch (e) { return false; }
  }

  clear() {
    const gl = this.gl;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  // pos: Float32Array 舞台座標 [x,y,...]；uv：[u,v,...]；idx：三角形索引
  drawMesh(tex, pos, uv, idx, alpha = 1, view = this.view) {
    if (alpha <= 0.001) return;
    const gl = this.gl, L = this.loc;
    gl.useProgram(this.prog);
    gl.uniform2f(L.stage, this.W, this.H);
    gl.uniform3f(L.view, view[0], view[1], view[2]);
    gl.uniform1f(L.alpha, alpha);
    gl.uniform1f(L.glitch, this.glitch);
    gl.uniform1f(L.time, this.time);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(L.tex, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufPos);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(L.pos);
    gl.vertexAttribPointer(L.pos, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufUV);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(L.uv);
    gl.vertexAttribPointer(L.uv, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bufIdx);
    const big = pos.length / 2 > 65535;
    const arr = big && this.extUint ? new Uint32Array(idx) : new Uint16Array(idx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
    gl.drawElements(gl.TRIANGLES, arr.length, big && this.extUint ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 0);
  }

  // 畫一個矩形（舞台座標 x,y,w,h）
  drawRect(tex, x, y, w, h, alpha = 1, view = this.view) {
    const pos = new Float32Array([x, y, x + w, y, x + w, y + h, x, y + h]);
    const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    this.drawMesh(tex, pos, uv, [0, 1, 2, 0, 2, 3], alpha, view);
  }
}

// 鏡頭：把舞台上的矩形 r 放大到撐滿畫面高度（留一點邊）
export function viewForRect(r, W, H, margin = 0.06) {
  const [x, y, w, h] = r;
  const s = Math.min(W / w, H / h) * (1 - margin);
  const cx = x + w / 2, cy = y + h / 2;
  return [s, W / 2 - cx * s, H / 2 - cy * s];
}

export function lerpView(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
