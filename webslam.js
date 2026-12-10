/**
 * WebSLAM 技術基底 —— 一支 JS 讓網頁具備「偵測平面、把 3D 內容放上去並持續追蹤」的能力。
 *
 *   import WebSLAM from 'https://ryan-zoustec.github.io/Web-SLAM-SDK/webslam.js';
 *   button.onclick = async () => {
 *     const ar = await WebSLAM.start();               // 必須在使用者點擊事件裡呼叫
 *     ar.on('select', (hit) => ar.place(myMesh, hit)); // 點到平面就放上去
 *   };
 *
 * 依裝置自動選擇追蹤方式（三種情境，介面完全相同）：
 *   - 'webxr'   ：Android Chrome 等支援 WebXR immersive-ar 的裝置（底層 ARCore），hit-test 平面偵測，支援時用錨點固定
 *   - '8thwall' ：iPhone／iPad（Safari 不支援 WebXR AR），由 8th Wall 引擎（Niantic Spatial 的 Distributed Engine Binary）驅動
 *   - 'desktop' ：PC／沒有可用相機時，進入抽象世界：網格地面，W/S/A/D 前後左右、Q/E 下降上升、滑鼠拖曳轉視角
 *
 * 座標：右手座標、Y 朝上、單位約為公尺（8th Wall 為相對尺度，接近公尺）。
 * 相依：three.js（沒傳入時自動從 jsDelivr 載入 r170）；iOS 情境另外自動載入 8th Wall 引擎。
 * 授權：Copyright (c) 2026 Zoustec. All rights reserved.（見 LICENSE）本檔不含 AlvaAR 或其他 GPL 程式碼。
 *   iOS 情境使用的 8th Wall 引擎：
 *   This product includes the XR Engine software developed by Niantic Spatial, Inc.
 *   Copyright © 2026 Niantic Spatial, Inc. All rights reserved.
 *   License: https://github.com/8thwall/engine/blob/main/LICENSE （含免責聲明：引擎依「現狀」提供，不負任何擔保）
 *   本產品與 Niantic Spatial, Inc. 無關聯，亦未受其贊助或背書。
 *   使用時會自動在畫面左下角顯示上述聲明（不得移除）；不得反向工程；收費且價值主要來自其功能的產品不得使用。
 */

const VERSION = '1.1.0';
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';
const XR8_URL = 'https://cdn.jsdelivr.net/npm/@8thwall/engine-binary@1/dist/xr.js';
const XR8_LICENSE = 'https://github.com/8thwall/engine/blob/main/LICENSE';
// 8th Wall Engine 授權第 1.3 條要求的聲明：作者為 Niantic Spatial、版權、指向授權協議、免責聲明，且不得暗示關聯或背書
const XR8_NOTICE =
  'This product includes the XR Engine software developed by Niantic Spatial, Inc. ' +
  'Copyright © 2026 Niantic Spatial, Inc. All rights reserved. ' +
  'The XR Engine is licensed under the 8th Wall Distributed Engine Binary License Agreement (' + XR8_LICENSE + ') ' +
  'and is provided "AS IS", without warranty of any kind, as set out in the disclaimer of warranties in that Agreement. ' +
  'This product is not affiliated with, sponsored or endorsed by Niantic Spatial, Inc.';

// ---------------------------------------------------------------------------
// 裝置判斷
// ---------------------------------------------------------------------------

const isIOS = () =>
  /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = () => /Android/i.test(navigator.userAgent);
const isMobile = () => isIOS() || isAndroid() || /Mobi/i.test(navigator.userAgent);

