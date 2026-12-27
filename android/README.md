# PiliPlus NOVA · Android 0.8.6

**[下載正式版 ARM64 APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/PiliPlus-NOVA-0.8.6-arm64-v8a.apk)** · [發行說明](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.6) · [歷代變更](../docs/nova/CHANGELOG.md#android-版本紀錄) · [回到首頁](../)

Android 7.0 以上、ARM64，套件名稱 `io.github.natsuyume0124.piliplus.nova`，正式版建置號碼 **10014**。App 可獨立運作。

## 0.8.6 正式版 · 10015

改善高畫質影片的節點選擇、換網後重連及多段停傳時的備援排程。更新媒體通知圖示。

此版針對 Android ARM64 發布，使用原正式版簽章，可直接從 0.8.5 升級。

新版預設啟用 Rust 高畫質調度與 Wi-Fi 預取。在「影音設定」可分開關閉。播放異常時，在影片右上角「⋮」開啟「使用穩定版引擎」並重新載入，即可使用 0.8.4 的下載流程。這個開關不會改變更新通道。

## 安裝與更新

| 目前版本 | 如何升級 |
| --- | --- |
| 第一次安裝或使用 2.2.1.nova.5 及更早版本 | [下載 APK](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/PiliPlus-NOVA-0.8.6-arm64-v8a.apk)，依 Android 提示安裝。舊版更新器只認得舊格式的版本號，請手動覆蓋一次。 |
| 0.8.4-beta.1 | 在「设置 → 关于」點「当前版本」。 |
| 0.8.4-beta.2 至 beta.6 | 在「設定 → 關於」點「檢查更新」。 |
| 0.8.4 或 0.8.5 | 到「設定 → 關於 → 檢查更新」安裝 0.8.6。無須切換測試版開關。 |

### OTA 怎麼運作

1. 「自動檢查 NOVA 更新」控制啟動時是否檢查。「接收測試版更新」預設關閉。關閉後會保留目前版本，往後只提示較新的正式版。
2. App 下載後會檢查檔案大小、SHA-256、套件名稱、簽章及版本碼。首次更新時 Android 可能要求允許此來源安裝應用程式。
3. 確認安裝後，回到「關於」查看 **0.8.6 · 10015**。無法直接下載時可選用 [APK 備份 ZIP](PiliPlus-NOVA-0.8.6-arm64-v8a.zip)，解壓縮後安裝。

## 播放設定

- **從頭播放**　在播放頁點「⋮ → 每支影片從頭播放」。開啟時目前影片會回到片頭，之後忽略續播進度。「播放器設定 → 自動播放」則決定是否自動開始播放。
- **下載核心**　在「影音設定」（nova.5 顯示「音视频设置」）可切換「BTR 使用 Rust 下載核心」，下一次載入影片生效。啟用系統代理或無法載入 Rust 程式庫時會改用 Dart。DRM 與試看內容不使用多連線加速。
- **自訂圖示**　在「設定 → 外觀設定」選圖、裁切並加入主畫面。自訂圖示用於捷徑，App 列表仍使用內建圖示。
- **一般影片**　在「⋮ → 一般影片地區解鎖」選擇地區，或在「影音設定」預先選擇。簡介、作者、統計和播放清單共用一般影片設定。自動模式在簡介查無影片時會補查大陸一次。
- **手動地區**　在番劇封面或播放頁點「⋮ → 番劇地區解鎖」，選擇關閉、大陸或港澳台，按「套用並播放」重新取得當集清單。設定預設關閉，會記住手動選擇。
- **自動判斷**　在同一選單開啟。先直連，遇明確的地區限制再試大陸和港澳台。確認播放時間前進後，會記住同季的可用路線 24 小時。切換網路或路線失效時重新判斷。

> [!NOTE]
> 地區功能只對一般影片簡介及一般影片、番劇播放清單使用第三方代理 paymentwiser.com。代理可見來源 IP、目的主機和連線時間。服務未授權本專案，可能失效。登入、搜尋、更新及影音分段不使用這個代理，會員與付費等播放權限仍然適用。

## 驗證與原始碼

| 版本 | 發行說明 | 對應原始碼 | 校驗檔 |
| --- | --- | --- | --- |
| 0.8.6 | [正式版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.6) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/PiliPlus-NOVA-0.8.6-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.6/SHA256SUMS) |
| 0.8.5 | [正式版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.5) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5/PiliPlus-NOVA-0.8.5-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5/SHA256SUMS) |
| 0.8.5-beta.2 | [公開測試版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.5-beta.2) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5-beta.2/PiliPlus-NOVA-0.8.5-beta.2-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.5-beta.2/SHA256SUMS) |
| 0.8.4 | [正式版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/PiliPlus-NOVA-0.8.4-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/SHA256SUMS) |
| 0.8.4-beta.4 | [公開測試版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.4) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.4/PiliPlus-NOVA-0.8.4-beta.4-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.4/SHA256SUMS) |
| 0.8.4-beta.2 | [公開測試版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-0.8.4-beta.2) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/PiliPlus-NOVA-0.8.4-beta.2-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4-beta.2/SHA256SUMS) |
| 2.2.1.nova.5 | [正式版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/android-2.2.1.nova.5) | [source.zip](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/PiliPlus-NOVA-2.2.1.nova.5-source.zip) | [SHA256SUMS](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-2.2.1.nova.5/SHA256SUMS) |

下載完整原始碼時，請選擇上表的 **source.zip**。解壓後參閱 `NOVA-ANDROID.md` 的重建步驟與第三方授權說明。Android 衍生版沿用 [GNU GPL v3](LICENSE)，自行建置需使用自己的簽署金鑰。

本專案發行的 NOVA APK 使用下列簽署憑證指紋（SHA-256），各版 APK 自身的檔案雜湊請查上表的校驗檔。

```text
7f5ba5a185e1fd6750f1886209b61dccbdde941b16a7a8fb75367e1b7548fcd2
```

回報問題時，請提供手機型號、Android 與 App 版本、重現步驟和畫面提示。請先遮蔽帳號、私人連結及其他個人資料。
