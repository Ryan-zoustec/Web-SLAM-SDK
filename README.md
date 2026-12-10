# WebSLAM 技術基底 —— 使用手冊（給開發者與 AI）

一支 JS 讓任何網頁具備「偵測平面 → 放上 3D 內容 → 持續追蹤」的能力。三種裝置情境用**同一套介面**，呼叫端不用分平台寫程式。

| 情境 | 什麼時候 | 追蹤方式 |
|---|---|---|
| `webxr` | Android Chrome 等支援 WebXR `immersive-ar` 的裝置 | 瀏覽器 WebXR（底層 ARCore）hit-test 平面偵測，支援時用錨點固定 |
| `8thwall` | iPhone／iPad（Safari 不支援 WebXR AR）；不支援 WebXR 的 Android | 8th Wall 引擎（自動從 jsDelivr 載入） |
| `desktop` | PC／沒有可用相機 | 抽象世界：網格地面，W/S/A/D 前後左右、Q/E 下降上升、Shift 加速、滑鼠拖曳轉視角、方向鍵也可轉 |

- 函式庫網址：`https://ryan-zoustec.github.io/Web-SLAM-SDK/webslam.js`（ES module，也會設 `window.WebSLAM`）
- 示範：`https://ryan-zoustec.github.io/Web-SLAM-SDK/demo.html`
- 版本：`WebSLAM.version`（目前 1.1.0）
- 原始碼：https://github.com/Ryan-zoustec/Web-SLAM-SDK （版權所有、未經授權不得使用，見 LICENSE）

---

## 1. 最小用法（照抄即可）

```html
<button id="start">開始 AR</button>
<script type="module">
  import WebSLAM from 'https://ryan-zoustec.github.io/Web-SLAM-SDK/webslam.js';

  document.getElementById('start').onclick = async () => {
    const ar = await WebSLAM.start();          // ① 一定要在點擊事件裡呼叫
    const THREE = ar.THREE;                    // ② 用同一份 three.js 建內容

    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 0.3, 0.3).translate(0, 0.15, 0), // 底部對齊 y=0，才會「坐」在平面上
      new THREE.MeshStandardMaterial({ color: 0xff8a3d })
    );

    ar.on('select', (hit) => ar.place(box, hit)); // ③ 使用者點到平面 → 放上去（再點會移過去）
  };
</script>
```

就這樣。相機、權限、平面偵測、瞄準圈、狀態提示、8th Wall 授權聲明、PC 操作都由函式庫處理。

**快取**：GitHub Pages 會讓瀏覽器快取檔案約 10 分鐘。正式使用時建議在網址後加版本號，例如 `webslam.js?v=1.1.0`，升級時換號碼，就不會載到舊版。

## 2. 必要條件（AI 生成程式時務必遵守）

1. **HTTPS**：相機、WebXR、動作感測器都要求安全連線（`localhost` 例外）。非 HTTPS 一律進入 `desktop` 情境。
2. **使用者手勢**：`WebSLAM.start()` 必須在 `click`／`touchend` 等使用者事件的處理函式裡**直接**呼叫（前面不要 `await` 其他東西），否則 iOS 不會跳出動作權限、WebXR 會被拒絕。
3. **同一份 three.js**：內容一律用 `ar.THREE` 建立。若頁面已有 three.js，請用 `WebSLAM.start({ THREE })` 傳入，避免兩份 three.js 混用（材質、幾何在不同份之間不相容）。
4. **全螢幕**：AR 畫面會蓋滿整個視窗（`position: fixed`）。自己的按鈕請放進 `ar.overlay`（WebXR 的 AR 畫面中也看得到），不要放在頁面其他地方。
5. **模型原點放在底部**：`place()` 把物件的原點放在平面交點上，模型的 y=0 應該是底面。
6. **單位是公尺、Y 朝上**：桌上的小物件約 0.1–0.5、家具約 0.5–2。8th Wall 是相對尺度（接近公尺但不精確）。
7. **不要移除 8th Wall 聲明**（見第 7 節）。

## 3. API

### `WebSLAM.detect(options?) → Promise<'webxr' | '8thwall' | 'desktop'>`
只判斷會用哪個情境，不啟動任何東西。可用來在開始前顯示提示。

### `WebSLAM.start(options?) → Promise<ar>`

