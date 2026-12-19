# make_k0.py — 產生網頁版的底圖 K0（畫框裡的原畫）、K_empty（只有風景）、高解析 painting.jpg，
# 並把畫作在 1920x1080 舞台上的位置寫進 config.json 的 "paint_rect"。
#
# 用法（在 mona_web 資料夾裡）：
#   python tools/make_k0.py --painting <公有領域蒙娜麗莎.jpg> --empty <mona_empty.png> [--config config.json]
#
# 規格：舞台 1920x1080；畫作高 670 px（62%）、水平置中、下緣在 y=960；深灰牆＋深木框。
import argparse, json, os
from PIL import Image, ImageDraw, ImageFilter

W, H = 1920, 1080
PAINT_H = 670
PAINT_BOTTOM = 960


def wall():
    # 深灰牆，左上方很淡的打光
    im = Image.new("RGB", (W, H), (36, 34, 40))
    glow = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(glow)
    d.ellipse((-500, -600, 1500, 900), fill=40)
    glow = glow.filter(ImageFilter.GaussianBlur(220))
    light = Image.new("RGB", (W, H), (70, 66, 74))
    return Image.composite(light, im, glow)


def frame_and_paint(base, art, rect):
    x, y, w, h = rect
    fw = int(round(h * 0.05))
    out = base.copy()
    # 陰影
    sh = Image.new("L", (W, H), 0)
    ImageDraw.Draw(sh).rectangle((x - fw + 14, y - fw + 22, x + w + fw + 14, y + h + fw + 22), fill=150)
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    out = Image.composite(Image.new("RGB", (W, H), (10, 9, 12)), out, sh)
    d = ImageDraw.Draw(out)
    # 木框（外深內淺，做一點立體）
    for i in range(fw):
        t = i / max(1, fw - 1)
        c = (int(46 + 40 * (1 - abs(t - 0.45) * 2)), int(26 + 22 * (1 - abs(t - 0.45) * 2)), int(14 + 10 * (1 - abs(t - 0.45) * 2)))
        d.rectangle((x - fw + i, y - fw + i, x + w + fw - 1 - i, y + h + fw - 1 - i), outline=c)
    out.paste(art.resize((w, h), Image.LANCZOS), (x, y))
    # 內緣細陰影
    d.rectangle((x, y, x + w - 1, y + h - 1), outline=(20, 12, 8))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--painting", required=True)
    ap.add_argument("--empty", required=True)
    ap.add_argument("--config", default="config.json")
    ap.add_argument("--assets", default="assets")
    a = ap.parse_args()
    os.makedirs(a.assets, exist_ok=True)

    art = Image.open(a.painting).convert("RGB")
    emp = Image.open(a.empty).convert("RGB").resize(art.size, Image.LANCZOS)
    pw = int(round(PAINT_H * art.width / art.height))
    rect = [(W - pw) // 2, PAINT_BOTTOM - PAINT_H, pw, PAINT_H]

    base = wall()
    k0 = frame_and_paint(base, art, rect)
    ke = frame_and_paint(base, emp, rect)
    k0.save(os.path.join(a.assets, "K0.jpg"), quality=93)
    ke.save(os.path.join(a.assets, "K_empty.jpg"), quality=93)

    # 高解析原畫（LIVE 模式放大時用），最高 1800 px
    hi = art.copy()
    if hi.height > 1800:
        hi = hi.resize((int(hi.width * 1800 / hi.height), 1800), Image.LANCZOS)
    hi.save(os.path.join(a.assets, "painting.jpg"), quality=94)

    # 檢查：框外完全相同
    import numpy as np
    A, B = np.asarray(k0).astype(int), np.asarray(ke).astype(int)
    m = np.ones((H, W), bool)
    x, y, w, h = rect
    m[y:y + h, x:x + w] = False
    diff = int(np.abs(A - B)[m].max())
    print(("PASS" if diff == 0 else "FAIL") + f": K0 與 K_empty 框外最大差 = {diff}")

    cfg = json.load(open(a.config, encoding="utf-8")) if os.path.exists(a.config) else {}
    cfg["paint_rect"] = rect
    json.dump(cfg, open(a.config, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"paint_rect = {rect}（已寫入 {a.config}）")


if __name__ == "__main__":
    main()
