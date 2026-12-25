# Bilibili Thread Ripper · NOVA

**[下載 Android APK（ARM64）](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.2/PiliPlus-NOVA-2.2.1.nova.2-arm64-v8a.apk)** · [Release](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.2) · [手機版說明與原始碼](android/) · PiliPlus NOVA 2.2.1.nova.2

**NOVA 0.8.3 Experimental** · 網頁版 · 基於 BTR 2026.12.9.1

**[安裝或更新 NOVA 0.8.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest.user.js)** · [使用教學](docs/TUTORIAL.zh-TW.md) · [版本紀錄](docs/nova/CHANGELOG.md) · [回退到舊版](docs/TUTORIAL.zh-TW.md#回退到舊版)

NOVA 把 B 站影片切成小段，從多個 CDN 節點同時下載。你可以自訂播放起點、調整備用節點的嘗試順序，也可以選用 Region Companion。這是 [MrTangLuyao/Bilibili-thread-ripper](https://github.com/MrTangLuyao/Bilibili-thread-ripper) 的獨立分支，沿用 MIT 授權。

## Android 手機版

PiliPlus NOVA 支援原生播放、番劇加速與「每支影片從頭播放」，已在 Galaxy S25+（Android 17）確認可啟動。這一版修復啟動時可能卡在圖示的問題，並移植 NOVA 0.8.2 的番劇起播優化。直接下載 APK 安裝。已有上一版的使用者可直接覆蓋更新。

手機版不需要安裝瀏覽器腳本。Region Companion 地區代理與直播加速僅適用於網頁版。

## 網頁版 0.8.3 更新重點

本版加入自動更新。啟用後，腳本管理器會從 NOVA 的 GitHub 主分支檢查版本並取得新版。

### 沿用 0.8.2 的起播優化

- **大陸番劇更早讀取播放清單**。播放器出現後，腳本會在原生核心初始化時同步讀取當集清單。已有內嵌清單時不重複請求。
- **切集時取消舊請求**。同一集只改變網址參數時，保留正在讀取的清單。換集後取消上一集請求。
- **縮短首次逾時**。首次播放清單請求逾時改為 4.8 秒，重試仍給 9 秒。若代理持續很慢，首次請求可能在回覆前被取消。前景分頁的 15 秒檢查和兩分鐘內最多重新整理一次的限制維持不變。

> Chrome 模擬中，核心延遲 1.4 秒、清單延遲 1.1 秒時，接管播放器約從 2.6 秒縮短至 1.4 秒。實際首幀時間仍受代理、CDN 和解碼影響。尚未以真實代理驗證。請先閱讀 [Companion 的連線範圍與限制](docs/TUTORIAL.zh-TW.md#開啟前請先了解)。

![示範](docs/demo.gif)

## 選擇版本

| 版本 | 功能 | 適合誰 |
| --- | --- | --- |
| [PiliPlus NOVA 手機版](android/) | 原生播放、番劇起播優化、行動網路連線限制 | ARM64 Android 手機使用者 |
| [NOVA 0.8.3 實驗版](dist/BTR-NOVA-latest.user.js) | 播放起點、NOVA 接管、地區面板與本機遙測，由腳本管理器更新 | 想試新功能的使用者 |
| [原版 BTR](https://github.com/MrTangLuyao/Bilibili-thread-ripper) | 原作者發布的穩定版，支援自動更新 | 希望維持原版功能的使用者 |
| [Region Companion](region-companion/) | 搭配 NOVA 使用的選用擴充功能，透過第三方代理切換港澳台／大陸路由 | 需要切換地區的 Chrome 或 Edge 使用者 |

網頁腳本的原版和實驗版**擇一安裝**就好，不要同時啟用。

### 網頁版歷史版本（回退用）

新版有問題時，可以從 `dist/` 安裝舊版。

| 版本 | 安裝連結 | 說明 |
| --- | --- | --- |
| NOVA 0.8.0 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.0-experimental.user.js) | 沿用 BTR 2026.12.9.1，含 NOVA 接管與地區面板 |
| NOVA 0.7.3 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.7.3-experimental.user.js) | 舊的 2026.10.8.0-fork 底層 + NOVA |
| 2026.10.8.0-fork 穩定版 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/bilibili-thread-ripper-stability-region-2026.10.8.0-fork.user.js) | 舊的穩定版，沒有 NOVA |

回退方法見[教學的「回退到舊版」](docs/TUTORIAL.zh-TW.md#回退到舊版)。

## 網頁版快速開始

1. 在瀏覽器裝好 [Tampermonkey](https://www.tampermonkey.net/)（Chrome、Edge、Firefox 都可以）。
2. 選擇 [NOVA 0.8.3 實驗版](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest.user.js) 或 [原版穩定版](https://raw.githubusercontent.com/MrTangLuyao/Bilibili-thread-ripper/main/user_scripts/bilibili-thread-ripper.user.js)，在 Tampermonkey 按「安裝」或「更新」。
3. 打開任何一支 B 站影片。畫面角落出現粉紅色圓鈕，就代表成功了，點它可以打開設定面板。

Chrome／Edge 較新的版本需要另外開啟「允許使用者指令碼」，否則腳本不會執行。完整步驟、設定說明、地區解鎖和常見問題，請看 **[使用教學](docs/TUTORIAL.zh-TW.md)**。

## NOVA 和原版的差異

- 「NOVA 接管」預設關閉。開啟後保留原版的首選節點，在有足夠的下載紀錄時調整備用節點順序。
- 上游原始碼只直接修改了 `src/idm-downloader.js`。建置時會核對其他上游核心檔案的雜湊值，並加入 NOVA 模組、設定面板和起播處理邏輯。
- 從 0.8.2 或更舊的版本升級時，請手動安裝一次。之後請在腳本管理器中開啟自動更新。
- 詳細內容見 [docs/nova/CHANGELOG.md](docs/nova/CHANGELOG.md)。

## 網頁版隱私

- 腳本只在 `*.bilibili.com` 上執行。影片資料只從 B 站自己的伺服器下載，下載位址不會送到其他網站。
- 腳本不讀取、也不上傳你的帳號 Cookie 或密碼。
- NOVA 的遙測**預設關閉**；就算開啟，資料也只存在你自己的瀏覽器裡，不會上傳。詳見 [docs/nova/TELEMETRY-PRIVACY.md](docs/nova/TELEMETRY-PRIVACY.md)。
- 地區解鎖（Companion）會把 `www.bilibili.com` 和 `api.bilibili.com` 的連線送到**第三方代理伺服器**，預設關閉。開啟前請先讀[教學裡的說明](docs/TUTORIAL.zh-TW.md#地區解鎖region-companion)。

## 網頁版開發

需要 Node.js 20 以上。

```powershell
# 建置實驗版（兩次建置結果應該完全相同）
node scripts/nova/build.mjs

# NOVA 和地區解鎖的單元測試（不需要瀏覽器）
node --test dev/nova/*.test.js dev/region/*.test.js
node dev/region-companion-test.js

# 瀏覽器測試需要 Playwright，使用本機 Chrome 時設定 BTR_CHROME_PATH
# npm test 只在設定 BTR_TEST_BVID 和 BTR_TEST_CID 後執行真實影片測試
npm test
# 使用模擬播放器與 Companion 測試 NOVA 成品
node dev/nova-browser-test.js
node dev/nova-episode-latency.js
```

NOVA 的架構與介面約定在 [docs/nova/NOVA-ARCHITECTURE-AND-CONTRACTS.md](docs/nova/NOVA-ARCHITECTURE-AND-CONTRACTS.md)。原版的版本紀錄在 [CHANGELOG.md](CHANGELOG.md)，NOVA 的在 [docs/nova/CHANGELOG.md](docs/nova/CHANGELOG.md)。

`user_scripts/bilibili-thread-ripper.user.js` 是原作者發布的 2026.12.9.1 成品，原樣保留，作為比對用。

回報問題時，請在設定面板的「高级设置 → 功能 → 诊断信息」按「复制」，把內容貼到 issue。這份資料不含 Cookie、帳號資訊和下載位址。

## 授權

Android 版 PiliPlus NOVA 沿用 [GNU GPL v3](android/LICENSE)，[下載頁](android/) 提供完整對應原始碼。

網頁腳本採用 [MIT](LICENSE)。原作者 MrTangLuyao 與 Bilibili-thread-ripper 的貢獻者保有其著作權。

原版的貢獻者：

<img src="pics/contributors.svg" alt="贡献者">

本專案僅供學習與個人使用，與嗶哩嗶哩無關。使用時請遵守 B 站的服務條款與當地法律。
