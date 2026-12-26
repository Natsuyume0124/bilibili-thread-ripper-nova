# BTR NOVA 0.8.4 · Edge 與 Chrome

**[下載擴充程式 ZIP](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/BTR-NOVA-Extension-0.8.4.zip)** · [原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/android-0.8.4/BTR-NOVA-Extension-0.8.4-source.zip) · [版本紀錄](../docs/nova/CHANGELOG.md) · [回到首頁](../)

## 0.8.5-beta.2 公開測試

**[下載 0.8.5-beta.2 擴充程式測試版](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/extension-0.8.5-beta.2/BTR-NOVA-Extension-0.8.5-beta.2.zip)** · [原始碼](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/download/extension-0.8.5-beta.2/BTR-NOVA-Extension-0.8.5-beta.2-source.zip) · [測試版說明](https://github.com/Natsuyume0124/bilibili-thread-ripper-nova/releases/tag/extension-0.8.5-beta.2)

預設使用 NOVA。遇到黑畫面、卡頓或拖曳問題，可在工具列或頁內 BTR 設定開啟「使用穩定版引擎」，重新整理影片頁後生效。關閉即可切回 NOVA。

beta.1 使用者可開啟「版本更新 → 更新設定 → 包含測試版」，按「立即檢查」。0.8.4 請手動下載。解壓後覆蓋原目錄並在擴充功能管理頁按「重新載入」，再重新整理 B 站。新版預設約每 12 小時檢查一次，不會自行安裝。

「加速與預熱」中的「剩餘 30 秒時先下載下一集開頭」預設關閉。啟用後會以登入狀態多查一次播放網址並預取最多約 4 MB，限 NOVA 引擎與地區代理關閉時使用。

## 第一次安裝

1. 先將舊版地區代理設為「關閉」，停用油猴裡的 BTR／NOVA、獨立 Region Companion 以及其他 NOVA 擴充。0.8.4 已整合這些功能。
2. 將下載的 ZIP 解壓縮到長期保留的資料夾。瀏覽器日後仍會使用這個位置。
3. 在 Edge 網址列輸入 `edge://extensions`，Chrome 則輸入 `chrome://extensions`。開啟「開發人員模式」，選「載入未封裝項目」。
4. 點進 **BTR-NOVA-Extension-0.8.4** 資料夾，確認裡面直接看得到 `manifest.json` 再選取。不要選上一層、ZIP 或原始碼包。
5. 固定 NOVA 圖示，重新整理已開啟的 B 站頁面，按工具列圖示確認顯示 **v0.8.4**。

## 從 Beta 升級

關閉手動地區代理，將新版資料夾**裡面**的檔案覆蓋到原本載入的位置，保留原路徑與設定。在瀏覽器擴充功能管理頁按 NOVA 的「重新載入」，再重新整理 B 站。未封裝版需要手動更新，內部版本號為 `0.8.4.7`。

## 使用方式

<img src="popup.png" width="344" alt="NOVA 工具列、播放地區與影片重試開關">

- **從頭播放**　開啟「每支影片從頭播放」，下次播放時忽略續播位置。
- **播放地區 → 自動**　一般影片和番劇共用選項。優先直連，收到地區限制時再嘗試其他路線。同季番劇可記住成功路線 24 小時。
- **搜尋番劇**　選擇自動後，在 B 站搜尋並點「番劇」。結果區為空時補查大陸一次。找到內容會在原頁顯示 NOVA 卡片，點「查看番劇」開啟。原站標籤計數可能仍為 0。
- **影片不見了**　開啟影音加速時，NOVA 會在辨識到一般影片消失頁後按下「取消跳轉」。可按「用大陸重試一次」。若要自動處理，請選「自動」並另外開啟「影片不見時自動用大陸重試一次」。重試仍失敗會留在原頁。影片下架或網址錯誤也可能出現同一畫面。
- **切換失敗**　檢查是否同時開啟其他代理擴充或另一個正在切換的播放分頁。手動指定地區後，若不再使用請切回「關閉」。

## 連線與隱私

地區功能使用第三方 paymentwiser.com 代理，可能失效。代理可見來源 IP、目的主機及時間。瀏覽器代理以主機為單位，同一設定檔中的其他分頁也會受影響。自動選區及番劇補查短暫代理 `api.bilibili.com`，重試影片頁短暫代理 `www.bilibili.com`，手動模式持續代理兩者。登入、會員、購買、試看及 DRM 等條件仍依平台規定。
