# make_voice.py — 把 config.json 的 voice.lines 用 edge-tts 轉成 assets/voice/<key>_<i>.mp3
# 用法（在 mona_web 資料夾裡）：pip install edge-tts ; python tools/make_voice.py
# 改台詞後重跑即可（會覆蓋舊檔、刪掉多餘的檔）。
import asyncio, json, os, glob
import edge_tts

async def main():
    c = json.load(open("config.json", encoding="utf-8"))["voice"]
    tts, out = c["tts"], "assets/voice"
    os.makedirs(out, exist_ok=True)
    keep = set()
    for key, lines in c["lines"].items():
        for i, text in enumerate(lines):
            fn = os.path.join(out, f"{key}_{i}.mp3"); keep.add(os.path.normpath(fn))
            await edge_tts.Communicate(text, tts["voice"], rate=tts["rate"], pitch=tts["pitch"]).save(fn)
            print(f"{fn}  {os.path.getsize(fn)//1024} KB  {text}")
    for f in glob.glob(os.path.join(out, "*.mp3")):
        if os.path.normpath(f) not in keep: os.remove(f); print("刪除多餘", f)

asyncio.run(main())
