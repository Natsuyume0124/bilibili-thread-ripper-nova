# Bilibili Thread Ripper · NOVA

B 站影片的多執行緒下載與播放加速腳本。它接手 bilibili.com 的影片播放，把影片切成小段並同時下載，讓起播更快、拖動更順、高畫質比較不卡。

本專案是 [MrTangLuyao/Bilibili-thread-ripper](https://github.com/MrTangLuyao/Bilibili-thread-ripper)（MIT）的獨立分支，不是原作者的官方版本，也和嗶哩嗶哩沒有任何關係。

目前版本 **NOVA 0.8.0**，建立在原版 BTR **2026.12.9.1** 之上。

![示範](docs/demo.gif)

## 有哪些東西

| 東西 | 是什麼 | 適合誰 |
| --- | --- | --- |
| [原版 BTR](https://github.com/MrTangLuyao/Bilibili-thread-ripper) | **穩定版**：原作者發布的線程撕裂者，會自動更新 | 一般使用 |
| [`dist/BTR-NOVA-0.8.0-experimental.user.js`](dist/BTR-NOVA-0.8.0-experimental.user.js) | **實驗版** NOVA 0.8.0：原版 2026.12.9.1，加上「NOVA 接管」開關、地區解鎖面板和本機遙測 | 想試新功能、願意回報問題 |
| [`region-companion/`](region-companion/) | **Region Companion** 瀏覽器擴充功能（選用）：港澳台／大陸番劇的地區解鎖，只搭配實驗版使用 | 需要看地區限定番劇的人 |

原版和實驗版**擇一安裝**就好，不要同時啟用。

### 歷史版本（回退用）

新版有問題時，可以裝回舊版。舊版會一直留在 `dist/`：

| 版本 | 安裝連結 | 說明 |
| --- | --- | --- |
| NOVA 0.8.0（目前） | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.0-experimental.user.js) | 原版 2026.12.9.1 + NOVA + 地區解鎖面板 |
| NOVA 0.7.3 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.7.3-experimental.user.js) | 舊的 2026.10.8.0-fork 底層 + NOVA |
| 2026.10.8.0-fork 穩定版 | [安裝](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/bilibili-thread-ripper-stability-region-2026.10.8.0-fork.user.js) | 舊的穩定版，沒有 NOVA |

回退方法見[教學的「回退到舊版」](docs/TUTORIAL.zh-TW.md#回退到舊版)。

## 快速開始

1. 在瀏覽器裝好 [Tampermonkey](https://www.tampermonkey.net/)（Chrome、Edge、Firefox 都可以）。
2. 點下面其中一個連結，Tampermonkey 會跳出安裝頁，按「安裝」：
   - 穩定版（原版）：<https://raw.githubusercontent.com/MrTangLuyao/Bilibili-thread-ripper/main/user_scripts/bilibili-thread-ripper.user.js>
   - 實驗版：<https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.0-experimental.user.js>
3. 打開任何一支 B 站影片。畫面角落出現粉紅色圓鈕，就代表成功了，點它可以打開設定面板。

Chrome／Edge 較新的版本需要另外開啟「允許使用者指令碼」，否則腳本不會執行。完整步驟、設定說明、地區解鎖和常見問題，請看 **[使用教學](docs/TUTORIAL.zh-TW.md)**。

## 0.8.0 和原版差在哪

- 只改了原版的一個檔案：`src/idm-downloader.js`，讓 NOVA 能觀察每次下載，並在換備用節點時提出順序建議。其他原版檔案的內容都記錄了雜湊值，建置時有任何不同就會拒絕建置。
- 設定面板第一頁多了「NOVA（實驗）」區塊和「地區解鎖」區塊（後者只在載入 Companion 時出現）。
- 實驗版不會自動更新，也不從網路載入任何東西；更新請重新點一次安裝連結。
- 詳細內容見 [docs/nova/CHANGELOG.md](docs/nova/CHANGELOG.md)。

## 隱私

- 腳本只在 `*.bilibili.com` 上執行。影片資料只從 B 站自己的伺服器下載，下載位址不會送到其他網站。
- 腳本不讀取、也不上傳你的帳號 Cookie 或密碼。
- NOVA 的遙測**預設關閉**；就算開啟，資料也只存在你自己的瀏覽器裡，不會上傳。詳見 [docs/nova/TELEMETRY-PRIVACY.md](docs/nova/TELEMETRY-PRIVACY.md)。
- 地區解鎖（Companion）會把 `www.bilibili.com` 和 `api.bilibili.com` 的連線送到**第三方代理伺服器**，預設關閉。開啟前請先讀[教學裡的說明](docs/TUTORIAL.zh-TW.md#地區解鎖region-companion)。

## 開發

需要 Node.js 20 以上。

```powershell
# 建置實驗版（兩次建置結果應該完全相同）
node scripts/nova/build.mjs --output dist/BTR-NOVA-0.8.0-experimental.user.js

# NOVA 和地區解鎖的單元測試（不需要瀏覽器）
node --test dev/nova/*.test.js dev/region/*.test.js
node dev/region-companion-test.js

# 原版的完整測試，包含真實瀏覽器（需要 Playwright；用本機 Chrome 時設定 BTR_CHROME_PATH）
npm test
```

NOVA 的架構與介面約定在 [docs/nova/NOVA-ARCHITECTURE-AND-CONTRACTS.md](docs/nova/NOVA-ARCHITECTURE-AND-CONTRACTS.md)。原版的版本紀錄在 [CHANGELOG.md](CHANGELOG.md)，NOVA 的在 [docs/nova/CHANGELOG.md](docs/nova/CHANGELOG.md)。

`user_scripts/bilibili-thread-ripper.user.js` 是原作者發布的 2026.12.9.1 成品，原樣保留，作為比對用。

回報問題時，請在設定面板的「高级设置 → 功能 → 诊断信息」按「复制」，把內容貼到 issue。這份資料不含 Cookie、帳號資訊和下載位址。

## 授權

[MIT](LICENSE)。原作者 MrTangLuyao 與 Bilibili-thread-ripper 的貢獻者保有其著作權。

原版的貢獻者：

<img src="pics/contributors.svg" alt="贡献者">

本專案僅供學習與個人使用，與嗶哩嗶哩無關。使用時請遵守 B 站的服務條款與當地法律。