async function webxrARSupported() {
  try {
    return !!(navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar')));
  } catch {
    return false;
  }
}

async function hasCamera() {
  try {
    if (!navigator.mediaDevices?.enumerateDevices) return false;
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.some((d) => d.kind === 'videoinput');
  } catch {
    return false;
  }
}

/**
 * 判斷會用哪一種情境（不啟動任何東西）。
 * 網址參數 ?webslam=webxr|8thwall|desktop 可強制指定（測試用）。
 * @returns {Promise<'webxr'|'8thwall'|'desktop'>}
 */
async function detect(options = {}) {
  const forced = options.mode && options.mode !== 'auto' ? options.mode : new URLSearchParams(location.search).get('webslam');
  if (forced === 'webxr' || forced === '8thwall' || forced === 'desktop') return forced;
  if (!window.isSecureContext && location.hostname !== 'localhost') return 'desktop'; // 相機與感測器都需要 HTTPS
  if (await webxrARSupported()) return 'webxr'; // Android（ARCore）、Quest 等
  if (isIOS()) return '8thwall';
  if (isAndroid() && (await hasCamera())) return '8thwall'; // 不支援 WebXR AR 的 Android：改用 8th Wall
  if (options.desktopCamera && (await hasCamera())) return '8thwall'; // PC 有相機且明確要求時才試 8th Wall
  return 'desktop';
}

// ---------------------------------------------------------------------------
// 共用：事件、UI 圖層、瞄準圈
// ---------------------------------------------------------------------------

class Emitter {
  constructor() {
    this._h = {};
  }
  on(type, fn) {
    (this._h[type] ||= new Set()).add(fn);
    return () => this.off(type, fn);
  }
  off(type, fn) {
    this._h[type]?.delete(fn);
  }
  emit(type, data) {
    this._h[type]?.forEach((fn) => {
      try {
        fn(data);
      } catch (e) {
        console.error(`[WebSLAM] ${type} handler error`, e);
      }
    });
  }
}

const STYLE = `
.webslam-root{position:fixed;inset:0;z-index:2147483000;pointer-events:none;font-family:system-ui,sans-serif}
.webslam-root canvas{position:fixed;inset:0;width:100vw!important;height:100vh!important;display:block;pointer-events:auto}
.webslam-status{position:fixed;left:50%;top:calc(env(safe-area-inset-top) + 12px);transform:translateX(-50%);
  background:rgba(0,0,0,.55);color:#fff;padding:6px 14px;border-radius:16px;font-size:14px;white-space:nowrap;pointer-events:none}
.webslam-credit{position:fixed;left:8px;bottom:calc(env(safe-area-inset-bottom) + 4px);font-size:10px;color:rgba(255,255,255,.75);
  text-shadow:0 1px 2px #000;pointer-events:auto}
.webslam-credit a{color:inherit}
.webslam-credit summary{cursor:pointer;list-style:none}
.webslam-credit summary::-webkit-details-marker{display:none}
.webslam-credit p{max-width:min(92vw,520px);margin:6px 0 0;padding:8px 10px;background:rgba(0,0,0,.75);border-radius:8px;font-size:11px;line-height:1.5;color:#fff}
.webslam-help{position:fixed;right:10px;bottom:10px;background:rgba(0,0,0,.55);color:#fff;font-size:12px;line-height:1.5;
  padding:8px 10px;border-radius:8px;pointer-events:none;white-space:pre}
.webslam-overlay{position:fixed;inset:0;pointer-events:none}
.webslam-overlay > *{pointer-events:auto}
`;

function makeRoot(container) {
  if (!document.getElementById('webslam-style')) {
    const s = document.createElement('style');
    s.id = 'webslam-style';
    s.textContent = STYLE;
    document.head.appendChild(s);
  }
  const root = document.createElement('div');
  root.className = 'webslam-root';
  const status = document.createElement('div');
  status.className = 'webslam-status';
  status.hidden = true;
  const overlay = document.createElement('div'); // 使用者自己的按鈕可以放這裡（WebXR 的 dom-overlay 也用它）
  overlay.className = 'webslam-overlay';
  root.append(status, overlay);
  (container || document.body).appendChild(root);
  return { root, status, overlay };
}

function makeReticle(THREE) {
  const g = new THREE.RingGeometry(0.07, 0.1, 40).rotateX(-Math.PI / 2);
  const m = new THREE.MeshBasicMaterial({ color: 0x4fd1c5, transparent: true, opacity: 0.9, depthTest: false });
  const r = new THREE.Mesh(g, m);
  r.renderOrder = 999;
  r.matrixAutoUpdate = true;
  r.visible = false;
  return r;
}

// 把物件放在 hit 上：位置 = 交點，朝上 = 平面法向量（沒有就世界 Y），正面（+Z）朝向相機的水平方向
function poseFromHit(THREE, hit, camera) {
  const up = hit.normal ? hit.normal.clone().normalize() : new THREE.Vector3(0, 1, 0);
  const toCam = camera.getWorldPosition(new THREE.Vector3()).sub(hit.position);
  toCam.addScaledVector(up, -toCam.dot(up));
  if (toCam.lengthSq() < 1e-8) toCam.set(0, 0, 1);
  toCam.normalize();
  const x = new THREE.Vector3().crossVectors(up, toCam).normalize();
  const m = new THREE.Matrix4().makeBasis(x, up, toCam);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

// ---------------------------------------------------------------------------
// 對外的 AR 物件（三種情境共用介面）
// ---------------------------------------------------------------------------

class WebSLAMSession extends Emitter {
  constructor(THREE, mode, ui, opts) {
    super();
    this.THREE = THREE;
    /** 'webxr' | '8thwall' | 'desktop' */
    this.mode = mode;
    this.ui = ui;
    this.opts = opts;
    /** @type {import('three').Scene} 把內容加到這裡（或用 place() 放到平面上） */
    this.scene = null;
    /** @type {import('three').Camera} */
    this.camera = null;
    /** @type {import('three').WebGLRenderer} */
    this.renderer = null;
    /** 畫面中央目前打到的平面（沒有時為 null）：{ position, normal, type } */
    this.reticleHit = null;
    /** 給使用者放按鈕的 HTML 圖層 */
    this.overlay = ui.overlay;
    this._frameFns = new Set();
    this._placed = new Set();
    this._stopped = false;
  }

  /** 每一格呼叫 fn({ time, dt })，回傳取消函式 */
  onFrame(fn) {
    this._frameFns.add(fn);
    return () => this._frameFns.delete(fn);
  }

  /** 顯示狀態文字（傳空字串隱藏） */
  setStatus(text) {
    this.ui.status.textContent = text || '';
    this.ui.status.hidden = !text || this.opts.showStatus === false;
    this.emit('status', text);
  }

  /**
   * 把 three.js 物件放到平面上（hit 來自 'select' 事件、reticleHit 或 hitTest()）。
   * 物件會被包在一個 holder Group 裡，回傳 holder；再呼叫一次會移動到新位置。
   * WebXR 情境且裝置支援時會建立錨點，讓物件隨 ARCore 地圖修正而保持貼合。
   * @param {import('three').Object3D} object
   * @param {{position, normal?, xrHit?}} hit
   * @param {{ faceCamera?: boolean }} [options] faceCamera=false 時保持物件原本的朝向（只放到平面上）
   */
  place(object, hit, options = {}) {
    const THREE = this.THREE;
    if (!hit) throw new Error('[WebSLAM] place() 需要 hit（例如 select 事件的參數）');
    let holder = object.parent && object.parent.userData.webslamHolder ? object.parent : null;
    if (!holder) {
      holder = new THREE.Group();
      holder.userData.webslamHolder = true;
      holder.add(object);
      this.scene.add(holder);
      this._placed.add(holder);
    }
    holder.position.copy(hit.position);
    if (options.faceCamera === false) holder.quaternion.identity();
    else holder.quaternion.copy(poseFromHit(THREE, hit, this.camera));
    holder.userData.anchor = null;
    this._afterPlace?.(holder, hit);
    this.emit('place', { object, holder, hit });
    return holder;
  }

  /** 移除用 place() 放的物件 */
  remove(object) {
    const holder = object.parent && object.parent.userData.webslamHolder ? object.parent : object;
    holder.userData.anchor?.delete?.();
    holder.parent?.remove(holder);
    this._placed.delete(holder);
  }

  /**
   * 螢幕座標（0–1，左上角為 0,0）打到的平面。WebXR 情境只能查畫面中央（回傳 reticleHit），點擊位置請用 'select' 事件。
   * @returns {{position, normal, type} | null}
   */
  hitTest(x = 0.5, y = 0.5) {
    return this._hitTest ? this._hitTest(x, y) : this.reticleHit;
  }

  /** 結束並移除畫面 */
  async stop() {
    if (this._stopped) return;
    this._stopped = true;
    try {
      await this._stop?.();
    } finally {
      this.ui.root.remove();
      this.emit('end');
    }
  }

  _tick(time, dt) {
    for (const fn of this._frameFns) {
      try {
        fn({ time, dt });
      } catch (e) {
        console.error('[WebSLAM] onFrame error', e);
      }
    }
  }

  _setReticle(hit) {
    const had = !!this.reticleHit;
    this.reticleHit = hit;
    if (this._reticle) {
      this._reticle.visible = !!hit && this.opts.reticle !== false;
      if (hit) {
        this._reticle.position.copy(hit.position);
        this._reticle.quaternion.setFromUnitVectors(new this.THREE.Vector3(0, 1, 0), hit.normal || new this.THREE.Vector3(0, 1, 0));
        const d = this.camera.getWorldPosition(new this.THREE.Vector3()).distanceTo(hit.position);
        this._reticle.scale.setScalar(Math.max(0.15, d * 0.6));
      }
    }
    if (!had && hit) this.emit('surface', hit);
    if (had && !hit) this.emit('surfacelost');
  }
}

// ---------------------------------------------------------------------------
// 情境 1：WebXR（Android／ARCore）
// ---------------------------------------------------------------------------

async function startWebXR(THREE, ui, opts) {
  const s = new WebSLAMSession(THREE, 'webxr', ui, opts);
  const session = await navigator.xr.requestSession('immersive-ar', {
    requiredFeatures: ['hit-test'],
    optionalFeatures: ['anchors', 'dom-overlay', 'local-floor'],
    domOverlay: { root: ui.root },
  });
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  renderer.domElement.style.display = 'none'; // AR 畫面由裝置合成，畫布本身不用顯示（也不擋住疊加的按鈕）
  ui.root.prepend(renderer.domElement);
  await renderer.xr.setSession(session);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 100);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(1, 3, 2);
  scene.add(sun);
  s.scene = scene;
  s.camera = camera;
  s.renderer = renderer;
  s._reticle = makeReticle(THREE);
  scene.add(s._reticle);

  const viewer = await session.requestReferenceSpace('viewer');
  const centerSource = await session.requestHitTestSource({ space: viewer });
  let tapSource = null;
  try {
    tapSource = await session.requestHitTestSourceForTransientInput({ profile: 'generic-touchscreen' });
  } catch {
    /* 不支援時改用畫面中央 */
  }
  let lastCenterHit = null; // XRHitTestResult（建立錨點用）

  const toHit = (xrResult, type) => {
    const ref = renderer.xr.getReferenceSpace();
    const pose = xrResult.getPose(ref);
    if (!pose) return null;
    const m = new THREE.Matrix4().fromArray(pose.transform.matrix);
    const position = new THREE.Vector3().setFromMatrixPosition(m);
    const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().setFromRotationMatrix(m));
    return { position, normal, type, xrHit: xrResult };
  };

  session.addEventListener('select', (e) => {
    let hit = null;
    if (tapSource && e.frame) {
      const results = e.frame.getHitTestResultsForTransientInput(tapSource);
      const r = results && results[0] && results[0].results[0];
      if (r) hit = toHit(r, 'plane');
    }
    if (!hit && lastCenterHit) hit = toHit(lastCenterHit, 'plane');
    if (hit) s.emit('select', hit);
    else s.setStatus('這裡找不到平面，請對著桌面或地面再點一次');
  });
  session.addEventListener('end', () => {
    if (!s._stopped) s.stop();
  });

  // 錨點：place() 時用 hit 建立，之後每格把 holder 對齊錨點
  s._afterPlace = async (holder, hit) => {
    if (!hit.xrHit || !hit.xrHit.createAnchor || opts.anchors === false) return;
    try {
      const anchor = await hit.xrHit.createAnchor();
      holder.userData.anchor = anchor;
      holder.userData.anchorOffset = null; // 第一次拿到錨點姿態時算（holder 相對錨點的偏移）
    } catch {
      /* 不支援錨點：holder 固定在世界座標，ARCore 的世界座標本身已相當穩 */
    }
  };

  s.setStatus('慢慢移動手機，讓它看到桌面或地面');
  let prev = performance.now();
  renderer.setAnimationLoop((t, frame) => {
    const now = performance.now();
    const dt = (now - prev) / 1000;
    prev = now;
    if (frame) {
      const ref = renderer.xr.getReferenceSpace();
      const hits = frame.getHitTestResults(centerSource);
      lastCenterHit = hits.length ? hits[0] : null;
      const hit = lastCenterHit ? toHit(lastCenterHit, 'plane') : null;
      s._setReticle(hit);
      if (hit && ui.status.textContent.startsWith('慢慢移動')) s.setStatus('');
      for (const holder of s._placed) {
        const anchor = holder.userData.anchor;
        if (!anchor || !frame.trackedAnchors || !frame.trackedAnchors.has(anchor)) continue;
        const pose = frame.getPose(anchor.anchorSpace, ref);
        if (!pose) continue;
        const am = new THREE.Matrix4().fromArray(pose.transform.matrix);
        if (!holder.userData.anchorOffset) {
          // 第一次拿到錨點姿態：記住 holder 相對錨點的偏移（保留 place 時算好的朝向）
          holder.updateMatrix();
          holder.userData.anchorOffset = am.clone().invert().multiply(holder.matrix);
        }
        const hm = am.multiply(holder.userData.anchorOffset);
        hm.decompose(holder.position, holder.quaternion, holder.scale);
      }
    }
    s._tick(t / 1000, dt);
    renderer.render(scene, camera);
  });

  s._stop = async () => {
    renderer.setAnimationLoop(null);
    try {
      await session.end();
    } catch {
      /* 已結束 */
    }
    renderer.dispose();
  };
  return s;
}

