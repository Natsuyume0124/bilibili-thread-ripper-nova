# NOVA 歷代版本紀錄

[專案首頁](../../README.md) · [Android 版本紀錄](#android-版本紀錄) · [網頁版版本紀錄](#網頁版版本紀錄) · [早期開發紀錄](#早期開發紀錄) · [工程紀錄原文](#nova-experimental-checkpoints)

標示「本機測試版」的版本用來說明功能演進，沒有公開下載檔。Android 和網頁版的更新通道彼此獨立。

## Android 版本紀錄

### 0.8.6 · Android 正式版 · 10015

改善高畫質影片的節點選擇、換網後重連及多段停傳時的備援排程。更新媒體通知圖示。換網後重設起播速度估計，連線名額不足時替換停住的副本。

[本版效能數據](0.8.6.md) · [下載與更新說明](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.6)

PiliPlus NOVA 採用獨立套件與簽章。從 0.8.4 開始，App 與網頁版採用相同的版本命名方式，兩邊各自發布。Android 更新時會檢查遞增的建置號碼，所以從 `nova.5`（10005）安裝 `0.8.4-beta.2`（10007）屬於升級。

### 0.8.5 · Android 正式版 · 10014

[發行說明](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.5) · [完整原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5/PiliPlus-NOVA-0.8.5-source.zip) · [SHA-256](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5/SHA256SUMS)

沿用 beta.2 的 Rust 高畫質引擎、行動網路與溫度限制、Wi-Fi 下一集預取。0.8.4 和 0.8.5-beta.2 均可透過 App 更新。若要切回舊引擎，請在播放頁「⋮」開啟「使用穩定版引擎」並重新載入影片。

### 0.8.5-beta.2 · Android Rust 高畫質加速

**公開測試版 · 10013**　[發行頁](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.5-beta.2) · [APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5-beta.2/PiliPlus-NOVA-0.8.5-beta.2-arm64-v8a.apk) · [完整原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5-beta.2/PiliPlus-NOVA-0.8.5-beta.2-source.zip) · [效能報告](PiliPlus-NOVA-0.8.5-beta.2-benchmark.md)

- 1080p 以上預設開啟智慧起播。Rust 依緩衝、播放倍速及節點速度調整分塊和備援，省電與溫度升高時減少連線。
- 預設開啟 Wi-Fi 預取。符合條件的直連播放在最後 30 秒預取下一集或分段開頭，最多 512 KiB，可在影音設定關閉。
- 播放異常時，在影片右上角「⋮」開啟「使用穩定版引擎」並重新載入，即可使用 0.8.4 的下載流程。這個開關不會改變更新通道。

### 0.8.4 · 一般影片和番劇分開選區

**正式版 · 10012**　[發行頁](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4) · [APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/PiliPlus-NOVA-0.8.4-arm64-v8a.apk) · [完整原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/PiliPlus-NOVA-0.8.4-source.zip) · [SHA-256](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/SHA256SUMS)

本版收錄通過驗收的 beta.6 功能，沿用同一套件名稱及簽章。0.8.4 測試版兩個更新通道都能升級，nova.5 或更早版本需手動覆蓋安裝一次。

| 測試版本 | 發布狀態 | 主要變更 |
| --- | --- | --- |
| beta.6 · 10011 | 本機測試 | 一般影片的作者、播放數和簡介跟隨播放地區。自動模式在查無影片時補查一次，切換地區會更新簡介，換片時取消舊請求。 |
| [beta.4 · 10009](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.4) | 公開測試 | 一般影片也能自動或手動選區。一般影片與番劇各自儲存偏好，避免誤用番劇的同季紀錄。 |
| beta.3 · 10008 | 本機測試 | 更新 NOVA 啟動圖示和關於頁，支援自選圖片、裁切及主畫面捷徑。 |

beta.5 只更新瀏覽器擴充程式。

### 0.8.4-beta.2 · 繁中介面與關於頁

**公開測試版 · 10007**　[發行頁](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.2) · [APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/PiliPlus-NOVA-0.8.4-beta.2-arm64-v8a.apk) · [對應原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/PiliPlus-NOVA-0.8.4-beta.2-source.zip) · [SHA-256](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/SHA256SUMS)

- 將 Flutter 介面語系切換為台灣繁體中文。首頁、播放器、搜尋、設定、下載及常用提示改用「影片」「畫質」「快取」等用語，影片標題、留言、彈幕和部分伺服器提示保留原文。
- 「設定 → 關於」顯示版本、建置號碼與測試版標記。可以複製版本資訊、檢查更新，或直接切換「接收測試版更新」。這個開關和「其他設定」共用同一筆偏好。
- 版本紀錄、下載和問題回報連到 NOVA 專案。另列 PiliPlus 上游版本、原始碼與開放原始碼授權。
- 151 項 Flutter 測試通過，包含窄螢幕、放大文字與更新選擇。已用 beta.1 更新程式下載並核對公開 APK，也已完成 **beta.1 → beta.2 實機 OTA**。未開啟測試通道時會略過這個版本。

### 0.8.4-beta.1 · 自動判斷番劇地區與測試版更新

**本機測試版 · 10006**　首次採用新版本號，功能已收錄於 beta.2。

- 「番劇地區解鎖」新增「自動判斷」。沒有可用紀錄時先直連，收到明確的地區限制才依序嘗試大陸、港澳台。一般連線逾時、登入、會員、付費、試看或 DRM 提示不會觸發新路線。
- 播放時間開始前進才記住成功的代理，依同一季和目前網路保留 24 小時。路線失效會回到直連，換網路後重新判斷。手動指定地區與關閉選項仍保留。
- 新增「接收測試版更新」，預設關閉。開啟後可收到較新的 GitHub 預發版。同版號正式版優先於 Beta，關閉開關也不會降版。

### 2.2.1.nova.5 · 手動選擇番劇地區

**正式版 · 10005**　[發行頁](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.5) · [APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/PiliPlus-NOVA-2.2.1.nova.5-arm64-v8a.apk) · [對應原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/PiliPlus-NOVA-2.2.1.nova.5-source.zip) · [SHA-256](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/SHA256SUMS)

- 番劇封面與播放頁右上角的「⋮」新增「番劇地區解鎖」。可選關閉、大陸或港澳台。按「套用並播放」重新取得當集清單，即使畫面只剩封面也能操作。
- 選擇會保留到下一集。App 只對番劇清單使用選定的第三方代理，影音分段、登入、搜尋與更新不走這條路線。與 App 系統代理衝突時會提示先關閉其中一項。
- 首次公開提供 nova.4 的 Rust 核心、播放頁快捷開關及 App 內更新。此版只接收正式版，加入 Beta 需先手動安裝較新的測試 APK。

### 2.2.1.nova.4 · Rust 下載核心與 OTA

**本機測試版 · 10004**

- 將分段大小、HTTP 請求、連線池、Range 回覆驗證、逾時及取消移至 Rust。Dart 繼續管理節點、並行數、備援和資料順序。可手動切回 Dart，啟用系統代理或無法載入原生程式庫時也會回到 Dart。
- 「每支影片從頭播放」移到播放頁的「⋮」。遇到番劇地區限制時，改為簡短提示，避免整份伺服器回覆蓋住畫面。
- 新增啟動時檢查 GitHub 正式版與手動檢查。下載後先核對大小與 SHA-256，接著核對套件、簽章及版本碼，再交給 Android 確認安裝。
- 本機模擬伺服器每組測量 10 次。重用播放代理時，無額外等待的吞吐量中位數由 91.70 提高至 120.15 MiB/s。每個請求增加 20 ms 等待後，由 51.32 提高至 51.72 MiB/s。這些數字只代表下載吞吐量，無法推算手機首幀時間。

### 2.2.1.nova.3 · 點開影片自動播放

**本機測試版 · 10003**

- 一般影片與番劇預設在進入播放頁後自動播放。曾手動關閉的使用者會保留原設定。
- 「播放器设置 → 自动播放」控制是否自動開始，「每支影片從頭播放」控制從哪個時間點開始。兩個選項可獨立使用。

### 2.2.1.nova.2 · 啟動修復與番劇起播

**首個公開 Android 正式版 · 10002**　[發行頁](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.2) · [APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.2/PiliPlus-NOVA-2.2.1.nova.2-arm64-v8a.apk) · [對應原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.2/PiliPlus-NOVA-2.2.1.nova.2-source.zip)

- 修正 Windows 建置時部分 Flutter 外掛未註冊，造成 App 停在圖示或空白畫面的問題。加入必要外掛檢查，初始化超過 18 秒時嘗試顯示目前步驟。
- 移植網頁版 0.8.2 的起播策略。網路偏好與當集播放清單同步載入，已有指定畫質時先播放，再補取其他畫質。
- 首次清單請求最多等 4.8 秒，逾時後再試一次，第二次最多等 9 秒。換集會取消舊請求，伺服器明確拒絕時不會當成逾時重試。

### 2.2.1.nova.1 · 首個 Android 測試版

**本機測試版 · 10001**

- 以 PiliPlus 為基礎，採用獨立名稱、套件識別碼和簽章，保留 Dart 分段下載與原生播放器。可與原版 PiliPlus 並存。
- 新增「每支影片從頭播放」。開啟後，新載入的一般影片、番劇和離線影片忽略續播進度，仍可手動拖曳。
- 行動網路的自動連線數限制在 8 至 16 條，Wi-Fi 上限為 64 條。手動模式不受此限制。另修正舊款樂播接收器的投放控制網址。

## 網頁版版本紀錄

### 0.8.6 · Edge／Chrome 正式版

改善高畫質起播、續播及拖曳，限制同時借用的救援名額。新增可延後或忽略的更新視窗，播放中不顯示。使用穩定版引擎的選項保留。油猴版維持 0.8.3。

[本版效能數據](0.8.6.md) · [下載與更新說明](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.6)

下面列出 NOVA 分支的變更。未封裝擴充程式需手動更新，油猴版由腳本管理器更新，Android 的「接收測試版更新」不會影響瀏覽器。需要回退時，請先關閉該腳本的自動更新，再安裝指定版本。

### 0.8.5 · Edge／Chrome 正式版 · 0.8.5.3

[發行說明](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.5) · [完整原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5/BTR-NOVA-Extension-0.8.5-source.zip) · [SHA-256](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5/SHA256SUMS)

沿用 beta.2 的 NOVA 起播、慢節點備援、分塊調度與繁中介面。正式版預設只提醒正式更新，已有設定保留。下載後覆蓋原資料夾，在瀏覽器的擴充功能頁重新載入，再重新整理 B 站。油猴版仍為 0.8.3。

### 0.8.5-beta.2 · NOVA 預設引擎與穩定版切換

**[下載 0.8.5-beta.2 擴充程式測試版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/extension-0.8.5-beta.2/BTR-NOVA-Extension-0.8.5-beta.2.zip)** · [原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/extension-0.8.5-beta.2/BTR-NOVA-Extension-0.8.5-beta.2-source.zip) · [測試版說明](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/extension-0.8.5-beta.2)

預設使用 NOVA。遇到黑畫面、卡頓或拖曳問題，可在工具列或頁內 BTR 設定開啟「使用穩定版引擎」，重新整理影片頁後生效。關閉即可切回 NOVA。

- 以本機 beta.1 的首幀優先、節點記憶、分頁協調與繁中介面為基礎，整合第二輪引擎測試的高畫質起播、節點救援與動態分塊。
- 改善 AV1 檔頭與索引間隔的相容性、番劇提早接手與續播取消。下一集開頭預取需另行開啟。
- 可選擇是否接收 GitHub 測試版提醒。未封裝擴充程式仍須手動下載與重新載入。
- 尚待更多 4K 拖曳、長片與弱網實測。這次不更新 Android 或油猴版。

### 0.8.4 · 獨立瀏覽器擴充程式

**正式版 · Edge／Chrome**　[下載 ZIP](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/BTR-NOVA-Extension-0.8.4.zip) · [安裝教學](../../extension/) · [完整原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/BTR-NOVA-Extension-0.8.4-source.zip)

整合 beta.6 驗收內容。瀏覽器內部版本號為 0.8.4.7，面板顯示 0.8.4。這個包已包含 Region Companion，舊版油猴通道維持 0.8.3。

| 測試版本 | 發布狀態 | 主要變更 |
| --- | --- | --- |
| beta.6 | 本機測試 | 自動模式在番劇搜尋空白時補查一次並顯示連結。切換搜尋詞後會捨棄舊結果。即使標籤數字為 0，只要原頁已有卡片就保留原結果。 |
| beta.5 | 本機測試 | 一般影片頁出現三秒回首頁倒數時，替使用者取消跳轉，提供單次重試及預設關閉的自動重試。支援繁簡中文網址。 |
| [beta.4](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.4) | 公開測試 | 自動模式支援一般影片和番劇，先直連，遇地區限制再切換，清單請求結束後釋放暫時代理。 |
| beta.3 | 本機測試 | 將 BTR、NOVA 設定和 Region Companion 整合為 Manifest V3 擴充程式。工具列可直接調整播放起點與地區。 |

### 0.8.4-beta.1 · 番劇自動判斷地區

**本機測試版**　尚未加入公開腳本更新通道。Android 的 0.8.4-beta.2 沒有同步發布網頁腳本。

- 配套的 Region Companion 新增「自動判斷」。先直連，明確收到地區限制時再嘗試大陸、港澳台。已成功播放的同一季可優先沿用路線 24 小時。
- 只在取得清單期間短暫切換 `api.bilibili.com`，完成或取消後即釋放。Chrome 的 HTTPS 代理規則以主機為單位，當下同一瀏覽器設定檔的其他分頁也可能受影響。
- 測試版建置檔與正式更新檔分開。Chrome 離線測試涵蓋直連受限、清單取得、釋放代理、取消舊請求及未建立播放器的情境。

### 0.8.3 · 腳本管理器自動更新

**公開實驗版**　[安裝 0.8.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.3-experimental.user.js) · [更新通道](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest.user.js)

- 新增固定的版本資訊檔與腳本下載網址。從 0.8.2 或更早版本手動更新一次後，開啟 Tampermonkey 的更新檢查即可接收後續公開版本。
- 一般建置會同步產生版本資訊檔和最新版腳本，指定輸出路徑或重建歷史版本時保留原本的更新檔。

### 0.8.2 · 縮短大陸番劇起播等待

**公開實驗版**　[安裝 0.8.2](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.2-experimental.user.js)

- 原生播放器核心初始化時，同步取得當集播放清單。若頁面已有可用清單就直接沿用。網址只改查詢參數時保留請求，確認換集才取消舊請求。
- 首次大陸番劇清單請求的期限從 9 秒縮短到 4.8 秒，重試仍保留 9 秒。慢速代理可能在首次回覆前就觸發重試。
- Chrome 模擬測試將核心延遲設為 1.4 秒、清單延遲設為 1.1 秒，播放器接手時間從約 2.6 秒降至 1.4 秒。實際顯示第一幀還會受到代理、CDN 和解碼影響。

### 0.8.1 · 從頭播放與黑屏復原

**公開實驗版**　[安裝 0.8.1](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.1-experimental.user.js)

- 新增「播放起點 → 每支影片從頭播放」，預設關閉。開啟後從下一支影片、下一個分 P 或下一集起生效，不刪除觀看紀錄，也不干擾手動拖曳、暫停及切換畫質。
- 切換地區後再確認 Companion 回覆，忽略已失效的回覆，並等候較晚出現的播放器核心。播放時間確實前進才視為起播成功。
- 大陸番劇在前景持續 15 秒沒有進度時，先確認路線，再視情況重新整理。每個分頁兩分鐘內最多一次，避免黑屏時反覆重整。

### 0.8.0 · 更新 BTR 核心與地區面板

**公開實驗版**　[安裝 0.8.0](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.0-experimental.user.js)

- 將底層更新至上游 BTR 2026.12.9.1，帶入新版設定面板、平滑切換畫質與重新接手播放器的修正。從 0.7.3 更新可保留 NOVA 設定。
- 將 NOVA 接管開關整合到設定面板。偵測到 Region Companion 後，顯示關閉、港澳台與大陸三種選項，切換時重新載入頁面。
- 建置時核對上游核心檔案。下載器額外提供嘗試紀錄與備援排序介面，未開啟接管時維持原有節點選擇。

### 0.7.3 · 首個公開 NOVA 版本

**公開實驗版**　[安裝 0.7.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.7.3-experimental.user.js)

- 改善備用節點評分。分開計算首批資料等待與傳輸速度，避免每段都重複試用曾回應、之後停止傳輸的節點。
- 加強選單指令來源與順序檢查，減少頁面腳本誤觸 NOVA 接管設定的可能。
- 0.7.1 與 0.7.2 是當時的修正提案，沒有獨立公開安裝檔。0.7.3 採納部分修正，捨棄將排隊時間算進 25 秒分段上限的做法，避免慢速連線的正常下載被中止。

### 早期開發紀錄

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

更早的 [2026.10.8.0-fork](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/bilibili-thread-ripper-stability-region-2026.10.8.0-fork.user.js) 是 NOVA 之前的分支底層，沒有 NOVA 接管功能。上游 BTR 的版本沿革另見[原版更新紀錄](../../CHANGELOG.md)。

---

## NOVA experimental checkpoints

## 0.8.3 Experimental — userscript manager updates

- Added fixed NOVA metadata and script URLs for userscript manager updates. Install once over 0.8.2 and enable update checks.
- The normal build emits a header-only metadata file and an identical copy of the versioned script. Custom output and historical rebuilds leave the update channel alone.
- [Install NOVA 0.8.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.3-experimental.user.js) · [Roll back to 0.8.2](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.2-experimental.user.js)
- SHA-256 of the 0.8.3 userscript is A328077AAC4CDDCBF801FA4B95F2296A74F882D596F73CB21F749EEC19512EAB.

## 0.8.2 Experimental — mainland episode startup

- Request the current manifest while the native player core initializes. Reuse embedded manifests, preserve in-flight requests on query changes and cancel stale requests on episode changes.
- Limit the first mainland episode manifest request to 4.8 seconds. Retries retain the 9-second timeout. A slow proxy may take longer than the first deadline.
- All 120 NOVA and Region tests, Companion tests, Chrome bundle tests and the new offline comparison passed. With a 1.4 s core delay and 1.1 s API delay, handoff took about 1.4 s versus 2.6 s in 0.8.1. The fixture measures player handoff. Live proxy and first-frame times remain unverified.
- [Install NOVA 0.8.2](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.2-experimental.user.js) · [Roll back to 0.8.1](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.1-experimental.user.js)
- SHA-256 of the 0.8.2 userscript is `bf6525810e6510ade1684e87ea377251fbfc34d1193336deeaec07dfb9f60dc4`.

## 0.8.1 Experimental — playback start and mainland episode recovery

- Added an opt-in start-from-zero setting to the managed BTR preferences. Apply it at first handoff and during initial native history seeks. Preserve same-route retakes, user seeks, pause and quality changes.
- Verify the Companion reply after switching regions. Ignore stale replies. Wait for late mainland episode cores and abort a pending initial manifest after 9 seconds so the regular backoff can retry. Confirm episode playback from advancing media time. After 15 seconds without startup progress, check the route again before one reload, limited to once per tab per two minutes.
- Kept the stock player sources sealed and the Companion unchanged. The floating-button regression now checks positions on consecutive frames within a time limit, with the original thresholds.
- Validation passed for 120 NOVA and Region tests, the Companion PAC tests, all 15 offline upstream test groups and the Chrome bundle tests. Browser coverage includes a delayed playback core, a hanging manifest, a missing player with a single reload, and an initial history seek to 00:43. These tests use local fixtures and a simulated Companion. No live proxy or subscriber session was used.
- [Install NOVA 0.8.1](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.1-experimental.user.js) · [Roll back to 0.8.0](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.0-experimental.user.js)
- SHA-256 of the 0.8.1 userscript is `72d3a4db045fd26c4bfbfaf6cdbb70c2a71215acc8fac0d792191cfd1310509d`.

## 0.8.0 Experimental — NOVA and Region unlock on upstream BTR 2026.12.9.1

- **New base.** Built on upstream MrTangLuyao/Bilibili-thread-ripper 2026.12.9.1 (commit 4509919, smooth quality switch) instead of our 2026.10.8.0 fork. Everything upstream changed since 0.9.4.3 comes along: the reworked settings panel, the smooth quality switch, its own retake limits and fixes.
- **One upstream file changed:** `src/idm-downloader.js`. It gains the attempt observer and route advisor NOVA needs (registered once, in the loading turn), with each attempt's role, kind and outcome; upstream's speed order is kept when no advisor is registered or it declines. Tests: `dev/nova/downloader-roles.test.js`.
- **The seal** (`src/nova/baseline-source-seals.json`) now records a hash of every other page file, the loader and `meta.json` at upstream tag 2026.12.9.1 (LF, no BOM); the build refuses to run if any of them differs. `node scripts/nova/build.mjs --reseal <tag>` writes it for a new tag.
- **Header:** name, namespace and storage namespace stay as in 0.7.x, so 0.8.0 updates 0.7.3 in place and keeps its settings. Upstream's `@icon`, `@updateURL` and `@downloadURL` are removed: the experimental build loads nothing remote and does not update itself.
- **NOVA in the panel:** the block "NOVA（實驗）" sits on the panel's first page, after 运行状态, greyed while BTR is off. Same switch and status line as 0.7.3. Upstream's 恢复默认设置 does not touch it.
- **Region unlock, reworked for the new base.** The Region Companion extension comes along unchanged. On the BTR side, `src/region/region-control.js` speaks the Companion's window-message protocol, and the panel gains "地區解鎖" (關閉／港澳台／大陸), hidden until the Companion answers and with the proxy scope stated: all HTTPS to www.bilibili.com and api.bilibili.com goes through the third-party proxy; other hosts and the video CDN stay direct. A change of region reloads the page, so Bilibili's own page and BTR's normal takeover fetch through the route; the first playback through it reports the route healthy. Upstream's files stay unchanged. Not ported: 0.7.x's own player for a page whose native player never appears under a region route; that depended on the old page hook.
- **Our stability fixes, checked against upstream one by one:**
  - storage write never answered: upstream's page side does not queue writes; a probe with an unanswered write shows the next write answered. Not needed.
  - one-fatal latch and `committedOwnerKept`: upstream's smooth switch changes quality inside the playing session, and `fatal()` ignores a session that is no longer current. Not needed.
  - takeover breaker: upstream retries a failed takeover three times with 4/8/16 s pauses, then leaves Bilibili's player. Not ported.
  - playing after Bilibili's own source change: upstream fixed it its own way (#65). Not needed.
  - a seek's wait counted as a stall: upstream only reports that count. Not needed.
  - a node that answered counting as measured: the regression it fixed was our own; upstream never had it.
  - a seek into the last seconds: `dev/native-mse-test.js` no longer calls `play()` again while the end plays, as a viewer would not; upstream's player still reaches the end with avc, av1 and hevc. Not needed.
  - replaying an ended video: upstream resumes a restart from an ended video itself (read in the code, not tested separately).
- **Fixed in the port:** a `"use strict"` in the region module made the whole bundle a syntax error; a test now compiles the bundle. Text inserted by the build is inserted literally.
- **Tests:** `node --test dev/nova/*.test.js dev/region/*.test.js` 112/112; `dev/region-companion-test.js` PASS; upstream's `node dev/run-tests.js` all pass with `BTR_CHROME_PATH` set to the installed Chrome, real video included. Without it, upstream's runner uses Playwright's own Chromium, which is not installed here: six browser tests failed for that reason only. The 0.7.3 tests under `dev/repair/` belonged to the old player and do not come along.
- **Checked in Chrome on bilibili.com** (Tampermonkey 5.5.1, installed over 0.7.3, signed in, muted): BTR took over (MSE); the page sees no `GM`, menu command, manager bridge, NOVA panel view or Region control; the panel shows "v0.8.0-experimental · BTR 2026.12.9.1" and the NOVA block on its first page with the takeover still on from 0.7.3; the Region block stays hidden without the Companion. `click()`, a dispatched composed click and a synthetic `change` left the switch as it was; a real click turned it off, the choice held across a reload, and a real click turned it on again. `player.requestQuality(80)` from 4K kept the same element and media source with no pause or `waiting` event, and playback went on. Not checked: the Region route itself, which needs the Companion loaded.
- Candidate SHA-256: `94a0564bcb2fe0dbea7b47a3fdd835ac2d35c65f098f4a5d87a2b45feb1dfa69` (two builds byte-identical).

## 0.7.3 Experimental — an outside review adopted in part, and the takeover switch secured

- Built on 0.7.0. ChatGPT reviewed 0.7.0 and proposed 0.7.1/0.7.2. Its repairs were read one by one; most are adopted (root CHANGELOG lists them). Its tests come along in `dev/repair/`.
- **Not adopted: the 25 s budget per range.** It counted time spent queued and failed ranges still downloading at full link speed; through the player's fatal path that ended playback. In `dev/range-queue-check.js` (ten 3 MiB ranges sharing 1200 KB/s) 0.7.2 failed 2 of 7 at 25 s; 0.7.3 completes all ten. Its three tests are left out.
- **Not adopted: N3–N7 runtime pruning.** They stay as in 0.7.0.
- **N1 takes the review's rules:** an "unknown" network group, backup roles, body-time goodput on at least 48 KiB, per-route sample counts, unmeasured routes as barriers, a route that only failed moved back only.
- **Fixed in the port:** keeping speed and first-byte freshness apart made a node that answered and then stalled count as never tried; it was explored in every segment (simulated "one node stops", ×0.90 against 0.7.0). It counts as tried again (×1.00).
- **Menu commands.** 0.7.0 sent a nonce a page could read; 0.7.2 proposed WebCrypto signatures that delay BTR's start. 0.7.3 signs each command with HMAC-SHA256 under a per-load key and a rising sequence number, in synchronous plain JavaScript (`src/nova/command-mac.js`, RFC 4231 checked), embedded in the page code and the manager.
- **The takeover switch in BTR's settings panel.** "NOVA 接管（實驗）" sits under live acceleration, with one line of state: off, on and waiting, or how many pieces' backup order it changed and the most common reason it did not. The manager handles the click: a capture-phase listener added at document-start acts only on a trusted click whose composed path starts at the switch, with event and input accessors captured at load, and then does what the menu item does. The panel only reads the state. Checked in Chrome on bilibili.com with the installed build: a real click turned the takeover off and on, and the choice held across a reload; `input.click()`, a dispatched composed `MouseEvent` and a synthetic `change` changed nothing, and the box returned to the real state within a second. Limit: a page could place its own element under the user's pointer to collect a real click; that can only toggle the takeover, and the panel shows the result. Tests: `dev/nova/panel-switch.test.js`.
- **Two independent reviews (subagents, read-only) of 0.7.3, and what they changed.** A page script could turn the takeover switch on:
  - by calling `installPageBridge` again with its own root and key, adopting the real session from the page's global object (0.7.0 too);
  - by patching `Set.prototype.has`, so `controlledMode` passed as a shadow flag;
  - by capturing the setter from a patched `WeakMap` if the session were created after page scripts;
  - by defining `Object.prototype.then` in time to substitute its own WebCrypto key.
  - It could also switch an enabled takeover off by patching `Object.hasOwn`, and, on the deferred path, make the session writable by replacing `Object.freeze`.
  - Now the bridge installs once and keeps its own session and setter in its closure; flags are compared with `===`; `hasOwn` and `freeze` are captured at load; no WebCrypto or promise is involved. Each case has a test in `dev/nova/page-bridge-attack.test.js` that fails on the earlier code.
  - Also fixed: the one-fatal latch could stop a player whose committed session still played after a provisional replacement failed; a write the extension never answered held every later write.
  - Left, documented: a page can hold back a command it sees; it can toggle N9's local telemetry through the published session; while takeover is on it can steer backup order by patching array built-ins, no more than patching `fetch` already allows. Unverified: before the first commit a `seeking` event may overwrite a region-restore start position.
- **Simulated download benchmark**, median of 5:
  - Switch off, 0.7.0 vs 0.7.3: ×0.95–1.03 over 11 scenarios; the two lowest rerun with 9 runs: cap-2 ×1.00 (control ×1.00), pool-3 ×1.00.
  - 0.7.3 switch off vs on: ×0.94–1.05; pool-4 ×1.05 (0.7.0: ×1.48), confirmed with 9 runs; pool-3 ×1.00 with 9 runs. The stricter N1 rules keep unmeasured nodes in place, which removed most of 0.7.0's spreading gain in pool-4. Unmeasured: Compat no longer marking every range as startup.
  - These are simulations.
- Tests: `node --test dev/nova/*.test.js dev/repair/*.test.js dev/visible-handoff-repair-test.js` 169/169 (not run by `npm test`); `dev/optimization-test.js` 32/32; `npm test` deterministic 15/15, browser PASS, real-video PASS (run at 9192cc2; later changes touch only the NOVA build: `feature-flags.js`, `legacy-adapter.js`, `scripts/nova/build.mjs`).
- Candidate SHA-256: `896954c80e28fd469cbcb3ef81fef35ad7e2c2e54b1930f3d091838205069ab5` (two builds byte-identical).

## 0.7.0 Experimental — NOVA connected, with a takeover switch

- Built on 0.6.3.
- **The downloader reports its attempts.** Each network attempt sends one frozen record of scalars and the host to one observer, registered before any page script runs.
  - The record names the downloader (one per player) and the attempt, so nothing is inferred from URLs, timing or callback order.
  - This resolves RT-P1-02 (`BLOCKED_NEEDS_BASELINE_HOOK`), the reason 0.6.0 left transport attribution unavailable.
- **What learns from it.**
  - N9 keeps route-aliased `network_sample` events, while N9 is on.
  - N1 learns route order per request class and network type.
  - N2 learns delivery times and forecasts the playable buffer from the page's video element. Its forecast is uncalibrated and shown only.
  - Diagnostics show per-route and per-role means, N1's agreement with the route BTR used, and the switch's counts.
- **The takeover switch**, in the userscript menu as 「NOVA 接管（實驗）：開啟／關閉」, off by default and saved under its own key.
  - While on, N1 orders the addresses a piece tries after its first: where a hedge copy and a retry go next.
  - The first address stays the node the piece was assigned by speed, so pieces still spread over hosts.
  - The downloader uses the answer only when it is an exact reordering of what it asked about. Anything else, an error, a cold start, another player's generation or an unknown network type keeps BTR's own order.
  - Learning runs while N9 or the switch is on. With both off, everything learned is forgotten.
- **What is not connected, and why.**
  - N3 raises the startup target only on a calibrated stall probability. N2 cannot give one, so under takeover it would always return BTR's target.
  - N4 sizes pieces for 50–300 ms of transfer. BTR sizes them for about 0.6 s, because round trips dominate on slow routes.
  - N5 hedges more strictly than BTR: no copy on "no bytes yet" or a stalled transfer. Taking over would mean fewer rescues.
  - N7 can only add delay.
  - N6 would store video on disk; left off.
  - N8 has no code.
- `src/idm-downloader.js` joins the build's list of sealed files that may differ from the 0.5.0 commit.
- **Independent review, and what it changed.** A reviewer that had not written the code read both commits. It found no change to downloading with the switch off. Fixed:
  - **A page script could control the switch.**
    - The page-reachable session exposed the takeover setter, the manager's command event was accepted from anyone, and the transport bridge sat on the page's global object, where a second `connect()` took over the records and the advice.
    - Now:
      - The setter is private to the userscript.
      - The bridge is handed over in the page code's own scope.
      - `connect()` works once.
      - Every menu command carries a nonce made at each page load, which the loader writes into the page code it injects.
  - **The advisor's answer was read outside the downloader's guard.** An answer whose `length` threw failed the whole download; one that changed while read could repeat an address. The answer is now copied once inside the guard, and only the copy is checked and used.
  - **The hooks were open to page scripts, in the BTR build too.** Registration now closes once the script that loads the downloader has run, so only NOVA, which registers in that same turn, can register.
  - **N1 learned failures from first tries only**, while BTR reacts to every failure. A timeout, a rejected fetch or a 5xx now counts for its route whichever copy met it.
  - **Retries were labelled as first tries.** The first copy of a later pair or round is now `retry`. It gives N1 timing but is not a first-try success, and N2 does not take it.
- **Left as they are, from the review:**
  - With two players alive at once, the newer one's first record resets what N1 learned. BTR stops the old player before it creates a new one, so this cannot happen today, and it would fall back to BTR's order.
  - "Clear current local trace" also resets N1 and N2.
  - The route alias map stops at 999 hosts per page.
- **Simulated download benchmark** (`dev/download-benchmark.js`, new `BTR_BENCH_NOVA_TAKEOVER=1`), same 0.7.0 code, switch off vs on, median of 5:
  - 10 of 11 scenarios: ×0.98–1.07, within run-to-run spread.
  - "pool-4" (eight nodes of equal speed sharing their bandwidth among their requests, 8 threads): ×1.54. Rerun with 7 runs a side: off vs off ×1.00, off vs on ×1.51. Busy nodes went from 1.9 to 3.1, and the worst segment from 3.7 s to 2.2 s. BTR sends every hedge to the node it measured fastest; among nodes of nearly equal speed, N1's sampling spreads them.
  - These are simulations. Whether real CDN nodes share bandwidth this way is not known.
  - With the switch off, against 0.6.3's downloader: ×0.98–1.11, within spread.
  - After the review repairs (N1 now also learns from failed hedges), rerun with 5 runs a side: pool-4 ×1.48, the other ten ×0.97–1.05.
- Candidate SHA-256: `84fa0dd051538c0c6ed520b52edcbcd46226bd28f60a8f77d0d7de225711c9aa` (two builds byte-identical).
- Test results:
  - NOVA node tests 88/88 (including the end-to-end test), `dev/optimization-test.js` 32/32;
  - `npm test`: deterministic 15/15, browser PASS, real-video PASS.

## 0.6.3 Experimental — a retake after Bilibili's own source change keeps playing

- Built on 0.6.2. NOVA modules, flags and storage are unchanged.
- **The bug.** Bilibili's player sometimes installs a new source while BTR plays. In signed-in Chrome at 4K it happened once in two runs of eight seeks.
  - BTR then releases the video and takes it over again.
  - By the time the change is seen, the new source's load has already paused the element without a pause event. The stopped player read as paused, so the retake stayed paused, and every later seek did too.
- **The fix.**
  - The player keeps whether the element played as of its last play or pause event, and reports the viewer's intent from before the reset with the source change.
  - The page hook resumes the retake from it.
  - A pause by the viewer still keeps the video paused.
- `src/page-hook.js` joins `src/native-mse-player.js` on the build's list of sealed files that may differ from the 0.5.0 commit.
- **Tests.**
  - `dev/native-handoff-test.js` 18b checks what the player reports, both when playing and after the viewer's pause.
  - `dev/source-change-retake-test.html` checks that the retake resumes.
  - Both failed before the fix.
- Candidate SHA-256: `24e5215c132f2caab5ee445524247ecf2822253df048cb0f11a527db9852ea26` (two builds byte-identical).
- Test results:
  - NOVA node tests 77/77, native handoff 171/171;
  - `npm test`: deterministic 15/15, browser PASS, real-video PASS.
- **Installed in signed-in Chrome** at 4K60 AVC, BV15r1kz5Eod p=3:
  - All eight out-of-buffer seeks resumed, in 0.5–2.6 s, median about 2.3 s.
  - Bilibili did not replace the source in this run, so the retake path was covered only by the tests above.
  - A pause by the viewer before a seek kept the video paused at the target, and play then resumed it.
  - In an earlier run on a failing network, a seek waited with nothing buffered and the intent to play kept. That run is not counted.

## 0.6.2 Experimental — a seek's own wait is not a stall

- Built on 0.6.1. NOVA modules, flags and storage are unchanged.
- The waiting a seek causes is no longer counted as a stall.
  - Each seek used to add one.
  - From the second seek on, the session took the network for unstable and waited for 10 seconds of buffer instead of 6.
  - Measured in signed-in Chrome at 4K60 AVC with 5-second segments, later out-of-buffer seeks resumed with 12–19 s buffered, after 2.4–3.4 s.
  - A real stall, with no seek asked for or in progress, still counts.
  - After installing 0.6.2 in the same Chrome, the counter stayed at 0 over eight seeks.
    - Out-of-buffer seeks took 1.9–3.6 s, median about 2.5 s.
    - Under 0.6.1 they took 2.0–3.5 s, median about 2.8 s.
    - The gain is small. What remains is downloading the target's 5-second segment, about 1.1–1.4 s, then decoding forward from its keyframe in software.
- Seen once in two runs and not changed here: Bilibili replaced the video source during a seek. BTR took the video over again, but paused, because the viewer's intent to play was read after the element had already reset.
- `dev/buffer-window-test.js` now fires `waiting` during and right after a seek, and once with no seek. It failed before the fix.
- Candidate SHA-256: `24251ec67bea099bec1662cad09cf977cea87b7abc855778fa6789c817ecee4c` (two builds byte-identical).
- Test results:
  - NOVA node tests 77/77;
  - `npm test`: deterministic 15/15, browser PASS, real-video PASS.

## 0.6.1 Experimental — 0.6.0 with the playback end and replay repairs

- Built on 0.6.0. NOVA modules, flags and storage are unchanged.
- A seek into the last seconds of a playing video no longer leaves it paused there for good. The wait for buffer compared the shorter track with the duration, which follows the longer track.
- A video that ended and is sent back to its start plays again instead of stopping on the first frame.
- The NOVA build still checks every sealed file against the 0.5.0 commit that pins it. Only `src/native-mse-player.js` may now differ from it.
- Brings over the browser-test fixture repairs, so the browser and real-video groups run.
- Candidate SHA-256: `bdbbcb10d69e97257429017ab75e3f7df310aeae65ea56775ff424e9633137f6` (two builds byte-identical).
- Test results:
  - NOVA node tests 77/77;
  - `npm test`: deterministic 15/15, browser PASS, real-video 7/7 PASS.

## 0.6.0 Experimental — passive actual-request observer and F11–F13 recovery

- Restored a passive resolver/downloader observer before native player modules capture the frozen baseline factories. N1/N9 receive only baseline actual-request outcomes; N1 stays OFF and proposals are never applied.
- F11: preserved resolver/downloader return and throw behavior, retained `null` transfer IDs when no page callback exists, snapshotted provenance before caller mutation, and cleared terminal transfer state before forwarding or rethrowing callbacks.
- F12: hardened N1's own sample API: generic aborts require hedge-copy provenance, HTTP 429 remains `rate_limited`, every other HTTP 4xx is `http_refused`, and timeout/network/5xx failure labels require matching evidence. Hedge successes remain separate from primary Bayesian reliability.
- F13: followed existing successful baseline `newSession()` and downloader-owner boundaries without invoking `newSession()` independently. Generation rotation clears route aliases, transfer evidence, and N1 history; late callbacks fail closed.
- Privacy state retains no signed URL, query, BVID/CID, cookies, token/authorization material, or ETag. Route identities are bounded session-local aliases; N9 remains independent.
- Added deterministic observer, route-taxonomy, callback, generation, privacy, passivity, and build-order regressions. Browser and real-Bilibili groups remain NOT RUN; no QoE improvement is claimed. P0/P1 reviewer findings remain a fail-closed gate.

## 0.5.0 Experimental — N6 verified cache and Senior Review repairs

- Retained the standalone, opt-in N6 OPFS cache for verified HTTP 206 ranges; it remains disconnected from downloader and MSE paths.
- F01: N9 requires a primitive route ID string, rejects caller-owned mutable references, freezes stored events, and retains bounded privacy-filtered accounting.
- F02/F04: N2 rejects coerced position/alignment/generation values before deterministic assessment and handles legal 64-range inputs without internal-limit exceptions.
- F03: N2 empirical success-duration history is reported only as an uncalibrated proxy; `pStallWithinH` stays null, sampling precision is separate, and N3 cannot raise from it.
- F05: N3 output expiry is capped by its source forecast expiry.
- F06: disabled N1 rejects samples and clears retained evidence when disabled.
- F08: N7 measurement age and generation changes never free active reservations; only completion or confirmed cancellation settles them, and global/per-route accounting remains visible.
- F09: N4 generation and numeric ownership inputs are strict; fractional generations and coercible values fail closed.
- Strategy contract revisions: N2/N3 `0.3.1`, N4/N7 `0.4.1`.
- F07: CodeGraph revision attestation remains unverified; no writer-owned indexed commit is exposed by the available CodeGraph tool. The checkpoint records this limitation explicitly.
- The independent Sol probes are preserved both before and after repair. Browser/userscript-manager and real-video groups remain NOT RUN; the original 8.0 baseline is unchanged and Stable publication is prohibited.

## 0.4.0 Experimental — N4/N5/N7 shadow transport policies

- Added a deadline/age/audio-aware N4 priority and bounded fragment-size proposal. It never returns or mutates an in-flight Range.
- Added N5 hedge/serial-failover proposals with a 2 MiB hard duplicate-byte budget, one hedge per segment, two concurrent hedges, and separate cancellation/refusal handling.
- Added N7 route-isolated in-flight accounting and up to 250 ms application-layer pacing hints, with immediate baseline yield for low buffer, audio starvation, or urgent deadlines.
- Candidate SHA-256: `7fb6365edddbba5a5c68642d218b5ec1045b51321e417a28660dba42a819c61e` (two builds were byte-identical).
- Contract tests: 39/39 PASS; shared-core 11/11 PASS; deterministic BTR regression 15/15 PASS. Browser and real-video groups remain NOT RUN in this environment.

## 0.3.0 Experimental — N2/N3 shadow contracts

- Added contiguous audio/video common-buffer coverage and an ECT-scoped empirical delivery-risk upper bound with explicit uncertainty and unknown-state fallbacks.
- Added a short-lived N3 startup target proposal that accepts only a fresh, same-generation N2 forecast, requires both track readiness and native play intent, and stays in the 2.5–12 second range.
- Candidate build SHA-256: `a7a86ff8f4ef1d9c56139b65e02ed60fdc64b27c624cfc225292851350216b92`.
- Contract tests: 28/28 PASS; BTR deterministic regression groups: 15/15 PASS. Browser groups and real-video test remain NOT RUN.

## 0.2.0 Experimental — N1 shadow route proposals

- Added an isolated ECT/contextual route proposal API with jitter-aware completion scoring, bounded Bayesian reliability, frozen per-round Thompson samples, and one guarded exploration slot.
- Route proposals only contain IDs from caller-supplied approved candidates. No downloader/resolver adapter is connected.
- Contract tests: 17/17 PASS; candidate builds repeated byte-identically.

## 0.1.0 Experimental — N9 local telemetry

- Added opt-in local-only N9 observation, bounded privacy-filtered traces, a small local diagnostics view, and deterministic synthetic trace replay.
- Candidate default flags are OFF; no install, signing, release, or Stable promotion was performed.
- Contract tests: 8/8 PASS; BTR deterministic regression groups: 15/15 PASS. Browser groups and real-video test were NOT RUN.