| 選項 | 預設 | 說明 |
|---|---|---|
| `mode` | `'auto'` | 強制情境：`'webxr'`、`'8thwall'`、`'desktop'` |
| `THREE` | 自動載入 r170 | 已載入的 three.js 模組 |
| `container` | `document.body` | 畫面掛在哪裡 |
| `reticle` | `true` | 畫面中央的瞄準圈 |
| `showStatus` | `true` | 內建狀態文字（例如「慢慢移動手機…」） |
| `showHelp` | `true` | PC 情境右下角的操作說明 |
| `anchors` | `true` | WebXR 放置時建立錨點 |
| `absoluteScale` | `true` | 8th Wall 用絕對尺度（公尺）。`false` 改回相對尺度（實測在桌面上拉近拉遠、繞行誤差大，不建議） |
| `surfaceRefit` | `true` | 8th Wall：放置後每 0.3 秒在物件的畫面位置做 hit-test，把它往目前的平面拉回（只在位移為物件大小 1%–50% 時動）。`ar.refits` 是累計次數 |
| `desktopCamera` | `false` | PC 有相機時改試 8th Wall（預設 PC 一律用抽象世界） |
| `fallbackToDesktop` | `true` | 啟動失敗（拒絕相機、不支援）時自動退回 `desktop`，原因放在 `ar.fallbackReason` |
| `cameraHeight` | `1.4` | PC／8th Wall 的初始相機高度（公尺） |
| `moveSpeed` | `1.5` | PC 移動速度（公尺／秒） |
| `desktopBackground` | `0x1d2530` | PC 抽象世界的背景色 |

網址參數 `?webslam=webxr|8thwall|desktop` 也可以強制情境（測試用）。

### `ar` 物件

| 成員 | 說明 |
|---|---|
| `ar.mode` | 實際使用的情境 |
| `ar.THREE` | 使用中的 three.js |
| `ar.scene` / `ar.camera` / `ar.renderer` | three.js 場景、相機、渲染器。內容可以直接 `ar.scene.add()`，但要放在平面上請用 `place()` |
| `ar.overlay` | 放自己按鈕的 HTML 圖層 |
| `ar.reticleHit` | 畫面中央目前打到的平面 `{ position, normal, type }`，沒有時 `null` |
| `ar.on(type, fn)` | 訂閱事件，回傳取消函式（見下表） |
| `ar.off(type, fn)` | 取消訂閱 |
| `ar.onFrame(fn)` | 每一格呼叫 `fn({ time, dt })`（秒），回傳取消函式。動畫寫在這裡 |
| `ar.place(object, hit, { faceCamera = true })` | 把物件放到平面上：位置 = 交點、朝上 = 平面法向量、正面（+Z）朝向相機。回傳包住它的 holder Group。同一物件再呼叫一次就是移動 |
| `ar.remove(object)` | 移除 `place()` 放的物件 |
| `ar.hitTest(x, y)` | 螢幕座標（0–1，左上為 0,0）打到的平面。**WebXR 只支援畫面中央**（回傳 `reticleHit`）；點擊位置請用 `select` 事件 |
| `ar.setStatus(text)` | 顯示自訂狀態文字（空字串隱藏） |
| `ar.recenter()` | 只有 `8thwall`：重設原點 |
| `ar.stop()` | 結束並移除畫面 |
| `ar.fallbackReason` | 若是失敗後退回 `desktop`，這裡是原因 |

### 事件

| 事件 | 參數 | 何時 |
|---|---|---|
| `select` | `hit` | 使用者點到平面（WebXR 用點擊位置的 hit-test；8th Wall／PC 用點擊座標） |
| `surface` | `hit` | 畫面中央開始打到平面（可提示「點螢幕放置」） |
| `surfacelost` | — | 畫面中央不再打到平面 |
| `place` | `{ object, holder, hit }` | `place()` 之後 |
| `status` | `text` | 狀態文字改變 |
| `end` | — | `stop()` 或使用者結束 WebXR |

`hit` 的格式：`{ position: THREE.Vector3, normal: THREE.Vector3, type: 'plane' | 'point', xrHit?, distance? }`。

## 4. 常見寫法

**放一個 glTF 模型**
```js
import { GLTFLoader } from 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/loaders/GLTFLoader.js';
// 注意：GLTFLoader 會 import 'three'，頁面要有 importmap 把 'three' 指到同一份 r170，並把它傳給 start({ THREE })
const gltf = await new GLTFLoader().loadAsync('chair.glb');
ar.on('select', (hit) => ar.place(gltf.scene, hit));
```

**用自己的 three.js（推薦有其他 three 套件時）**
```html
<script type="importmap">{ "imports": { "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js" } }</script>
<script type="module">
  import * as THREE from 'three';
  import WebSLAM from 'https://ryan-zoustec.github.io/Web-SLAM-SDK/webslam.js';
  btn.onclick = async () => { const ar = await WebSLAM.start({ THREE }); /* ... */ };
</script>
```

**只放一次、之後不讓使用者移動**
```js
const off = ar.on('select', (hit) => { ar.place(model, hit); off(); });
```

**依情境調整**
```js
if (ar.mode === 'desktop') ar.setStatus('PC 預覽模式：點地面放置');
```

**動畫**
```js
ar.onFrame(({ dt }) => { model.rotation.y += dt; });
```

