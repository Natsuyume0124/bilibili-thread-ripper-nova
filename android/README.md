# PiliPlus NOVA · Android

**2.2.1.nova.5** · ARM64（arm64-v8a）· Android 7.0 以上 · 目標 Android 17

**[直接下載 APK（55.6 MiB）](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/PiliPlus-NOVA-2.2.1.nova.5-arm64-v8a.apk)** · [Release](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.5) · [下載對應原始碼（11.3 MiB）](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/android/PiliPlus-NOVA-2.2.1.nova.5-source.zip) · [SHA-256 校驗值](SHA256SUMS)

這是基於 [PiliPlus 海外加速版](https://github.com/lemonteaau/PiliPlus/tree/a30696f1d508506e56321c2133edc834be191b85) 的獨立 Android 應用程式。手機版使用原生播放器，不需要安裝瀏覽器擴充功能。

## 安裝與更新

- **已安裝 nova.4** 的使用者可直接測 OTA。開啟 App，或前往「設定 → 關於」點「当前版本」，確認提示顯示 2.2.1.nova.5 再按「下載更新」。App 會核對檔案大小、SHA-256、套件名稱、簽章與版本碼，再開啟 Android 安裝畫面。首次更新可能需要允許 PiliPlus NOVA 安裝應用程式。完成後回到「当前版本」核對版本號。
- **首次安裝或使用更舊版本** 的使用者請下載上方 APK。若已安裝同簽章舊版，請直接覆蓋更新以保留設定。
- 若無法直接下載 APK，可改用 [ZIP 備份（24.8 MiB）](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/android/PiliPlus-NOVA-2.2.1.nova.5-arm64-v8a.zip)，解壓縮後再點開裡面的 APK。

套件識別碼為 **io.github.natsuyume0124.piliplus.nova**，版本碼為 **10005**。可與原版 PiliPlus 並存。

## 播放設定

- 在播放頁的「⋮」開啟「每支影片從頭播放」。目前影片會回到片頭，往後忽略續播進度。自動播放預設開啟，已儲存的選擇會保留。
- 「音视频设置」的「BTR 使用 Rust 下載核心」預設開啟，可切換回 Dart，下一次載入影片時生效。DRM 及試看內容不使用多連線加速。
- 番劇封面或播放頁點「⋮ → 番劇地區解鎖」，可選關閉、大陸或港澳台。按「套用並播放」後會重新取得播放清單。此設定預設關閉，會記住你的選擇。
- 地區功能只對番劇播放清單使用第三方代理 paymentwiser.com。代理可見來源 IP、連線主機和時間。服務未授權本專案，可能失效。一般影片、搜尋、登入及影音分段不使用這個代理，會員、付費與播放權限限制仍然適用。

## 驗證與原始碼

本版通過 143 項 Flutter 測試，已檢查 APK 簽章、Flutter 外掛註冊及 9 個原生函式庫的 16 KB 對齊。地區功能以本機模擬代理測試，實機升級與實際番劇播放仍待驗證。

- 簽署憑證 SHA-256 為 `7f5ba5a185e1fd6750f1886209b61dccbdde941b16a7a8fb75367e1b7548fcd2`。
- 此 Android 衍生版沿用 [GNU GPL v3](LICENSE)。完整對應原始碼見頁首 ZIP，解壓後請參閱 NOVA-ANDROID.md 的重建步驟與第三方授權說明。自行建置需使用自己的簽署金鑰。
- 回報問題時，請提供手機型號、Android 與 App 版本、重現步驟和畫面提示。請先遮蔽帳號及其他個人資料。
