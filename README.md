# Bilibili Thread Ripper · NOVA

B 站影片的多執行緒下載與播放加速腳本。它接手 bilibili.com 的影片播放，把影片切成小段並同時下載，讓起播更快、拖動更順、高畫質比較不卡。

本專案是 [MrTangLuyao/Bilibili-thread-ripper](https://github.com/MrTangLuyao/Bilibili-thread-ripper)（MIT）的獨立分支，不是原作者的官方版本，也和嗶哩嗶哩沒有任何關係。

![示範](docs/demo.gif)

## 有哪些東西

| 檔案 | 是什麼 | 適合誰 |
| --- | --- | --- |
| [`dist/bilibili-thread-ripper-stability-region-2026.10.8.0-fork.user.js`](dist/bilibili-thread-ripper-stability-region-2026.10.8.0-fork.user.js) | **穩定版** BTR 2026.10.8.0-fork | 一般使用 |
| [`dist/BTR-NOVA-0.7.3-experimental.user.js`](dist/BTR-NOVA-0.7.3-experimental.user.js) | **實驗版** NOVA 0.7.3：比穩定版多了播放修正、設定面板裡的「NOVA 接管」開關、本機遙測 | 想試新功能、願意回報問題 |
| [`region-companion/`](region-companion/) | **Region Companion** 瀏覽器擴充功能（選用）：港澳台／大陸番劇的地區解鎖 | 需要看地區限定番劇的人 |

兩個腳本**擇一安裝**就好，不要同時啟用。

## 快速開始

1. 在瀏覽器裝好 [Tampermonkey](https://www.tampermonkey.net/)（Chrome、Edge、Firefox 都可以）。
2. 點下面其中一個連結，Tampermonkey 會跳出安裝頁，按「安裝」：
   - 穩定版：<https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/bilibili-thread-ripper-stability-region-2026.10.8.0-fork.user.js>
   - 實驗版：<https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.7.3-experimental.user.js>
3. 打開任何一支 B 站影片。右下角出現粉紅色圓鈕，就代表成功了，點它可以打開設定面板。

Chrome／Edge 較新的版本需要另外開啟「允許使用者指令碼」，否則腳本不會執行。完整步驟、設定說明、地區解鎖和常見問題，請看 **[使用教學](docs/TUTORIAL.zh-TW.md)**。

## 隱私

- 腳本只在 `*.bilibili.com` 上執行。影片資料只從 B 站自己的伺服器下載，下載位址不會送到其他網站。
- 腳本不讀取、也不上傳你的帳號 Cookie 或密碼。
- NOVA 的遙測**預設關閉**；就算開啟，資料也只存在你自己的瀏覽器裡，不會上傳。詳見 [docs/nova/TELEMETRY-PRIVACY.md](docs/nova/TELEMETRY-PRIVACY.md)。
- 地區解鎖（Companion）會把 `www.bilibili.com` 和 `api.bilibili.com` 的連線送到**第三方代理伺服器**，預設關閉。開啟前請先讀[教學裡的說明](docs/TUTORIAL.zh-TW.md#地區解鎖region-companion)。

## 開發

需要 Node.js 20 以上。

```powershell
# 建置實驗版（兩次建置結果應該完全相同）
node scripts/nova/build.mjs --output dist/BTR-NOVA-0.7.3-experimental.user.js

# 單元測試（不需要瀏覽器）
node --test dev/nova/*.test.js dev/repair/*.test.js dev/visible-handoff-repair-test.js
node dev/region-companion-test.js

# 完整測試，包含真實瀏覽器（需要本機 Chrome 和 Playwright）
npm test
```

瀏覽器測試的環境設定在 [docs/BASELINE-2026-12-07.md](docs/BASELINE-2026-12-07.md)。NOVA 的架構與介面約定在 [docs/nova/NOVA-ARCHITECTURE-AND-CONTRACTS.md](docs/nova/NOVA-ARCHITECTURE-AND-CONTRACTS.md)，版本紀錄在 [docs/nova/CHANGELOG.md](docs/nova/CHANGELOG.md) 和 [CHANGELOG.md](CHANGELOG.md)。

原始碼目前是 NOVA 0.7.3 這條線。`dist/` 裡的穩定版是先前發布的 2026.10.8.0-fork 成品，不是從這份原始碼重新建置的。

回報問題時，請在設定面板開啟「Debug 模式」，按「复制诊断 JSON」，把內容貼到 issue。這份 JSON 已經移除媒體網址、簽名、Cookie 和 token。

## 授權

[MIT](LICENSE)。原作者 MrTangLuyao 與 Bilibili-thread-ripper 的貢獻者保有其著作權。

本專案僅供學習與個人使用，與嗶哩嗶哩無關。使用時請遵守 B 站的服務條款與當地法律。
