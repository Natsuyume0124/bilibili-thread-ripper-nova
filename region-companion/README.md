# Region Companion 安裝與使用教學

> **Edge／Chrome 使用者**　[0.8.4 擴充程式](../extension/) 已整合 Region Companion。以下教學適用於舊版油猴方案，請勿與 0.8.4 同時啟用。

**[下載 Region Companion ZIP（2026.10.1.0）](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-Region-Companion-2026.10.1.0.zip)** · [安裝 NOVA 網頁版](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest.user.js) · [網頁版完整教學](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/blob/main/docs/TUTORIAL.zh-TW.md)

想看大陸限定番劇時，請在 **B 站番劇頁 → 粉紅色 BTR 圓鈕 → 地區解鎖 → 大陸** 切換。第一次使用要先裝好網頁版腳本和這個擴充功能。裝好後直接在 BTR 面板操作，工具列沒有獨立的切換視窗。

適用於桌面版 **Chrome／Edge** 搭配 NOVA 0.8.3。Firefox、Safari 不支援這個擴充功能。Android App 已內建地區選項，不用下載 ZIP。

## 第一次安裝

1. **安裝腳本。** 在同一個瀏覽器設定檔安裝 [Tampermonkey](https://www.tampermonkey.net/) 和上方的 NOVA 網頁版。若瀏覽器要求，開啟「允許使用者指令碼」。已能打開 NOVA 面板的人可直接進行下一步。
2. **解壓縮。** 下載上方 ZIP，解壓縮到你會保留的位置。找到裡面直接包含 `manifest.json` 和 `src` 的 **`region-companion`** 資料夾。若下載的是整個 GitHub 專案，請到 `bilibili-thread-ripper-nova-main` 裡找同名資料夾。
3. **開啟擴充功能頁。** 複製下表對應的網址到瀏覽器網址列，按 Enter，開啟「開發人員模式」。
4. **載入資料夾。** 按「載入未封裝項目」（Load unpacked），選取第 2 步找到的資料夾。不要選 ZIP、外層目錄或單一檔案。清單應會出現 **Bilibili Thread Ripper - Stability & Region Fork Companion**，請確認已啟用。安裝後請保留原資料夾。

| 瀏覽器 | 貼到網址列 | 官方操作說明 |
| --- | --- | --- |
| Chrome | `chrome://extensions` | [Chrome 載入本機擴充功能](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) |
| Edge | `edge://extensions` | [Edge 載入本機擴充功能](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading) |

## 切換地區與確認狀態

1. 回到 `www.bilibili.com` 的番劇頁並**重新整理**。點粉紅色圓鈕，確認面板右上角總開關已開啟。
2. 在「NOVA（實驗）」下方找到「**地區解鎖**」。預設是「關閉」。上面的「NOVA 接管」只調整下載節點順序，保持關閉也能切換地區。

<img src="guide/panel.png" width="360" alt="BTR 設定面板，地區解鎖位於 NOVA 接管下方、高級設定上方">

> [!IMPORTANT]
> 切換後，同一個瀏覽器設定檔中，所有分頁對 `www.bilibili.com` 和 `api.bilibili.com` 的 HTTPS 連線都會優先走第三方代理。其他主機（包含影音 CDN）直連。**關掉分頁仍會保留選擇。** 代理由第三方營運，可能失效，能看到來源 IP、目的主機和連線時間。請先確認可以接受這個範圍。

3. 依番劇選「**大陸**」或「**港澳台**」。頁面會自動重新整理，請等載入完成再播放。網頁版 0.8.3 需要手動選擇地區。
4. 再次打開面板。「代理已接管」表示設定生效，「路由：尚未驗證」表示還在等播放結果。成功後可看到「路由：正常」，如下圖。此狀態不保證其他集數也能播放。
5. 看完請切回「**關閉**」。確認顯示「關閉 · B 站連線不經過代理」，Companion 就已釋放代理設定。

<img src="guide/mainland.png" width="324" alt="選取大陸後的面板範例，顯示代理已接管、路由正常">

## 疑難排解

| 遇到的情況 | 可以怎麼做 |
| --- | --- |
| 載入時找不到資訊清單（manifest） | 先解壓縮，進入能直接看到 `manifest.json` 的那一層，再按「選擇資料夾」。 |
| 沒有粉紅色圓鈕 | 確認 Tampermonkey 已啟用 NOVA，且能在 B 站執行。若同時裝了原版 BTR，只保留 NOVA 啟用，然後重新整理。 |
| 有面板，卻找不到「地區解鎖」 | 檢查網址是 `https://www.bilibili.com/` 開頭，Companion 已在同一設定檔啟用，並允許存取該網站。重新整理安裝前已開啟的分頁。 |
| 代理無法接管 | 檢查有無其他代理擴充功能或公司管理政策控制設定。受管理的裝置請洽管理員。 |
| 黑屏、轉圈或切換後連網頁都打不開 | 先保持分頁在前景，等播放器重試。仍失敗就切回「關閉」。若面板無法開啟，先到擴充功能頁停用 Companion 再重新整理。 |
| 路由正常仍不能播 | 確認該集的供應地區、登入狀態和觀看權限。切換地區無法取代會員、購買或 DRM 授權。 |

## 更新與移除

- **更新**時，先切回「關閉」，再將新版解壓縮到原位置，確認目錄沒有多一層。到擴充功能頁按 Companion 的重新載入按鈕，再重新整理 B 站。Tampermonkey 的腳本更新不會一起更新這個資料夾。
- **移除**時，先切回「關閉」，再到擴充功能頁移除 Companion，最後才刪除資料夾。仍可單獨使用 NOVA 腳本。

<details>
<summary>技術細節、第三方服務與來源（English）</summary>

This companion is part of an independent fork of Bilibili-thread-ripper by MrTangLuyao. It keeps the upstream MIT attribution; it is not an official upstream release.

This optional Manifest V3 extension owns only the Chrome proxy configuration
needed by the BTR Region Unlock control plane. It does not inspect or rewrite
fetch/XHR, read page cookies, add request headers, proxy media/CDN traffic, or
handle downloader ranges. BTR remains the only player and media transport
interceptor.

Region mode defaults to `off`. Chromium strips the path, query, fragment, and
identity from HTTPS URLs before calling PAC `FindProxyForURL`; there is no
supported switch to disable this sanitization. Therefore path-level HTTPS
routing cannot be implemented in PAC. With `hkmt` or `mainland` selected, this
fork deliberately proxies **all HTTPS requests to `www.bilibili.com` and
`api.bilibili.com`**, not only page or API paths. The PAC returns `DIRECT` for
every other host, including other Bilibili hosts and media/CDN hosts. For ordinary HTTPS CONNECT
traffic, the external proxy sees the destination host and connection metadata.
The encrypted tunnel carries the request's TLS payload, including any Bilibili
cookies, but the proxy cannot read it under ordinary TLS unless a client
explicitly trusts a TLS-interception certificate. This host-level scope is a
privacy and failure-domain tradeoff, not path-level isolation.

The configured UfunR proxy hosts come from the public server configuration in
哔哩助手 0.0.12; this is an external service dependency, not a local region
algorithm. The referenced extension is AGPL-3.0. Its behavior was researched,
but no JavaScript, PAC generator, or URL rule table was copied. The proxy
service is operated by a third party that has not authorized this project; it
may stop working at any time.

Chrome's proxy setting is profile-wide while active. The PAC returns `DIRECT`
for URLs outside the two explicit HTTPS host scopes (`www.bilibili.com` and
`api.bilibili.com`); turning Region Unlock
off clears this extension's setting so Chrome can restore the prior setting.
Another extension or enterprise policy that owns the proxy setting causes the
companion to report unavailable instead of taking control.

The companion has a minimal page bridge. It exchanges only region mode,
availability, health, and proxy control ownership. It never carries a playinfo
body, URL, cookie, access token, or signed media address.

The manifest version is `2026.10.1.0` (display name `2026.10.1.0-fork`).
Run `node dev/region-companion-test.js` from the repository root for local checks.

</details>
