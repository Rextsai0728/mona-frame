# 框界視域 · 蒙娜麗莎（網頁版）

用瀏覽器打開就能展示。待機探頭、被抓到縮回、學觀眾表情、失控字雨、消逝、離開與走回，全部在這個資料夾裡。

## 本機試跑
1. 把官方模型放到 `assets/face_landmarker.task`（見 `_TASK_v13` 2.1）
2. `python -m http.server 8000`
3. Chrome 開 `http://localhost:8000`，點「開始」，允許攝影機

不能直接雙擊 index.html：瀏覽器規定攝影機和設定檔都要用 http(s) 網址開。

## 鍵盤
F 全螢幕 · M 靜音 · C 字幕 · D 狀態列 · S 模擬有人 · A 自動展示 · 1 待機 · 2 互動 · 3 失控 · 4 離開 · 5 走回 · 6 消逝

## 要調整的話只改 `config.json`
- `timing`：幾秒後失控、沒人多久離開……
- `mimic`：模仿強度、角度上限、鏡像
- `text`：綠字句子、紅字詞
- `voice.lines`：她說的中文台詞（改完跑 `python tools/make_voice.py` 重新產生語音）
- `assets`：影片和圖片路徑（缺檔時自動用靜態圖暫代）

## 第三方
- MediaPipe tasks-vision 0.10.35（Apache-2.0）
- delaunator 5.0.1（ISC）
