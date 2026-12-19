# encode_web.py — 把組裝好的片段轉成網頁播放用的 MP4（H.264，Safari／Chrome 都能播），放進 assets/。
#
# 用法（在 mona_web 資料夾裡）：
#   python tools/encode_web.py --idle idle_330f.mov --unstable unstable_450f.mov --mask unstable_mask.mov \
#                              --leave leave.mov --return return.mov
# 任何一個沒有就先不給，網頁會用靜態圖暫代。
#
# 設定說明：
#   -g 6        每 6 格一個關鍵格 → 「被抓到」倒播時跳轉很快
#   +faststart  網頁不用整支下載完就能開始播
#   -an         不要 AI 生成的聲音（聲音由網頁即時合成）
#   遮罩影片：白色＝人物、黑色＝其他，縮成 480x270 灰階即可
import argparse, os, subprocess, shutil

V = ["-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p", "-g", "6",
     "-movflags", "+faststart", "-an", "-r", "30"]


def run(args):
    print(" ".join(args))
    subprocess.run(args, check=True)


def enc(src, dst, extra_vf=None, extra=None):
    vf = "scale=1920:1080:flags=lanczos,setsar=1"
    if extra_vf:
        vf += "," + extra_vf
    run(["ffmpeg", "-y", "-v", "error", "-i", src, "-vf", vf] + V + (extra or []) + [dst])
    mb = os.path.getsize(dst) / 1e6
    print(f"  → {dst}  {mb:.1f} MB" + ("  [注意：超過 50 MB，GitHub 會警告，請把 -crf 調高到 23]" if mb > 50 else ""))


def main():
    ap = argparse.ArgumentParser()
    for k in ("idle", "unstable", "mask", "leave", "return"):
        ap.add_argument("--" + k, default="")
    ap.add_argument("--assets", default="assets")
    a = ap.parse_args()
    if not shutil.which("ffmpeg"):
        raise SystemExit("找不到 ffmpeg")
    os.makedirs(a.assets, exist_ok=True)
    out = lambda n: os.path.join(a.assets, n)
    if a.idle:
        enc(a.idle, out("idle.mp4"))
        enc(a.idle, out("idle_rev.mp4"), "reverse")   # 「被抓到」快速倒播用
    if a.unstable:
        enc(a.unstable, out("unstable.mp4"))
    if a.mask:
        run(["ffmpeg", "-y", "-v", "error", "-i", a.mask, "-vf", "scale=480:270,format=gray,format=yuv420p"] + V + [out("unstable_mask.mp4")])
    if a.leave:
        enc(a.leave, out("leave.mp4"))
    if getattr(a, "return"):
        enc(getattr(a, "return"), out("return.mp4"))
    print("PASS: 轉檔完成。用瀏覽器打開網頁，按 D 看「影片：」那一行，有打勾的就是讀到了。")


if __name__ == "__main__":
    main()