// ---------------------------------------------------------------------------
// 情境 2：8th Wall（iPhone／iPad）
// ---------------------------------------------------------------------------

function loadXR8() {
  if (window.XR8) return Promise.resolve(window.XR8);
  return new Promise((resolve, reject) => {
    const done = () => resolve(window.XR8);
    window.addEventListener('xrloaded', done, { once: true });
    if (!document.querySelector('script[data-webslam-xr8]')) {
      const sc = document.createElement('script');
      sc.src = XR8_URL;
      sc.async = true;
      sc.crossOrigin = 'anonymous';
      sc.dataset.preloadChunks = 'slam';
      sc.dataset.webslamXr8 = '1';
      sc.onerror = () => reject(new Error('無法載入 8th Wall 引擎（網路或 CDN 問題）'));
      document.head.appendChild(sc);
    }
  });
}

async function requestMotionPermission() {
  const asks = [];
  if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) asks.push(DeviceMotionEvent.requestPermission());
  if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) asks.push(DeviceOrientationEvent.requestPermission());
  return Promise.allSettled(asks);
}

async function start8thWall(THREE, ui, opts) {
  const motion = opts._motionAsk || requestMotionPermission(); // 已在 start() 一開始要求（見 start）
  window.THREE = window.THREE || THREE; // 8th Wall 的 three.js 模組使用全域 THREE
  const s = new WebSLAMSession(THREE, '8thwall', ui, opts);
  const granted = await motion;
  if (granted.some((r) => r.status === 'fulfilled' && r.value === 'denied') || granted.some((r) => r.status === 'rejected')) {
    throw new Error('動作與方向權限被拒絕：iOS 請到「設定 → Safari → 進階 → 網站資料」刪除本網站資料後重新整理，再按允許');
  }
  s.setStatus('載入追蹤引擎中…');
  const XR8 = await loadXR8();

  // 授權第 1.3 條要求的聲明（不要移除或遮住）：一行署名，點開看完整聲明
  const credit = document.createElement('details');
  credit.className = 'webslam-credit';
  credit.innerHTML =
    `<summary>AR：8th Wall Engine © 2026 Niantic Spatial, Inc. · 授權與免責聲明 ▸</summary>` +
    `<p>${XR8_NOTICE.replace(XR8_LICENSE, `<a href="${XR8_LICENSE}" target="_blank" rel="noopener">${XR8_LICENSE}</a>`)}</p>`;
  ui.root.appendChild(credit);
  document.head.appendChild(document.createComment(` ${XR8_NOTICE} `)); // 原始碼中也留一份

  const canvas = document.createElement('canvas');
  // CSS 像素大小：8th Wall 自己會乘上裝置像素比（先乘會在 2 倍螢幕上放大 2 倍、只顯示左上角四分之一）
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  ui.root.prepend(canvas);

  const HIT_TYPES = ['DETECTED_SURFACE', 'ESTIMATED_SURFACE', 'FEATURE_POINT'];
  const xrHit = (x, y) => {
    const hits = XR8.XrController.hitTest(x, y, HIT_TYPES);
    if (!hits || !hits.length) return null;
    hits.sort((a, b) => HIT_TYPES.indexOf(a.type) - HIT_TYPES.indexOf(b.type));
    const h = hits[0];
    const position = new THREE.Vector3(h.position.x, h.position.y, h.position.z);
    // 8th Wall 的 hit 以水平面為主：法向量取世界 Y
    return { position, normal: new THREE.Vector3(0, 1, 0), type: h.type === 'FEATURE_POINT' ? 'point' : 'plane', distance: h.distance };
  };
  s._hitTest = (x, y) => xrHit(x, y);

  // 平面重新貼合：每 0.3 秒在每個放置物（holder）的畫面位置做 hit-test（只取平面），
  // 把它往 8th Wall 目前認為的平面拉 30%（位移介於物件大小的 1%–50% 才動，避免抖動與誤判）
  let lastRefit = 0;
  s.refits = 0;
  const refitSurface = (now) => {
    if (opts.surfaceRefit === false || now - lastRefit < 300 || !s._placed.size) return;
    lastRefit = now;
    for (const holder of s._placed) {
      const p = holder.position.clone().project(s.camera);
      if (p.z >= 1 || Math.abs(p.x) > 0.8 || Math.abs(p.y) > 0.8) continue;
      const hits = XR8.XrController.hitTest((p.x + 1) / 2, (1 - p.y) / 2, ['DETECTED_SURFACE', 'ESTIMATED_SURFACE']);
      if (!hits || !hits.length) continue;
      const target = new THREE.Vector3(hits[0].position.x, hits[0].position.y, hits[0].position.z);
      const box = new THREE.Box3().setFromObject(holder);
      const size = Math.max(0.05, box.getSize(new THREE.Vector3()).length());
      const d = target.distanceTo(holder.position);
      if (d > size * 0.01 && d < size * 0.5) {
        holder.position.lerp(target, 0.3);
        s.refits++;
      }
    }
  };

  let prev = performance.now();
  const ready = new Promise((resolve, reject) => {
    // 預設絕對尺度（公尺）：相對尺度在桌面上拉近拉遠、繞行時誤差大（實測）
    XR8.XrController.configure({ scale: opts.absoluteScale === false ? 'responsive' : 'absolute' });
    XR8.addCameraPipelineModules([
      XR8.GlTextureRenderer.pipelineModule(),
      XR8.Threejs.pipelineModule(),
      XR8.XrController.pipelineModule(),
      {
        name: 'webslam',
        onStart: () => {
          const { scene, camera, renderer } = XR8.Threejs.xrScene();
          s.scene = scene;
          s.camera = camera;
          s.renderer = renderer;
          scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2));
          const sun = new THREE.DirectionalLight(0xffffff, 1.5);
          sun.position.set(1, 3, 2);
          scene.add(sun);
          s._reticle = makeReticle(THREE);
          scene.add(s._reticle);
          camera.position.set(0, opts.cameraHeight ?? 1.4, 0); // 相對尺度：以初始相機高度定單位（約公尺）
          XR8.XrController.updateCameraProjectionMatrix({ origin: camera.position, facing: camera.quaternion });
          s.setStatus('慢慢移動手機，讓它看到桌面或地面');
          resolve();
        },
        onUpdate: () => {
          const now = performance.now();
          const dt = (now - prev) / 1000;
          prev = now;
          const hit = xrHit(0.5, 0.5);
          s._setReticle(hit);
          if (hit && ui.status.textContent.startsWith('慢慢移動')) s.setStatus('');
          refitSurface(now);
          s._tick(now / 1000, dt);
        },
        onException: (e) => reject(e),
      },
    ]);
    XR8.run({ canvas });
  });

  // 點擊：放置
  let down = null;
  canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 12) return;
    const hit = xrHit(e.clientX / innerWidth, e.clientY / innerHeight);
    if (hit) s.emit('select', hit);
    else s.setStatus('這裡找不到平面，請對著桌面或地面再點一次');
  });

  s.recenter = () => XR8.XrController.recenter();
  s._stop = async () => {
    XR8.stop();
    XR8.clearCameraPipelineModules();
  };
  await ready;
  return s;
}

