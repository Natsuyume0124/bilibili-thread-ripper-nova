<p align="center">
  <img src="extension/nova.png" width="76" height="76" alt="BTR">
</p>

<h1 align="center">Bilibili Thread Ripper · NOVA</h1>

<p align="center">B 站影音分段下載加速，支援 Android 與桌面瀏覽器。</p>

<p align="center">
  <a href="android/"><strong>Android 指南</strong></a> ·
  <a href="extension/"><strong>擴充程式教學</strong></a> ·
  <a href="docs/TUTORIAL.zh-TW.md"><strong>油猴版教學</strong></a> ·
  <a href="docs/nova/CHANGELOG.md"><strong>完整版本紀錄</strong></a> ·
  <a href="https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/issues">回報問題</a>
</p>

## 0.8.6 正式版

[本版更新與效能數據](docs/nova/0.8.6.md)

| 使用裝置 | 安裝檔 | 更新方式 |
| --- | --- | --- |
| Android 7.0 以上 · ARM64 | **[下載 PiliPlus NOVA APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/PiliPlus-NOVA-0.8.6-arm64-v8a.apk)** | [App 內檢查更新](android/#安裝與更新) · 建置號碼 10015 |
| Edge、Chrome 電腦版 | **[下載 BTR NOVA 擴充程式 ZIP](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/BTR-NOVA-Extension-0.8.6.zip)** | [解壓縮、載入與升級](extension/) · 已整合 Region Companion |
| 使用 Tampermonkey 的瀏覽器 | [油猴版 0.8.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest.user.js) | [腳本管理器更新](docs/TUTORIAL.zh-TW.md) · 可選配 [Region Companion](region-companion/) |

[發行說明](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.6) · [SHA-256](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/SHA256SUMS) · [Android 原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/PiliPlus-NOVA-0.8.6-source.zip) · [擴充程式原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/BTR-NOVA-Extension-0.8.6-source.zip)

> [!TIP]
> **Android OTA**　使用 0.8.4 或 0.8.5 的使用者可到「設定 → 關於 → 檢查更新」安裝 0.8.6。nova.5 或更早版本請先手動覆蓋安裝一次。

### 0.8.6 播放與回退

- **Android** 改善高畫質影片的節點選擇、換網後重連及多段停傳時的備援排程。更新媒體通知圖示。
- **桌面擴充** 改善高畫質起播、續播及拖曳，限制同時借用的救援名額。新增可延後或忽略的更新視窗，播放中不顯示。

- Android 預設在 1080p 以上使用 Rust 調整分塊與節點備援，符合條件時可透過 Wi-Fi 預取下一集開頭。詳見 [Android 指南](android/)。
- Edge 和 Chrome 預設使用 NOVA，提供高畫質起播、節點救援、繁中介面及版本提醒。擴充程式需手動更新，油猴版維持 0.8.3。
- 若播放異常，App 在「播放頁 ⋮」開啟「使用穩定版引擎」並重新載入影片，擴充程式在工具列或頁內設定開啟同名開關後重新整理。兩者都可切回 0.8.4 的播放流程，版本維持 0.8.6。

## 擴充程式快速安裝

1. 關閉舊版地區代理，停用油猴版 BTR／NOVA、獨立 Region Companion 及其他版本的 NOVA。將 [ZIP](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/BTR-NOVA-Extension-0.8.6.zip) 解壓縮到固定位置。
2. 在網址列輸入 `edge://extensions` 或 `chrome://extensions`，開啟「開發人員模式」，按「載入未封裝項目」。選擇直接包含 `manifest.json` 的 **BTR-NOVA-Extension-0.8.6** 資料夾。
3. 固定工具列圖示並重新整理 B 站。從 Beta 升級可保留原資料夾，將新版檔案覆蓋進去，按擴充功能卡片的「重新載入」。[完整步驟與面板截圖](extension/)

## 播放時可以做什麼

| 需求 | Android | Edge／Chrome 擴充程式 |
| --- | --- | --- |
| 略過上次觀看進度 | 播放頁「⋮ → 每支影片從頭播放」 | 工具列開啟「每支影片從頭播放」 |
| 自動選區 | 「影音設定」分別設定一般影片、番劇。一般影片的作者、簡介和播放數也會跟隨選區 | 「播放地區 → 自動」，番劇搜尋空白時會用大陸線路補查一次 |
| 影片頁打不開 | 在封面或播放頁按「⋮」切換地區 | 自動取消「影片不見了」的回首頁倒數。可手動重試或另開自動重試 |
| 自訂體驗 | 「外觀設定」可用相簿圖片建立主畫面捷徑。「影音設定」可選 Rust 或 Dart 下載核心 | 可在工具列切換影音加速、智慧接管及本機診斷 |

地區功能預設關閉，啟用前請閱讀[連線範圍與隱私](#連線範圍與隱私)。

## Android 歷代更新

App 和擴充程式採用相同的版本命名方式，各自發布。Android 依建置號碼升級。

| 版本 | 發布狀態 | 這一版改了什麼 |
| --- | --- | --- |
| [0.8.6](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.6) | 正式版 | 建置 10015。改善高畫質影片的節點選擇、換網後重連及多段停傳時的備援排程。更新媒體通知圖示。 |
| [0.8.5](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.5) | 正式版 | 建置 10014。沿用 beta.2 驗收的 Rust 引擎與 Wi-Fi 預取，兩個更新通道均可升級。 |
| [0.8.5-beta.2](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.5-beta.2) | 公開測試 | Android Rust 高畫質調度、Wi-Fi 預取、穩定版引擎開關。 |
| [0.8.4](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4) | 正式版 | 整合繁中介面、自訂圖示、一般影片與番劇自動選區，並修正影片能播、簡介卻空白的問題。 |
| 0.8.4-beta.6 | 本機測試 | 一般影片詳情跟隨地區設定，換片時忽略舊回覆。 |
| [0.8.4-beta.4](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.4) | 公開測試 | 一般影片加入自動選區，與番劇分開儲存。 |
| 0.8.4-beta.3 | 本機測試 | 新版 NOVA 圖示與自訂主畫面捷徑。 |
| [0.8.4-beta.2](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.2) | 公開測試 | 首頁、播放器、設定與下載改用台灣繁中。新版「關於」可複製版本、檢查更新、切換測試通道及回報 NOVA 問題。 |
| 0.8.4-beta.1 | 本機測試 | 加入測試版 OTA。番劇可先直連，遇明確地區限制再試大陸、港澳台。確認能播後記住同季路線 24 小時。 |
| [2.2.1.nova.5](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.5) | 正式版 | 新增手動地區選擇，播放失敗時能從封面切換並重試。首次公開提供 Rust 核心、播放頁快捷開關與 App 內更新。 |
| 2.2.1.nova.4 | 本機測試 | 將分段請求交給 Rust，保留 Dart 備援。從頭播放移入「⋮」，地區錯誤改為簡短提示，加入正式版 OTA。 |
| 2.2.1.nova.3 | 本機測試 | 修正一般影片與番劇點開後還要再按一次播放的問題。保留使用者手動關閉自動播放的選擇。 |
| [2.2.1.nova.2](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.2) | 正式版 | 修復部分裝置停在啟動畫面，新增初始化診斷。並行載入番劇播放清單與網路偏好，換集取消舊請求。 |
| 2.2.1.nova.1 | 本機測試 | 首次整合 PiliPlus 與 BTR，加入從頭播放、行動網路連線上限和舊款投放接收器修復。 |

[查看各版建置號碼、效能數據與原始碼](docs/nova/CHANGELOG.md#android-版本紀錄) · [安裝與 OTA 排查](android/#安裝與更新)

## 網頁版歷代更新

以下安裝連結固定到指定版本。想長期停在舊版，請先停用該腳本的自動更新。[回退操作說明](docs/TUTORIAL.zh-TW.md#回退到舊版)

| 版本 | 這一版改了什麼 |
| --- | --- |
| [0.8.5-beta.2 公開測試](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/extension-0.8.5-beta.2/BTR-NOVA-Extension-0.8.5-beta.2.zip) | 預設 NOVA 高畫質引擎、手動切回穩定版、繁中設定及更新提醒。 |
| [0.8.5 擴充程式](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.5) | 高畫質起播、動態調度、穩定版引擎回退與 GitHub 更新提醒。 |
| [0.8.6 擴充程式](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.6) | 改善高畫質起播、續播及拖曳，限制同時借用的救援名額。新增可延後或忽略的更新視窗，播放中不顯示。 |
| [0.8.4 擴充程式](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4) | 內建 Companion，提供地區選擇、查無影片重試和番劇搜尋補查。 |
| 0.8.4-beta.6 · 本機測試 | 只在番劇分頁實際顯示空結果時補查，已有卡片時保留原結果。 |
| 0.8.4-beta.5 · 本機測試 | 影片不見時暫停回首頁倒數，可用大陸線路重試一次。 |
| [0.8.4-beta.4 · 公開測試](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.4) | 一般影片加入自動選區。 |
| 0.8.4-beta.3 · 本機測試 | 將腳本核心、工具列與地區控制整合成單一擴充程式。 |
| 0.8.4-beta.1 · 本機測試 | 測試自動判斷地區及暫時切換 API 代理。尚未加入公開更新通道。 |
| [0.8.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.3-experimental.user.js) | 新增腳本管理器自動更新。0.8.2 及更早版本需先手動更新一次。 |
| [0.8.2](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.2-experimental.user.js) | 大陸番劇在播放器初始化時同步讀取清單。首次等候上限縮短至 4.8 秒，重試保留 9 秒。 |
| [0.8.1](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.1-experimental.user.js) | 新增從頭播放。遇到大陸番劇黑屏時會檢查播放進度和路線，限制自動重新整理次數。 |
| [0.8.0](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.0-experimental.user.js) | 更新至 BTR 2026.12.9.1，加入平滑切換畫質，將 NOVA 接管與地區選項整合進設定面板。 |
| [0.7.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.7.3-experimental.user.js) | 首次公開 NOVA，改善備用節點排序，避免慢速連線下的正常下載被過早中止，強化選單指令檢查。 |
| [2026.10.8.0-fork](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/bilibili-thread-ripper-stability-region-2026.10.8.0-fork.user.js) | NOVA 之前的分支，保留供回退使用，沒有 NOVA 接管。 |

<details>
<summary><strong>展開 0.1.0 至 0.7.0 的早期開發紀錄</strong></summary>

下列版本保留在開發紀錄中，沒有獨立公開安裝入口。早期的評估模組只提出建議，直到 0.7.0 才能由使用者選擇套用備援排序。

| 版本 | 當時解決的問題與變更 |
| --- | --- |
| **0.7.0** | 下載器開始逐次回報真實請求結果。新增預設關閉的「NOVA 接管」，只調整重試與備援節點的先後順序，保留每段原本的第一個節點。樣本不足或建議無效時沿用 BTR 順序。 |
| **0.6.3** | 修正 B 站在播放途中自行更換來源後，BTR 重新接手卻維持暫停的問題。保留使用者原本的播放或暫停意圖。 |
| **0.6.2** | 拖曳進度造成的等待不再計成網路卡頓，避免第二次起每次拖曳都要額外等待緩衝。真正的播放停頓仍會計入。 |
| **0.6.1** | 修正跳到片尾時，音訊與影片長度不同導致播放器一直等待的問題。修正播放完畢後重播只停在第一幀的情況。 |
| **0.6.0** | 加入被動請求觀察，區分取消、拒絕及傳輸失敗。切換播放器工作階段時清理舊紀錄，避免上一支影片影響下一支。 |
| **0.5.0** | 試作只保留已驗證 HTTP 206 分段的本機快取，尚未接入播放器。另修正診斷資料保存、緩衝評估和資源用量計算。 |
| **0.4.0** | 試算音訊優先順序、分段大小、備援請求與節點發送間隔。設定重複下載量及同時備援數量上限，低緩衝時優先讓播放器取得資料。 |
| **0.3.0** | 以音訊和影像都能連續播放的區間估算緩衝量。根據近期傳輸狀況試算 2.5 至 12 秒的起播目標，資料不足時不套用。 |
| **0.2.0** | 試算不同網路環境下的節點可靠度與完成時間，只在既有候選節點中排序，當時尚未接入下載器。 |
| **0.1.0** | 建立預設關閉的本機遙測、有限容量的事件紀錄與診斷畫面，並能以模擬資料重播測試。 |

0.7.1 和 0.7.2 是修正提案。0.7.3 採納部分內容，沒有另外發布這兩版。

</details>

[網頁版逐版說明、測試條件與工程紀錄](docs/nova/CHANGELOG.md#網頁版版本紀錄) · [上游 BTR 更新紀錄](CHANGELOG.md)

## 油猴版 0.8.3 快速開始

1. 在 Chrome、Edge 或 Firefox 安裝 [Tampermonkey](https://www.tampermonkey.net/)。若 Chrome 或 Edge 要求額外權限，請開啟「允許使用者指令碼」。
2. 點選 [安裝或更新 NOVA](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest.user.js)，在管理器內確認。若已安裝[原版 BTR](https://github.com/MrTangLuyao/Bilibili-thread-ripper)，請只啟用其中一份。
3. 重新整理 B 站影片頁，點畫面角落的粉紅色圓鈕開啟面板。「NOVA 接管」預設關閉。開啟後保留原本的第一個下載節點，在樣本足夠時調整備用節點順序。

<details>
<summary>查看網頁版操作示範</summary>

![網頁版設定面板與播放操作示範](docs/demo.gif)

</details>

### 如何使用 Region Companion 切換番劇地區

1. 裝好上方的網頁版腳本後，[下載 Companion ZIP](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-Region-Companion-2026.10.1.0.zip) 並解壓縮到固定位置。
2. 在網址列輸入 `chrome://extensions` 或 `edge://extensions`，開啟「開發人員模式」。按「載入未封裝項目」，選擇裡面直接看得到 `manifest.json` 的 **`region-companion`** 資料夾。
3. 重新整理 B 站番劇頁，點粉紅色圓鈕 → **地區解鎖** → **大陸** 或 **港澳台**。頁面會自動重新整理，播放後可再開面板查看路由狀態。

地區設定會影響同一瀏覽器設定檔的其他分頁。看完請選「**關閉**」解除代理。[查看面板截圖、代理範圍與疑難排解 →](region-companion/)

## 連線範圍與隱私

- **Android** 的地區代理只用於一般影片簡介、一般影片與番劇播放清單，登入、搜尋、更新及影音分段不使用此代理。詳見[手機版播放設定](android/#播放設定)。
- **擴充程式 0.8.4** 自動選區與搜尋補查會短暫代理同一設定檔的 `api.bilibili.com`，影片頁重試時短暫代理 `www.bilibili.com`。手動指定地區會持續代理這兩個主機，其他分頁也會受影響。影音 CDN 直連。
- **油猴版 0.8.3** 只在 `*.bilibili.com` 執行。選用 Companion 並固定地區後，`www.bilibili.com` 與 `api.bilibili.com` 的 HTTPS 連線都會經過第三方代理，影音 CDN 仍直連。詳見[開啟前的注意事項](docs/TUTORIAL.zh-TW.md#開啟前請先了解)。
- 代理服務由第三方營運，可見來源 IP、目的主機與連線時間，可能失效。使用者仍需具備對應的播放權限。
- 網頁版 NOVA 遙測預設關閉，開啟後只在本機瀏覽器保留紀錄。詳見[遙測與隱私](docs/nova/TELEMETRY-PRIVACY.md)。

## 網頁版開發

建置 0.8.6 擴充程式請使用[完整原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/BTR-NOVA-Extension-0.8.6-source.zip)，步驟見壓縮檔內的 `extension/README.md`。以下指令適用於儲存庫根目錄的油猴版。

本專案是 [MrTangLuyao/Bilibili-thread-ripper](https://github.com/MrTangLuyao/Bilibili-thread-ripper) 的獨立分支。網頁版沿用上游核心，直接調整下載器 `src/idm-downloader.js`，並在建置時核對其他核心檔案的雜湊值。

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

回報問題時，請在設定面板的「高级设置 → 功能 → 诊断信息」按「复制」，把內容貼到 issue。送出前請檢查內容，並遮蔽任何帳號資訊或私人連結。

## 授權

Android 版 PiliPlus NOVA 沿用 [GNU GPL v3](android/LICENSE)，[下載頁](android/) 提供完整對應原始碼。

網頁腳本採用 [MIT](LICENSE)。原作者 MrTangLuyao 與 Bilibili-thread-ripper 的貢獻者保有其著作權。

感謝原版貢獻者。

<img src="pics/contributors.svg" alt="贡献者">

本專案僅供學習與個人使用，與嗶哩嗶哩無關。使用時請遵守 B 站的服務條款與當地法律。
