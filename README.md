# Bilibili Thread Ripper · NOVA

**[下載 Android APK（ARM64）](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/PiliPlus-NOVA-2.2.1.nova.5-arm64-v8a.apk)** · [Release](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.5) · [手機版說明與原始碼](android/) · PiliPlus NOVA 2.2.1.nova.5

**NOVA 0.9.0 Experimental** · 網頁版 · 基於 BTR 2026.12.9.1

**[安裝或更新 NOVA 0.9.0](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest.user.js)** · [使用教學](docs/TUTORIAL.zh-TW.md) · [版本紀錄](docs/nova/CHANGELOG.md) · [回退到舊版](docs/TUTORIAL.zh-TW.md#回退到舊版)

NOVA 把 B 站影片切成小段，從多個 CDN 節點同時下載。你可以自訂播放起點，也可以選用 Region Companion。這是 [MrTangLuyao/Bilibili-thread-ripper](https://github.com/MrTangLuyao/Bilibili-thread-ripper) 的獨立分支，沿用 MIT 授權。

## Android 手機版

PiliPlus NOVA 2.2.1.nova.5 支援 Rust 分段下載、播放頁「每支影片從頭播放」開關、選用的番劇地區代理與 App 內更新。先前安裝 nova.4 的使用者可在「設定 → 關於」點「当前版本」更新。較舊版本請直接下載 APK 覆蓋安裝。

手機版可獨立使用。番劇代理預設關閉，啟用前請閱讀[第三方代理與播放限制](android/#播放設定)。

## 網頁版 0.9.0 更新重點

- **更快避開壞節點**。前幾個伺服器沒有回應時，會更早改試其他位址，並記住一分鐘內沒有回應的節點。
- **先下載馬上要播的部分**。網路較慢時，暫緩較後面的片段，讓正在等的片段先下載完。
- **直播與回放減少多餘的重複下載**，逾時涵蓋等待回應的階段。加速失敗或關閉時交回 B 站原本的下載方式。
- **接管更穩定**。播放清單請求 12 秒後重試，斷網恢復後會自動再接管一次；無關的內嵌框架不再載入腳本。
- **Region Companion** 在瀏覽器回收背景程式後仍保留狀態，切換地區不會互相覆蓋。更新後需要到擴充功能頁手動重新載入。
- **移除「NOVA 接管」開關**，因為測試中開或關幾乎沒有差別。

> 以下是下載模擬的中位數（24 組樣本），不是真實影片的實測。線路 1 MB/s：起播 5.4 → 2.9 秒、拖曳 7.6 → 4.3 秒、卡頓 5.4 → 0 秒。前三個節點沒有回應：起播 8.0 → 2.7 秒。代價是把緩衝填滿會變慢：節點正常時 3.9 → 4.3 秒，線路 1 MB/s 時 15.4 → 19.9 秒。最快的節點突然變慢，而且線路只有 0.7 MB/s 時，緊接著切換畫質也會變慢（3.7 → 5.9 秒）。番劇使用兼容模式，多數下載順序的改動對番劇沒有作用。在一條快速線路上實測一般影片（未登入、360p、各 12 次），0.8.2 和 0.9.0 的起播與拖曳時間差不多。

![示範](docs/demo.gif)

## 選擇版本

| 版本 | 功能 | 適合誰 |
| --- | --- | --- |
| [PiliPlus NOVA 手機版](android/) | Rust 分段下載、番劇地區選擇、App 內更新 | ARM64 Android 手機使用者 |
| [NOVA 0.9.0 實驗版](dist/BTR-NOVA-latest.user.js) | 更快避開沒有回應的節點、播放起點、地區面板與本機遙測，由腳本管理器更新 | 想試新功能的使用者 |
| [原版 BTR](https://github.com/MrTangLuyao/Bilibili-thread-ripper) | 原作者發布的穩定版，支援自動更新 | 希望維持原版功能的使用者 |
| [Region Companion](region-companion/) | 搭配 NOVA 使用的選用擴充功能，透過第三方代理切換港澳台／大陸路由 | 需要切換地區的 Chrome 或 Edge 使用者 |

網頁腳本的原版和實驗版**擇一安裝**就好，不要同時啟用。

### 網頁版歷史版本（回退用）

新版有問題時，可以從 `dist/` 安裝舊版。

| 版本 | 安裝連結 | 說明 |
| --- | --- | --- |
| NOVA 0.8.3 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.3-experimental.user.js) | 0.9.0 之前的版本，有 NOVA 接管和自動更新 |
| NOVA 0.8.2 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.2-experimental.user.js) | 與 0.8.3 功能相同，沒有自動更新 |
| NOVA 0.8.0 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.0-experimental.user.js) | 沿用 BTR 2026.12.9.1，含 NOVA 接管與地區面板 |
| NOVA 0.7.3 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.7.3-experimental.user.js) | 舊的 2026.10.8.0-fork 底層 + NOVA |
| 2026.10.8.0-fork 穩定版 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/bilibili-thread-ripper-stability-region-2026.10.8.0-fork.user.js) | 舊的穩定版，沒有 NOVA |

回退方法見[教學的「回退到舊版」](docs/TUTORIAL.zh-TW.md#回退到舊版)。

## 網頁版快速開始

1. 在瀏覽器裝好 [Tampermonkey](https://www.tampermonkey.net/)（Chrome、Edge、Firefox 都可以）。
2. 選擇 [NOVA 0.9.0 實驗版](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest.user.js) 或 [原版穩定版](https://raw.githubusercontent.com/MrTangLuyao/Bilibili-thread-ripper/main/user_scripts/bilibili-thread-ripper.user.js)，在 Tampermonkey 按「安裝」或「更新」。
3. 打開任何一支 B 站影片。畫面角落出現粉紅色圓鈕，就代表成功了，點它可以打開設定面板。

Chrome／Edge 較新的版本需要另外開啟「允許使用者指令碼」，否則腳本不會執行。完整步驟、設定說明、地區解鎖和常見問題，請看 **[使用教學](docs/TUTORIAL.zh-TW.md)**。

## NOVA 和原版的差異

- 下載順序、起播競速、直播與回放的備用請求、播放器接管和 Region Companion 都有 NOVA 自己的修改，直接寫在 `src/` 裡。0.8.2 以前的「NOVA 接管」開關已移除，因為測試中幾乎沒有效果。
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
# 比較兩份 src 的下載表現（模擬，虛擬時鐘，結果可重現）
node dev/session-benchmark.js <舊版的 src> src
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