// ---------------------------------------------------------------------------
// 情境 3：PC 抽象世界（沒有可用相機）
// ---------------------------------------------------------------------------

async function startDesktop(THREE, ui, opts) {
  const s = new WebSLAMSession(THREE, 'desktop', ui, opts);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  ui.root.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opts.desktopBackground ?? 0x1d2530);
  scene.fog = new THREE.Fog(scene.background, 12, 40);
  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 200);
  camera.position.set(0, opts.cameraHeight ?? 1.4, 1.6);
  camera.rotation.order = 'YXZ';
  let yaw = 0;
  let pitch = -0.45;

  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(3, 6, 2);
  sun.castShadow = true;
  scene.add(sun);
  // 抽象世界：無限延伸感的網格地面（y = 0 是「偵測到的平面」）
  const grid = new THREE.GridHelper(80, 160, 0x4fd1c5, 0x3a4a5a);
  grid.material.transparent = true;
  grid.material.opacity = 0.6;
  scene.add(grid);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.25 }));
  floor.receiveShadow = true;
  scene.add(floor);

  s.scene = scene;
  s.camera = camera;
  s.renderer = renderer;
  s._reticle = makeReticle(THREE);
  scene.add(s._reticle);

  const ray = new THREE.Raycaster();
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  s._hitTest = (x, y) => {
    ray.setFromCamera({ x: x * 2 - 1, y: -(y * 2 - 1) }, camera);
    const p = ray.ray.intersectPlane(floorPlane, new THREE.Vector3());
    if (!p || p.distanceTo(camera.position) > 60) return null;
    return { position: p, normal: new THREE.Vector3(0, 1, 0), type: 'plane' };
  };

  // 操作：W/S 前後、A/D 左右、Q/E 下降／上升（Shift 加速），滑鼠拖曳轉視角，點擊放置
  const keys = new Set();
  const onKey = (e, down) => {
    if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if ('wasdqe'.includes(k) || k === 'shift' || k.startsWith('arrow')) {
      if (down) keys.add(k);
      else keys.delete(k);
      if (k.startsWith('arrow')) e.preventDefault();
    }
  };
  const kd = (e) => onKey(e, true);
  const ku = (e) => onKey(e, false);
  const blur = () => keys.clear();
  window.addEventListener('keydown', kd);
  window.addEventListener('keyup', ku);
  window.addEventListener('blur', blur);

  const el = renderer.domElement;
  let drag = null;
  el.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', (e) => {
    if (!drag) return;
    yaw -= (e.clientX - drag.x) * 0.004;
    pitch = Math.max(-1.5, Math.min(1.5, pitch - (e.clientY - drag.y) * 0.004));
    drag.x = e.clientX;
    drag.y = e.clientY;
  });
  el.addEventListener('pointerup', (e) => {
    const moved = drag && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5;
    drag = null;
    if (moved) return;
    const hit = s._hitTest(e.clientX / innerWidth, e.clientY / innerHeight);
    if (hit) s.emit('select', hit);
  });
  const onResize = () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  };
  window.addEventListener('resize', onResize);

  if (opts.showHelp !== false) {
    const help = document.createElement('div');
    help.className = 'webslam-help';
    help.textContent = 'PC 模擬模式\nW/S 前後　A/D 左右\nQ 下降　E 上升（Shift 加速）\n拖曳滑鼠轉視角　點擊地面放置';
    ui.root.appendChild(help);
  }
  s.setStatus('');

  const fwd = new THREE.Vector3();
  const right = new THREE.Vector3();
  let prev = performance.now();
  let raf = 0;
  const loop = () => {
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    const dt = Math.min(0.1, (now - prev) / 1000);
    prev = now;
    if (keys.has('arrowleft')) yaw += 1.6 * dt;
    if (keys.has('arrowright')) yaw -= 1.6 * dt;
    if (keys.has('arrowup')) pitch = Math.min(1.5, pitch + 1.2 * dt);
    if (keys.has('arrowdown')) pitch = Math.max(-1.5, pitch - 1.2 * dt);
    camera.rotation.set(pitch, yaw, 0);
    const speed = (opts.moveSpeed ?? 1.5) * (keys.has('shift') ? 3 : 1) * dt;
    fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw)); // 水平前方
    right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    if (keys.has('w')) camera.position.addScaledVector(fwd, speed);
    if (keys.has('s')) camera.position.addScaledVector(fwd, -speed);
    if (keys.has('d')) camera.position.addScaledVector(right, speed);
    if (keys.has('a')) camera.position.addScaledVector(right, -speed);
    if (keys.has('e')) camera.position.y += speed;
    if (keys.has('q')) camera.position.y = Math.max(0.05, camera.position.y - speed);
    s._setReticle(s._hitTest(0.5, 0.5));
    s._tick(now / 1000, dt);
    renderer.render(scene, camera);
  };
  loop();

  s._stop = async () => {
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', kd);
    window.removeEventListener('keyup', ku);
    window.removeEventListener('blur', blur);
    window.removeEventListener('resize', onResize);
    renderer.dispose();
  };
  return s;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * 啟動。**必須在使用者點擊（或觸控）事件裡呼叫**（相機、WebXR、iOS 動作權限都要求使用者手勢）。
 * @param {object} [options]
 * @param {'auto'|'webxr'|'8thwall'|'desktop'} [options.mode='auto']
 * @param {object}  [options.THREE]          已載入的 three.js 模組（沒給就自動載入 r170；同一頁請用同一份 three）
 * @param {HTMLElement} [options.container]  畫面掛在哪裡（預設 body，全螢幕）
 * @param {boolean} [options.reticle=true]   顯示畫面中央的瞄準圈
 * @param {boolean} [options.showStatus=true] 顯示內建狀態文字
 * @param {boolean} [options.anchors=true]   WebXR 放置時建立錨點
 * @param {boolean} [options.absoluteScale=true] 8th Wall 用絕對尺度（公尺）；false 改回相對尺度
 * @param {boolean} [options.surfaceRefit=true] 8th Wall 放置後每 0.3 秒把物件貼回目前的平面
 * @param {boolean} [options.desktopCamera=false] PC 有相機時改試 8th Wall（預設 PC 一律用抽象世界）
 * @param {boolean} [options.fallbackToDesktop=true] 啟動失敗（拒絕相機、不支援）時退回 PC 抽象世界
 * @param {number}  [options.cameraHeight=1.4] PC／8th Wall 的初始相機高度（公尺）
 * @param {number}  [options.moveSpeed=1.5]   PC 移動速度（公尺／秒）
 * @returns {Promise<WebSLAMSession>}
 */
