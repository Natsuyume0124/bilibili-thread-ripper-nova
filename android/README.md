# PiliPlus NOVA · Android

[專案首頁](../README.md) · [Android 歷代更新](../docs/nova/CHANGELOG.md#android-版本紀錄) · [回報問題](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/issues)

PiliPlus NOVA 是基於 [PiliPlus](https://github.com/lemonteaau/PiliPlus/tree/a30696f1d508506e56321c2133edc834be191b85) 的獨立 Android App，使用原生播放器。支援 ARM64（arm64-v8a）、Android 7.0 以上，目標為 Android 17。手機上不用安裝瀏覽器腳本或 Companion。

## 選擇版本

| 通道 | APK | 建置號碼 | 功能差異 |
| --- | --- | ---: | --- |
| 正式版 | [2.2.1.nova.5](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/PiliPlus-NOVA-2.2.1.nova.5-arm64-v8a.apk) | 10005 | Rust 分段下載、從頭播放、手動選擇番劇地區、正式版 OTA |
| 公開測試版 | [0.8.4-beta.2](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/PiliPlus-NOVA-0.8.4-beta.2-arm64-v8a.apk) | 10007 | 包含正式版功能，另有繁中介面、自動判斷地區、新版「關於」和測試版 OTA |

**第一次安裝**請選擇上方一個 APK。已安裝同簽章舊版的使用者可以直接覆蓋更新，保留設定。兩個通道使用相同的套件識別碼 `io.github.natsuyume0124.piliplus.nova`，可與原版 PiliPlus 並存。

## 安裝與更新

| 目前版本 | 如何升級 |
| --- | --- |
| nova.1 至 nova.3 | 手動安裝較新的 APK。 |
| nova.4 | 到「设置 → 关于」點「当前版本」，可升級到 nova.5。 |
| nova.5 | 只檢查正式版。如要試用繁中介面，請手動安裝一次 [beta.2 APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/PiliPlus-NOVA-0.8.4-beta.2-arm64-v8a.apk)。 |
| 0.8.4-beta.1 | 到「设置 → 其它设置」開啟「接收測試版更新」。也可到「关于」點「当前版本」手動檢查。 |
| 0.8.4-beta.2 | 到「設定 → 關於」點「檢查更新」。同頁可切換「接收測試版更新」，也能從「其他設定」變更。 |

### OTA 怎麼運作

1. 「自動檢查 NOVA 更新」控制啟動時是否檢查。「接收測試版更新」控制是否納入 GitHub 預發版，預設關閉。
2. 確認下載後，App 會核對檔案大小、SHA-256、套件名稱、簽章與版本碼。首次安裝更新時，Android 可能要求允許這個來源。
3. 在 Android 安裝畫面確認更新，再回到「關於」檢查版本。**beta.1 → beta.2 已完成實機 OTA**，更新後應顯示 `0.8.4-beta.2 · 10007`。

關閉測試版更新會保留已安裝的版本，往後只提示較新的正式版。若沒有更新提示，請先核對目前版本與通道。已安裝 beta.2 的裝置不會重複收到同一版。

如果無法直接下載 APK，可下載 [nova.5 備份 ZIP](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/android/PiliPlus-NOVA-2.2.1.nova.5-arm64-v8a.zip) 或 [beta.2 備份 ZIP](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/android-0.8.4-beta.2/android/PiliPlus-NOVA-0.8.4-beta.2-arm64-v8a.zip)，解壓縮後再安裝裡面的 APK。

## 播放設定

- **從頭播放**　在播放頁點「⋮ → 每支影片從頭播放」。開啟時目前影片會回到片頭，之後忽略續播進度。「播放器設定 → 自動播放」則決定是否自動開始播放。
- **下載核心**　在「影音設定」（nova.5 顯示「音视频设置」）可切換「BTR 使用 Rust 下載核心」，下一次載入影片生效。啟用系統代理或無法載入 Rust 程式庫時會改用 Dart。DRM 與試看內容不使用多連線加速。
- **手動地區**　在番劇封面或播放頁點「⋮ → 番劇地區解鎖」，選擇關閉、大陸或港澳台，按「套用並播放」重新取得當集清單。設定預設關閉，會記住手動選擇。
- **自動判斷**　測試版可在同一選單開啟。先直連，遇明確的地區限制再試大陸和港澳台。確認播放時間前進後，會記住同季的可用路線 24 小時。切換網路或路線失效時重新判斷。

> [!NOTE]
> 地區功能只對番劇播放清單使用第三方代理 paymentwiser.com。代理可見來源 IP、目的主機和連線時間。服務未授權本專案，可能失效。登入、搜尋、更新及影音分段不使用這個代理，會員與付費等播放權限仍然適用。

## 驗證與原始碼

| 版本 | 發行說明 | 對應原始碼 | 校驗檔 |
| --- | --- | --- | --- |
| 0.8.4-beta.2 | [公開測試版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.2) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/PiliPlus-NOVA-0.8.4-beta.2-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/SHA256SUMS) |
| 2.2.1.nova.5 | [正式版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.5) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/PiliPlus-NOVA-2.2.1.nova.5-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/SHA256SUMS) |

下載完整原始碼時，請選擇上表的 **source.zip**。解壓後參閱 `NOVA-ANDROID.md` 的重建步驟與第三方授權說明。Android 衍生版沿用 [GNU GPL v3](LICENSE)，自行建置需使用自己的簽署金鑰。

本專案發行的 NOVA APK 使用下列簽署憑證指紋（SHA-256），各版 APK 自身的檔案雜湊請查上表的校驗檔。

```text
7f5ba5a185e1fd6750f1886209b61dccbdde941b16a7a8fb75367e1b7548fcd2
```

回報問題時，請提供手機型號、Android 與 App 版本、重現步驟和畫面提示。請先遮蔽帳號、私人連結及其他個人資料。
