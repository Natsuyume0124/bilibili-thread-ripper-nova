# PiliPlus NOVA · Android

**2.2.1.nova.2** · ARM64（arm64-v8a）· Android 7.0 以上 · 目標 Android 17

**[直接下載 APK（53.0 MiB）](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.2/PiliPlus-NOVA-2.2.1.nova.2-arm64-v8a.apk)** · [Release](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.2) · [下載對應原始碼（11.2 MiB）](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/android/PiliPlus-NOVA-2.2.1.nova.2-source.zip) · [SHA-256 校驗值](SHA256SUMS)

這是基於 [PiliPlus 海外加速版](https://github.com/lemonteaau/PiliPlus/tree/a30696f1d508506e56321c2133edc834be191b85) 的獨立 Android 應用程式。手機版沿用 PiliPlus 的版本編號，這一版已移植網頁版 NOVA 0.8.2 的番劇起播改動。

## 安裝與更新

1. 在 ARM64 Android 手機下載上方 APK，從下載清單點開。首次安裝選「安裝」，從 2.2.1.nova.1 升級時選「更新」，可保留設定。
2. 開啟 PiliPlus NOVA，前往「設定 → 音视频设置」。想忽略觀看進度時，打開「每支影片從頭播放」。此選項預設關閉，支援線上影片、番劇及離線影片。
3. 在同一頁查看「线程撕裂者：剧集加速 · NOVA 0.8.2」。未連上 Wi-Fi 時，「行動網路限制連線數」預設讓自動模式最多使用 16 條連線，可自行關閉。

若無法直接下載 APK，可改用 [ZIP 備份（23.6 MiB）](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/android/PiliPlus-NOVA-2.2.1.nova.2-arm64-v8a.zip)，解壓縮後再點開裡面的 APK。

套件識別碼為 **io.github.natsuyume0124.piliplus.nova**，版本碼為 **10002**。可與原版 PiliPlus 並存。手機版使用獨立簽章，請從本頁手動更新。

## 此版修正

- 修復上一版缺少 Flutter 外掛註冊的問題。啟動等待超過 18 秒時，App 會嘗試顯示當前初始化步驟。
- 番劇起播時並行載入播放清單與網路偏好。已取得指定畫質時，可在背景補取其他畫質。首次播放清單逾時為 4.8 秒，重試一次的期限為 9 秒。
- 換集時取消上一集的請求，忽略遲到的回覆。

手機版使用原生播放器，無須安裝 Tampermonkey。網頁版的 Region Companion 代理及直播加速未移植到 Android。受 DRM 保護或僅能試看的番劇不使用多連線加速。

## 驗證與原始碼

本版已在 Galaxy S25+（Android 17）確認可啟動。129 項自動化測試通過，另已檢查 APK 簽章、Flutter 外掛註冊及 8 個原生函式庫的 16 KB 對齊。不同裝置、網路和帳號的播放狀況仍可能不同。

- 簽署憑證 SHA-256 為 `7f5ba5a185e1fd6750f1886209b61dccbdde941b16a7a8fb75367e1b7548fcd2`。
- 此 Android 衍生版沿用 [GNU GPL v3](LICENSE)。完整對應原始碼見頁首 ZIP，解壓後請參閱 NOVA-ANDROID.md 的重建步驟與第三方授權說明。自行建置需使用自己的簽署金鑰。
- 回報問題時，請提供手機型號、Android 與 App 版本、重現步驟和畫面提示。請先遮蔽帳號及其他個人資料。