async function start(options = {}) {
  // iOS：動作權限必須在使用者點擊的「同一個同步流程」裡要求，任何 await 之後再要求都會被直接拒絕
  // （8th Wall 會顯示「AR requires access to device motion sensors」）。所以這行一定要在所有 await 之前。
  const motionAsk = isMobile() ? requestMotionPermission() : Promise.resolve([]);
  const opts = { reticle: true, showStatus: true, anchors: true, fallbackToDesktop: true, ...options, _motionAsk: motionAsk };
  let mode = await detect(opts);
  const THREE = opts.THREE || window.THREE || (await import(/* webpackIgnore: true */ THREE_URL));
  const ui = makeRoot(opts.container);
  try {
    const s = mode === 'webxr' ? await startWebXR(THREE, ui, opts) : mode === '8thwall' ? await start8thWall(THREE, ui, opts) : await startDesktop(THREE, ui, opts);
    return s;
  } catch (err) {
    ui.root.remove();
    if (mode !== 'desktop' && opts.fallbackToDesktop) {
      console.warn(`[WebSLAM] ${mode} 啟動失敗，改用 PC 抽象世界：`, err);
      const ui2 = makeRoot(opts.container);
      const s = await startDesktop(THREE, ui2, opts);
      s.fallbackReason = String(err && err.message ? err.message : err);
      return s;
    }
    throw err;
  }
}

const WebSLAM = { start, detect, version: VERSION };
if (typeof window !== 'undefined') window.WebSLAM = WebSLAM;
export { start, detect, VERSION as version };
export default WebSLAM;