## 5. 三種情境的差異與限制

| | webxr（Android） | 8thwall（iOS） | desktop（PC） |
|---|---|---|---|
| 追蹤品質 | 最好（ARCore，有 IMU 融合） | 好，漂移抑制佳；桌面小範圍前後移動可能抓不到 | 不追蹤，純虛擬 |
| 尺度 | 公尺 | 公尺（絕對尺度，預設）；引擎會在移動中重估尺度，放置後大小可能小幅改變 | 公尺（虛擬） |
| 平面法向量 | 真實法向量（可放牆面） | 視為水平面 | 水平地面 y=0 |
| 點擊任意位置 hit-test | 用 `select` 事件 | `hitTest(x,y)` 與 `select` | `hitTest(x,y)` 與 `select` |
| 錨點 | 有（裝置支援時） | 無；改用「平面重新貼合」持續貼回平面 | 不需要 |
| 相機畫面 | 裝置合成 | 引擎繪製 | 無 |
| 權限 | 相機（WebXR 啟動時） | 相機＋動作與方向（iOS 會跳兩次） | 無 |

**8th Wall（iOS）的使用建議**：絕對尺度要在手機移動一段距離後才會估穩。請在 UI 上提示使用者「先拿著手機左右、前後各移動幾十公分」再讓他放置；放置後尺度若再被引擎重估，物件大小可能小幅改變（目前沒有外部尺度參考可以修正）。

## 6. 疑難排解

| 症狀 | 原因與處理 |
|---|---|
| 一直是 `desktop` | 不是 HTTPS；或手機拒絕了相機；看 `ar.fallbackReason` |
| 出現「AR requires access to device motion sensors」或 iOS 沒跳出動作權限 | `start()` 沒有直接在點擊事件裡呼叫（前面有 `await`）；或之前按過「不允許」：iOS 要到「設定 → Safari → 進階 → 網站資料」刪除該網站資料後重新整理（關掉分頁重開也會再問一次）。拒絕時會自動退回 `desktop`，原因在 `ar.fallbackReason` |
| 物件浮在平面上或陷進去 | 模型原點不在底部：`geometry.translate(0, 高/2, 0)` 或包一層 Group 調整 |
| 物件太大／太小 | 單位是公尺；8th Wall 放置前移動不夠時尺度還沒估穩 |
| 材質是黑的 | 用了 `MeshStandardMaterial` 但自己移除了燈光；函式庫預設已加半球光與方向光 |
| 按鈕在 AR 中看不到 | 放進 `ar.overlay` |
| `instanceof THREE.Object3D` 錯誤、物件不顯示 | 頁面上有兩份 three.js：請 `start({ THREE })` 傳入同一份 |
| 8th Wall 載入失敗 | 需要能連到 cdn.jsdelivr.net |

## 7. 授權與聲明（必讀）

- 本函式庫為 Zoustec 版權所有（見 `LICENSE`），未經授權不得使用；不含 AlvaAR 或其他 GPL 程式碼。
- `8thwall` 情境載入 Niantic Spatial 的 8th Wall Engine，受其授權約束：https://github.com/8thwall/engine/blob/main/LICENSE
  - 執行時畫面左下角會**自動**顯示「AR：8th Wall Engine © 2026 Niantic Spatial, Inc. · 授權與免責聲明」，點開是完整聲明（作者、版權、授權連結、免責聲明、非關聯聲明）。**不要用 CSS 隱藏、遮住或移除它。**
  - 在其他地方（App 的「關於」頁、說明文件、宣傳素材）展示到 AR 功能時，也要附上 `THIRD_PARTY_NOTICES.md` 裡的聲明。
  - 不得反向工程、修改引擎；不得用它來建立或改善實質相似的產品（例如另一套 WebAR SLAM）。
  - **收費、且價值主要來自 8th Wall 功能的產品不得使用**：這類產品請改用 `mode: 'webxr'`（只支援 Android）或另找授權。
  - 不得暗示產品與 Niantic Spatial 有關聯或受其背書。
- 完整第三方聲明見 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

（以上為讀授權條文的整理，不是法律意見；商用前請確認。）

## 8. 給 AI 的檢查清單

生成或修改使用本函式庫的程式時，逐項確認：

- [ ] `WebSLAM.start()` 直接寫在使用者點擊事件裡
- [ ] 內容用 `ar.THREE` 建立（或傳入同一份 THREE）
- [ ] 模型底部在 y=0、尺寸以公尺計
- [ ] 放置用 `ar.on('select', hit => ar.place(obj, hit))`
- [ ] 動畫寫在 `ar.onFrame`
- [ ] 自訂按鈕放在 `ar.overlay`
- [ ] 頁面以 HTTPS 提供
- [ ] 沒有隱藏 8th Wall 聲明；收費產品已評估 8th Wall 授權限制
