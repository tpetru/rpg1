// Bus Simulator 2026 · Iași — joc 3D într-un singur fișier JS, Three.js 0.160, fără build.
// Harta e o versiune stilizată a Iașiului (după OpenStreetMap): nordul e -z, estul e +x, 1 unitate = 1 m.
// Structura: utilitare → texturi procedurale → rețeaua de străzi (NODES/EDGES) → geometria orașului →
// clădiri și repere → semafoare → autobuz (fizică + model) → trafic → linii, stații și pasageri → HUD → buclă.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const $ = (id) => document.getElementById(id);
const isTouch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
if (isTouch) document.body.classList.add('touch');
const lbar = $('lbar');
const setLoad = (p) => { lbar.style.width = Math.round(p * 100) + '%'; };
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

// ---------------------------------------------------------------- utilitare
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
let R = mulberry32(2026);
const rr = (a, b) => a + (b - a) * R();
const ri = (a, b) => Math.floor(rr(a, b + 1));
const pick = (arr) => arr[Math.floor(R() * arr.length)];
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const TAU = Math.PI * 2;
const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return d; };

function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az; const L2 = dx * dx + dz * dz || 1;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / L2, 0, 1);
  const x = ax + dx * t - px, z = az + dz * t - pz; return { d: Math.sqrt(x * x + z * z), t };
}
function segInter(a, b, c, d) { // intersecția segmentelor ab și cd (x,z) sau null
  const r1 = b.x - a.x, r2 = b.z - a.z, s1 = d.x - c.x, s2 = d.z - c.z;
  const den = r1 * s2 - r2 * s1; if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * s2 - (c.z - a.z) * s1) / den, u = ((c.x - a.x) * r2 - (c.z - a.z) * r1) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a.x + r1 * t, z: a.z + r2 * t, t };
}
function lineInter(p, d, q, e) { // intersecția dreptelor p+t·d și q+s·e → t
  const den = d.x * e.z - d.z * e.x; if (Math.abs(den) < 1e-6) return null;
  return ((q.x - p.x) * e.z - (q.z - p.z) * e.x) / den;
}

// OBB 2D: x,z centru, hw jumătate pe axa locală x, hd pe axa locală z, rot = unghi ca la rotation.y
function obb(x, z, hw, hd, rot) { return { k: 'b', x, z, hw, hd, rot, c: Math.cos(rot), s: Math.sin(rot), r: Math.hypot(hw, hd) }; }
function obbHit(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  if (dx * dx + dz * dz > (a.r + b.r) * (a.r + b.r)) return false;
  const axes = [[a.c, -a.s], [a.s, a.c], [b.c, -b.s], [b.s, b.c]];
  for (const [nx, nz] of axes) {
    const ra = a.hw * Math.abs(a.c * nx - a.s * nz) + a.hd * Math.abs(a.s * nx + a.c * nz);
    const rb = b.hw * Math.abs(b.c * nx - b.s * nz) + b.hd * Math.abs(b.s * nx + b.c * nz);
    if (Math.abs(dx * nx + dz * nz) > ra + rb) return false;
  }
  return true;
}
function circObb(cx, cz, r, b) {
  const dx = cx - b.x, dz = cz - b.z;
  const lx = dx * b.c - dz * b.s, lz = dx * b.s + dz * b.c; // în coordonatele locale ale cutiei
  const qx = clamp(lx, -b.hw, b.hw), qz = clamp(lz, -b.hd, b.hd);
  return (lx - qx) ** 2 + (lz - qz) ** 2 < r * r;
}

// grilă spațială pentru obstacole (clădiri, copaci, stâlpi, malurile râului)
const CELL = 40;
const grid = new Map();
const OBST = [];
function addObst(o) {
  OBST.push(o);
  const x0 = Math.floor((o.x - o.r) / CELL), x1 = Math.floor((o.x + o.r) / CELL);
  const z0 = Math.floor((o.z - o.r) / CELL), z1 = Math.floor((o.z + o.r) / CELL);
  for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
    const k = i * 100003 + j; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(o);
  }
}
function queryObst(x, z, r, out) {
  out.length = 0; const seen = queryObst.seen || (queryObst.seen = new Set()); seen.clear();
  const x0 = Math.floor((x - r) / CELL), x1 = Math.floor((x + r) / CELL), z0 = Math.floor((z - r) / CELL), z1 = Math.floor((z + r) / CELL);
  for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
    const a = grid.get(i * 100003 + j); if (!a) continue;
    for (const o of a) if (!seen.has(o)) { seen.add(o); out.push(o); }
  }
  return out;
}
function freeAt(b, pad = 0) { // nimic din grilă nu se suprapune cu OBB-ul b
  const tmp = queryObst(b.x, b.z, b.r + pad, []);
  for (const o of tmp) {
    if (o.k === 'b') { if (obbHit(b, pad ? obb(o.x, o.z, o.hw + pad, o.hd + pad, o.rot) : o)) return false; }
    else if (circObb(o.x, o.z, o.r + pad, b)) return false;
  }
  return true;
}

// ---------------------------------------------------------------- randare
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const ANISO = Math.min(8, renderer.capabilities.getMaxAnisotropy());
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 6000);

// ---------------------------------------------------------------- texturi procedurale
function ctex(w, h, draw, linear) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = ANISO;
  t.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  return t;
}
function noise(g, w, h, n, cols, s0 = 1, s1 = 3) {
  for (let i = 0; i < n; i++) { g.fillStyle = cols[i % cols.length]; const s = s0 + Math.random() * (s1 - s0); g.fillRect(Math.random() * w, Math.random() * h, s, s); }
}
function asphalt(g, w, h, base = '#3b3e42') {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  noise(g, w, h, w * h / 6, ['rgba(255,255,255,.05)', 'rgba(0,0,0,.09)', 'rgba(255,255,255,.03)', 'rgba(20,20,20,.07)'], 1, 2.5);
  for (let i = 0; i < 10; i++) { // pete și petice
    g.fillStyle = Math.random() < .5 ? 'rgba(0,0,0,.07)' : 'rgba(255,255,255,.03)';
    g.beginPath(); g.ellipse(Math.random() * w, Math.random() * h, 10 + Math.random() * 40, 6 + Math.random() * 30, Math.random() * 3, 0, TAU); g.fill();
  }
}
// textura de drum: u = pe lățime (tot drumul), v = pe lungime, o plăcuță = 9 m
function roadTex(lanes) {
  return ctex(512, 512, (g, w, h) => {
    asphalt(g, w, h);
    const per = 2 * lanes, lw = w / per;
    for (let k = 0; k < per; k++) { // urme de roți mai închise
      const cx = (k + .5) * lw;
      for (const o of [-.22, .22]) { const gr = g.createLinearGradient(cx + o * lw - 14, 0, cx + o * lw + 14, 0); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(.5, 'rgba(0,0,0,.13)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(cx + o * lw - 14, 0, 28, h); }
    }
    g.fillStyle = '#e9e9e2';
    g.fillRect(6, 0, 7, h); g.fillRect(w - 13, 0, 7, h); // marginile
    if (lanes === 1) { for (let y = 0; y < h; y += 171) g.fillRect(w / 2 - 4, y, 8, 57); } // axă discontinuă 3 m / 6 m
    else {
      g.fillRect(w / 2 - 11, 0, 7, h); g.fillRect(w / 2 + 4, 0, 7, h); // linie dublă continuă
      for (let k = 1; k < lanes; k++) for (const side of [-1, 1]) { const x = w / 2 + side * k * lw; for (let y = 0; y < h; y += 171) g.fillRect(x - 3.5, y, 7, 57); }
    }
    noise(g, w, h, 2500, ['rgba(60,60,60,.25)'], 1, 2); // uzura marcajului
  });
}
const T = {};
T.road1 = roadTex(1); T.road2 = roadTex(2);
T.asph = ctex(256, 256, (g, w, h) => asphalt(g, w, h));
T.zebra = ctex(64, 16, (g, w, h) => { g.fillStyle = '#ecece6'; g.fillRect(0, 0, w / 2, h); noise(g, w / 2, h, 60, ['rgba(80,80,80,.3)'], 1, 2); });
T.pav = ctex(256, 256, (g, w, h) => { // dale de trotuar
  g.fillStyle = '#8d8a84'; g.fillRect(0, 0, w, h);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const v = 130 + Math.random() * 30; g.fillStyle = `rgb(${v + 8},${v + 4},${v})`;
    g.fillRect(x * 32 + 1, y * 32 + 1, 30, 30);
  }
  noise(g, w, h, 4000, ['rgba(0,0,0,.08)', 'rgba(255,255,255,.06)'], 1, 2);
});
T.stone = ctex(256, 256, (g, w, h) => { // piatră cubică / pavaj de piață
  g.fillStyle = '#7d766c'; g.fillRect(0, 0, w, h);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) { const v = 120 + Math.random() * 45; g.fillStyle = `rgb(${v + 10},${v + 2},${v - 8})`; g.fillRect(x * 16 + (y % 2) * 8 + 1, y * 16 + 1, 14, 14); }
  noise(g, w, h, 3000, ['rgba(0,0,0,.08)'], 1, 2);
});
T.grass = ctex(256, 256, (g, w, h) => { g.fillStyle = '#4c6b33'; g.fillRect(0, 0, w, h); noise(g, w, h, 9000, ['#5a7a3c', '#3f5c2a', '#66843f', '#4a6230', '#71874a'], 1, 3); });
T.gravel = ctex(256, 256, (g, w, h) => { g.fillStyle = '#6d6a66'; g.fillRect(0, 0, w, h); noise(g, w, h, 9000, ['#5c5955', '#83807b', '#76726c', '#4e4b48'], 1, 3); });
T.tin = ctex(128, 128, (g, w, h) => { g.fillStyle = '#d8d8d8'; g.fillRect(0, 0, w, h); for (let x = 0; x < w; x += 16) { g.fillStyle = 'rgba(255,255,255,.5)'; g.fillRect(x, 0, 2, h); g.fillStyle = 'rgba(0,0,0,.18)'; g.fillRect(x + 2, 0, 2, h); } noise(g, w, h, 600, ['rgba(0,0,0,.06)'], 1, 3); });
T.water = ctex(256, 256, (g, w, h) => { // hartă de normale pentru apă, din valuri sinusoidale
  const d = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let nx = 0, ny = 0;
    for (let k = 1; k <= 4; k++) { const f = TAU * k / w; nx += Math.cos(x * f * (k % 2 ? 1 : 2) + y * f * .5 + k) * .18 / k; ny += Math.cos(y * f * (k % 2 ? 2 : 1) + x * f * .3 + k * 2) * .18 / k; }
    const i = (y * w + x) * 4; d.data[i] = 128 + nx * 127; d.data[i + 1] = 128 + ny * 127; d.data[i + 2] = 255; d.data[i + 3] = 255;
  }
  g.putImageData(d, 0, 0);
}, true);

// fațade: o plăcuță = nx travee × ny etaje; harta de culoare e deschisă (o colorează culoarea pe vârf)
const FAC = {
  old: { bay: 4.2, fl: 3.9, nx: 4, ny: 4 },
  bloc: { bay: 3.3, fl: 2.8, nx: 4, ny: 4 },
  modern: { bay: 3.2, fl: 3.7, nx: 4, ny: 4 },
  villa: { bay: 3.8, fl: 3.3, nx: 4, ny: 4 },
  gothic: { bay: 4.5, fl: 5.0, nx: 4, ny: 4 },
};
function glassGrad(g, x, y, w, h, lit) {
  const gr = g.createLinearGradient(x, y, x + w * .3, y + h);
  if (lit) { gr.addColorStop(0, '#e9c983'); gr.addColorStop(1, '#a8783e'); }
  else { gr.addColorStop(0, '#9fb6c8'); gr.addColorStop(.45, '#4b6173'); gr.addColorStop(1, '#25313b'); }
  g.fillStyle = gr; g.fillRect(x, y, w, h);
}
function facade(style) {
  const S = 512, cw = S / 4, ch = S / 4;
  const lit = []; for (let i = 0; i < 16; i++) lit.push(Math.random() < (style === 'modern' ? .45 : .32));
  const curtain = []; for (let i = 0; i < 16; i++) curtain.push(Math.random() < .35);
  const draw = (g, emi) => {
    g.fillStyle = emi ? '#000' : (style === 'modern' ? '#4a4f55' : '#f1ece2'); g.fillRect(0, 0, S, S);
    if (!emi) noise(g, S, S, 9000, ['rgba(0,0,0,.035)', 'rgba(255,255,255,.04)', 'rgba(90,80,60,.04)'], 1, 3);
    for (let fy = 0; fy < 4; fy++) for (let fx = 0; fx < 4; fx++) {
      const x0 = fx * cw, y0 = fy * ch, L = lit[fy * 4 + fx];
      if (style === 'old' || style === 'villa') {
        const wx = x0 + 42, wy = y0 + 30, ww = 44, wh = 70;
        if (!emi) {
          g.fillStyle = 'rgba(0,0,0,.08)'; g.fillRect(x0, y0 + ch - 8, cw, 3); // cornișă
          g.fillStyle = 'rgba(255,255,255,.55)'; g.fillRect(x0, y0 + ch - 11, cw, 3);
          g.fillStyle = '#fbf7ef'; g.fillRect(wx - 7, wy - 7, ww + 14, wh + 14); // ancadrament
          g.fillStyle = 'rgba(0,0,0,.18)'; g.fillRect(wx - 9, wy + wh + 6, ww + 18, 5); // pervaz
          if (style === 'old') { g.fillStyle = '#fbf7ef'; g.beginPath(); g.moveTo(wx - 12, wy - 8); g.lineTo(wx + ww / 2, wy - 22); g.lineTo(wx + ww + 12, wy - 8); g.fill(); g.fillStyle = 'rgba(0,0,0,.12)'; g.fillRect(wx - 12, wy - 9, ww + 24, 2); }
          else { g.fillStyle = fx % 2 ? '#5b6e46' : '#6b4b35'; g.fillRect(wx - 20, wy, 12, wh); g.fillRect(wx + ww + 8, wy, 12, wh); }
        }
        glassGrad(g, wx, wy, ww, wh, false);
        if (emi) { g.fillStyle = '#000'; g.fillRect(wx, wy, ww, wh); if (L) { g.fillStyle = curtain[fy * 4 + fx] ? '#c98d4a' : '#ffd79a'; g.fillRect(wx, wy, ww, wh); } }
        else if (curtain[fy * 4 + fx]) { g.fillStyle = 'rgba(235,225,205,.55)'; g.fillRect(wx + 2, wy + 2, ww - 4, wh * .6); }
        g.fillStyle = emi ? '#000' : '#f4f1ea'; g.fillRect(wx + ww / 2 - 2, wy, 4, wh); g.fillRect(wx, wy + wh * .3, ww, 4);
      } else if (style === 'gothic') {
        const wx = x0 + 40, wy = y0 + 26, ww = 48, wh = 80;
        if (!emi) { g.fillStyle = 'rgba(255,255,255,.35)'; g.fillRect(x0 + 4, y0, 6, ch); g.fillStyle = 'rgba(0,0,0,.12)'; g.fillRect(x0 + 10, y0, 3, ch); g.fillStyle = 'rgba(0,0,0,.08)'; g.fillRect(x0, y0 + ch - 6, cw, 6); }
        g.save(); g.beginPath(); g.moveTo(wx, wy + wh); g.lineTo(wx, wy + 22); g.quadraticCurveTo(wx, wy, wx + ww / 2, wy - 10); g.quadraticCurveTo(wx + ww, wy, wx + ww, wy + 22); g.lineTo(wx + ww, wy + wh); g.closePath();
        if (!emi) { g.lineWidth = 9; g.strokeStyle = '#efe6d2'; g.stroke(); }
        g.clip(); glassGrad(g, wx - 5, wy - 12, ww + 10, wh + 14, false);
        if (emi) { g.fillStyle = L ? '#ffcf86' : '#000'; g.fillRect(wx - 5, wy - 12, ww + 10, wh + 14); }
        g.fillStyle = emi ? '#000' : '#e8dcc4'; g.fillRect(wx + ww / 2 - 2, wy - 12, 4, wh + 14); g.restore();
      } else if (style === 'bloc') {
        const wx = x0 + 30, wy = y0 + 24, ww = 68, wh = 56;
        const balc = fx === 1 || fx === 2;
        if (!emi) { g.fillStyle = 'rgba(0,0,0,.18)'; g.fillRect(x0, y0, 2, ch); g.fillRect(x0, y0, cw, 2); } // rosturi panouri
        glassGrad(g, wx, wy, ww, wh, false);
        if (emi) { g.fillStyle = '#000'; g.fillRect(wx, wy, ww, wh); if (L) { g.fillStyle = Math.random() < .3 ? '#cfe0ff' : '#ffd08a'; g.fillRect(wx, wy, ww, wh); } }
        else { g.fillStyle = '#ece8df'; g.fillRect(wx + ww / 2 - 2, wy, 4, wh); g.fillRect(wx, wy, ww, 3); g.fillRect(wx, wy + wh - 3, ww, 3); if (curtain[fy * 4 + fx]) { g.fillStyle = 'rgba(240,230,210,.5)'; g.fillRect(wx + 3, wy + 3, ww / 2 - 6, wh - 6); } }
        if (balc && !emi) {
          g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(x0 + 6, y0 + 84, cw - 12, 4);
          g.fillStyle = (fy + fx) % 3 === 0 ? '#d7cfbf' : '#cfc8bb'; g.fillRect(x0 + 6, y0 + 88, cw - 12, 30);
          g.fillStyle = 'rgba(0,0,0,.12)'; for (let i = 0; i < 6; i++) g.fillRect(x0 + 10 + i * 19, y0 + 90, 2, 26);
        } else if (!emi) { g.fillStyle = 'rgba(0,0,0,.15)'; g.fillRect(wx - 3, wy + wh + 2, ww + 6, 4); }
        if (emi && balc) { g.fillStyle = '#000'; g.fillRect(x0 + 6, y0 + 88, cw - 12, 30); }
      } else { // modern
        const m = 6;
        if (emi) { g.fillStyle = L ? (Math.random() < .5 ? '#dff0ff' : '#fff1d6') : '#000'; g.fillRect(x0 + m, y0 + m, cw - 2 * m, ch - 26); }
        else {
          const gr = g.createLinearGradient(x0, y0, x0 + cw, y0 + ch); gr.addColorStop(0, '#7f98ad'); gr.addColorStop(.5, '#3a4e5f'); gr.addColorStop(1, '#22303b');
          g.fillStyle = gr; g.fillRect(x0 + m, y0 + m, cw - 2 * m, ch - 26);
          g.fillStyle = '#2b3036'; g.fillRect(x0, y0 + ch - 20, cw, 20);
          g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x0 + m, y0 + m, 3, ch - 26);
        }
      }
    }
  };
  const map = ctex(S, S, (g) => draw(g, false));
  const emi = ctex(S, S, (g) => draw(g, true));
  return { map, emi };
}
const SHOPS = ['FARMACIE', 'CAFENEA', 'BRUTĂRIE', 'FLORĂRIE', 'BANCA', 'LIBRĂRIE', 'MAGAZIN', 'PIZZERIE', 'SHAORMA', 'OPTICĂ', 'CARMANGERIE', 'COFETĂRIE', 'BIROU', 'PAPETĂRIE', 'BISTRO', 'TELEFOANE'];
const shopCols = ['#b8322b', '#1f5fa8', '#2e7d3a', '#d38a12', '#6b2f8f', '#1c7f86', '#333'];
function shopTex(emi) {
  return ctex(1024, 128, (g, w, h) => {
    g.fillStyle = emi ? '#000' : '#d8d2c6'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 4; i++) {
      const x0 = i * 256, col = shopCols[(i * 3 + 1) % shopCols.length], name = SHOPS[(i * 5 + 3) % SHOPS.length];
      g.fillStyle = emi ? '#000' : col; g.fillRect(x0 + 8, 6, 240, 30);
      g.fillStyle = emi ? '#fff2cc' : '#fff'; g.font = '800 22px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(name, x0 + 128, 22);
      if (emi) { g.fillStyle = '#7a6440'; g.fillRect(x0 + 16, 42, 222, 80); g.fillStyle = '#000'; g.fillRect(x0 + 160, 50, 6, 72); continue; }
      const gr = g.createLinearGradient(0, 40, 0, 128); gr.addColorStop(0, '#5d7283'); gr.addColorStop(1, '#1d262e');
      g.fillStyle = gr; g.fillRect(x0 + 16, 42, 222, 86);
      g.fillStyle = 'rgba(255,255,255,.12)'; for (let k = 0; k < 6; k++) g.fillRect(x0 + 24 + k * 34, 70 + (k % 2) * 14, 22, 40);
      g.fillStyle = '#2a2f35'; g.fillRect(x0 + 160, 42, 6, 86); g.fillRect(x0 + 16, 42, 222, 4);
    }
  });
}
T.shop = shopTex(false); T.shopE = shopTex(true);
T.ornate = ctex(256, 256, (g, w, h) => { // dantela de piatră de la Trei Ierarhi
  g.fillStyle = '#c4a46a'; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#8f7240'; g.lineWidth = 3;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const cx = x * 32 + 16, cy = y * 32 + 16;
    g.beginPath(); g.moveTo(cx - 13, cy); g.lineTo(cx, cy - 13); g.lineTo(cx + 13, cy); g.lineTo(cx, cy + 13); g.closePath(); g.stroke();
    g.beginPath(); g.arc(cx, cy, 5, 0, TAU); g.stroke();
  }
  for (let y = 0; y < h; y += 64) { g.fillStyle = '#d9bd84'; g.fillRect(0, y, w, 6); g.fillStyle = '#7b5f30'; g.fillRect(0, y + 6, w, 2); }
  noise(g, w, h, 3000, ['rgba(0,0,0,.06)', 'rgba(255,255,255,.05)'], 1, 2);
});
function textTex(text, w, h, fg, bg, font) {
  return ctex(w, h, (g) => { g.fillStyle = bg; g.fillRect(0, 0, w, h); g.fillStyle = fg; g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2 + 2); });
}
function clockTex() {
  return ctex(256, 256, (g) => {
    g.fillStyle = '#d9cfb8'; g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#f7f2e2'; g.beginPath(); g.arc(128, 128, 110, 0, TAU); g.fill();
    g.strokeStyle = '#2a2a2a'; g.lineWidth = 8; g.stroke();
    g.fillStyle = '#222'; for (let i = 0; i < 12; i++) { g.save(); g.translate(128, 128); g.rotate(i * TAU / 12); g.fillRect(-4, -100, 8, 20); g.restore(); }
    g.lineCap = 'round'; g.lineWidth = 9; g.beginPath(); g.moveTo(128, 128); g.lineTo(128 + 45, 128 - 40); g.stroke();
    g.lineWidth = 6; g.beginPath(); g.moveTo(128, 128); g.lineTo(128, 40); g.stroke();
  });
}

// ---------------------------------------------------------------- constructor de geometrie (poziții, normale, uv, culori)
class GB {
  constructor() { this.p = []; this.n = []; this.u = []; this.c = []; this.i = []; this.col = [1, 1, 1]; }
  get count() { return this.p.length / 3; }
  v(x, y, z, nx, ny, nz, u, w) { this.p.push(x, y, z); this.n.push(nx, ny, nz); this.u.push(u, w); this.c.push(this.col[0], this.col[1], this.col[2]); return this.count - 1; }
  // patrulater a,b,c,d (fiecare [x,y,z,u,v]) cu normala n; ordinea se corectează singură
  quad(a, b, c, d, n) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const i0 = this.count; for (const q of [a, b, c, d]) this.v(q[0], q[1], q[2], n[0], n[1], n[2], q[3], q[4]);
    if (cx * n[0] + cy * n[1] + cz * n[2] >= 0) this.i.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
    else this.i.push(i0, i0 + 2, i0 + 1, i0, i0 + 3, i0 + 2);
  }
  tri(a, b, c, n) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (!n) { const l = Math.hypot(cx, cy, cz) || 1; n = [cx / l, cy / l, cz / l]; }
    const i0 = this.count; for (const q of [a, b, c]) this.v(q[0], q[1], q[2], n[0], n[1], n[2], q[3] || 0, q[4] || 0);
    if (cx * n[0] + cy * n[1] + cz * n[2] >= 0) this.i.push(i0, i0 + 1, i0 + 2); else this.i.push(i0, i0 + 2, i0 + 1);
  }
  // poligon orizontal (puncte {x,z}) la înălțimea y, uv = coordonate de lume / sc
  poly(pts, y, sc = 8, up = 1) {
    const v2 = pts.map((p) => new THREE.Vector2(p.x, p.z));
    let tris; try { tris = THREE.ShapeUtils.triangulateShape(v2, []); } catch (e) { return; }
    for (const t of tris) {
      const a = pts[t[0]], b = pts[t[1]], c = pts[t[2]];
      this.tri([a.x, y, a.z, a.x / sc, a.z / sc], [b.x, y, b.z, b.x / sc, b.z / sc], [c.x, y, c.z, c.x / sc, c.z / sc], [0, up, 0]);
    }
  }
  // prismă: poligon la y0..y1 cu pereți (uv pereți: lungime / sc)
  prism(pts, y0, y1, sc = 8, top = true) {
    if (top) this.poly(pts, y1, sc);
    let cx = 0, cz = 0; for (const p of pts) { cx += p.x; cz += p.z; } cx /= pts.length; cz /= pts.length;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], b = pts[(k + 1) % pts.length];
      let nx = b.z - a.z, nz = -(b.x - a.x); const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
      const mx = (a.x + b.x) / 2 - cx, mz = (a.z + b.z) / 2 - cz; if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; }
      this.quad([a.x, y0, a.z, 0, 0], [b.x, y0, b.z, l / sc, 0], [b.x, y1, b.z, l / sc, (y1 - y0) / sc], [a.x, y1, a.z, 0, (y1 - y0) / sc], [nx, 0, nz]);
    }
  }
  // adaugă o geometrie Three (transformată cu matricea m) cu culoarea curentă
  geo(g, m) {
    const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
    const nm = new THREE.Matrix3().getNormalMatrix(m), v = new THREE.Vector3(), n = new THREE.Vector3();
    const i0 = this.count;
    for (let k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k).applyMatrix4(m); n.fromBufferAttribute(nor, k).applyMatrix3(nm).normalize();
      this.v(v.x, v.y, v.z, n.x, n.y, n.z, uv ? uv.getX(k) : 0, uv ? uv.getY(k) : 0);
    }
    if (g.index) for (let k = 0; k < g.index.count; k++) this.i.push(i0 + g.index.getX(k));
    else for (let k = 0; k < pos.count; k++) this.i.push(i0 + k);
  }
  box(x, y, z, w, h, d, ry = 0, rx = 0, rz = 0) { const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)); this.geo(new THREE.BoxGeometry(w, h, d), m); }
  add(geom, x, y, z, ry = 0, sx = 1, sy = 1, sz = 1, rx = 0, rz = 0) { const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz)); this.geo(geom, m); }
  color(c) { const k = new THREE.Color(c); this.col = [k.r, k.g, k.b]; return this; }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
    g.computeBoundingSphere(); return g;
  }
  mesh(mat, cast = true, recv = true) { const m = new THREE.Mesh(this.build(), mat); m.castShadow = cast; m.receiveShadow = recv; scene.add(m); return m; }
}
// GB pe bucăți (după grila de 400 m), ca frustum culling-ul să lucreze la clădiri
class ChunkGB {
  constructor(size = 400) { this.size = size; this.m = new Map(); this.col = '#fff'; }
  at(x, z) { const k = Math.floor(x / this.size) + ',' + Math.floor(z / this.size); let g = this.m.get(k); if (!g) { g = new GB(); this.m.set(k, g); } return g; }
  meshes(mat, cast = true, recv = true) { const out = []; for (const g of this.m.values()) if (g.count) out.push(g.mesh(mat, cast, recv)); return out; }
}

// ---------------------------------------------------------------- materiale
const M = {};
const std = (o) => new THREE.MeshStandardMaterial(o);
M.road1 = std({ map: T.road1, roughness: .92, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
M.road2 = std({ map: T.road2, roughness: .92, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
M.inter = std({ map: T.asph, roughness: .92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
M.zebra = std({ map: T.zebra, roughness: .8, transparent: true, alphaTest: .5, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
M.mark = std({ color: 0xe9e9e2, roughness: .8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
M.pav = std({ map: T.pav, roughness: .9, vertexColors: true });
M.stone = std({ map: T.stone, roughness: .9, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
M.grassP = std({ map: T.grass, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
M.gravel = std({ map: T.gravel, roughness: 1, vertexColors: true });
M.tin = std({ map: T.tin, roughness: .55, metalness: .35, vertexColors: true });
M.plain = std({ roughness: .8, vertexColors: true });
M.metal = std({ roughness: .35, metalness: .8, vertexColors: true });
M.shop = std({ map: T.shop, emissiveMap: T.shopE, emissive: 0xffe0b0, emissiveIntensity: 0, roughness: .5 });
M.ornate = std({ map: T.ornate, roughness: .85, vertexColors: true });
M.glass = new THREE.MeshPhysicalMaterial({ color: 0x8fa9bb, roughness: .05, metalness: .6, envMapIntensity: 1.6, vertexColors: true });
const FM = {};
for (const st of Object.keys(FAC)) {
  const f = facade(st);
  FM[st] = std({ map: f.map, emissiveMap: f.emi, emissive: 0xffd9a0, emissiveIntensity: 0, roughness: st === 'modern' ? .15 : .85, metalness: st === 'modern' ? .55 : 0, vertexColors: true, envMapIntensity: st === 'modern' ? 1.5 : .6 });
}
const NIGHT_MATS = [M.shop, ...Object.values(FM)];

// ---------------------------------------------------------------- rețeaua de străzi a Iașiului (stilizată)
// nod: [x, z]; nordul e -z. Nodurile au numele cartierelor / piețelor reale.
const NODES = {
  PAL: [0, 250], TREI: [0, 110], MITR: [0, -40], UNI: [0, -260], CAR1: [40, -520], FUND: [90, -780], COPOU: [150, -1100], COPN: [195, -1380],
  IND1: [330, -290], EMIN: [620, -320], CUCU: [900, -230], TAT: [1200, -120], TAT2: [1520, -40], TATN: [1150, -520],
  ARCU: [-330, -300], GARA: [-720, -340], PAC2: [-480, -700], PAC: [-860, -1000], CUZA: [-300, 60], PPW: [-340, 260], PPIA: [-420, 580], ALEX: [-860, 140],
  PALAS: [300, 250], PANU: [380, 60], PANU2: [680, -20], PROS: [440, 580], SOC: [880, 660], NIC: [300, 920], CUG: [-60, 1100], GALATA: [-720, 920], CONTA: [400, -600],
};
const NODE_NAMES = {
  PAL: 'Palatul Culturii', TREI: 'Trei Ierarhi', MITR: 'Mitropolie', UNI: 'Piața Unirii', CAR1: 'Bd. Carol I', FUND: 'Fundație', COPOU: 'Copou', COPN: 'Agronomie',
  IND1: 'Independenței', EMIN: 'Piața Mihai Eminescu', CUCU: 'Târgu Cucu', TAT: 'Tătărași', TAT2: 'Tătărași Nord', TATN: 'Ciurchi', ARCU: 'Arcu', GARA: 'Gara Iași',
  PAC2: 'Păcurari', PAC: 'Păcurari Capăt', CUZA: 'Cuza Vodă', PPW: 'Podu de Piatră', PPIA: 'Nicolina Pod', ALEX: 'Alexandru cel Bun', PALAS: 'Palas', PANU: 'Anastasie Panu',
  PANU2: 'Sf. Lazăr', PROS: 'Podu Roș', SOC: 'Socola', NIC: 'Nicolina', CUG: 'CUG', GALATA: 'Galata', CONTA: 'Vasile Conta',
};
// muchie: [a, b, benzi pe sens, nume]
const EDGE_DEF = [
  ['PAL', 'TREI', 2, 'Bd. Ștefan cel Mare și Sfânt'], ['TREI', 'MITR', 2, 'Bd. Ștefan cel Mare și Sfânt'], ['MITR', 'UNI', 2, 'Bd. Ștefan cel Mare și Sfânt'],
  ['UNI', 'CAR1', 2, 'Bd. Carol I'], ['CAR1', 'FUND', 2, 'Bd. Carol I'], ['FUND', 'COPOU', 2, 'Bd. Carol I'], ['COPOU', 'COPN', 1, 'Aleea Mihail Sadoveanu'],
  ['UNI', 'IND1', 2, 'Bd. Independenței'], ['IND1', 'EMIN', 2, 'Bd. Independenței'], ['EMIN', 'CUCU', 2, 'Str. Elena Doamna'], ['CUCU', 'TAT', 2, 'Str. Vasile Lupu'], ['TAT', 'TAT2', 1, 'Str. Vasile Lupu'],
  ['CUCU', 'TATN', 1, 'Str. Ciurchi'], ['TATN', 'TAT', 1, 'Str. Nicolae Iorga'],
  ['UNI', 'ARCU', 2, 'Str. Arcu'], ['ARCU', 'GARA', 2, 'Str. Arcu'], ['GARA', 'PAC2', 2, 'Șos. Păcurari'], ['PAC2', 'PAC', 2, 'Șos. Păcurari'], ['PAC2', 'FUND', 1, 'Str. Sărărie'],
  ['MITR', 'CUZA', 1, 'Str. Cuza Vodă'], ['CUZA', 'ARCU', 1, 'Str. Vasile Alecsandri'], ['CUZA', 'PPW', 1, 'Str. Costache Negri'],
  ['PAL', 'PPW', 2, 'Str. Palat'], ['PAL', 'PALAS', 2, 'Str. Palas'], ['PPW', 'PPIA', 2, 'Podu de Piatră'], ['PPW', 'ALEX', 2, 'Bd. Alexandru cel Bun'], ['ALEX', 'GARA', 1, 'Str. Silvestru'],
  ['TREI', 'PANU', 2, 'Str. Anastasie Panu'], ['PANU', 'PANU2', 2, 'Str. Anastasie Panu'], ['PANU2', 'CUCU', 2, 'Str. Anastasie Panu'], ['PANU', 'IND1', 1, 'Str. Sf. Sava'], ['PANU', 'PALAS', 1, 'Str. Sf. Lazăr'],
  ['PALAS', 'PROS', 2, 'Bd. Nicolae Iorga'], ['PROS', 'SOC', 2, 'Bd. Socola'], ['PROS', 'NIC', 2, 'Șos. Nicolina'], ['NIC', 'CUG', 2, 'Șos. Nicolina'],
  ['PPIA', 'GALATA', 1, 'Str. Mitropolit Varlaam'], ['GALATA', 'CUG', 1, 'Bd. Primăverii'], ['PPIA', 'PROS', 1, 'Splaiul Bahlui'],
  ['CAR1', 'CONTA', 1, 'Str. Vasile Conta'], ['CONTA', 'EMIN', 1, 'Str. Vasile Conta'],
];
const LANE = 3.5, SW = 4.2, ROAD_Y = 0.06, CURB = 0.18;
const nodes = {}; for (const [id, [x, z]] of Object.entries(NODES)) nodes[id] = { id, x, z, edges: [] };
const edges = EDGE_DEF.map(([a, b, lanes, name], i) => {
  const A = nodes[a], B = nodes[b]; const dx = B.x - A.x, dz = B.z - A.z, len = Math.hypot(dx, dz);
  const e = { i, a: A, b: B, lanes, name, hw: lanes * LANE, len, dx: dx / len, dz: dz / len, trimA: 0, trimB: 0 };
  A.edges.push(e); B.edges.push(e); return e;
});
// direcția muchiei văzută din nodul n (spre exterior)
const outDir = (e, n) => e.a === n ? { x: e.dx, z: e.dz } : { x: -e.dx, z: -e.dz };
const setTrim = (e, n, t) => { if (e.a === n) e.trimA = t; else e.trimB = t; };
const getTrim = (e, n) => e.a === n ? e.trimA : e.trimB;
const RT = 15; // raza buclei de întoarcere de la capete de linie

// colțurile intersecțiilor: punctele bordurii și trotuarele de colț
for (const n of Object.values(nodes)) {
  const L = n.edges.map((e) => { const d = outDir(e, n); return { e, d, p: { x: -d.z, z: d.x }, ang: Math.atan2(d.z, d.x) }; }).sort((a, b) => a.ang - b.ang);
  n.sorted = L;
  if (L.length === 1) { const e = L[0].e; setTrim(e, n, Math.sqrt(RT * RT - e.hw * e.hw) - .5); n.cap = true; continue; }
  const tr = L.map(() => 6);
  n.corners = [];
  for (let i = 0; i < L.length; i++) {
    const A = L[i], B = L[(i + 1) % L.length];
    let gap = B.ang - A.ang; if (gap <= 0) gap += TAU;
    const corner = { gap };
    if (gap < Math.PI - .3) {
      // linia bordurii lui A pe partea +p și a lui B pe partea -p
      const pa = { x: n.x + A.p.x * A.e.hw, z: n.z + A.p.z * A.e.hw }, pb = { x: n.x - B.p.x * B.e.hw, z: n.z - B.p.z * B.e.hw };
      const t = lineInter(pa, A.d, pb, B.d), s = lineInter(pb, B.d, pa, A.d);
      corner.C = { x: pa.x + A.d.x * t, z: pa.z + A.d.z * t };
      const oa = { x: n.x + A.p.x * (A.e.hw + SW), z: n.z + A.p.z * (A.e.hw + SW) }, ob = { x: n.x - B.p.x * (B.e.hw + SW), z: n.z - B.p.z * (B.e.hw + SW) };
      const to = lineInter(oa, A.d, ob, B.d);
      corner.Co = { x: oa.x + A.d.x * to, z: oa.z + A.d.z * to };
      // colț rotunjit (raza bordurii ~9 m), ca autobuzul să încapă la viraj
      const half = gap / 2, rc = Math.min(9, 14 * Math.tan(half)), tl = rc / Math.tan(half);
      const C = corner.C, bl = Math.hypot(A.d.x + B.d.x, A.d.z + B.d.z) || 1, bis = { x: (A.d.x + B.d.x) / bl, z: (A.d.z + B.d.z) / bl };
      const O = { x: C.x + bis.x * rc / Math.sin(half), z: C.z + bis.z * rc / Math.sin(half) };
      const TA = { x: C.x + A.d.x * tl, z: C.z + A.d.z * tl }, TB = { x: C.x + B.d.x * tl, z: C.z + B.d.z * tl };
      const a0 = Math.atan2(TA.z - O.z, TA.x - O.x); let a1 = Math.atan2(TB.z - O.z, TB.x - O.x); let da = angDiff(a1, a0);
      corner.arc = []; for (let k = 0; k <= 6; k++) { const an = a0 + da * k / 6; corner.arc.push({ x: O.x + Math.cos(an) * rc, z: O.z + Math.sin(an) * rc }); }
      tr[i] = Math.max(tr[i], t + tl + 2); tr[(i + 1) % L.length] = Math.max(tr[(i + 1) % L.length], s + tl + 2);
    } else {
      const bis = A.ang + gap / 2, bx = Math.cos(bis), bz = Math.sin(bis);
      const r = Math.max(A.e.hw, B.e.hw);
      corner.C = { x: n.x + bx * r, z: n.z + bz * r }; corner.Co = { x: n.x + bx * (r + SW), z: n.z + bz * (r + SW) }; corner.arc = [corner.C];
      tr[i] = Math.max(tr[i], r * .6 + 3); tr[(i + 1) % L.length] = Math.max(tr[(i + 1) % L.length], r * .6 + 3);
    }
    n.corners.push(corner);
  }
  L.forEach((o, i) => setTrim(o.e, n, Math.min(tr[i] + (L.length > 2 ? 1 : 0), o.e.len * .35)));
}
// semafoare la intersecțiile cu 3+ străzi
for (const n of Object.values(nodes)) n.signal = n.edges.length >= 3;

// ---------------------------------------------------------------- râul Bahlui
const RIVER = [[-2000, 370], [-1500, 385], [-1000, 410], [-600, 440], [-300, 448], [0, 470], [250, 466], [480, 480], [800, 510], [1200, 540], [1700, 560], [2000, 565]].map(([x, z]) => ({ x, z }));
const RW = 11; // jumătatea lățimii albiei
function riverDist(x, z) { let m = 1e9; for (let i = 0; i < RIVER.length - 1; i++) { const a = RIVER[i], b = RIVER[i + 1]; const d = segDist(x, z, a.x, a.z, b.x, b.z).d; if (d < m) m = d; } return m; }
function roadDist(x, z, skip) { let m = 1e9, me = null; for (const e of edges) { if (e === skip) continue; const d = segDist(x, z, e.a.x, e.a.z, e.b.x, e.b.z).d - e.hw - SW; if (d < m) { m = d; me = e; } } return { d: m, e: me }; }
// podurile: unde o stradă taie râul
const bridges = [];
for (const e of edges) for (let i = 0; i < RIVER.length - 1; i++) {
  const p = segInter(e.a, e.b, RIVER[i], RIVER[i + 1]); if (p) bridges.push({ e, x: p.x, z: p.z });
}

// ---------------------------------------------------------------- zone (cartiere), parcuri, piețe, excluderi
const ZONES = { // dreptunghiuri unde nu se pun clădiri generate
  palace: [-80, 262, 80, 432], palas: [380, 280, 560, 380], mitr: [-150, -190, -45, -95], trei: [18, 145, 80, 205], teatru: [-240, -250, -160, -165],
  unirea: [70, -370, 130, -320], cuza: [-85, -350, -35, -300], univ: [110, -760, 230, -590], copou: [225, -1370, 470, -1090], gara: [-880, -480, -700, -385],
  rails: [-1500, -480, -690, -430], plazaPal: [-80, 225, 80, 262],
};
function inZone(x, z, pad = 0) { for (const k in ZONES) { const [a, b, c, d] = ZONES[k]; if (x > a - pad && x < c + pad && z > b - pad && z < d + pad) return k; } return null; }
function district(x, z) {
  const dc = Math.hypot(x * .9, (z + 40) * .75);
  if (z < -820) return 'copou';
  if (dc < 420) return 'center';
  if (x > 760 || z > 640 || x < -560) return 'bloc';
  return 'mixed';
}

// ---------------------------------------------------------------- sol
const GX0 = -2000, GZ0 = -1950, GW = 4000, GH = 3600;
const groundTex = ctex(2048, 2048, (g, w, h) => {
  const X = (x) => (x - GX0) / GW * w, Z = (z) => (z - GZ0) / GH * h;
  g.fillStyle = '#5d6b3e'; g.fillRect(0, 0, w, h);
  noise(g, w, h, 60000, ['#66763f', '#4f5f34', '#6f7a4a', '#5a6339', '#77714f'], 1, 4);
  // oraș: pământ bătătorit, iarbă uzată, asfalt vechi între blocuri
  for (let i = 0; i < 9000; i++) {
    const x = rr(-1600, 1700), z = rr(-1500, 1250); if (Math.hypot(x / 1.3, z) > 1500) continue;
    g.fillStyle = pick(['rgba(110,104,92,.35)', 'rgba(96,94,90,.3)', 'rgba(84,98,60,.35)', 'rgba(120,112,95,.25)']);
    g.beginPath(); g.ellipse(X(x), Z(z), rr(2, 9), rr(2, 9), R() * 3, 0, TAU); g.fill();
  }
  // malurile Bahluiului: beton și iarbă
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = '#6f7752'; g.lineWidth = (RW + 18) * 2 / GW * w; g.beginPath(); RIVER.forEach((p, i) => i ? g.lineTo(X(p.x), Z(p.z)) : g.moveTo(X(p.x), Z(p.z))); g.stroke();
  g.strokeStyle = '#8a8a80'; g.lineWidth = (RW + 6) * 2 / GW * w; g.stroke();
  g.strokeStyle = '#3c4a3e'; g.lineWidth = RW * 2 / GW * w; g.stroke();
  // Copou: iarbă verde
  const [a, b, c, d] = ZONES.copou; g.fillStyle = '#4f7a35'; g.fillRect(X(a), Z(b), X(c) - X(a), Z(d) - Z(b));
  noise(g, w, h, 0, ['#000']);
}, false);
groundTex.wrapS = groundTex.wrapT = THREE.ClampToEdgeWrapping;
const detailTex = ctex(256, 256, (g, w, h) => { g.fillStyle = '#9a9a9a'; g.fillRect(0, 0, w, h); noise(g, w, h, 12000, ['#b4b4b4', '#828282', '#a8a8a8', '#6e6e6e', '#c0c0c0'], 1, 3); });
M.ground = std({ map: groundTex, roughness: 1 });
M.ground.onBeforeCompile = (s) => {
  s.uniforms.detail = { value: detailTex };
  s.fragmentShader = 'uniform sampler2D detail;\n' + s.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.rgb *= texture2D(detail, vMapUv * vec2(520.0, 470.0)).rgb * 1.55;');
};
{
  const SX = 420, SZ = 380;
  const g = new THREE.PlaneGeometry(GW, GH, SX, SZ); g.rotateX(-Math.PI / 2); g.translate(GX0 + GW / 2, 0, GZ0 + GH / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    const d = riverDist(x, z);
    let y = -3.4 * (1 - smooth(RW - 1, RW + 16, d));
    p.setY(i, y);
  }
  g.computeVertexNormals();
  // uv: v trebuie să crească spre +z (canvas: sus = z mic)
  const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - (p.getZ(i) - GZ0) / GH);
  const ground = new THREE.Mesh(g, M.ground); ground.receiveShadow = true; scene.add(ground);
  groundTex.flipY = false; groundTex.needsUpdate = true;
  for (let i = 0; i < uv.count; i++) uv.setY(i, (p.getZ(i) - GZ0) / GH);
  // dincolo de hartă: câmpie, apoi dealurile Iașiului (cele șapte coline)
  const far = new THREE.Mesh(new THREE.RingGeometry(1900, 7000, 64, 1), std({ color: 0x55603a, roughness: 1 }));
  far.rotation.x = -Math.PI / 2; far.position.y = -.15; scene.add(far);
  const hg = new GB(); const hc = new THREE.Color();
  const NH = 96;
  for (let i = 0; i < NH; i++) {
    const a0 = i / NH * TAU, a1 = (i + 1) / NH * TAU;
    const hh = (a) => 60 + 70 * Math.sin(a * 3 + 1) + 45 * Math.sin(a * 7 + 2) + 25 * Math.sin(a * 13);
    const r0 = 2600, r1 = 3400;
    const P = (a, r, y) => [Math.cos(a) * r, y, Math.sin(a) * r - 150, 0, 0];
    hc.setHSL(.22 + .04 * Math.sin(i), .25, .3); hg.col = [hc.r, hc.g, hc.b];
    hg.quad(P(a0, r0, 0), P(a1, r0, 0), P(a1, r1, Math.max(20, hh(a1))), P(a0, r1, Math.max(20, hh(a0))), [0, 1, 0]);
  }
  const hm = hg.build(); hm.computeVertexNormals(); scene.add(new THREE.Mesh(hm, std({ vertexColors: true, roughness: 1, side: THREE.DoubleSide })));
}
// apa
const waterMat = new THREE.MeshPhysicalMaterial({ color: 0x2f4a48, roughness: .06, metalness: .1, normalMap: T.water, normalScale: new THREE.Vector2(.35, .35), envMapIntensity: 1.2, clearcoat: .6 });
T.water.repeat.set(1, 60);
{
  const g = new GB(); let acc = 0;
  for (let i = 0; i < RIVER.length - 1; i++) {
    const a = RIVER[i], b = RIVER[i + 1]; const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz), px = -dz / l * (RW + 3), pz = dx / l * (RW + 3);
    g.quad([a.x - px, -2.25, a.z - pz, 0, acc / 60], [a.x + px, -2.25, a.z + pz, 1, acc / 60], [b.x + px, -2.25, b.z + pz, 1, (acc + l) / 60], [b.x - px, -2.25, b.z - pz, 0, (acc + l) / 60], [0, 1, 0]);
    acc += l;
  }
  const m = new THREE.Mesh(g.build(), waterMat); m.receiveShadow = true; scene.add(m);
}
// malurile sunt obstacole, mai puțin sub poduri
for (let i = 0; i < RIVER.length - 1; i++) {
  const a = RIVER[i], b = RIVER[i + 1]; const l = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(l / 16);
  const rot = Math.atan2(b.x - a.x, b.z - a.z);
  for (let k = 0; k < n; k++) {
    const x = lerp(a.x, b.x, (k + .5) / n), z = lerp(a.z, b.z, (k + .5) / n);
    if (bridges.some((br) => Math.hypot(br.x - x, br.z - z) < 34)) continue;
    addObst(obb(x, z, RW + 5, l / n / 2 + 1, rot));
  }
}

// ---------------------------------------------------------------- străzi, intersecții, trotuare
const roadG = { 1: new GB(), 2: new GB() }, interG = new GB(), zebraG = new GB(), markG = new GB(), sideG = new GB();
const P2 = (n, d, t, p, o) => ({ x: n.x + d.x * t + p.x * o, z: n.z + d.z * t + p.z * o });
for (const e of edges) {
  const d = { x: e.dx, z: e.dz }, p = { x: -e.dz, z: e.dx };
  const s0 = e.trimA, s1 = e.len - e.trimB, g = roadG[e.lanes];
  const A0 = P2(e.a, d, s0, p, -e.hw), A1 = P2(e.a, d, s0, p, e.hw), B1 = P2(e.a, d, s1, p, e.hw), B0 = P2(e.a, d, s1, p, -e.hw);
  g.quad([A0.x, ROAD_Y, A0.z, 0, s0 / 9], [A1.x, ROAD_Y, A1.z, 1, s0 / 9], [B1.x, ROAD_Y, B1.z, 1, s1 / 9], [B0.x, ROAD_Y, B0.z, 0, s1 / 9], [0, 1, 0]);
  for (const side of [-1, 1]) {
    const pts = [P2(e.a, d, s0, p, side * e.hw), P2(e.a, d, s1, p, side * e.hw), P2(e.a, d, s1, p, side * (e.hw + SW)), P2(e.a, d, s0, p, side * (e.hw + SW))];
    sideG.color('#ffffff').prism(pts, 0, CURB, 4);
  }
}
for (const n of Object.values(nodes)) {
  if (n.cap) { // buclă de întoarcere
    const o = n.sorted[0], ga = Math.asin(o.e.hw / RT);
    const pts = []; for (let k = 0; k <= 40; k++) { const a = k / 40 * TAU; pts.push({ x: n.x + Math.cos(a) * RT, z: n.z + Math.sin(a) * RT }); }
    pts.pop(); interG.poly(pts, ROAD_Y, 8);
    const arc = []; const N = 30;
    for (let k = 0; k <= N; k++) { const a = o.ang + ga + (TAU - 2 * ga) * k / N; arc.push({ x: n.x + Math.cos(a) * RT, z: n.z + Math.sin(a) * RT }); }
    for (let k = 0; k < N; k++) {
      const a0 = o.ang + ga + (TAU - 2 * ga) * k / N, a1 = o.ang + ga + (TAU - 2 * ga) * (k + 1) / N;
      sideG.prism([arc[k], arc[k + 1], { x: n.x + Math.cos(a1) * (RT + SW), z: n.z + Math.sin(a1) * (RT + SW) }, { x: n.x + Math.cos(a0) * (RT + SW), z: n.z + Math.sin(a0) * (RT + SW) }], 0, CURB, 4);
    }
    continue;
  }
  const L = n.sorted, poly = [];
  L.forEach((o, i) => {
    const t = getTrim(o.e, n), c = n.corners[i], B = L[(i + 1) % L.length], tb = getTrim(B.e, n);
    const Lp = P2(n, o.d, t, o.p, -o.e.hw), Rp = P2(n, o.d, t, o.p, o.e.hw);
    poly.push(Lp, Rp, ...c.arc);
    const LB = P2(n, B.d, tb, B.p, -B.e.hw);
    sideG.prism([Rp, ...c.arc, LB, P2(n, B.d, tb, B.p, -(B.e.hw + SW)), c.Co, P2(n, o.d, t, o.p, o.e.hw + SW)], 0, CURB, 4);
    if (n.signal) { // trecere de pietoni + linie de oprire pe sensul care intră
      const za = t + .8, zb = t + 4.4, w = o.e.hw * 2;
      const q = (s, off) => P2(n, o.d, s, o.p, off);
      const a1 = q(za, -o.e.hw), a2 = q(za, o.e.hw), a3 = q(zb, o.e.hw), a4 = q(zb, -o.e.hw);
      zebraG.quad([a1.x, ROAD_Y + .01, a1.z, 0, 0], [a2.x, ROAD_Y + .01, a2.z, w, 0], [a3.x, ROAD_Y + .01, a3.z, w, 1], [a4.x, ROAD_Y + .01, a4.z, 0, 1], [0, 1, 0]);
      const b1 = q(t + 5.2, 0), b2 = q(t + 5.2, -o.e.hw + .2), b3 = q(t + 5.7, -o.e.hw + .2), b4 = q(t + 5.7, 0);
      markG.quad([b1.x, ROAD_Y + .01, b1.z, 0, 0], [b2.x, ROAD_Y + .01, b2.z, 0, 0], [b3.x, ROAD_Y + .01, b3.z, 0, 0], [b4.x, ROAD_Y + .01, b4.z, 0, 0], [0, 1, 0]);
    }
  });
  interG.poly(poly, ROAD_Y, 8);
}
roadG[1].mesh(M.road1, false); roadG[2].mesh(M.road2, false); interG.mesh(M.inter, false); zebraG.mesh(M.zebra, false); markG.mesh(M.mark, false);
const sidewalkMesh = sideG.mesh(M.pav, false);
// poduri: tablier, grinzi și parapete
{
  const g = new GB(), rail = new GB();
  for (const br of bridges) {
    const e = br.e, rot = Math.atan2(e.dx, e.dz), span = 2 * (RW + 18);
    const w = 2 * (e.hw + SW);
    g.color('#9c9890').box(br.x, -0.6, br.z, w + .6, 1.3, span, rot);
    for (const side of [-1, 1]) {
      const ox = -e.dz * side * (e.hw + SW - .15), oz = e.dx * side * (e.hw + SW - .15);
      rail.color('#5b6168').box(br.x + ox, CURB + .55, br.z + oz, .08, .08, span, rot);
      rail.box(br.x + ox, CURB + .3, br.z + oz, .05, .05, span, rot);
      for (let k = -span / 2; k <= span / 2; k += 2) rail.box(br.x + ox + e.dx * k, CURB + .3, br.z + oz + e.dz * k, .06, .6, .06, rot);
      addObst(obb(br.x + ox, br.z + oz, .3, span / 2, rot));
    }
    for (const k of [-1, 1]) g.box(br.x + e.dx * k * (RW + 1), -2.4, br.z + e.dz * k * (RW + 1), w - 2, 3, 2, rot);
  }
  g.mesh(M.plain); rail.mesh(M.metal);
}

// ---------------------------------------------------------------- clădiri generate
const facG = {}; for (const st of Object.keys(FAC)) facG[st] = new ChunkGB();
const roofFlat = new ChunkGB(), roofTin = new ChunkGB(), shopG = new ChunkGB(), plainG = new ChunkGB();
const MAPRECTS = []; // pentru minimapă: [colțuri, culoare]
const PAL_OLD = ['#efe3c8', '#e9cfa9', '#f1dcc6', '#d9e2e4', '#efd0bd', '#e7e1cf', '#f3e8b8', '#dcd3c3', '#ead6d0'];
const PAL_BLOC = ['#dcd6c8', '#d4cdbf', '#e2d6b5', '#cfc9bd', '#e9c9a0', '#d8d0c2', '#c9cfd2', '#e6dcc0'];
const PAL_MOD = ['#9fb4c4', '#8aa0b0', '#b4c2c8', '#7f95a3'];
const PAL_ROOF = ['#7b3d2c', '#5b5f5f', '#6d6f6a', '#874a32', '#4e5a4c', '#8b8b86'];
function corners(x, z, w, d, rot) {
  const c = Math.cos(rot), s = Math.sin(rot), X = { x: c, z: -s }, Z = { x: s, z: c };
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({ x: x + X.x * i * w / 2 + Z.x * j * d / 2, z: z + X.z * i * w / 2 + Z.z * j * d / 2 }));
}
function roofTri(g, a, b, c, ctr) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  const mx = (a[0] + b[0] + c[0]) / 3 - ctr[0], my = (a[1] + b[1] + c[1]) / 3 - ctr[1], mz = (a[2] + b[2] + c[2]) / 3 - ctr[2];
  if (nx * mx + ny * my + nz * mz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  g.tri(a, b, c, [nx, ny, nz]);
}
function hipRoof(g, x, z, w, d, rot, H, rh) {
  const cs = corners(x, z, w, d, rot), c = Math.cos(rot), s = Math.sin(rot);
  const along = w >= d, half = Math.abs(w - d) / 2;
  const ax = along ? { x: c, z: -s } : { x: s, z: c };
  const r0 = { x: x - ax.x * half, z: z - ax.z * half }, r1 = { x: x + ax.x * half, z: z + ax.z * half };
  const V = (p, y) => [p.x, y, p.z, p.x / 4, p.z / 4];
  const ctr = [x, H, z];
  // fiecare latură a acoperișului: colțul i, colțul i+1 și cel mai apropiat capăt de coamă
  for (let i = 0; i < 4; i++) {
    const a = cs[i], b = cs[(i + 1) % 4];
    const da0 = Math.hypot(a.x - r0.x, a.z - r0.z), da1 = Math.hypot(a.x - r1.x, a.z - r1.z);
    const db0 = Math.hypot(b.x - r0.x, b.z - r0.z), db1 = Math.hypot(b.x - r1.x, b.z - r1.z);
    const ra = da0 < da1 ? r0 : r1, rb = db0 < db1 ? r0 : r1;
    if (ra === rb) roofTri(g, V(a, H), V(b, H), V(ra, H + rh), ctr);
    else { roofTri(g, V(a, H), V(b, H), V(rb, H + rh), ctr); roofTri(g, V(a, H), V(rb, H + rh), V(ra, H + rh), ctr); }
  }
}
function addBuilding(style, x, z, w, d, h, rot, o = {}) {
  const F = FAC[style], cs = corners(x, z, w, d, rot);
  const g = facG[style].at(x, z), col = new THREE.Color(o.color || '#fff'); g.col = [col.r, col.g, col.b];
  const su = F.bay * F.nx, sv = F.fl * F.ny, u0 = ri(0, 3) * F.bay;
  let acc = u0;
  for (let i = 0; i < 4; i++) {
    const a = cs[i], b = cs[(i + 1) % 4], l = Math.hypot(b.x - a.x, b.z - a.z);
    let nx = b.z - a.z, nz = -(b.x - a.x); const ll = Math.hypot(nx, nz); nx /= ll; nz /= ll;
    if (nx * (a.x - x) + nz * (a.z - z) < 0) { nx = -nx; nz = -nz; }
    const y0 = o.y0 || 0;
    g.quad([a.x, y0, a.z, acc / su, y0 / sv], [b.x, y0, b.z, (acc + l) / su, y0 / sv], [b.x, h, b.z, (acc + l) / su, h / sv], [a.x, h, a.z, acc / su, h / sv], [nx, 0, nz]);
    if (o.shopSide === i) { // parter cu magazine
      const sg = shopG.at(x, z), ox = nx * .06, oz = nz * .06, hs = 3.7;
      sg.quad([a.x + ox, 0, a.z + oz, 0, 0], [b.x + ox, 0, b.z + oz, l / 16, 0], [b.x + ox, hs, b.z + oz, l / 16, 1], [a.x + ox, hs, a.z + oz, 0, 1], [nx, 0, nz]);
      const pg = plainG.at(x, z); const awn = new THREE.Color(pick(['#7a2b25', '#2d4e6e', '#3f5b2f', '#5a4636'])); pg.col = [awn.r, awn.g, awn.b];
      pg.quad([a.x + ox, hs, a.z + oz, 0, 0], [b.x + ox, hs, b.z + oz, 0, 0], [b.x + nx * 1.1, hs - .5, b.z + nz * 1.1, 0, 0], [a.x + nx * 1.1, hs - .5, a.z + nz * 1.1, 0, 0], [0, .9, 0]);
    }
    acc += l;
  }
  if (o.roof === 'hip') { const rg = roofTin.at(x, z); const rc = new THREE.Color(o.roofColor || pick(PAL_ROOF)); rg.col = [rc.r, rc.g, rc.b]; hipRoof(rg, x, z, w + .6, d + .6, rot, h, o.rh || Math.min(w, d) * .28); }
  else {
    const rg = roofFlat.at(x, z); rg.col = [.8, .8, .8];
    rg.poly(cs, h, 6);
    rg.prism(corners(x, z, w, d, rot), h, h + .5, 6, false);
    if (style === 'bloc' || style === 'modern') { rg.col = [.75, .74, .72]; rg.box(x, h + 1.3, z, Math.min(5, w * .3), 2.6, Math.min(4, d * .4), rot); }
  }
  const ob = obb(x, z, w / 2, d / 2, rot); ob.top = h + (o.roof === 'hip' ? (o.rh || 3) : 1); addObst(ob);
  MAPRECTS.push([cs, o.map || (style === 'bloc' ? '#9d9a93' : style === 'modern' ? '#8fa3b5' : '#b9ad99')]);
}
// eșantionare: clădirea nu intră pe stradă, în râu sau în zonele rezervate
function siteOK(x, z, w, d, rot, roadPad = .8) {
  const cs = corners(x, z, w, d, rot); const pts = [...cs, { x, z }];
  for (let i = 0; i < 4; i++) pts.push({ x: (cs[i].x + cs[(i + 1) % 4].x) / 2, z: (cs[i].z + cs[(i + 1) % 4].z) / 2 });
  for (const p of pts) {
    if (roadDist(p.x, p.z).d < roadPad) return false;
    if (riverDist(p.x, p.z) < RW + 20) return false;
    if (inZone(p.x, p.z, 4)) return false;
    if (Math.hypot(p.x, p.z + 150) > 1750) return false;
  }
  for (const n of Object.values(nodes)) if (n.cap && Math.hypot(n.x - x, n.z - z) < RT + SW + Math.max(w, d) / 2 + 2) return false;
  return freeAt(obb(x, z, w / 2, d / 2, rot), 2.5);
}
function styleFor(dist) {
  if (dist === 'center') return R() < .82 ? 'old' : 'modern';
  if (dist === 'copou') return R() < .6 ? 'villa' : 'old';
  if (dist === 'bloc') return R() < .9 ? 'bloc' : 'modern';
  const r = R(); return r < .45 ? 'bloc' : r < .8 ? 'old' : 'modern';
}
function makeOne(style, x, z, rot, frontSide, w, d) {
  let h, o = {};
  if (style === 'old') { h = ri(2, 5) * 3.9 + .6; o.color = pick(PAL_OLD); o.roof = 'hip'; o.rh = clamp(Math.min(w, d) * .25, 2, 5); }
  else if (style === 'villa') { h = ri(1, 2) * 3.3 + .4; o.color = pick(PAL_OLD); o.roof = 'hip'; o.rh = 3; }
  else if (style === 'bloc') { h = (R() < .55 ? 5 : 11) * 2.8 + .3; o.color = pick(PAL_BLOC); }
  else { h = ri(5, 12) * 3.7; o.color = pick(PAL_MOD); }
  if (frontSide != null && (style === 'old' || (style === 'bloc' && R() < .5) || style === 'modern')) o.shopSide = frontSide;
  addBuilding(style, x, z, w, d, h, rot, o);
}
function sizeFor(style) {
  if (style === 'old') return [rr(14, 26), rr(12, 20)];
  if (style === 'villa') return [rr(10, 15), rr(9, 13)];
  if (style === 'bloc') return R() < .7 ? [rr(36, 64), rr(11, 13)] : [rr(18, 24), rr(16, 20)];
  return [rr(20, 34), rr(16, 26)];
}
function genBuildings() {
  for (const e of edges) {
    const rot = Math.atan2(e.dx, e.dz); // axa locală z = de-a lungul străzii
    for (const side of [-1, 1]) {
      let s = e.trimA + 10;
      while (s < e.len - e.trimB - 10) {
        const mx = e.a.x + e.dx * s, mz = e.a.z + e.dz * s;
        const dist = district(mx, mz), style = styleFor(dist);
        let [w, d] = sizeFor(style); // w = fațada (de-a lungul străzii), d = adâncimea
        const set = dist === 'center' ? 1.2 : style === 'bloc' ? rr(6, 16) : style === 'villa' ? rr(5, 9) : rr(1, 6);
        const off = e.hw + SW + set + d / 2;
        const cx = mx + e.dx * w / 2 + (-e.dz) * side * off, cz = mz + e.dz * w / 2 + e.dx * side * off;
        // axa locală x = (cos, -sin) = -perpendiculara: pe partea +p fața spre stradă e latura 1, pe -p latura 3
        const front = side > 0 ? 1 : 3;
        if (siteOK(cx, cz, d, w, rot)) {
          makeOne(style, cx, cz, rot, front, d, w);
          if ((dist === 'center' || style === 'bloc') && R() < .7) { // al doilea rând
            const [w2, d2] = sizeFor(style === 'bloc' ? 'bloc' : 'old'); const off2 = off + d / 2 + rr(8, 16) + d2 / 2;
            const x2 = mx + e.dx * w2 / 2 + (-e.dz) * side * off2, z2 = mz + e.dz * w2 / 2 + e.dx * side * off2;
            if (siteOK(x2, z2, d2, w2, rot)) makeOne(style === 'bloc' ? 'bloc' : 'old', x2, z2, rot, null, d2, w2);
          }
          s += w + (dist === 'center' ? rr(.5, 3) : rr(5, 18));
        } else s += 6;
      }
    }
  }
  // umplutură: blocuri și case în spatele străzilor, aliniate cu cea mai apropiată stradă (centrul mai des)
  for (let i = 0; i < 3800; i++) {
    const cen = i < 1200;
    const x = cen ? rr(-420, 420) : rr(-1500, 1650), z = cen ? rr(-480, 330) : rr(-1450, 1200);
    const dist = district(x, z);
    const rd = roadDist(x, z); if (rd.d < 12 || rd.d > 260) continue;
    const style = dist === 'copou' ? (R() < .7 ? 'villa' : 'bloc') : dist === 'center' ? 'old' : (R() < .8 ? 'bloc' : 'old');
    const [w, d] = sizeFor(style); const rot = Math.atan2(rd.e.dx, rd.e.dz) + (R() < .25 ? Math.PI / 2 : 0);
    if (siteOK(x, z, d, w, rot, 3)) makeOne(style, x, z, rot, null, d, w);
  }
}

// ---------------------------------------------------------------- repere: Palatul Culturii, Mitropolia, Trei Ierarhi, Teatrul, Unirea, Universitatea, Palas, Gara, Copou
const LANDMARKS = [];
const bronze = std({ color: 0x3d3326, metalness: .85, roughness: .45 });
const gold = std({ color: 0xd8b04a, metalness: 1, roughness: .3 });
const domeMat = std({ color: 0x6f8a80, metalness: .75, roughness: .38 });
const slate = std({ color: 0x4a504f, metalness: .3, roughness: .6 });
function signMesh(text, w, h, x, y, z, rot, fg = '#ffffff', bg = '#c0262d', emissive = true) {
  const t = textTex(text, 512, 128, fg, bg, '900 84px system-ui, sans-serif');
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), std({ map: t, emissiveMap: t, emissive: emissive ? 0xffffff : 0, emissiveIntensity: emissive ? .25 : 0, roughness: .5 }));
  m.position.set(x, y, z); m.rotation.y = rot; scene.add(m); if (emissive) NIGHT_SIGNS.push(m.material); return m;
}
const NIGHT_SIGNS = [];
function spire(g, x, y, z, r, h, seg = 4, rot = Math.PI / 4) { g.add(new THREE.ConeGeometry(r, h, seg), x, y + h / 2, z, rot); }
function cross(x, y, z, s = 1) { const g = new GB(); g.box(x, y + s, z, .12 * s, 2 * s, .12 * s); g.box(x, y + 1.4 * s, z, .9 * s, .12 * s, .12 * s); const m = new THREE.Mesh(g.build(), gold); scene.add(m); }
function onionDome(x, y, z, r) {
  const g = new GB(); const pts = [];
  for (let i = 0; i <= 16; i++) { const t = i / 16; const rad = r * Math.sin(Math.PI * Math.min(1, t * 1.15)) * (1 + .25 * Math.sin(t * Math.PI)); pts.push(new THREE.Vector2(Math.max(.05, rad * (1 - t * .9)), t * r * 1.9)); }
  g.add(new THREE.LatheGeometry(pts, 20), x, y, z); const m = new THREE.Mesh(g.build(), domeMat); m.castShadow = true; scene.add(m);
  cross(x, y + r * 1.9, z, .9);
}
const lmG = new GB(), lmMetal = new GB(), lmPlaza = new GB(), lmGrass = new GB(), lmOrn = new GB(), lmSlate = new GB();
function plaza(pts, y = .035) { lmPlaza.color('#ffffff').poly(pts, y, 4); }
function rectPts(a, b, c, d) { return [{ x: a, z: b }, { x: c, z: b }, { x: c, z: d }, { x: a, z: d }]; }
function buildLandmarks() {
  // --- Palatul Culturii (neogotic, turnul cu ceas, fațada spre Bd. Ștefan cel Mare)
  const st = '#e2d5b9';
  addBuilding('gothic', 0, 352, 64, 52, 21, 0, { color: st, roof: 'hip', roofColor: '#4c5452', rh: 10, map: '#c9b48a' });
  addBuilding('gothic', -56, 357, 44, 70, 18, 0, { color: st, roof: 'hip', roofColor: '#4c5452', rh: 8, map: '#c9b48a' });
  addBuilding('gothic', 56, 357, 44, 70, 18, 0, { color: st, roof: 'hip', roofColor: '#4c5452', rh: 8, map: '#c9b48a' });
  addBuilding('gothic', 0, 403, 80, 24, 16, 0, { color: st, roof: 'hip', roofColor: '#4c5452', rh: 7, map: '#c9b48a' });
  addBuilding('gothic', 0, 321, 12, 12, 50, 0, { color: '#e6dabf', map: '#c9b48a' });
  spire(lmSlate, 0, 50.5, 321, 9.2, 18);
  for (const [x, z] of [[-5.5, 315.5], [5.5, 315.5], [-5.5, 326.5], [5.5, 326.5]]) { lmG.color('#e6dabf').add(new THREE.CylinderGeometry(.9, .9, 5, 8), x, 52.5, z); spire(lmSlate, x, 55, z, 1.1, 5, 8, 0); }
  const ct = std({ map: clockTex(), roughness: .6 });
  for (let k = 0; k < 4; k++) { const m = new THREE.Mesh(new THREE.CircleGeometry(3.6, 32), ct); const a = k * Math.PI / 2; m.position.set(Math.sin(a) * 6.05, 42, 321 + Math.cos(a) * 6.05); m.rotation.y = a; scene.add(m); }
  for (const [x, z] of [[-78, 322], [78, 322], [-78, 392], [78, 392], [-32, 326], [32, 326]]) {
    lmG.color(st).add(new THREE.CylinderGeometry(3.2, 3.4, 26, 10), x, 13, z); spire(lmSlate, x, 26, z, 4, 10, 10, 0);
  }
  lmG.color('#5a4030').box(0, 4.5, 314.7, 6, 9, .6); // portalul
  plaza(rectPts(-82, 262, 82, 314)); LANDMARKS.push({ n: 'Palatul Culturii', x: 0, z: 352, big: 1 });
  // statuia ecvestră a lui Ștefan cel Mare
  { const g = new GB(); g.color('#7e7a74').box(0, 1.8, 290, 4.4, 3.6, 7);
    const b = new GB(); b.box(0, 5.2, 290, 1.2, 1.4, 3); for (const [dx, dz] of [[-.4, -1.1], [.4, -1.1], [-.4, 1.1], [.4, 1.1]]) b.box(dx, 4, 290 + dz, .3, 1.6, .3);
    b.box(0, 6.3, 288.4, .6, 1.4, .7, 0, -.5); b.box(0, 6.8, 287.8, .5, .6, 1.1, 0, .3); b.box(0, 6.6, 290.3, .7, 1.6, .7); b.add(new THREE.SphereGeometry(.38, 12, 8), 0, 7.7, 290.3); b.box(.55, 7.6, 289.9, .2, 1.4, .2, 0, .5);
    const m1 = new THREE.Mesh(g.build(), M.plain); m1.castShadow = true; scene.add(m1); const m2 = new THREE.Mesh(b.build(), bronze); m2.castShadow = true; scene.add(m2);
    addObst({ k: 'c', x: 0, z: 290, r: 4 }); }
  // fântâna din piață
  { const g = new GB(); g.color('#a8a294').add(new THREE.CylinderGeometry(6, 6.3, .7, 32), -48, .35, 290); g.add(new THREE.CylinderGeometry(.6, .9, 2.2, 12), -48, 1.1, 290); scene.add(new THREE.Mesh(g.build(), M.plain));
    const w = new THREE.Mesh(new THREE.CircleGeometry(5.6, 32), waterMat); w.rotation.x = -Math.PI / 2; w.position.set(-48, .62, 290); scene.add(w); addObst({ k: 'c', x: -48, z: 290, r: 6.4 }); }
  // --- Mitropolia (patru turle, fațada spre est)
  const mc = '#efe6d0';
  addBuilding('old', -100, -140, 58, 24, 17, 0, { color: mc, roof: 'hip', roofColor: '#59625d', rh: 6, map: '#c9b48a' });
  for (const [x, z, h, r] of [[-68, -151, 31, 4.2], [-68, -129, 31, 4.2], [-126, -151, 24, 3.4], [-126, -129, 24, 3.4]]) {
    addBuilding('old', x, z, 8, 8, h, 0, { color: mc, map: '#c9b48a' });
    lmG.color(mc).add(new THREE.CylinderGeometry(r * .82, r * .82, 4, 16), x, h + 2, z);
    onionDome(x, h + 4, z, r);
  }
  for (let k = 0; k < 6; k++) lmG.color('#f4efe2').add(new THREE.CylinderGeometry(.55, .6, 11, 12), -63.5, 5.5, -149 + k * 3.6);
  lmG.box(-63.5, 12, -140, 2.5, 2, 22);
  plaza(rectPts(-150, -190, -46, -95)); LANDMARKS.push({ n: 'Mitropolia', x: -100, z: -140 });
  // --- Biserica Trei Ierarhi (piatră sculptată, două turle)
  { const pts = rectPts(34, 169, 62, 181); lmOrn.color('#ffffff').prism(pts, 0, 11, 3);
    const rg = new GB(); rg.color('#4f4a45'); hipRoof(rg, 48, 175, 28.8, 12.8, 0, 11, 3.2); rg.mesh(slate);
    for (const x of [40, 54]) { const oct = []; for (let k = 0; k < 8; k++) oct.push({ x: x + Math.cos(k * TAU / 8) * 3, z: 175 + Math.sin(k * TAU / 8) * 3 }); lmOrn.prism(oct, 11, 21, 3); spire(lmSlate, x, 21, 175, 3.7, 7, 8, 0); cross(x, 28, 175, .8); }
    addObst(obb(48, 175, 14, 6, 0)); MAPRECTS.push([corners(48, 175, 28, 12, 0), '#c9a66a']);
    plaza(rectPts(20, 147, 78, 203)); LANDMARKS.push({ n: 'Trei Ierarhi', x: 48, z: 175 }); }
  // --- Teatrul Național
  addBuilding('old', -200, -205, 56, 40, 17, 0, { color: '#f0e3c4', roof: 'hip', roofColor: '#4d6a5e', rh: 6, map: '#c9b48a' });
  addBuilding('old', -200, -228, 22, 8, 20, 0, { color: '#f4ead2', map: '#c9b48a' });
  { const g = new GB(); g.add(new THREE.SphereGeometry(7, 24, 12, 0, TAU, 0, Math.PI / 2), -200, 22, -205, 0, 1, .8, 1); const m = new THREE.Mesh(g.build(), domeMat); m.castShadow = true; scene.add(m);
    for (const x of [-208, -192]) { const s = new GB(); s.add(new THREE.SphereGeometry(1.3, 12, 8), x, 21.6, -232); scene.add(new THREE.Mesh(s.build(), gold)); } }
  plaza(rectPts(-238, -248, -162, -233)); LANDMARKS.push({ n: 'Teatrul Național', x: -200, z: -205 });
  // --- Hotel Unirea și statuia lui Cuza
  addBuilding('modern', 100, -345, 40, 22, 47, 0, { color: '#b0c2cf' });
  signMesh('UNIREA', 22, 4.5, 100, 50.5, -356.2, Math.PI, '#ffffff', '#b3262d');
  signMesh('UNIREA', 22, 4.5, 100, 50.5, -333.8, 0, '#ffffff', '#b3262d');
  { const pts = []; for (let k = 0; k < 32; k++) pts.push({ x: -60 + Math.cos(k * TAU / 32) * 20, z: -325 + Math.sin(k * TAU / 32) * 20 }); plaza(pts);
    const g = new GB(); g.color('#8a857c').box(-60, 2, -325, 3.4, 4, 3.4); scene.add(new THREE.Mesh(g.build(), M.plain));
    const b = new GB(); b.add(new THREE.CylinderGeometry(.55, .75, 2.6, 10), -60, 5.3, -325); b.add(new THREE.SphereGeometry(.4, 12, 8), -60, 6.95, -325); b.box(-60.6, 5.6, -325, .25, 1.6, .25, 0, 0, .3);
    const m = new THREE.Mesh(b.build(), bronze); m.castShadow = true; scene.add(m); addObst({ k: 'c', x: -60, z: -325, r: 2.6 }); }
  LANDMARKS.push({ n: 'Piața Unirii', x: -30, z: -300 });
  // --- Universitatea „Alexandru Ioan Cuza” (de-a lungul Bd. Carol I)
  { const e = edges.find((q) => q.a.id === 'CAR1' && q.b.id === 'FUND'); const rot = Math.atan2(e.dx, e.dz);
    const cx = 178, cz = -668;
    addBuilding('old', cx, cz, 30, 124, 20, rot, { color: '#efe4c8', roof: 'hip', rh: 5, roofColor: '#56605c', map: '#c9b48a' });
    const px = { x: e.dz, z: -e.dx }; // spre stradă (vest)
    const fx = cx + px.x * 19, fz = cz + px.z * 19;
    for (let k = -3; k <= 3; k++) lmG.color('#f6f0e2').add(new THREE.CylinderGeometry(.7, .8, 14, 12), fx + e.dx * k * 3.4, 7, fz + e.dz * k * 3.4);
    lmG.box(fx, 15, fz, 4, 2.4, 26, rot);
    { const g = new GB(); g.add(new THREE.SphereGeometry(8, 24, 12, 0, TAU, 0, Math.PI / 2), cx, 21, cz, 0, 1, .7, 1); const m = new THREE.Mesh(g.build(), domeMat); m.castShadow = true; scene.add(m); }
    const lawn = corners(cx + px.x * 42, cz + px.z * 42, 46, 110, rot); lmGrass.poly(lawn, .03, 6);
    LANDMARKS.push({ n: 'Universitatea Cuza', x: cx, z: cz }); }
  // --- Palas
  addBuilding('modern', 470, 330, 150, 70, 21, 0, { color: '#d1dde4' });
  signMesh('PALAS', 30, 6, 470, 17, 294.9, Math.PI, '#ffffff', '#20262c');
  plaza(rectPts(380, 282, 560, 294)); LANDMARKS.push({ n: 'Palas Mall', x: 470, z: 330 });
  // --- Gara Iași
  addBuilding('gothic', -790, -412, 110, 20, 13, 0, { color: '#dcc29a', roof: 'hip', roofColor: '#5b3a2a', rh: 5, map: '#c49a6a' });
  addBuilding('gothic', -790, -410, 20, 26, 21, 0, { color: '#e3cba3', roof: 'hip', roofColor: '#5b3a2a', rh: 7, map: '#c49a6a' });
  signMesh('IAȘI', 10, 2.6, -790, 17, -396.8, 0, '#1b2a44', '#f3ead8', false);
  { const m = new THREE.Mesh(new THREE.CircleGeometry(2.2, 32), ct); m.position.set(-790, 12, -396.85); scene.add(m); }
  plaza(rectPts(-880, -400, -700, -372));
  { const g = new GB(); g.color('#ffffff');
    g.poly(rectPts(-1500, -480, -690, -430), .03, 5); lmPlaza.color('#cfcac0').prism(rectPts(-1300, -432, -700, -426), 0, .9, 4);
    for (const z of [-470, -462, -448, -440]) { lmMetal.color('#8a8580').box(-1100, .14, z - .75, 800, .14, .08); lmMetal.box(-1100, .14, z + .75, 800, .14, .08); }
    const gm = new THREE.Mesh(g.build(), M.gravel); gm.receiveShadow = true; scene.add(gm);
    const tr = new GB();
    for (let k = 0; k < 6; k++) { const x = -1000 + k * 26.5; tr.color(k === 0 ? '#c23b2b' : '#2f5aa8').box(x, 2.3, -448, 25.5, 3.2, 2.9); tr.color('#e9e6df').box(x, 3.2, -448, 25.6, .9, 2.95); tr.color('#1d2630').box(x, 3.2, -448, 23, .7, 3.0); tr.color('#2b2b2b').box(x, .55, -448, 22, .7, 2.4); }
    tr.mesh(M.plain); }
  LANDMARKS.push({ n: 'Gara Iași', x: -790, z: -412 });
  // --- Parcul Copou: alei, lac, Obeliscul cu lei, Teiul lui Eminescu
  { const [a, b, c, d] = ZONES.copou; const g = new GB(); g.color('#d8cdb4');
    for (const [x0, z0, x1, z1] of [[a + 10, -1230, c - 10, -1230], [345, b + 10, 345, d - 10], [a + 20, b + 40, c - 30, d - 30], [a + 20, d - 30, c - 30, b + 40]]) {
      const dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz), px = -dz / l * 2.2, pz = dx / l * 2.2;
      g.quad([x0 - px, .04, z0 - pz, 0, 0], [x0 + px, .04, z0 + pz, 1, 0], [x1 + px, .04, z1 + pz, 1, l / 4], [x1 - px, .04, z1 - pz, 0, l / 4], [0, 1, 0]); }
    const pm = new THREE.Mesh(g.build(), M.gravel); pm.receiveShadow = true; scene.add(pm);
    const lake = new THREE.Mesh(new THREE.CircleGeometry(1, 48), waterMat); lake.rotation.x = -Math.PI / 2; lake.scale.set(34, 20, 1); lake.position.set(410, .06, -1290); scene.add(lake);
    addObst(obb(410, -1290, 32, 18, 0));
    const ob = new GB(); ob.color('#9b958a').box(345, 1, -1230, 6, 2, 6); ob.add(new THREE.CylinderGeometry(.5, 1.1, 13, 4), 345, 8.5, -1230, Math.PI / 4); scene.add(new THREE.Mesh(ob.build(), M.plain)).castShadow = true;
    for (const [dx, dz] of [[-3.6, 0], [3.6, 0], [0, -3.6], [0, 3.6]]) { const l = new GB(); l.box(345 + dx, 2.6, -1230 + dz, 1, 1.2, 2, Math.atan2(dx, dz)); l.add(new THREE.SphereGeometry(.55, 10, 8), 345 + dx * 1.15, 3.3, -1230 + dz * 1.15); scene.add(new THREE.Mesh(l.build(), bronze)); }
    addObst({ k: 'c', x: 345, z: -1230, r: 4.5 });
    LANDMARKS.push({ n: 'Parcul Copou', x: 345, z: -1260, big: 1 }); LANDMARKS.push({ n: 'Teiul lui Eminescu', x: 290, z: -1170 }); }
  lmG.mesh(M.plain); lmMetal.mesh(M.metal); lmSlate.mesh(slate); lmOrn.mesh(M.ornate);
  const pm = lmPlaza.mesh(M.stone, false); const gm = lmGrass.mesh(M.grassP, false);
}

// ---------------------------------------------------------------- copaci și stâlpi de iluminat (instanțiate)
const TREES = [], LAMPS = [];
function genTreesLamps() {
  for (const e of edges) {
    const d = { x: e.dx, z: e.dz }, p = { x: -e.dz, z: e.dx };
    for (const side of [-1, 1]) {
      for (let s = e.trimA + 8; s < e.len - e.trimB - 6; s += 34) {
        const q = P2(e.a, d, s, p, side * (e.hw + 1.3));
        if (bridges.some((b) => Math.hypot(b.x - q.x, b.z - q.z) < RW + 20)) continue;
        LAMPS.push({ x: q.x, z: q.z, rot: Math.atan2(-p.x * side, -p.z * side) });
      }
      if (e.lanes < 2 && district(e.a.x, e.a.z) === 'center') continue;
      for (let s = e.trimA + 22; s < e.len - e.trimB - 10; s += rr(14, 22)) {
        const q = P2(e.a, d, s, p, side * (e.hw + SW - 1.3));
        if (bridges.some((b) => Math.hypot(b.x - q.x, b.z - q.z) < RW + 20)) continue;
        if (!freeAt(obb(q.x, q.z, .8, .8, 0))) continue;
        TREES.push({ x: q.x, z: q.z, s: rr(.8, 1.15), street: true });
      }
    }
  }
  // Copou și curțile Mitropoliei / Universității / Palatului: mulți copaci
  const parkTree = (x, z, s) => { if (roadDist(x, z).d < 2 || riverDist(x, z) < RW + 18) return; if (!freeAt(obb(x, z, 1.2, 1.2, 0))) return; TREES.push({ x, z, s }); };
  { const [a, b, c, d] = ZONES.copou; for (let i = 0; i < 520; i++) { const x = rr(a + 4, c - 4), z = rr(b + 4, d - 4); if (Math.abs(z + 1230) < 4 || Math.abs(x - 345) < 4) continue; parkTree(x, z, rr(.9, 1.5)); } }
  TREES.push({ x: 290, z: -1170, s: 2.1, lime: true });
  for (const k of ['mitr', 'univ']) { const [a, b, c, d] = ZONES[k]; for (let i = 0; i < 90; i++) parkTree(rr(a, c), rr(b, d), rr(.8, 1.2)); }
  for (let i = 0; i < 40; i++) parkTree(rr(-82, 82), rr(300, 312), rr(.8, 1)); // curtea palatului (laterale)
  // malurile Bahluiului
  for (let i = 0; i < RIVER.length - 1; i++) { const a = RIVER[i], b = RIVER[i + 1]; const l = Math.hypot(b.x - a.x, b.z - a.z);
    for (let s = 0; s < l; s += rr(12, 26)) for (const side of [-1, 1]) { const t = s / l, nx = -(b.z - a.z) / l, nz = (b.x - a.x) / l; parkTree(lerp(a.x, b.x, t) + nx * side * (RW + 22), lerp(a.z, b.z, t) + nz * side * (RW + 22), rr(.8, 1.2)); } }
  // printre blocuri
  for (let i = 0; i < 2600; i++) { const x = rr(-1600, 1700), z = rr(-1500, 1250); if (Math.hypot(x, z + 150) > 1700) continue; const ds = district(x, z); if (ds === 'center' && R() < .7) continue; if (roadDist(x, z).d < 3 || inZone(x, z, 2)) continue; parkTree(x, z, rr(.7, 1.3)); }
  for (const t of TREES) addObst({ k: 'c', x: t.x, z: t.z, r: .45 * t.s });
  for (const l of LAMPS) addObst({ k: 'c', x: l.x, z: l.z, r: .22 });
}
// ---------------------------------------------------------------- copac realist (procedural): trunchi cu ramuri + coroană din smocuri de frunze
const treeWind = { value: 0 };
function barkTex() {
  return ctex(128, 256, (g, w, h) => {
    g.fillStyle = '#5a4c40'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 260; i++) { const x = Math.random() * w, y = Math.random() * h, l = 10 + Math.random() * 60; g.strokeStyle = Math.random() < .6 ? 'rgba(30,22,16,.45)' : 'rgba(150,135,115,.25)'; g.lineWidth = .8 + Math.random() * 2.4; g.beginPath(); g.moveTo(x, y); g.bezierCurveTo(x + (Math.random() - .5) * 8, y + l / 3, x + (Math.random() - .5) * 8, y + l * 2 / 3, x + (Math.random() - .5) * 6, y + l); g.stroke(); }
    noise(g, w, h, 3000, ['rgba(0,0,0,.12)', 'rgba(255,240,220,.06)', 'rgba(70,80,50,.08)'], 1, 3);
  });
}
function leafTex() {
  return ctex(512, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const rr2 = mulberry32(77);
    // crenguțe subțiri
    g.strokeStyle = '#4a3b2c'; g.lineCap = 'round';
    for (let i = 0; i < 9; i++) { const a = rr2() * TAU, l = 120 + rr2() * 110; g.lineWidth = 2 + rr2() * 3; g.beginPath(); g.moveTo(256, 256); g.quadraticCurveTo(256 + Math.cos(a + .4) * l * .5, 256 + Math.sin(a + .4) * l * .5, 256 + Math.cos(a) * l, 256 + Math.sin(a) * l); g.stroke(); }
    // frunze de tei: inimă lată, vârf scurt, nervură
    for (let i = 0; i < 150; i++) {
      const a = rr2() * TAU, d = Math.pow(rr2(), .65) * 215, x = 256 + Math.cos(a) * d, y = 256 + Math.sin(a) * d, s = 17 + rr2() * 17, rot = rr2() * TAU;
      const hue = 78 + rr2() * 30, sat = 38 + rr2() * 28, lig = 18 + rr2() * 22 + (d < 120 ? -5 : 4);
      g.save(); g.translate(x, y); g.rotate(rot); g.scale(s / 20, s / 20);
      g.fillStyle = `hsl(${hue},${sat}%,${lig}%)`;
      g.beginPath(); g.moveTo(0, -22); g.bezierCurveTo(14, -18, 20, -2, 13, 10); g.bezierCurveTo(8, 17, 2, 19, 0, 22); g.bezierCurveTo(-2, 19, -8, 17, -13, 10); g.bezierCurveTo(-20, -2, -14, -18, 0, -22); g.fill();
      g.fillStyle = `hsla(${hue + 8},${sat}%,${lig + 14}%,.55)`; g.beginPath(); g.ellipse(-4, -6, 6, 9, .3, 0, TAU); g.fill();
      g.strokeStyle = `hsla(${hue},30%,${lig + 22}%,.7)`; g.lineWidth = 1.2; g.beginPath(); g.moveTo(0, 22); g.lineTo(0, -18); g.stroke();
      g.restore();
    }
  });
}
// un copac: întoarce geometria lemnului și a frunzișului (în metri, scara 1 ≈ 9–10 m înălțime)
function makeTree(seed) {
  const r = mulberry32(seed), V = THREE.Vector3;
  const W = { p: [], n: [], u: [], i: [] }, L = { p: [], n: [], u: [], c: [], i: [] };
  const tube = (pts, rads, sides) => {
    const base = W.p.length / 3; let b1 = null, vacc = 0;
    for (let k = 0; k < pts.length; k++) {
      const t = (k < pts.length - 1 ? pts[k + 1].clone().sub(pts[k]) : pts[k].clone().sub(pts[k - 1])).normalize();
      if (!b1) b1 = Math.abs(t.y) < .9 ? new V(0, 1, 0).cross(t).normalize() : new V(1, 0, 0).cross(t).normalize();
      else b1.sub(t.clone().multiplyScalar(b1.dot(t))).normalize();
      const b2 = t.clone().cross(b1);
      if (k) vacc += pts[k].distanceTo(pts[k - 1]) / 1.6;
      for (let s = 0; s <= sides; s++) {
        const a = s / sides * TAU, nx = b1.x * Math.cos(a) + b2.x * Math.sin(a), ny = b1.y * Math.cos(a) + b2.y * Math.sin(a), nz = b1.z * Math.cos(a) + b2.z * Math.sin(a);
        W.p.push(pts[k].x + nx * rads[k], pts[k].y + ny * rads[k], pts[k].z + nz * rads[k]); W.n.push(nx, ny, nz); W.u.push(s / sides * Math.max(1, Math.round(rads[0] * 8)), vacc);
      }
      if (k) for (let s = 0; s < sides; s++) { const a0 = base + (k - 1) * (sides + 1) + s, a1 = a0 + sides + 1; W.i.push(a0, a1, a0 + 1, a0 + 1, a1, a1 + 1); }
    }
  };
  const curve = (p0, dir, len, n, up, jit) => { const pts = [p0.clone()]; const d = dir.clone(); for (let k = 1; k <= n; k++) { d.y += up; d.x += (r() - .5) * jit; d.z += (r() - .5) * jit; d.normalize(); pts.push(pts[k - 1].clone().addScaledVector(d, len / n)); } return pts; };
  const tips = [];
  // trunchi
  const lean = new V((r() - .5) * .12, 1, (r() - .5) * .12).normalize(), H = 3.3 + r() * .7;
  const trunk = curve(new V(0, -.2, 0), lean, H + .2, 4, 0, .06), tr = [.34, .25, .22, .2, .18];
  tube(trunk, tr, 9);
  const top = trunk[trunk.length - 1];
  const leader = curve(top, new V(lean.x, 1, lean.z), 3.6 + r(), 4, 0, .35); tube(leader, [.17, .13, .09, .06, .035], 6); tips.push(leader[4], leader[2]);
  const CY = H + 2.9, crownC = new V(top.x * 1.4, CY, top.z * 1.4);
  const nL = 5 + (r() * 2 | 0);
  for (let i = 0; i < nL; i++) {
    const a = i / nL * TAU + (r() - .5) * .7, el = .55 + r() * .5, len = 3 + r() * 1.3;
    const st = trunk[3 + (r() < .4 ? 0 : 1)].clone().lerp(top, r());
    const pts = curve(st, new V(Math.cos(a) * Math.sin(el + .3), Math.cos(el), Math.sin(a) * Math.sin(el + .3)), len, 4, .12, .3);
    tube(pts, [.13, .1, .075, .05, .03], 6); tips.push(pts[4]);
    const nS = 2 + (r() * 2 | 0);
    for (let j = 0; j < nS; j++) {
      const k = 1 + (r() * 3 | 0), d = pts[k + 1].clone().sub(pts[k]).normalize();
      const side = new V(-d.z, 0, d.x).multiplyScalar(r() < .5 ? -1 : 1);
      const sp = curve(pts[k], d.clone().add(side.multiplyScalar(.8)).add(new V(0, .5, 0)).normalize(), 1.4 + r() * 1.2, 2, .15, .4);
      tube(sp, [.045, .03, .015], 4); tips.push(sp[2], sp[1].clone().lerp(sp[2], .5));
    }
  }
  // smocuri de frunze: în jurul vârfurilor + umplutură spre marginea coroanei
  const RX = 3.3, RY = 2.7;
  const card = (p, sz) => {
    const out = p.clone().sub(crownC); const dist = Math.hypot(out.x / RX, out.y / RY, out.z / RX); out.normalize();
    const n = out.clone().multiplyScalar(.7).add(new V(r() - .5, r() - .5 + .25, r() - .5)).normalize();
    const t1 = Math.abs(n.y) < .95 ? new V(0, 1, 0).cross(n).normalize() : new V(1, 0, 0).cross(n).normalize(), t2 = n.clone().cross(t1);
    const ang = r() * TAU, ca = Math.cos(ang), sa = Math.sin(ang), A = t1.clone().multiplyScalar(ca).addScaledVector(t2, sa), B = t2.clone().multiplyScalar(ca).addScaledVector(t1, -sa);
    const sn = out.clone().multiplyScalar(.85).addScaledVector(n, .15).normalize(); // normale „sferice”: lumină moale pe toată coroana
    const ao = Math.min(1, .5 + .45 * dist + .12 * Math.max(0, (p.y - CY) / RY)), b0 = L.p.length / 3;
    const tone = .88 + r() * .2;
    for (const [sx, sy, u, v] of [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, 1, 0, 1]]) {
      L.p.push(p.x + (A.x * sx + B.x * sy) * sz, p.y + (A.y * sx + B.y * sy) * sz, p.z + (A.z * sx + B.z * sy) * sz); L.n.push(sn.x, sn.y, sn.z); L.u.push(u, v);
      const k2 = ao * tone; L.c.push(k2 * .97, k2, k2 * .93);
    }
    L.i.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3);
  };
  for (const t of tips) for (let k = 0; k < 4; k++) card(t.clone().add(new V((r() - .5) * 1.4, (r() - .5) * 1.1, (r() - .5) * 1.4)), .8 + r() * .35);
  for (let k = 0; k < 56; k++) { const a = r() * TAU, e = Math.acos(r() * 1.6 - .6), d = .55 + .45 * Math.pow(r(), .5); card(new V(crownC.x + Math.cos(a) * Math.sin(e) * RX * d, CY + Math.cos(e) * RY * d, crownC.z + Math.sin(a) * Math.sin(e) * RX * d), .85 + r() * .35); }
  const mk = (o, col) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(o.n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(o.u, 2)); if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(o.c, 3)); g.setIndex(o.i); return g; };
  return { wood: mk(W), leaves: mk(L, true) };
}
function leafMaterial() {
  const m = std({ map: leafTex(), vertexColors: true, alphaTest: .5, side: THREE.DoubleSide, roughness: .8, metalness: 0 });
  m.shadowSide = THREE.DoubleSide;
  m.onBeforeCompile = (s) => {
    s.uniforms.uWind = treeWind;
    s.vertexShader = 'uniform float uWind;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
      float ph = instanceMatrix[3].x * .37 + instanceMatrix[3].z * .23;
#else
      float ph = 0.0;
#endif
      float sw = max(0.0, position.y - 3.0) * .018;
      transformed.x += sin(uWind * 1.3 + ph + position.y * .6) * sw + sin(uWind * 3.1 + position.x * 2.0 + ph) * .03;
      transformed.z += cos(uWind * 1.1 + ph * 1.3) * sw * .7;`);
    // frunzele se văd la fel din ambele părți (fără normală întoarsă pe spate)
    s.fragmentShader = s.fragmentShader.replace('float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;', 'float faceDirection = 1.0;');
  };
  return m;
}
let lampHeadMat, lampPoolMat;
const CHUNKS = []; // grupuri instanțiate pe zone de 300 m: frustum culling + ascundere la distanță
function chunked(list, size = 300) { const m = new Map(); for (const it of list) { const k = Math.floor(it.x / size) + ',' + Math.floor(it.z / size); let a = m.get(k); if (!a) m.set(k, a = []); a.push(it); } return [...m.values()]; }
function buildTreesLamps() {
  const trunkGeo = new THREE.CylinderGeometry(.16, .26, 4, 7).translate(0, 2, 0), trunkMat = std({ color: 0x4a3a2c, roughness: 1 });
  // coroana: câteva sfere zgrunțuroase lipite, cu normale netede
  const cg = new GB(); const ico0 = new THREE.IcosahedronGeometry(1, 1); ico0.deleteAttribute('normal'); ico0.deleteAttribute('uv'); const ico = mergeVertices(ico0); const pa = ico.attributes.position;
  for (let i = 0; i < pa.count; i++) { const v = new THREE.Vector3().fromBufferAttribute(pa, i); const k = 1 + .13 * Math.sin(v.x * 7 + v.y * 5) * Math.cos(v.z * 6) + .06 * Math.sin(v.x * 17 - v.z * 13 + v.y * 11); pa.setXYZ(i, v.x * k, v.y * k, v.z * k); }
  ico.computeVertexNormals();
  cg.color('#ffffff').add(ico, 0, 5.4, 0, 0, 2.6, 2.3, 2.6); cg.color('#e8f0d8').add(ico, 1.3, 4.6, .6, 1, 1.8, 1.6, 1.8); cg.color('#d8e6c8').add(ico, -1.1, 4.9, -.8, 2, 1.9, 1.7, 1.9); cg.color('#f2f6e6').add(ico, .2, 6.6, -.3, 3, 1.7, 1.5, 1.7); cg.color('#dfe9cf').add(ico, -.4, 5.2, 1.2, 4, 1.6, 1.4, 1.6);
  const crownGeo = cg.build(), crownMat = std({ vertexColors: true, roughness: .95 });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color(), Y = new THREE.Vector3(0, 1, 0);
  // aproape: copaci detaliați (3 variante), departe: coroana simplă de mai sus
  const VAR = [makeTree(11), makeTree(29), makeTree(53)], woodMat = std({ map: barkTex(), roughness: .95 }), leafMat = leafMaterial();
  const hash = (t) => ((Math.sin(t.x * 12.9898 + t.z * 78.233) * 43758.5453) % 1 + 1) % 1;
  for (const grp of chunked(TREES, 150)) {
    const trunk = new THREE.InstancedMesh(trunkGeo, trunkMat, grp.length), crown = new THREE.InstancedMesh(crownGeo, crownMat, grp.length);
    const vs = [[], [], []]; for (const t of grp) vs[t.lime ? 0 : Math.floor(hash(t) * 3) % 3].push(t);
    const near = [];
    vs.forEach((list, k) => { if (!list.length) return; const w = new THREE.InstancedMesh(VAR[k].wood, woodMat, list.length), lf = new THREE.InstancedMesh(VAR[k].leaves, leafMat, list.length); list.forEach((t, i) => { t.vi = [k, i]; }); near.push(w, lf); list.ms = [w, lf]; });
    grp.forEach((t, i) => {
      q.setFromAxisAngle(Y, (t.x * 13.1 + t.z * 7.7) % TAU);
      m4.compose(new THREE.Vector3(t.x, 0, t.z), q, new THREE.Vector3(t.s, t.s * (t.lime ? 1.2 : 1), t.s)); trunk.setMatrixAt(i, m4); crown.setMatrixAt(i, m4);
      const h = .22 + ((t.x * 3.7 + t.z * 1.3) % 1 + 1) % 1 * .08, sat = .35 + ((t.x + t.z) % 7 + 7) % 7 * .03, l = .2 + ((t.x * t.z) % 5 + 5) % 5 * .015;
      c.setHSL(h, sat + .12, l * .5); crown.setColorAt(i, c);
      const [k, j] = t.vi, [w, lf] = vs[k].ms; w.setMatrixAt(j, m4); lf.setMatrixAt(j, m4);
      c.setHSL(.2 + hash(t) * .07, .35 + hash({ x: t.z, z: t.x }) * .25, .42 + hash({ x: t.x + 1, z: t.z }) * .1); lf.setColorAt(j, c);
    });
    for (const m of [trunk, crown, ...near]) { m.castShadow = true; m.receiveShadow = true; m.computeBoundingSphere(); scene.add(m); }
    let cx = 0, cz = 0; for (const t of grp) { cx += t.x; cz += t.z; }
    CHUNKS.push({ x: cx / grp.length, z: cz / grp.length, ms: [], lo: [trunk, crown], near, far: 700 });
  }
  // stâlpi de iluminat
  const pg = new GB(); pg.color('#4a4f55').add(new THREE.CylinderGeometry(.08, .13, 8.5, 8), 0, 4.25, 0); pg.box(0, 8.3, 1.2, .08, .08, 2.5); pg.box(0, 8.2, 2.35, .35, .16, .7);
  const poleGeo = pg.build();
  lampHeadMat = std({ color: 0x333333, emissive: 0xffd9a8, emissiveIntensity: 0 });
  const headGeo = new THREE.BoxGeometry(.3, .04, .6).translate(0, 8.1, 2.35);
  const poolTex = ctex(128, 128, (g) => { const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,214,150,1)'); gr.addColorStop(.5, 'rgba(255,190,120,.35)'); gr.addColorStop(1, 'rgba(255,180,110,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); });
  lampPoolMat = new THREE.MeshBasicMaterial({ map: poolTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -10 });
  const poolGeo = new THREE.PlaneGeometry(16, 16).rotateX(-Math.PI / 2).translate(0, ROAD_Y + .03, 3.2);
  for (const grp of chunked(LAMPS)) {
    const poles = new THREE.InstancedMesh(poleGeo, M.metal, grp.length), heads = new THREE.InstancedMesh(headGeo, lampHeadMat, grp.length), pools = new THREE.InstancedMesh(poolGeo, lampPoolMat, grp.length);
    grp.forEach((l, i) => { q.setFromAxisAngle(Y, l.rot); m4.compose(new THREE.Vector3(l.x, 0, l.z), q, new THREE.Vector3(1, 1, 1)); poles.setMatrixAt(i, m4); heads.setMatrixAt(i, m4); pools.setMatrixAt(i, m4); });
    poles.castShadow = true; pools.renderOrder = 2;
    for (const m of [poles, heads, pools]) { m.computeBoundingSphere(); scene.add(m); }
    CHUNKS.push({ x: grp[0].x, z: grp[0].z, ms: [poles, heads, pools], far: 800 });
  }
}
function chunkCull() {
  const cx = camera.position.x, cz = camera.position.z;
  treeWind.value = performance.now() / 1000;
  const nd = [130, 230, 360][quality];
  for (const ch of CHUNKS) {
    const d = Math.hypot(ch.x - cx, ch.z - cz), v = d < ch.far + 150; for (const m of ch.ms) m.visible = v;
    if (ch.near) { const n = d < nd; for (const m of ch.near) m.visible = n; for (const m of ch.lo) m.visible = v && !n; }
  }
}

// ---------------------------------------------------------------- semafoare
const SIGNALS = []; // pe noduri
const APPROACH = []; // pe sens de intrare: muchie + nod
const signalLens = { list: [] };
function buildSignals() {
  const pole = new GB(), house = new GB();
  for (const n of Object.values(nodes)) {
    if (!n.signal) continue;
    const L = n.sorted; const ref = L[0].ang;
    const grp = L.map((o) => Math.abs(Math.cos(angDiff(o.ang, ref))) > .7 ? 0 : 1);
    if (grp.every((g) => g === grp[0])) L.forEach((o, i) => grp[i] = i % 2);
    const sig = { n, off: rr(0, 36), state: ['g', 'r'] };
    SIGNALS.push(sig); n.sig = sig;
    L.forEach((o, i) => {
      const t = getTrim(o.e, n);
      // sensul care intră în nod e pe partea -p; stâlpul stă pe bordura din dreapta lui, înaintea trecerii
      const base = P2(n, o.d, t + 5.6, o.p, -(o.e.hw + 1.2));
      const face = Math.atan2(o.d.x, o.d.z); // capul privește spre mașinile care vin
      const ap = { n, e: o.e, d: o.d, p: o.p, grp: grp[i], sig, trim: t, heads: [] };
      APPROACH.push(ap);
      pole.color('#3c4146').add(new THREE.CylinderGeometry(.09, .11, 5.4, 8), base.x, 2.7, base.z);
      addObst({ k: 'c', x: base.x, z: base.z, r: .25 });
      const heads = [{ x: base.x, y: 3.6, z: base.z }];
      if (o.e.lanes > 1) { // braț peste benzi
        const end = P2(n, o.d, t + 5.6, o.p, -1.5); const l = Math.hypot(end.x - base.x, end.z - base.z);
        pole.box((base.x + end.x) / 2, 5.3, (base.z + end.z) / 2, .12, .14, l, Math.atan2(end.x - base.x, end.z - base.z));
        heads.push({ x: end.x, y: 4.6, z: end.z });
      }
      for (const h of heads) {
        house.color('#1c1f22').box(h.x, h.y, h.z, .42, 1.25, .3, face); house.color('#24282c').box(h.x - Math.sin(face) * .02, h.y, h.z - Math.cos(face) * .02, .7, 1.5, .05, face);
        for (let k = 0; k < 3; k++) {
          signalLens.list.push({ ap, k, x: h.x + Math.sin(face) * .17, y: h.y + .38 - k * .38, z: h.z + Math.cos(face) * .17, face });
        }
      }
    });
  }
  pole.mesh(M.metal); house.mesh(M.plain);
  const lens = new THREE.InstancedMesh(new THREE.CircleGeometry(.14, 16), new THREE.MeshBasicMaterial({ color: 0xffffff }), signalLens.list.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion();
  signalLens.list.forEach((l, i) => { q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), l.face); m4.compose(new THREE.Vector3(l.x, l.y, l.z), q, new THREE.Vector3(1, 1, 1)); lens.setMatrixAt(i, m4); lens.setColorAt(i, new THREE.Color(0x222222)); });
  scene.add(lens); signalLens.mesh = lens;
}
const CYC = 38;
function lightOf(sig, grp, time) {
  const t = (time + sig.off) % CYC;
  // grupa 0: verde 0–14, galben 14–17; roșu-roșu 17–19; grupa 1: verde 19–33, galben 33–36; roșu-roșu 36–38
  if (grp === 0) return t < 14 ? 'g' : t < 17 ? 'y' : 'r';
  return t >= 19 && t < 33 ? 'g' : t >= 33 && t < 36 ? 'y' : 'r';
}
const LCOL = { r: [new THREE.Color(6, .35, .2), new THREE.Color(.18, .03, .03)], y: [new THREE.Color(5, 3, .2), new THREE.Color(.16, .11, .02)], g: [new THREE.Color(.3, 5, 1.6), new THREE.Color(.02, .12, .06)] };
function updateSignals(time) {
  for (const s of SIGNALS) { s.state[0] = lightOf(s, 0, time); s.state[1] = lightOf(s, 1, time); }
  const lens = signalLens.mesh;
  signalLens.list.forEach((l, i) => { const st = l.ap.sig.state[l.ap.grp]; const which = ['r', 'y', 'g'][l.k]; lens.setColorAt(i, LCOL[which][st === which ? 0 : 1]); });
  lens.instanceColor.needsUpdate = true;
}

// ---------------------------------------------------------------- oameni (pasageri, șofer)
const personMat = std({ vertexColors: true, roughness: .8 });
const SKIN = ['#f1c9a5', '#e0ac85', '#c98e68', '#f5d6bc', '#a8714f'];
const SHIRT = ['#2f4f7f', '#8a2b2b', '#2e6b4a', '#d8d2c4', '#3a3a3a', '#a86b2d', '#6b4c8a', '#c24d6e', '#1f7a8c', '#545b62', '#e3b23c', '#2b2b45'];
const PANTS = ['#22293a', '#2e2e2e', '#4a4038', '#3b4a63', '#5b5550', '#1c1c1c'];
const HAIR = ['#2b1d14', '#4a3423', '#8a6a45', '#c9b8a0', '#151515', '#6b3a1e'];
function personGeo(seated) {
  const skin = pick(SKIN), shirt = pick(SHIRT), pants = pick(PANTS), hair = pick(HAIR), coat = R() < .5;
  const b = new GB();
  const h = rr(.92, 1.06);
  if (!seated) {
    b.color(shirt).box(0, 1.2 * h, 0, .42, .62 * h, .25); if (coat) b.box(0, .86 * h, 0, .44, .18, .27);
    b.color(shirt).box(-.27, 1.2 * h, 0, .1, .58 * h, .13); b.box(.27, 1.2 * h, 0, .1, .58 * h, .13);
    b.color(skin).box(-.27, .87 * h, 0, .09, .1, .1); b.box(.27, .87 * h, 0, .09, .1, .1);
    b.color(skin).add(new THREE.SphereGeometry(.125, 12, 8), 0, 1.65 * h, 0, 0, 1, 1.12, 1); b.box(0, 1.52 * h, 0, .09, .08, .09);
    b.color(hair).add(new THREE.SphereGeometry(.132, 12, 6, 0, TAU, 0, Math.PI / 2), 0, 1.67 * h, -.01);
    const leg = () => { const g = new GB(); g.color(pants).box(0, -.44 * h, 0, .15, .88 * h, .17); g.color('#1a1a1a').box(0, -.86 * h, .04, .15, .08, .26); return g.build(); };
    return { body: b.build(), leg: leg(), hip: .9 * h };
  }
  b.color(shirt).box(0, .82, 0, .42, .6, .25); b.box(-.27, .82, .08, .1, .5, .13); b.box(.27, .82, .08, .1, .5, .13);
  b.color(skin).add(new THREE.SphereGeometry(.125, 12, 8), 0, 1.27, 0, 0, 1, 1.12, 1);
  b.color(hair).add(new THREE.SphereGeometry(.132, 12, 6, 0, TAU, 0, Math.PI / 2), 0, 1.29, -.01);
  b.color(pants).box(-.1, .5, .22, .15, .15, .48); b.box(.1, .5, .22, .15, .15, .48); b.box(-.1, .25, .44, .14, .48, .15); b.box(.1, .25, .44, .14, .48, .15);
  return { body: b.build() };
}
function makePerson() {
  const g = personGeo(false), o = new THREE.Group();
  const body = new THREE.Mesh(g.body, personMat); body.castShadow = true; o.add(body);
  o.legs = [];
  for (const x of [-.1, .1]) { const piv = new THREE.Group(); piv.position.set(x, g.hip, 0); const l = new THREE.Mesh(g.leg, personMat); l.castShadow = true; piv.add(l); o.add(piv); o.legs.push(piv); }
  o.phase = R() * TAU; return o;
}
function walkAnim(p, dt, speed) {
  p.phase += dt * speed * 5.5; const a = speed > .05 ? Math.sin(p.phase) * .5 : 0;
  p.legs[0].rotation.x = a; p.legs[1].rotation.x = -a;
}

// ---------------------------------------------------------------- autobuzul (model)
const BUS = { W: 2.55, front: 8.6, rear: -3.4, wb: 5.9, rw: .5, doors: [{ z0: 6.95, z1: 8.25, name: 'față' }, { z0: 1.75, z1: 3.05, name: 'mijloc' }, { z0: -2.95, z1: -1.65, name: 'spate' }] };
const bus = { root: new THREE.Group(), body: new THREE.Group(), wheels: [], steerPiv: [], doorLeaves: [], seats: [], seatMeshes: [], standMeshes: [] };
const busMats = {};
let destTex, destCtx, sideTex, sideCtx;
function ledCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function drawLED(ctx, w, h, no, text) {
  ctx.fillStyle = '#0b0b0b'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#ffae1a'; ctx.textBaseline = 'middle';
  ctx.font = `900 ${h * .78}px "Arial Narrow", system-ui, sans-serif`; ctx.textAlign = 'left'; ctx.fillText(no, h * .25, h / 2 + 2);
  ctx.font = `800 ${h * .5}px "Arial Narrow", system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.fillText(text, w * .58, h / 2 + 2, w * .72);
  ctx.fillStyle = 'rgba(0,0,0,.45)'; for (let x = 0; x < w; x += 4) ctx.fillRect(x, 0, 1, h); for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 1); // grila de LED-uri
}
function setDest(no, text) {
  drawLED(destCtx, 512, 64, no, text); destTex.needsUpdate = true;
  drawLED(sideCtx, 256, 64, no, text.length > 14 ? text.slice(0, 13) + '…' : text); sideTex.needsUpdate = true;
}
// ---------------------------------------------------------------- finisaje autobuz (geometrii statice unite pe material: puține apeluri de desen)
function busDetails(body, mats) {
  const { W } = BUS, Lb = BUS.front - BUS.rear, zc = (BUS.front + BUS.rear) / 2, F = BUS.front, RR = BUS.rear;
  const groups = new Map(), m4 = new THREE.Matrix4(), e = new THREE.Euler(), qq = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), pv = new THREE.Vector3();
  const put = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
    let g = geo.index ? geo.clone() : geo.clone(); if (!g.index) { const n = g.attributes.position.count; g.setIndex([...Array(n).keys()]); }
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    g.applyMatrix4(m4.compose(pv.set(x, y, z), qq.setFromEuler(e.set(rx, ry, rz)), one));
    if (!groups.has(mat)) groups.set(mat, []); groups.get(mat).push(g);
  };
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d), cyl = (r0, r1, h, n = 12) => new THREE.CylinderGeometry(r0, r1, h, n), plane = (w, h) => new THREE.PlaneGeometry(w, h);
  // materiale
  const rubber = std({ color: 0x0a0a0b, roughness: .85 });
  const chrome = std({ color: 0xe0e2e6, metalness: 1, roughness: .12 });
  const alu = std({ color: 0xaab0b6, metalness: .8, roughness: .35 });
  const blackGloss = new THREE.MeshPhysicalMaterial({ color: 0x07080a, roughness: .15, metalness: .2, clearcoat: 1, clearcoatRoughness: .05 });
  const amber = std({ color: 0x9a5a00, emissive: 0xff8a00, emissiveIntensity: .45, roughness: .25 });
  const redL = std({ color: 0x6a0806, emissive: 0xff1a0a, emissiveIntensity: .35, roughness: .25 });
  const whiteL = std({ color: 0xeeeeee, emissive: 0xffffff, emissiveIntensity: .25, roughness: .2 });
  const mirror = std({ color: 0xffffff, metalness: 1, roughness: .03, envMapIntensity: 1.4 });
  const grille = std({ map: ctex(128, 64, (g, w, h) => { g.fillStyle = '#060708'; g.fillRect(0, 0, w, h); g.fillStyle = '#2b2f34'; for (let y = 2; y < h; y += 8) g.fillRect(0, y, w, 3); }), roughness: .55, metalness: .4 });
  const yellowP = std({ color: 0xf2c418, roughness: .35, metalness: .3 });
  const greyP = std({ color: 0x5d636a, roughness: .55 });
  const lightGrey = std({ color: 0xb9bec4, roughness: .6 });
  const darkP = std({ color: 0x1a1c1f, roughness: .5 });
  const redB = std({ color: 0xc8140e, emissive: 0x500000, roughness: .3 });
  const greenB = std({ color: 0x18a048, emissive: 0x0a6020, emissiveIntensity: 1, roughness: .3 });
  const fabric = std({ map: ctex(128, 128, (g, w, h) => { g.fillStyle = '#16264a'; g.fillRect(0, 0, w, h); const cs = ['#2f6fd0', '#e0b020', '#c83a3a', '#3aa36b', '#8fb3ff']; for (let i = 0; i < 260; i++) { g.fillStyle = cs[i % cs.length]; const x = Math.random() * w, y = Math.random() * h; g.fillRect(x, y, 3 + Math.random() * 5, 2); } noise(g, w, h, 1800, ['rgba(255,255,255,.06)', 'rgba(0,0,0,.18)'], 1, 2); }), roughness: .95 });
  const floorM = std({ map: ctex(256, 256, (g, w, h) => { g.fillStyle = '#41464c'; g.fillRect(0, 0, w, h); noise(g, w, h, 9000, ['rgba(255,255,255,.07)', 'rgba(0,0,0,.12)', 'rgba(120,130,140,.12)'], 1, 2); g.fillStyle = 'rgba(0,0,0,.18)'; for (let y = 6; y < h; y += 14) for (let x = 6 + (y % 28 ? 7 : 0); x < w; x += 14) { g.beginPath(); g.arc(x, y, 2.4, 0, TAU); g.fill(); } }), roughness: .85 });
  floorM.map.repeat.set(2, 9);
  // ---------- exterior
  for (const s of [-1, 1]) {
    const X = s * (W / 2);
    // garnituri negre ale geamurilor, jgheab de ploaie, bandou de jos, lumini laterale
    put(box(.03, .045, Lb - .3), rubber, X + s * .006, 2.745, zc);
    put(box(.05, .05, Lb - .25), alu, s * (W / 2 - .03), 3.125, zc);
    for (const [z0, z1] of [[RR + .25, -.72], [.72, BUS.wb - .72], [BUS.wb + .72, F - .25]]) put(box(.05, .07, z1 - z0), rubber, X + s * .01, .33, (z0 + z1) / 2);
    for (const z of [-2.4, -.9, 1.3, 3.4, 4.9, 6.6]) put(box(.03, .045, .12), amber, X + s * .012, .45, z);
    // capace de service (contur) și grile de ventilație pe partea din spate
    const seam = std({ color: 0x00573a, roughness: .5 }); const flap = (z0, z1, y0, y1) => { const t = .01; put(box(.008, y1 - y0, t), seam, X + s * .004, (y0 + y1) / 2, z0); put(box(.008, y1 - y0, t), seam, X + s * .004, (y0 + y1) / 2, z1); put(box(.008, t, z1 - z0), seam, X + s * .004, y0, (z0 + z1) / 2); put(box(.008, t, z1 - z0), seam, X + s * .004, y1, (z0 + z1) / 2); };
    flap(-3.25, -2.7, .45, 1.1); if (s > 0) { flap(1.2, 2.3, .5, 1.05); flap(3.6, 4.5, .5, 1.05); } else flap(4.1, 4.9, .5, 1.05);
    put(plane(.5, .3), grille, X + s * .006, .82, -3.0 + (s > 0 ? 0 : .02), 0, s * Math.PI / 2, 0);
    // căptușeala arcadelor roților și buza de cauciuc
    for (const z of [0, BUS.wb]) {
      const lin = new THREE.CylinderGeometry(.68, .68, .55, 20, 1, true, 0, Math.PI); lin.rotateZ(Math.PI / 2);
      put(lin, rubber, s * (W / 2 - .3), .4, z);
      put(box(.43, .73, 1.44), greyP, s * .935, .735, z);
      const lip = new THREE.TorusGeometry(.68, .03, 6, 22, Math.PI); put(lip, rubber, X + s * .004, .4, z, 0, Math.PI / 2, 0);
    }
    // oglinzi: suprafața reflectorizantă și braț prins în carcasă
    put(plane(.15, .52), mirror, s * 1.5, 2.42, F + .55 - .176, 0, Math.PI, 0);
    // lumini de gabarit pe acoperiș (față portocaliu, spate roșu)
    put(box(.12, .05, .06), amber, s * 1.08, 3.13, F - .05); put(box(.12, .05, .06), redL, s * 1.08, 3.13, RR + .05);
    // fața: grilă laterală, ochi de remorcare
    put(box(.18, .14, .03), greyP, s * .55, .32, F + .08);
    // spate: catadioptri, bară de cauciuc
    put(box(.16, .05, .03), redL, s * .95, .36, RR - .045);
  }
  // ușile: butoane de deschidere (verde) și garnituri
  for (const d of BUS.doors) { put(box(.03, .12, .08), greyP, -(W / 2 + .012), 1.3, d.z1 + .13); put(box(.032, .05, .05), greenB, -(W / 2 + .02), 1.32, d.z1 + .13);
    put(box(.04, 2.42, .05), rubber, -(W / 2 + .01), 1.55, d.z0 - .03); put(box(.04, 2.42, .05), rubber, -(W / 2 + .01), 1.55, d.z1 + .03); put(box(.04, .05, d.z1 - d.z0 + .1), rubber, -(W / 2 + .01), 2.765, (d.z0 + d.z1) / 2); }
  // ștergătoare (parcate jos, pe parbriz)
  for (const [x, r] of [[-.05, .12], [1.05, .1]]) { put(box(1.05, .022, .02), rubber, x - .52, 1.27, F + .05, 0, 0, r); put(box(.9, .04, .01), darkP, x - .5, 1.255, F + .058, 0, 0, r); put(cyl(.03, .03, .05, 8), darkP, x, 1.22, F + .045, Math.PI / 2, 0, 0); }
  // parasolar rulou în partea de sus a parbrizului (în interior)
  put(box(W - .3, .2, .02), std({ color: 0x1c1e21, roughness: .9, transparent: true, opacity: .85 }), 0, 2.42, F - .05);
  // grila din față, între faruri, și bara de protecție
  put(plane(.86, .2), grille, 0, .64, F + .052);
  put(box(W - .2, .07, .06), rubber, 0, .31, F + .06);
  put(box(W - .3, .07, .06), rubber, 0, .31, RR - .04);
  // acoperiș: trape de evacuare, antenă, grile la climatizare și baterii
  for (const z of [2.75, 6.6]) { put(box(.7, .06, .7), lightGrey, 0, 3.14, z); put(box(.6, .02, .6), darkP, 0, 3.175, z); }
  put(new THREE.SphereGeometry(.12, 10, 6, 0, TAU, 0, Math.PI / 2), darkP, .4, 3.11, 7.6, 0, 0, 0);
  put(plane(1.4, 1.8), grille, 0, 3.395, 4.6, -Math.PI / 2, 0, 0);
  for (const s of [-1, 1]) put(plane(1.6, .2), grille, s * 1.125, 3.3, -.4, 0, s * Math.PI / 2, 0);
  for (const z of [-1.5, .2, 1.7]) put(plane(1.6, .5), grille, 0, 3.515, z, -Math.PI / 2, 0, Math.PI / 2);
  // spate: compartimentul tehnic cu grilă, lampa a treia de frână, numărul
  put(plane(1.45, .44), grille, 0, .82, RR - .045, 0, Math.PI, 0);
  put(box(.7, .05, .04), redL, 0, 2.62, RR + .02);
  { const plate = textTex('IS 26 BUS', 512, 110, '#111', '#f4f4f0', '800 78px system-ui'); put(plane(.52, .11), std({ map: plate, roughness: .4 }), 0, .48, RR - .05, 0, Math.PI, 0); }
  // ---------- interior
  put(plane(W - .12, Lb - .22), floorM, 0, .372, zc, -Math.PI / 2, 0, 0);
  for (const d of BUS.doors) put(box(.06, .012, d.z1 - d.z0), yellowP, -(W / 2 - .1), .38, (d.z0 + d.z1) / 2);
  // benzi de lumină LED pe tavan
  for (const x of [-.62, .62]) put(box(.14, .02, Lb - 1.4), mats.ceil, x, 2.725, zc - .3);
  // butoane de oprire pe bare, mânere atârnate de barele de sus
  for (let z = -2.5; z < 7; z += 1.64) for (const x of [.55, -.55]) { put(box(.07, .1, .05), redB, x, 1.45, z); put(box(.075, .04, .055), yellowP, x, 1.52, z); }
  for (const x of [.55, -.55]) for (let z = -2.6; z < 6.3; z += .55) { put(box(.03, .28, .012), darkP, x, 2.3, z); put(new THREE.TorusGeometry(.055, .012, 5, 12), lightGrey, x, 2.12, z, 0, Math.PI / 2, 0); }
  // validatoare lângă uși
  for (const d of BUS.doors) { const z = d.z1 + .35; put(box(.14, .26, .12), yellowP, -(W / 2 - .28), 1.45, z); put(plane(.1, .08), std({ color: 0x0a2a3a, emissive: 0x2aa8ff, emissiveIntensity: .6 }), -(W / 2 - .28) + .071, 1.5, z, 0, Math.PI / 2, 0); put(cyl(.02, .02, 2.36, 8), mats.yellow, -(W / 2 - .28), 1.55, z - .08); }
  // ecrane de informare sub tavan (folosesc textura display-ului)
  for (const z of [6.2, 1.0]) { put(box(.86, .26, .05), darkP, 0, 2.52, z); put(plane(.78, .2), mats.led, 0, 2.52, z - .027, 0, Math.PI, 0); put(box(.04, .2, .04), darkP, 0, 2.66, z); }
  // zona pentru cărucior: centură și buton albastru
  put(box(.02, .5, .9), lightGrey, W / 2 - .1, .95, 2.4); put(box(.03, .08, .08), std({ color: 0x1f5fc4, emissive: 0x0a2a60 }), W / 2 - .12, 1.25, 2.0);
  // perete despărțitor la șofer (geam cu ramă)
  put(box(.04, 1.6, .04), alu, .18, 1.17, 7.05); put(box(1.0, .04, .04), alu, .68, 1.97, 7.05); put(box(1.0, .7, .03), greyP, .68, .73, 7.05);
  put(plane(.96, .85), std({ color: 0x9fb4c0, transparent: true, opacity: .18, roughness: .05, metalness: .1, depthWrite: false }), .68, 1.52, 7.05);
  // scaunul șoferului
  put(new RoundedBoxGeometry(.5, .14, .5, 2, .05), darkP, .65, .62, 7.4); put(new RoundedBoxGeometry(.5, .75, .12, 2, .05), darkP, .65, 1.05, 7.15, -.12, 0, 0); put(box(.32, .18, .1), darkP, .65, 1.52, 7.12, -.12, 0, 0);
  // bord: suprafață moale, consolă cu butoane, coloana volanului
  put(new RoundedBoxGeometry(W - .2, .1, .75, 2, .04), std({ color: 0x24272b, roughness: .8 }), 0, 1.33, F - .4);
  put(box(.55, .3, .3), darkP, .05, 1.22, 7.95, -.5, 0, 0);
  put(plane(.5, .26), std({ map: ctex(256, 128, (g, w, h) => { g.fillStyle = '#121416'; g.fillRect(0, 0, w, h); const cs = ['#3a3f45', '#2f6fd0', '#c83a3a', '#e0b020', '#3aa36b']; for (let r = 0; r < 4; r++) for (let c = 0; c < 8; c++) { g.fillStyle = '#2a2e33'; g.fillRect(10 + c * 30, 10 + r * 29, 24, 22); g.fillStyle = cs[(r * 3 + c) % cs.length]; g.fillRect(16 + c * 30, 14 + r * 29, 12, 3); } }), roughness: .5 }), .05, 1.31, 7.8, -.5 - Math.PI / 2 + Math.PI / 2 - 1.07, 0, 0);
  put(cyl(.04, .05, .5, 10), darkP, .65, 1.36, 8.1, -1.0, 0, 0);
  // scaune: cadru de plastic gri, tapițerie cu model, mâner sus
  for (const st of bus.seats) {
    const { x, z } = st;
    put(new RoundedBoxGeometry(.42, .09, .42, 2, .035), fabric, x, .52, z + .01);
    put(new RoundedBoxGeometry(.42, .5, .06, 2, .03), fabric, x, .85, z - .19, -.1, 0, 0);
    put(new RoundedBoxGeometry(.44, .62, .035, 2, .015), greyP, x, .84, z - .235, -.1, 0, 0);
    put(box(.44, .04, .44), greyP, x, .46, z + .01);
    put(box(.06, .1, .3), darkP, x, .41, z);
    put(new THREE.TorusGeometry(.07, .014, 6, 12, Math.PI), mats.yellow, x + (x > 0 ? -.12 : .12), 1.14, z - .25);
  }
  // geometriile unite
  for (const [mat, list] of groups) { const g = mergeGeometries(list, false); const m = new THREE.Mesh(g, mat); m.receiveShadow = true; m.castShadow = mat !== mats.ceil && mat !== mirror; body.add(m); }
}
// tabloul de bord: vitezometru și turometru desenate pe canvas, actualizate din fizică
let clusterCtx, clusterTex, clusterT = 0;
function drawCluster(kmh, rpm, gear, extra) {
  const g = clusterCtx, w = 512, h = 192; g.fillStyle = '#07080a'; g.fillRect(0, 0, w, h);
  const dial = (cx, val, max, label, step) => {
    const r = 78, a0 = Math.PI * .75, a1 = Math.PI * 2.25;
    g.strokeStyle = '#2a2f36'; g.lineWidth = 10; g.beginPath(); g.arc(cx, 96, r, a0, a1); g.stroke();
    g.strokeStyle = '#3fa9ff'; g.beginPath(); g.arc(cx, 96, r, a0, a0 + (a1 - a0) * Math.min(1, val / max)); g.stroke();
    g.fillStyle = '#c9d3dd'; g.font = '600 14px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let v = 0; v <= max; v += step) { const a = a0 + (a1 - a0) * v / max; g.fillText(label === 'rpm' ? v / 1000 : v, cx + Math.cos(a) * (r - 22), 96 + Math.sin(a) * (r - 22)); }
    const a = a0 + (a1 - a0) * Math.min(1, val / max); g.strokeStyle = '#ff5a2a'; g.lineWidth = 4; g.beginPath(); g.moveTo(cx, 96); g.lineTo(cx + Math.cos(a) * (r - 8), 96 + Math.sin(a) * (r - 8)); g.stroke();
    g.fillStyle = '#e8eef4'; g.beginPath(); g.arc(cx, 96, 7, 0, TAU); g.fill();
  };
  dial(100, kmh, 100, 'kmh', 20); dial(412, rpm, 3000, 'rpm', 500);
  g.fillStyle = '#e8eef4'; g.font = '800 38px system-ui'; g.textAlign = 'center'; g.fillText(Math.round(kmh), 256, 80);
  g.font = '600 14px system-ui'; g.fillStyle = '#8fa0b0'; g.fillText('km/h', 256, 108);
  g.font = '800 22px system-ui'; g.fillStyle = '#3aa36b'; g.fillText(gear, 256, 150);
  if (extra) { g.fillStyle = '#ffb020'; g.font = '700 13px system-ui'; g.fillText(extra, 256, 178); }
  clusterTex.needsUpdate = true;
}
// ---------------------------------------------------------------- roata autobuzului (275/70 R22.5, jantă de aluminiu cu 10 prezoane)
// harta de înălțime desenată pe canvas → hartă de normale (relief real pe profil, flanc și jantă)
function normalFromHeight(hc, strength) {
  const w = hc.width, h = hc.height, src = hc.getContext('2d').getImageData(0, 0, w, h).data;
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), out = g.createImageData(w, h), o = out.data;
  const H = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (H(x - 1, y) - H(x + 1, y)) * strength, dy = (H(x, y - 1) - H(x, y + 1)) * strength, l = Math.hypot(dx, dy, 1), i = (y * w + x) * 4;
    o[i] = (dx / l * .5 + .5) * 255; o[i + 1] = (dy / l * .5 + .5) * 255; o[i + 2] = (1 / l * .5 + .5) * 255; o[i + 3] = 255;
  }
  g.putImageData(out, 0, 0); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = ANISO; return t;
}
function buildWheelParts() {
  const V2 = THREE.Vector2, lathe = (pts, n = 48) => { const g = new THREE.LatheGeometry(pts.map(([r, y]) => new V2(r, y)), n); g.rotateZ(-Math.PI / 2); return g; };
  const axial = (g) => { g.rotateZ(-Math.PI / 2); return g; }; // axa y → axa x (exteriorul roții spre +x)
  // anvelopa: talon, flanc bombat, umăr, bandă de rulare
  const prof = [[.288, -.148], [.3, -.155], [.335, -.163], [.39, -.166], [.44, -.161], [.472, -.148], [.49, -.13], [.498, -.105], [.5, -.06], [.5, .06], [.498, .105], [.49, .13], [.472, .148], [.44, .161], [.39, .166], [.335, .163], [.3, .155], [.288, .148]];
  const vOf = []; { let acc = 0; vOf.push(0); for (let i = 1; i < prof.length; i++) { acc += Math.hypot(prof[i][0] - prof[i - 1][0], prof[i][1] - prof[i - 1][1]); vOf.push(acc); } for (let i = 0; i < vOf.length; i++) vOf[i] /= acc; }
  const tireGeo = lathe(prof, 64);
  { const uv = tireGeo.attributes.uv; const np = prof.length; for (let i = 0; i < uv.count; i++) uv.setY(i, vOf[i % np]); } // v proporțional cu lungimea profilului
  const TW = 1024, TH = 256, vy = (v) => v * TH;
  const tH = document.createElement('canvas'); tH.width = TW; tH.height = TH; { const g = tH.getContext('2d');
    g.fillStyle = '#808080'; g.fillRect(0, 0, TW, TH);
    // banda de rulare: 4 canale longitudinale + blocuri cu lamele
    const t0 = vy(vOf[7]), t1 = vy(vOf[10]), tw = t1 - t0;
    g.fillStyle = '#d0d0d0'; g.fillRect(0, t0 - 6, TW, tw + 12);
    g.fillStyle = '#202020'; for (const f of [.12, .37, .63, .88]) g.fillRect(0, t0 + tw * f - 3, TW, 6);
    for (let x = 0; x < TW; x += 16) { g.fillRect(x, t0 - 8, 4, tw * .12 + 8); g.fillRect(x + 8, t0 + tw * .88, 4, tw * .12 + 8); g.fillStyle = '#5a5a5a'; for (const f of [.24, .5, .76]) g.fillRect(x + (f === .5 ? 4 : 0), t0 + tw * f - tw * .09, 2, tw * .18); g.fillStyle = '#202020'; }
    // flancuri: inele fine + inscripții în relief
    for (const side of [0, 1]) { const a = vy(vOf[side ? 11 : 1]), b = vy(vOf[side ? 16 : 6]);
      g.fillStyle = '#9a9a9a'; for (let k = 0; k < 3; k++) g.fillRect(0, a + (b - a) * (.1 + k * .08), TW, 2);
      g.fillStyle = '#a8a8a8'; g.fillRect(0, b - (b - a) * .12, TW, 3);
      g.save(); g.fillStyle = '#c8c8c8'; g.font = `800 ${Math.round((b - a) * .3)}px Arial Black, system-ui`; g.textBaseline = 'middle';
      for (let k = 0; k < 2; k++) { g.save(); g.translate(k * TW / 2 + 40, (a + b) / 2); if (!side) g.scale(1, -1); g.scale(.9, 1); g.fillText('CITYLINER', 0, 0); g.font = `700 ${Math.round((b - a) * .18)}px system-ui`; g.fillText('275/70 R22.5  152/148J  M+S', 300, 2); g.restore(); }
      g.restore(); }
  }
  const tCol = document.createElement('canvas'); tCol.width = 256; tCol.height = TH; { const g = tCol.getContext('2d'); const gr = g.createLinearGradient(0, 0, 0, TH);
    gr.addColorStop(0, '#202022'); gr.addColorStop(vOf[6], '#1d1d1f'); gr.addColorStop(vOf[8], '#151516'); gr.addColorStop(vOf[9], '#151516'); gr.addColorStop(vOf[11], '#1d1d1f'); gr.addColorStop(1, '#202022'); g.fillStyle = gr; g.fillRect(0, 0, 256, TH);
    noise(g, 256, TH, 6000, ['rgba(255,255,255,.025)', 'rgba(0,0,0,.08)', 'rgba(120,100,80,.03)'], 1, 2); }
  const tireMat = std({ map: new THREE.CanvasTexture(tCol), normalMap: normalFromHeight(tH, 5), normalScale: new THREE.Vector2(1.4, 1.4), roughness: .88, metalness: 0 });
  tireMat.map.colorSpace = THREE.SRGBColorSpace;
  // janta: buza exterioară, canal, disc bombat cu 10 găuri de aerisire, butuc
  const barrel = lathe([[.3, -.15], [.288, -.138], [.27, -.12], [.262, -.03], [.255, .02], [.268, .09], [.286, .12], [.3, .132], [.305, .14], [.296, .146]], 48);
  const discPts = [[.0, .085], [.05, .085], [.07, .07], [.1, .05], [.2, .048], [.215, .058], [.24, .085], [.262, .11], [.272, .118]];
  const disc = lathe(discPts, 64);
  { const p = disc.attributes.position, uv = disc.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getZ(i) / .6 + .5, p.getY(i) / .6 + .5); }
  const dC = document.createElement('canvas'); dC.width = dC.height = 512; { const g = dC.getContext('2d'), c = 256, k = 512 / .6;
    const gr = g.createRadialGradient(c, c, 0, c, c, c); gr.addColorStop(0, '#e9ecef'); gr.addColorStop(.5, '#cfd3d8'); gr.addColorStop(.75, '#eef0f2'); gr.addColorStop(.9, '#c3c7cc'); gr.addColorStop(1, '#dfe2e5'); g.fillStyle = gr; g.fillRect(0, 0, 512, 512);
    g.globalCompositeOperation = 'destination-out'; for (let i = 0; i < 10; i++) { const a = (i + .5) / 10 * TAU; g.save(); g.translate(c + Math.cos(a) * .205 * k, c + Math.sin(a) * .205 * k); g.rotate(a); g.beginPath(); g.ellipse(0, 0, .022 * k, .036 * k, 0, 0, TAU); g.fill(); g.restore(); }
    g.globalCompositeOperation = 'source-over'; g.strokeStyle = 'rgba(80,85,92,.6)'; g.lineWidth = 2; for (const r of [.1, .2 + .045]) { g.beginPath(); g.arc(c, c, r * k, 0, TAU); g.stroke(); } }
  const dTex = new THREE.CanvasTexture(dC); dTex.colorSpace = THREE.SRGBColorSpace; dTex.anisotropy = ANISO;
  const alu = std({ color: 0xffffff, map: dTex, alphaTest: .5, metalness: .9, roughness: .22, envMapIntensity: 1.2, side: THREE.DoubleSide });
  const aluB = std({ color: 0xd6d9dd, metalness: .9, roughness: .28, envMapIntensity: 1.1, side: THREE.DoubleSide });
  // tamburul de frână (se vede prin găuri), prezoane cu indicatoare portocalii, capac
  const drum = axial(new THREE.CylinderGeometry(.24, .24, .16, 32)); drum.translate(-.04, 0, 0);
  const nutGs = [], tagGs = [];
  for (let i = 0; i < 10; i++) { const a = i / 10 * TAU, y = Math.cos(a) * .1675, z = Math.sin(a) * .1675;
    const n = axial(new THREE.CylinderGeometry(.017, .017, .03, 6)); n.translate(.063, y, z); nutGs.push(n);
    const st = axial(new THREE.CylinderGeometry(.009, .009, .05, 8)); st.translate(.07, y, z); nutGs.push(st);
    const tg = new THREE.BoxGeometry(.006, .05, .022); tg.translate(0, .03, 0); tg.rotateX(a); tg.translate(.054, y, z); tagGs.push(tg); }
  const frontCap = axial(new THREE.SphereGeometry(.075, 20, 10, 0, TAU, 0, Math.PI / 2)); frontCap.translate(.085, 0, 0);
  const rearHub = axial(new THREE.CylinderGeometry(.095, .11, .07, 24)); rearHub.translate(.115, 0, 0);
  const rearCap = axial(new THREE.CylinderGeometry(.07, .09, .025, 24)); rearCap.translate(.16, 0, 0);
  const valve = axial(new THREE.CylinderGeometry(.006, .006, .04, 6)); valve.translate(.12, .25, 0);
  return {
    tireGeo, tireMat, barrel, disc, alu, aluB, drum,
    nuts: mergeGeometries(nutGs.concat([valve])), tags: mergeGeometries(tagGs), frontCap, rearHub: mergeGeometries([rearHub, rearCap]),
    chrome: std({ color: 0xf0f2f4, metalness: 1, roughness: .1 }), orange: std({ color: 0xff7a10, roughness: .5, emissive: 0x401500 }), drumMat: std({ color: 0x24211f, roughness: .7, metalness: .5 }),
  };
}
// roata completă: exteriorul spre +x în spațiul local (pentru stânga se întoarce cu π)
function makeWheel(P, front) {
  const g = new THREE.Group(), m = (geo, mat, cast) => { const o = new THREE.Mesh(geo, mat); o.castShadow = !!cast; o.receiveShadow = true; g.add(o); return o; };
  m(P.tireGeo, P.tireMat, true); m(P.barrel, P.aluB); m(P.disc, P.alu); m(P.drum, P.drumMat); m(P.nuts, P.chrome); m(P.tags, P.orange);
  if (front) m(P.frontCap, P.chrome); else m(P.rearHub, P.chrome);
  if (!front) { const t2 = m(P.tireGeo, P.tireMat, true); t2.position.x = -.33; const b2 = m(P.barrel, P.aluB); b2.position.x = -.33; }
  return g;
}
function buildBus() {
  const { W } = BUS, root = bus.root, body = bus.body; root.add(body);
  const paint = new THREE.MeshPhysicalMaterial({ color: 0xf3f3ef, roughness: .3, metalness: .05, clearcoat: .8, clearcoatRoughness: .07, envMapIntensity: .7 });
  // livrea ca la autobuzele electrice din Iași: jos verde, sus alb, „mască” neagră lucioasă la față și la geamuri
  const green = new THREE.MeshPhysicalMaterial({ color: 0x007a4e, roughness: .32, metalness: .05, clearcoat: .7, clearcoatRoughness: .08, envMapIntensity: .55 });
  const gloss = new THREE.MeshPhysicalMaterial({ color: 0x07080a, roughness: .15, metalness: .2, clearcoat: 1, clearcoatRoughness: .05, envMapIntensity: .7 });
  const dark = std({ color: 0x15171a, roughness: .5, metalness: .3 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x030405, roughness: .02, metalness: .3, transparent: true, opacity: .9, envMapIntensity: 1.1, depthWrite: false });
  const inner = std({ color: 0x8f949a, roughness: .7 });
  const seatM = std({ color: 0x1f4f9a, roughness: .9 });
  const yellow = std({ color: 0xf2c418, roughness: .4, metalness: .3 });
  busMats.head = std({ color: 0xdddddd, emissive: 0xfff4e0, emissiveIntensity: .2, roughness: .2 });
  busMats.drl = std({ color: 0xeeeeee, emissive: 0xffffff, emissiveIntensity: 2.2 });
  busMats.tail = std({ color: 0x5a0a0a, emissive: 0xff1a0a, emissiveIntensity: .1 });
  busMats.brake = std({ color: 0x5a0a0a, emissive: 0xff1a0a, emissiveIntensity: .1 });
  busMats.rev = std({ color: 0x999999, emissive: 0xffffff, emissiveIntensity: 0 });
  busMats.indL = std({ color: 0x6a4200, emissive: 0xff9a00, emissiveIntensity: 0 });
  busMats.indR = std({ color: 0x6a4200, emissive: 0xff9a00, emissiveIntensity: 0 });
  busMats.ceil = std({ color: 0xd6d8da, emissive: 0xfff6e6, emissiveIntensity: 0, roughness: .8 });
  const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0, cast = true) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = cast; m.receiveShadow = true; body.add(m); return m; };
  const zc = (BUS.front + BUS.rear) / 2, Lb = BUS.front - BUS.rear;
  // caroseria de jos e goală pe dinăuntru (pereți + podea), ca să se vadă scaunele prin geamuri
  { // pereții laterali cu decupajele arcadelor roților
    const sh = new THREE.Shape(), ARC = .66, AY = .4, dx = Math.sqrt(ARC * ARC - (AY - .3) ** 2), da = Math.asin((AY - .3) / ARC);
    sh.moveTo(BUS.rear + .05, .3);
    for (const az of [0, BUS.wb]) { sh.lineTo(az - dx, .3); sh.absarc(az, AY, ARC, Math.PI + da, -da, true); }
    sh.lineTo(BUS.front - .05, .3); sh.lineTo(BUS.front - .05, 1.3); sh.lineTo(BUS.rear + .05, 1.3); sh.closePath();
    const wg = new THREE.ExtrudeGeometry(sh, { depth: .08, bevelEnabled: true, bevelThickness: .02, bevelSize: .02, bevelSegments: 2, curveSegments: 28 });
    wg.rotateY(-Math.PI / 2); // forma (z, y) → peretele în planul lateral, grosimea spre -x
    for (const s of [-1, 1]) add(wg, green, s > 0 ? W / 2 - .02 : -W / 2 + .1, 0, 0);
  }
  add(new RoundedBoxGeometry(W, 1.0, .14, 2, .05), green, 0, .8, BUS.front - .07); add(new RoundedBoxGeometry(W, 1.0, .14, 2, .05), green, 0, .8, BUS.rear + .07);
  for (const [z0, z1] of [[BUS.rear + .05, -.72], [.72, BUS.wb - .72], [BUS.wb + .72, BUS.front - .05]]) add(new THREE.BoxGeometry(W - .1, .08, z1 - z0), dark, 0, .33, (z0 + z1) / 2);
  for (const az of [0, BUS.wb]) add(new THREE.BoxGeometry(W - 1.6, .08, 1.44), dark, 0, .33, az); // între roți
  add(new RoundedBoxGeometry(W, .36, Lb, 3, .14), paint, 0, 2.93, zc);
  // pe acoperiș: carenajul bateriilor (alb, cu partea din spate verde) și climatizarea
  add(new RoundedBoxGeometry(2.25, .42, 5.2, 3, .16), paint, 0, 3.3, -.4);
  add(new RoundedBoxGeometry(2.27, .44, 2.2, 3, .16), green, 0, 3.3, -1.95);
  add(new RoundedBoxGeometry(1.9, .28, 2.6, 2, .1), paint, 0, 3.25, 4.6);
  // grafica de pe laterale: silueta orașului (alb) jos, sus o diagonală verde cu negru spre spate
  for (const s of [-1, 1]) {
    const flip = s > 0; // pe partea stângă u merge spre spate
    const low = ctex(2048, 172, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      const U = (z) => (flip ? (BUS.front - z) : (z - BUS.rear)) / Lb * w, V = (y) => (1.3 - y) / 1.0 * h;
      g.strokeStyle = '#ffffff'; g.lineWidth = 7; g.lineJoin = 'miter';
      // silueta: blocuri, turnul Palatului, cupole, turle
      const sky = [[-3.3, .62], [-2.9, .62], [-2.9, .82], [-2.5, .82], [-2.5, .7], [-2.1, .7], [-2.1, .95], [-1.9, 1.05], [-1.7, .95], [-1.7, .72], [-1.0, .72], [-1.0, .88], [-.7, .88], [-.7, .66],
        [1.0, .66], [1.0, .8], [1.3, .8], [1.3, .95], [1.45, 1.08], [1.6, .95], [1.6, .74], [2.1, .74], [2.1, .9], [2.3, .9], [2.3, .7], [3.0, .7], [3.0, .86], [3.3, .86], [3.3, .66], [4.3, .66], [4.3, .84],
        [4.5, .84], [4.5, 1.0], [4.65, 1.12], [4.8, 1.0], [4.8, .78], [5.0, .78]];
      g.beginPath(); sky.forEach(([z, y], i) => i ? g.lineTo(U(z), V(y)) : g.moveTo(U(z), V(y))); g.stroke();
      for (const [z, y0] of [[6.95, .8], [7.4, .9]]) { g.beginPath(); g.moveTo(U(z), V(y0)); g.lineTo(U(z + .35), V(y0)); g.stroke(); }
      // arcadele albe ale roților
      g.lineWidth = 22;
      for (const z of [0, BUS.wb]) { g.beginPath(); g.ellipse(U(z), V(.5), .74 / Lb * w, .74 / 1.0 * h, 0, Math.PI, TAU); g.stroke(); }
    });
    add(new THREE.PlaneGeometry(Lb - .2, 1.0), std({ map: low, transparent: true, alphaTest: .4, roughness: .3 }), s * (W / 2 + .004), .8, zc, 0, s * Math.PI / 2, 0, false);
    const up = ctex(1024, 64, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      const U = (z) => (flip ? (BUS.front - z) : (z - BUS.rear)) / Lb * w;
      const quad = (z0, z1, z2, z3, col) => { g.fillStyle = col; g.beginPath(); g.moveTo(U(z0), h); g.lineTo(U(z1), 0); g.lineTo(U(z2), 0); g.lineTo(U(z3), h); g.closePath(); g.fill(); };
      quad(BUS.rear, BUS.rear, 1.6, .9, '#007a4e');
      quad(.9, 1.6, 2.3, 1.6, '#0c0e10');
      quad(5.2, 5.6, BUS.front, BUS.front, '#0c0e10');
    });
    add(new THREE.PlaneGeometry(Lb - .1, .34), std({ map: up, transparent: true, alphaTest: .4, roughness: .3 }), s * (W / 2 + .004), 2.93, zc, 0, s * Math.PI / 2, 0, false);
    add(new THREE.BoxGeometry(.012, .08, Lb - .3), gloss, s * (W / 2 + .003), 1.28, zc, 0, 0, 0, false);
  }
  // stâlpi între geamuri și geamuri
  const pillar = new THREE.BoxGeometry(.07, 1.52, .09);
  for (const s of [-1, 1]) {
    for (let z = BUS.rear + .25; z <= 7.0; z += 1.42) {
      if (s < 0 && BUS.doors.some((d) => z > d.z0 - .12 && z < d.z1 + .12)) continue;
      add(pillar, gloss, s * (W / 2 - .035), 2.0, z, 0, 0, 0, false);
    }
    const segs = s > 0 ? [[BUS.rear + .15, 8.45]] : [[BUS.rear + .15, -2.98], [-1.62, 1.72], [3.08, 6.92]];
    for (const [z0, z1] of segs) { const g = new THREE.PlaneGeometry(z1 - z0, 1.5); add(g, glass, s * (W / 2 - .01), 2.0, (z0 + z1) / 2, 0, s * Math.PI / 2, 0, false).renderOrder = 3; }
  }
  // fața: parbriz, display, faruri
  add(new THREE.PlaneGeometry(W - .14, 1.35), glass, 0, 1.84, BUS.front + .005, -.05, 0, 0, false).renderOrder = 3;
  for (const s of [-1, 1]) add(new THREE.BoxGeometry(.07, 1.6, .1), gloss, s * (W / 2 - .04), 1.95, BUS.front - .03, 0, 0, 0, false);
  add(new THREE.BoxGeometry(W - .06, .14, .08), gloss, 0, 1.18, BUS.front + .01, 0, 0, 0, false);
  add(new RoundedBoxGeometry(W, .62, .3, 2, .08), gloss, 0, 2.82, BUS.front - .1); // capota neagră cu display-ul
  destCtx = ledCanvas(512, 64).getContext('2d'); destTex = new THREE.CanvasTexture(destCtx.canvas); destTex.colorSpace = THREE.SRGBColorSpace;
  sideCtx = ledCanvas(256, 64).getContext('2d'); sideTex = new THREE.CanvasTexture(sideCtx.canvas); sideTex.colorSpace = THREE.SRGBColorSpace;
  const ledM = std({ map: destTex, emissiveMap: destTex, emissive: 0xffffff, emissiveIntensity: 1.4, roughness: .3 });
  const ledS = std({ map: sideTex, emissiveMap: sideTex, emissive: 0xffffff, emissiveIntensity: 1.4, roughness: .3 });
  add(new THREE.PlaneGeometry(W - .5, .34), ledM, 0, 2.8, BUS.front + .055, 0, 0, 0, false);
  add(new THREE.PlaneGeometry(1.1, .27), ledS, -(W / 2 + .012), 2.55, 6.4, 0, -Math.PI / 2, 0, false);
  add(new THREE.PlaneGeometry(.9, .3), ledS, 0, 2.82, BUS.rear - .06, 0, Math.PI, 0, false);
  const white = new THREE.MeshPhysicalMaterial({ color: 0xf4f4f2, roughness: .3, clearcoat: 1 });
  add(new THREE.BoxGeometry(1.1, .22, .12), gloss, 0, .42, BUS.front + .03);
  add(new THREE.BoxGeometry(.9, .05, .05), std({ color: 0x9aa0a6, metalness: .9, roughness: .25 }), 0, .86, BUS.front + .03, 0, 0, 0, false);
  const plate = textTex('IS 26 BUS', 512, 110, '#111', '#f4f4f0', '800 78px system-ui');
  add(new THREE.PlaneGeometry(.52, .11), std({ map: plate, roughness: .4 }), 0, .45, BUS.front + .095, 0, 0, 0, false);
  { const pc = ctex(256, 64, (g, w, h) => { g.clearRect(0, 0, w, h); for (let k = 0; k < 3; k++) { g.fillStyle = '#1f5fc4'; g.beginPath(); g.arc(32 + k * 60, 32, 27, 0, TAU); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); g.fillStyle = '#fff'; g.beginPath(); g.arc(32 + k * 60, 20, 5, 0, TAU); g.fill(); g.fillRect(28 + k * 60, 27, 8, 18); } });
    add(new THREE.PlaneGeometry(.5, .125), std({ map: pc, transparent: true, alphaTest: .4 }), .62, 1.0, BUS.front + .075, 0, 0, 0, false); }
  for (const s of [-1, 1]) {
    // farul: o „cută” neagră cu două lentile rotunde, conturată de un ornament alb în V
    add(new THREE.BoxGeometry(.62, .24, .06), gloss, s * .9, .6, BUS.front + .04, 0, 0, s * .12, false);
    for (const k of [0, 1]) add(new THREE.CylinderGeometry(.065, .065, .04, 18), busMats.head, s * (.74 + k * .2), .6 + (k ? -.02 : .02) * s * 0, BUS.front + .075, Math.PI / 2, 0, 0, false);
    add(new THREE.BoxGeometry(.34, .035, .05), busMats.drl, s * .96, .75, BUS.front + .07, 0, 0, s * .12, false);
    add(new THREE.BoxGeometry(.55, .09, .1), white, s * .95, .4, BUS.front + .05, 0, 0, -s * .35);
    add(new THREE.BoxGeometry(.1, .5, .1), white, s * 1.2, .62, BUS.front + .02);
    add(new THREE.BoxGeometry(.12, .1, .05), s > 0 ? busMats.indL : busMats.indR, s * 1.12, .9, BUS.front + .06, 0, 0, 0, false);
    // spate
    add(new THREE.BoxGeometry(.2, .55, .05), busMats.tail, s * 1.1, 1.0, BUS.rear - .02, 0, 0, 0, false);
    add(new THREE.BoxGeometry(.2, .18, .05), busMats.brake, s * 1.1, .6, BUS.rear - .02, 0, 0, 0, false);
    add(new THREE.BoxGeometry(.2, .12, .05), busMats.rev, s * .82, .6, BUS.rear - .02, 0, 0, 0, false);
    add(new THREE.BoxGeometry(.2, .14, .05), s > 0 ? busMats.indL : busMats.indR, s * 1.1, 1.38, BUS.rear - .02, 0, 0, 0, false);
    add(new THREE.BoxGeometry(.05, .1, .3), s > 0 ? busMats.indL : busMats.indR, s * (W / 2 + .01), .95, 7.9, 0, 0, 0, false);
    // oglinzi
    // oglinzi „coarne de berbec”, prinse de capota de sus și coborâte în fața parbrizului
    const arm = new THREE.CatmullRomCurve3([new THREE.Vector3(s * 1.05, 3.02, BUS.front - .15), new THREE.Vector3(s * 1.42, 3.0, BUS.front + .3), new THREE.Vector3(s * 1.5, 2.75, BUS.front + .55)]);
    add(new THREE.TubeGeometry(arm, 12, .045, 8), gloss, 0, 0, 0);
    add(new RoundedBoxGeometry(.2, .62, .34, 2, .06), gloss, s * 1.5, 2.42, BUS.front + .55);
  }
  { // peretele din spate (verde) cu luneta decupată: geam mare, ramă neagră, interiorul se vede prin el
    const wall = (w, h, x, y) => add(new THREE.BoxGeometry(w, h, .08), green, x, y, BUS.rear + .04, 0, 0, 0, false);
    const wx = 1.9, y0 = 1.58, y1 = 2.4, yt = 2.58, yb = 1.3;
    wall(W - .06, y0 - yb, 0, (y0 + yb) / 2); wall(W - .06, yt - y1, 0, (yt + y1) / 2);
    for (const sd of [-1, 1]) wall((W - .06 - wx) / 2, y1 - y0, sd * (wx / 2 + (W - .06 - wx) / 4), (y0 + y1) / 2);
    for (const sd of [-1, 1]) add(new THREE.BoxGeometry(.05, y1 - y0 + .04, .1), gloss, sd * (wx / 2), (y0 + y1) / 2, BUS.rear + .04, 0, 0, 0, false);
    for (const y of [y0, y1]) add(new THREE.BoxGeometry(wx + .05, .05, .1), gloss, 0, y, BUS.rear + .04, 0, 0, 0, false);
    add(new THREE.PlaneGeometry(wx, y1 - y0), glass, 0, (y0 + y1) / 2, BUS.rear - .002, 0, Math.PI, 0, false).renderOrder = 3;
    add(new THREE.PlaneGeometry(wx, y1 - y0), glass, 0, (y0 + y1) / 2, BUS.rear + .082, 0, 0, 0, false).renderOrder = 3;
  }
  add(new THREE.BoxGeometry(1.5, .5, .04), dark, 0, .82, BUS.rear - .02, 0, 0, 0, false);
  add(new RoundedBoxGeometry(W - .02, .5, .2, 2, .06), gloss, 0, 2.82, BUS.rear + .05);
  // arcadele roților
  // ușile: un panou întunecat (interiorul) și două foi care se deschid în afară
  const doorIn = ctex(128, 256, (g, w, h) => { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#3a3e44'); gr.addColorStop(1, '#16181b'); g.fillStyle = gr; g.fillRect(0, 0, w, h); g.fillStyle = '#f2c418'; g.fillRect(0, h - 14, w, 6); g.fillStyle = '#c8a817'; g.fillRect(w - 18, 40, 8, h - 70); });
  const doorInM = std({ map: doorIn, roughness: .8 });
  const leafGlass = new THREE.MeshPhysicalMaterial({ color: 0x0d1317, roughness: .03, metalness: .5, transparent: true, opacity: .85, envMapIntensity: 2.2 });
  for (const d of BUS.doors) {
    const w = d.z1 - d.z0;
    add(new THREE.PlaneGeometry(w, 2.38), doorInM, -(W / 2 + .008), 1.55, (d.z0 + d.z1) / 2, 0, -Math.PI / 2, 0, false);
    for (const side of [0, 1]) {
      const piv = new THREE.Group(); piv.position.set(-(W / 2 + .035), 0, side ? d.z1 : d.z0); body.add(piv);
      const lw = w / 2 - .01, dir = side ? -1 : 1;
      const fr = new THREE.Mesh(new THREE.BoxGeometry(.05, 2.38, lw), gloss); fr.position.set(0, 1.55, dir * lw / 2); piv.add(fr);
      const gl = new THREE.Mesh(new THREE.PlaneGeometry(lw - .1, 2.2), leafGlass); gl.position.set(-.03, 1.55, dir * lw / 2); gl.rotation.y = -Math.PI / 2; piv.add(gl);
      const gl2 = new THREE.Mesh(new THREE.BoxGeometry(.06, .05, lw - .14), dark); gl2.position.set(-.02, .78, dir * lw / 2); piv.add(gl2);
      piv.userData.open = side ? Math.PI / 2 * .92 : -Math.PI / 2 * .92;
      bus.doorLeaves.push(piv);
    }
  }
  // interior
  add(new THREE.PlaneGeometry(W - .1, Lb - .2), std({ color: 0xd2d5d8, roughness: .8 }), 0, 2.74, zc, Math.PI / 2, 0, 0, false);
  for (const s of [-1, 1]) add(new THREE.PlaneGeometry(Lb - .3, .9), inner, s * (W / 2 - .125), .82, zc, 0, -s * Math.PI / 2, 0, false);
  add(new THREE.PlaneGeometry(W - .1, 1.0), inner, 0, .85, BUS.rear + .08, 0, 0, 0, false);
  const rows = [];
  for (let z = -2.9; z < 6.4; z += .82) rows.push(z);
  for (const z of rows) for (const x of [.78, .32, -.32, -.78]) {
    if (x < 0 && BUS.doors.some((d) => z > d.z0 - .5 && z < d.z1 + .35)) continue;
    if (Math.abs(x) > .5 && [0, BUS.wb].some((a) => Math.abs(z - a) < .85)) continue; // deasupra roților e carcasa arcadei
    if (z > 1.2 && z < 3.5 && x > 0 && x < .5) continue; // spațiu pentru cărucioare
    bus.seats.push({ x, z });
  }
  const pole = new THREE.CylinderGeometry(.022, .022, 2.36, 8);
  for (let z = -2.5; z < 7; z += 1.64) for (const x of [.55, -.55]) add(pole, yellow, x, 1.55, z, 0, 0, 0, false);
  for (const x of [.55, -.55]) add(new THREE.CylinderGeometry(.02, .02, Lb - 1.6, 8), yellow, x, 2.45, zc - .3, Math.PI / 2, 0, 0, false);
  // postul șoferului
  add(new THREE.BoxGeometry(W - .2, .62, .7), dark, 0, 1.0, BUS.front - .38, 0, 0, 0, false);
  clusterCtx = ledCanvas(512, 192).getContext('2d'); clusterTex = new THREE.CanvasTexture(clusterCtx.canvas); clusterTex.colorSpace = THREE.SRGBColorSpace; drawCluster(0, 650, 'N');
  add(new THREE.PlaneGeometry(.56, .21), std({ map: clusterTex, emissiveMap: clusterTex, emissive: 0xffffff, emissiveIntensity: .9, roughness: .25 }), .65, 1.52, 8.22, .67, Math.PI, 0, false);
  add(new RoundedBoxGeometry(.7, .08, .2, 2, .03), std({ color: 0x0e0f11, roughness: .6 }), .65, 1.64, 8.3, 0, 0, 0, false);
  add(new THREE.BoxGeometry(W - .1, .32, .3), dark, 0, 2.62, BUS.front - .18, 0, 0, 0, false);
  add(new THREE.BoxGeometry(.6, .1, .6), std({ color: 0x222222 }), .65, .62, 7.55, 0, 0, 0, false);
  bus.wheel = new THREE.Group(); bus.wheel.position.set(.65, 1.55, 7.95); bus.wheel.rotation.set(-1.0, 0, 0); body.add(bus.wheel);
  { const wm = std({ color: 0x141517, roughness: .55 }); bus.wheel.add(new THREE.Mesh(new THREE.TorusGeometry(.24, .028, 10, 32), wm)); const hubM = new THREE.Mesh(new THREE.CylinderGeometry(.07, .08, .06, 16), wm); hubM.rotation.x = Math.PI / 2; bus.wheel.add(hubM);
    for (const a of [Math.PI / 2, Math.PI * 7 / 6, -Math.PI / 6]) { const sp = new THREE.Mesh(new THREE.BoxGeometry(.2, .035, .02), wm); sp.position.set(Math.cos(a) * .13, Math.sin(a) * .13, 0); sp.rotation.z = a; bus.wheel.add(sp); } }
  { const g = personGeo(true); const m = new THREE.Mesh(g.body, personMat); m.position.set(.65, .2, 7.45); body.add(m); }
  // pasagerii așezați (apar pe măsură ce urcă)
  for (const s of bus.seats) { const g = personGeo(true); const m = new THREE.Mesh(g.body, personMat); m.position.set(s.x, .05, s.z - .05); m.visible = false; body.add(m); bus.seatMeshes.push(m); }
  for (let i = 0; i < 30; i++) { const p = makePerson(); p.position.set(rr(-.25, .25), .36, -2 + (i % 15) * .62); p.rotation.y = R() < .5 ? Math.PI / 2 : -Math.PI / 2; p.visible = false; body.add(p); bus.standMeshes.push(p); }
  // roți
  const WP = buildWheelParts();
  for (const [z, front] of [[BUS.wb, true], [0, false]]) for (const s of [-1, 1]) {
    const piv = new THREE.Group(); piv.position.set(s * (W / 2 - .2), BUS.rw, z); root.add(piv);
    const w = new THREE.Group(); piv.add(w);
    const wh = makeWheel(WP, front); if (s < 0) wh.rotation.y = Math.PI; w.add(wh);
    bus.wheels.push(w); if (front) bus.steerPiv.push(piv);
  }
  // faruri reale (spot) + lumină de interior
  bus.spots = [];
  for (const s of [-1, 1]) {
    const sp = new THREE.SpotLight(0xfff1dd, 0, 90, .45, .55, 1.4); sp.position.set(s * .85, .8, BUS.front + .1);
    const tg2 = new THREE.Object3D(); tg2.position.set(s * 1.3, -.6, BUS.front + 30); body.add(tg2); sp.target = tg2; body.add(sp); bus.spots.push(sp);
  }
  bus.inner = new THREE.PointLight(0xfff2dd, 0, 9, 1.5); bus.inner.position.set(0, 2.4, 2.5); body.add(bus.inner);
  busDetails(body, { ceil: busMats.ceil, yellow, led: ledM });
  scene.add(root);
  setDest('3', 'IAȘI');
}

// ---------------------------------------------------------------- fizica autobuzului
// model „bicicletă” cu punctul de referință pe puntea spate; cutie automată cu 6 trepte; frâne pneumatice
const B = {
  x: 0, z: 0, h: 0, v: 0, steer: 0, steerIn: 0, gear: 1, rpm: 650, mode: 'D', shiftT: 0, brake: 0, park: false,
  doorsOpen: false, door: 0, lights: false, ind: 0, hazard: false, kneel: 0, pitch: 0, pitchV: 0, roll: 0, rollV: 0, wheelRot: 0,
  acc: 0, lat: 0, crashT: 0, wait: 0, revHold: 0, lastV: 0, mass: 12400,
};
const GEAR_TOP = [0, 4.5, 8.5, 13, 17.5, 21.5, 26]; // m/s la turația maximă pe fiecare treaptă
const keys = {};
const touch = { gas: 0, brk: 0, l: 0, r: 0 };
function input() {
  const up = keys.KeyW || keys.ArrowUp || touch.gas, dn = keys.KeyS || keys.ArrowDown || touch.brk;
  const left = keys.KeyA || keys.ArrowLeft || touch.l, right = keys.KeyD || keys.ArrowRight || touch.r;
  return { up: up ? 1 : 0, dn: dn ? 1 : 0, steer: (left ? 1 : 0) - (right ? 1 : 0), park: !!keys.Space };
}
const busBox = () => obb(B.x + Math.sin(B.h) * 2.6, B.z + Math.cos(B.h) * 2.6, BUS.W / 2, 6.05, B.h);
const tmpO = [];
// oldBox: poziția dinainte de pas; o mașină care era deja lipită de autobuz nu-l mai blochează
function busCollides(oldBox) {
  const b = busBox(); queryObst(b.x, b.z, b.r + 2, tmpO);
  for (const o of tmpO) { if (o.k === 'b' ? obbHit(b, o) : circObb(o.x, o.z, o.r, b)) return o; }
  for (const c of cars) if (c.g.visible && obbHit(b, c.box) && !obbHit(oldBox, c.box)) return c;
  return null;
}
function physics(dt) {
  const I = playing ? input() : { up: 0, dn: 0, steer: 0, park: false };
  const sp = Math.abs(B.v);
  // direcție: volanul se rotește treptat și revine singur
  const rate = I.steer ? 1.5 : 2.4;
  B.steerIn += clamp(I.steer - B.steerIn, -rate * dt, rate * dt);
  const dmax = .6 / (1 + (sp / 13) ** 2 * 1.1);
  B.steer = B.steerIn * dmax;
  // pedale: în D, S frânează; oprit și S ținut → marșarier (și invers)
  let gas = 0, brk = 0;
  if (B.mode === 'D') { gas = I.up; brk = I.dn; if (I.dn && sp < .25 && !I.up) { B.revHold += dt; if (B.revHold > .45) { B.mode = 'R'; B.revHold = 0; beep(900, .12); } } else B.revHold = 0; }
  else { gas = I.dn; brk = I.up; if (I.up && sp < .25 && !I.dn) { B.revHold += dt; if (B.revHold > .3) { B.mode = 'D'; B.revHold = 0; } } else B.revHold = 0; }
  if (I.park !== B.parkHeld) { B.parkHeld = I.park; }
  const parked = B.park || I.park;
  const doorLock = B.doorsOpen || B.door > .02; // frâna de stație: cu ușile deschise nu pleacă
  if (doorLock) gas = 0;
  const held = B.wait > 0; // accident: stă pe loc până sosește poliția
  if (held) gas = 0;
  B.brake += clamp(brk - B.brake, -4 * dt, 3.2 * dt);
  const m = B.mass + paxCount() * 70;
  // motor + cutie
  if (B.shiftT > 0) B.shiftT -= dt;
  const top = GEAR_TOP[B.gear];
  B.rpm = clamp(650 + (sp / top) * 1550, 650, 2300);
  if (B.mode === 'D') {
    if (B.rpm > 1950 && B.gear < 6 && B.shiftT <= 0) { B.gear++; B.shiftT = .45; }
    else if (B.gear > 1 && sp < GEAR_TOP[B.gear - 1] * .62) { B.gear--; B.shiftT = .25; }
  } else B.gear = 1;
  const power = 200000, Fmax = 24000;
  let Fd = gas * Math.min(Fmax, power / Math.max(sp, 2)) * (B.shiftT > 0 ? .15 : 1);
  if (B.mode === 'R' && sp > 3) Fd = 0;
  const dirSign = B.mode === 'D' ? 1 : -1;
  const drag = 2.9 * B.v * B.v + (sp > .05 ? 1100 : 0) + (gas ? 0 : (sp > 1 ? m * .32 : 0));
  let a = (dirSign * Fd - Math.sign(B.v) * drag) / m;
  const bdec = (B.brake * 6.8 + (parked ? 7 : 0) + (doorLock && sp < 2 ? 5 : 0) + (held ? 9 : 0));
  B.v += a * dt;
  if (bdec > 0) { const dv = bdec * dt; if (Math.abs(B.v) <= dv) B.v = 0; else B.v -= Math.sign(B.v) * dv; }
  if (!gas && sp < .08 && !bdec) B.v *= .9;
  // mișcare
  const L = BUS.wb, under = 1 + (sp / 24) ** 2;
  const w = B.v * Math.tan(B.steer) / (L * under);
  const ox = B.x, oz = B.z, oh = B.h, oldBox = busBox();
  B.h += w * dt; B.x += Math.sin(B.h) * B.v * dt; B.z += Math.cos(B.h) * B.v * dt;
  const hit = busCollides(oldBox);
  if (hit) {
    B.x = ox; B.z = oz; B.h = oh;
    const impact = Math.abs(B.v);
    B.v = -B.v * .15;
    if (impact > 1.5 && B.crashT <= 0) onCrash(impact, hit);
  }
  if (B.crashT > 0) B.crashT -= dt;
  const accNow = (B.v - B.lastV) / dt; B.lastV = B.v;
  B.acc = lerp(B.acc, accNow, clamp(dt * 8, 0, 1)); B.lat = lerp(B.lat, B.v * w, clamp(dt * 8, 0, 1));
  // suspensie: tangaj + ruliu (resort-amortizor), îngenunchere la stație
  const pT = clamp(-B.acc * .0075, -.04, .05), rT = clamp(B.lat * .011, -.05, .05);
  B.pitchV += ((pT - B.pitch) * 60 - B.pitchV * 9) * dt; B.pitch += B.pitchV * dt;
  B.rollV += ((rT - B.roll) * 45 - B.rollV * 7) * dt; B.roll += B.rollV * dt;
  B.kneel = lerp(B.kneel, B.doorsOpen ? 1 : 0, clamp(dt * 1.5, 0, 1));
  B.wheelRot += B.v / BUS.rw * dt;
  return { a, gas, brk };
}
function syncBus() {
  bus.root.position.set(B.x, ROAD_Y, B.z); bus.root.rotation.y = B.h;
  bus.body.rotation.set(B.pitch, 0, B.roll + B.kneel * .028);
  bus.body.position.y = -B.kneel * .06 + Math.sin(B.wheelRot * .7) * .004 * Math.min(1, Math.abs(B.v) / 5);
  for (const w of bus.wheels) w.rotation.x = B.wheelRot;
  for (const p of bus.steerPiv) p.rotation.y = B.steer;
  bus.wheel.rotation.z = -B.steerIn * 2.4;
  if (camMode === 1 && (clusterT += 1) % 6 === 0) drawCluster(Math.abs(B.v) * 3.6, B.rpm, B.park ? 'P' : B.mode === 'R' ? 'R' : 'D' + B.gear, B.doorsOpen ? 'UȘI DESCHISE' : B.lights ? 'FARURI' : '');
  const t = B.door;
  bus.doorLeaves.forEach((p) => { p.rotation.y = p.userData.open * t; p.position.x = -(BUS.W / 2 + .035) - Math.sin(t * Math.PI) * .05; });
}

// ---------------------------------------------------------------- traficul
const cars = [];
const CAR_COLORS = [0xb8b8b8, 0x1d1f22, 0xf0f0f0, 0x8a1c1c, 0x1d3f7a, 0x4a4f55, 0xd7d0c0, 0x2e5d3a, 0x6b6f73, 0xc9a227, 0x0f2a4a, 0x7a3b1e];
const carGeos = [];
// atlas comun: jantă (stânga) + 3 numere de înmatriculare + semnul de taxi (dreapta)
let carAtlas;
function carAtlasTex() {
  return ctex(512, 256, (g) => {
    g.fillStyle = '#111'; g.fillRect(0, 0, 512, 256);
    // janta din aliaj cu 5 spițe duble (stil BMW): disc închis la culoare, inel exterior, butuc, 5 perechi de spițe
    const c = 128; g.fillStyle = '#1b1d20'; g.beginPath(); g.arc(c, c, 126, 0, TAU); g.fill();
    g.strokeStyle = '#cfd3d7'; g.lineWidth = 12; g.beginPath(); g.arc(c, c, 118, 0, TAU); g.stroke(); g.strokeStyle = '#8b9096'; g.lineWidth = 3; g.beginPath(); g.arc(c, c, 111, 0, TAU); g.stroke();
    g.lineCap = 'butt';
    for (let k = 0; k < 5; k++) { const a = k / 5 * TAU - Math.PI / 2, ca = Math.cos(a), sa = Math.sin(a), nx = -sa, ny = ca;
      for (const o of [-9, 9]) { g.strokeStyle = '#c9cdd2'; g.lineWidth = 11; g.beginPath(); g.moveTo(c + ca * 36 + nx * o * .55, c + sa * 36 + ny * o * .55); g.lineTo(c + ca * 112 + nx * o * 1.15, c + sa * 112 + ny * o * 1.15); g.stroke();
        g.strokeStyle = '#eef0f2'; g.lineWidth = 3; g.beginPath(); g.moveTo(c + ca * 38 + nx * (o * .55 - 3), c + sa * 38 + ny * (o * .55 - 3)); g.lineTo(c + ca * 110 + nx * (o * 1.15 - 3), c + sa * 110 + ny * (o * 1.15 - 3)); g.stroke(); } }
    g.fillStyle = '#b8bdc2'; g.beginPath(); g.arc(c, c, 38, 0, TAU); g.fill(); g.fillStyle = '#4a4f55'; for (let k = 0; k < 5; k++) { const a = k / 5 * TAU; g.beginPath(); g.arc(c + Math.cos(a) * 26, c + Math.sin(a) * 26, 4, 0, TAU); g.fill(); }
    g.fillStyle = '#1f6fd0'; g.beginPath(); g.arc(c, c, 15, 0, TAU); g.fill(); g.fillStyle = '#e8eaed'; g.beginPath(); g.arc(c, c, 10, 0, TAU); g.fill(); g.fillStyle = '#1f6fd0'; g.fillRect(c - 10, c - 10, 10, 10); g.fillRect(c, c, 10, 10);
    // numere (alb cu bandă albastră UE)
    for (let i = 0; i < 3; i++) { const y = i * 64 + 4; g.fillStyle = '#f2f2ee'; g.fillRect(260, y, 248, 56); g.fillStyle = '#1f3d99'; g.fillRect(260, y, 26, 56); g.fillStyle = '#ffd400'; g.beginPath(); g.arc(273, y + 18, 6, 0, TAU); g.fill(); g.fillStyle = '#fff'; g.font = '700 13px system-ui'; g.textAlign = 'center'; g.fillText('RO', 273, y + 44);
      g.fillStyle = '#111'; g.font = '800 34px "Arial Narrow", system-ui'; g.fillText(`IS ${String(ri(10, 99))} ${String.fromCharCode(65 + ri(0, 25), 65 + ri(0, 25), 65 + ri(0, 25))}`, 398, y + 30); g.strokeStyle = '#111'; g.lineWidth = 2; g.strokeRect(261, y + 1, 246, 54); }
    // semn de taxi
    g.fillStyle = '#ffcf1a'; g.fillRect(260, 196, 248, 56); g.fillStyle = '#111'; g.font = '900 40px system-ui'; g.textAlign = 'center'; g.fillText('TAXI', 384, 226);
    for (let x = 262; x < 508; x += 16) { g.fillStyle = (x / 16) % 2 ? '#111' : '#ffcf1a'; g.fillRect(x, 244, 16, 8); }
  });
}

// caroserie sculptată (loft): inele de secțiune pe lungimea mașinii -> suprafață netedă
function loftGeo(rings, closed, outFn) {
  const n = rings[0].length, m = rings.length, pos = [], idx = [], uv = [];
  for (const r of rings) for (const p of r) { pos.push(p[0], p[1], p[2]); uv.push(0, 0); }
  const nn = closed ? n : n - 1;
  for (let i = 0; i < m - 1; i++) for (let j = 0; j < nn; j++) { const a = i * n + j, b = i * n + (j + 1) % n, c = (i + 1) * n + j, d = (i + 1) * n + (j + 1) % n; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  const P = g.attributes.position, A = new THREE.Vector3(), Bv = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3(), cen = new THREE.Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    A.fromBufferAttribute(P, idx[t]); Bv.fromBufferAttribute(P, idx[t + 1]); C.fromBufferAttribute(P, idx[t + 2]);
    N.copy(Bv).sub(A).cross(C.clone().sub(A)); cen.copy(A).add(Bv).add(C).divideScalar(3);
    if (N.dot(outFn(cen)) < 0) { const x = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = x; }
  }
  g.setIndex(idx); g.computeVertexNormals(); return g;
}
const smooth01 = (t) => t * t * (3 - 2 * t);
function keyInterp(keys, z) { if (z <= keys[0][0]) return keys[0][1]; for (let i = 1; i < keys.length; i++) if (z <= keys[i][0]) { const t = (z - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]); return keys[i - 1][1] + (keys[i][1] - keys[i - 1][1]) * smooth01(t); } return keys[keys.length - 1][1]; }
function buildCarGeos() {
  carAtlas = carAtlasTex(); carAtlasMat.map = carAtlas; carAtlasMat.needsUpdate = true; carWheelMat.map = carAtlas; carWheelMat.needsUpdate = true;
  // livrea de pe laterale (după mașinile Poliției Române): bandă albastră cu chenar punctat, POLITIA, ovalul 112, dungi galben-fluorescent
  const PWm = 4.3, SC = 2048 / PWm, PHm = .68, CH = Math.round(PHm * SC), YF = '#d9ef1c';
  const side = (front) => ctex(2048, CH, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const X = (f) => (front ? f : 1 - f) * w, Y = (py) => (1 - py) * h;   // f: 0 = spate, 1 = față; py: 0 = prag, 1 = linia geamurilor
    const poly = (pts, col) => { g.fillStyle = col; g.beginPath(); pts.forEach(([f, py], i) => i ? g.lineTo(X(f), Y(py)) : g.moveTo(X(f), Y(py))); g.closePath(); g.fill(); };
    poly([[.08, .86], [.905, .86], [.95, .45], [.97, .1], [.9, .3], [.5, .36], [.27, .36], [.12, .2], [.07, .32]], '#1c4fc0');
    poly([[.075, .86], [.2, .86], [.205, .93], [.075, .93]], '#1c4fc0');
    poly([[.33, 1], [.79, 1], [.79, .93], [.33, .93]], YF);                       // dunga de pe linia geamurilor
    poly([[.13, .66], [.285, .58], [.285, .36], [.14, .42]], YF);                  // pana galbenă de pe aripa din spate
    poly([[.46, .17], [.86, .17], [.86, 0], [.45, 0]], YF);                        // dunga de pe prag
    poly([[.04, .52], [.075, .55], [.075, .3], [.04, .27]], YF);
    // chenar punctat (pătrățele alb / albastru închis) sus și jos pe bandă
    const sq = 15; for (const [py, f0, f1] of [[.855, .2, .85], [.395, .26, .86]]) for (let x = Math.min(X(f0), X(f1)), i = 0; x < Math.max(X(f0), X(f1)); x += sq, i++) { g.fillStyle = i % 2 ? '#ffffff' : '#0b2a74'; g.fillRect(x, Y(py), sq, sq); g.fillStyle = i % 2 ? '#0b2a74' : '#ffffff'; g.fillRect(x, Y(py) + sq, sq, sq * .5); }
    // POLITIA
    g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.textAlign = 'center'; g.font = '800 104px "Arial Black", system-ui, sans-serif';
    const word = 'POLITIA', gap = 24; let tw = 0; for (const ch of word) tw += g.measureText(ch).width + gap; tw -= gap; let tx = X(.61) - tw / 2; g.textAlign = 'left';
    for (const ch of word) { g.fillText(ch, tx, Y(.62)); tx += g.measureText(ch).width + gap; }
    // ovalul 112
    g.textAlign = 'center'; g.strokeStyle = '#fff'; g.lineWidth = 5; g.beginPath(); g.ellipse(X(.265), Y(.58), 52, 28, 0, 0, TAU); g.stroke(); g.fillStyle = '#fff'; g.font = '800 34px system-ui'; g.fillText('112', X(.265), Y(.58) + 2);
    // eticheta de pe portiera din față, stema și tricolorul
    g.fillStyle = '#f4f4f4'; g.fillRect(X(.775) - 20, Y(.63), 40, 52); g.fillStyle = '#3b6fd0'; g.fillRect(X(.775) - 14, Y(.63) + 8, 28, 4); g.fillRect(X(.775) - 14, Y(.63) + 22, 28, 3);
    g.fillStyle = '#ffd24a'; g.beginPath(); g.arc(X(.29), Y(.965), 11, 0, TAU); g.fill(); g.fillStyle = '#1f4fb0'; g.beginPath(); g.arc(X(.29), Y(.965), 7, 0, TAU); g.fill();
    const tri = X(.83); g.fillStyle = '#1b3f9e'; g.fillRect(tri - 18, Y(.96), 12, 11); g.fillStyle = '#f6d21a'; g.fillRect(tri - 6, Y(.96), 12, 11); g.fillStyle = '#c4161c'; g.fillRect(tri + 6, Y(.96), 12, 11);
    // arcadele roților rămân libere
    g.globalCompositeOperation = 'destination-out'; for (const f of [.198, .807]) { g.beginPath(); g.arc(X(f), Y(.13), .37 * SC, 0, TAU); g.fill(); }
  });
  const plateTx = ctex(256, 56, (g, w, h) => { g.fillStyle = '#f6f6f2'; g.fillRect(0, 0, w, h); g.fillStyle = '#1f3d99'; g.fillRect(0, 0, 24, h); g.fillStyle = '#ffd400'; g.beginPath(); g.arc(12, 17, 5, 0, TAU); g.fill(); g.fillStyle = '#fff'; g.font = '700 12px system-ui'; g.textAlign = 'center'; g.fillText('RO', 12, 46); g.fillStyle = '#b8141c'; g.font = '800 38px "Arial Narrow", system-ui'; g.fillText('B 061485', 142, 40); g.strokeStyle = '#8a1018'; g.lineWidth = 2; g.strokeRect(1, 1, w - 2, h - 2); });
  const bl = (red) => red ? std({ color: 0x5a0a0a, emissive: 0xff2a1a, emissiveIntensity: .25, roughness: .2 }) : std({ color: 0x0a1a5a, emissive: 0x2a6bff, emissiveIntensity: .25, roughness: .2 });
  const dec = (t) => std({ map: t, transparent: true, alphaTest: .12, roughness: .4, metalness: .1, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  Object.assign(policeMats, { stripe: std({ color: 0x1c4fc0, roughness: .4, metalness: .3 }), yel: std({ color: 0xd9ef1c, emissive: 0x3a4400, roughness: .4 }), chrome: std({ color: 0xe4e6ea, metalness: 1, roughness: .15 }), bar: std({ color: 0xb9bdc3, roughness: .45, metalness: .5 }),
    plate: std({ map: plateTx, roughness: .4 }), dec0: dec(side(true)), dec1: dec(side(false)), blueL: bl(), blueR: bl(true), evL: bl(), evR: bl(true) });
  const T = {
    sedan: { L: 4.4, W: 1.75, gc: .17, hb: .9, hf: .78, H: 1.46, r: .31, zf: 1.32, zr: -1.3, cowl: .78, rf: -.05, rr: -1.0, back: -1.62, deck: .96 },
    hatch: { L: 4.06, W: 1.73, gc: .16, hb: .92, hf: .8, H: 1.5, r: .31, zf: 1.27, zr: -1.25, cowl: .86, rf: .02, rr: -1.55, back: -1.96, deck: .92 },
    suv: { L: 4.36, W: 1.82, gc: .22, hb: 1.04, hf: .94, H: 1.68, r: .35, zf: 1.34, zr: -1.3, cowl: .78, rf: -.05, rr: -1.82, back: -2.08, deck: 1.04 },
    van: { L: 4.36, W: 1.76, gc: .18, hb: .98, hf: .86, H: 1.83, r: .31, zf: 1.5, zr: -1.32, cowl: 1.25, rf: .45, rr: -2.08, back: -2.14, deck: .98 },
  };
  const list = [['sedan', 0], ['sedan', 1], ['hatch', 2], ['hatch', 0], ['suv', 1], ['van', 2], ['sedan', 2, true], ['sedan', 0, false, true]];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pv = new THREE.Vector3(), sc = new THREE.Vector3();
  for (const [type, plateI, taxi, police] of list) {
    const P = police ? { L: 4.72, W: 1.83, gc: .15, hb: .87, hf: .73, H: 1.42, r: .33, zf: 1.42, zr: -1.4, cowl: .8, rf: -.05, rr: -1.0, back: -1.75, deck: .95 } : T[type], { L, W, gc, hb, hf, H, r } = P, G = { paint: [], glass: [], blk: [], atlas: [], head: [], tail: [], stripe: [], bar: [], blueL: [], blueR: [], yel: [], chrome: [], plate: [], dec0: [], dec1: [] };
    const put = (key, geo, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
      let g = geo.clone(); if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
      for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
      g.applyMatrix4(m4.compose(pv.set(x, y, z), q.setFromEuler(e.set(rx, ry, rz)), sc.set(sx, sy, sz))); G[key].push(g); return g;
    };
    const ext = (pts, depth, bev, holes) => { const sh = new THREE.Shape(); pts.forEach(([z, y], i) => i ? sh.lineTo(z, y) : sh.moveTo(z, y)); if (holes) holes(sh); sh.closePath(); const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 3, curveSegments: 18 }); g.rotateY(-Math.PI / 2); g.translate(depth / 2, 0, 0); return g; };
    // caroseria de jos: profil lateral cu arcade decupate
    const b = police ? .06 : .05, yb = gc + .05, R = r + .05, L2 = L / 2 - b;
    if (!police) { const sh = new THREE.Shape(); sh.moveTo(-L2 + .12, yb);
      for (const az of [P.zr, P.zf]) { const da = Math.asin(clamp((r - yb) / R, -1, 1)); sh.lineTo(az - R * Math.cos(da), yb); sh.absarc(az, r, R, Math.PI + da, -da, true); }
      const fr = police ? .2 : .15; sh.lineTo(L2 - .12, yb); sh.quadraticCurveTo(L2, yb, L2, yb + fr); sh.lineTo(L2, hf - b - fr * .7); sh.quadraticCurveTo(L2, hf - b, L2 - fr, hf - b + .01);
      sh.quadraticCurveTo((L2 + P.cowl) / 2, hb - b + .02, P.cowl, hb - b);
      sh.lineTo(P.back, hb - b);
      if (type === 'sedan') { const rc = police ? .2 : .25; sh.quadraticCurveTo(P.back - .1, P.deck - b + .02, -L2 + rc, P.deck - b + .01); sh.quadraticCurveTo(-L2, P.deck - b, -L2, P.deck - b - rc * .5); }
      else sh.lineTo(-L2, hb - b);
      sh.lineTo(-L2, yb + fr); sh.quadraticCurveTo(-L2, yb, -L2 + .12, yb);
      const g = new THREE.ExtrudeGeometry(sh, { depth: W - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 3, curveSegments: 16 }); g.rotateY(-Math.PI / 2); g.translate((W - 2 * b) / 2, 0, 0); put('paint', g, 0, 0, 0); }
    // habitaclul: geamuri (extrudat) + plafon vopsit + stâlpi
    const gw = W - .24, mid = (P.rf + P.rr) / 2;
    const gh = [[P.cowl, hb - .03], [P.rf, H - .03], [mid, H], [P.rr, H - .03], [P.back, hb - .03]];
    if (!police) put('glass', ext(gh, gw, .04), 0, 0, 0);
    const yc = H - .09, zA = P.cowl + (P.rf - P.cowl) * ((yc - hb) / (H - hb)), zB = P.back + (P.rr - P.back) * ((yc - hb) / (H - hb));
    if (!police) put('paint', ext([[zA, yc], [P.rf, H - .03], [mid, H], [P.rr, H - .03], [zB, yc]], gw + .02, .045), 0, .012, 0);
    const pillar = (z0, y0, z1, y1, wdt, key, sg = 0) => { if (police) return; const dz = z1 - z0, dy = y1 - y0, len = Math.hypot(dz, dy), pz = dy / len * sg * wdt / 2, py = -dz / len * sg * wdt / 2; for (const s of [-1, 1]) put(key, new THREE.BoxGeometry(.03, len, wdt), s * (gw / 2 + .04), (y0 + y1) / 2 + py, (z0 + z1) / 2 + pz, Math.atan2(dz, dy), 0, 0); };
    pillar(P.cowl, hb, zA, yc, .08, 'paint', -1);
    pillar(P.back, hb, zB, yc, type === 'sedan' ? .2 : type === 'hatch' ? .24 : .14, 'paint', 1);
    const zBp = P.cowl - (P.cowl - P.back) * (type === 'van' ? .38 : .46); pillar(zBp, hb, zBp, yc, .09, 'blk');
    if (type === 'van' || type === 'suv') pillar(P.back + .55, hb, P.back + .55, yc, .12, 'paint');

    // ===== BMW Seria 3 (G20 LCI): caroserie sculptată =====
    let ytAt = () => 0;
    if (police) {
      const YT = [[-2.36, .78], [-2.28, .87], [-2.0, .95], [-1.5, .95], [-1.0, .915], [.2, .9], [.85, .88], [1.3, .83], [1.8, .77], [2.2, .72], [2.36, .64]];
      const YB = [[-2.36, .3], [-2.2, .27], [-1.9, .23], [1.9, .21], [2.2, .27], [2.36, .38]];
      const HR = [[.85, .9], [.55, 1.08], [.2, 1.28], [-.1, 1.395], [-.5, 1.42], [-1.0, 1.4], [-1.35, 1.28], [-1.62, 1.1], [-1.82, .96]];
      ytAt = (z) => keyInterp(YT, z);
      const dnF = .38, dnR = .34, hw = W / 2, Rr = r + .05;
      const nose = (z) => { const e = L / 2 - (z > 0 ? dnF : dnR), u = (Math.abs(z) - e) / (z > 0 ? dnF : dnR); return u <= 0 ? 1 : Math.pow(Math.max(0, 1 - Math.pow(u, 3)), 1 / 3); };
      const ybAt = (z) => { let y = keyInterp(YB, z); for (const az of [P.zr, P.zf]) { const dz = z - az; if (Math.abs(dz) < Rr) y = Math.max(y, r + Math.sqrt(Rr * Rr - dz * dz)); } return Math.min(y, ytAt(z) - .2); };
      const ring = (z) => {
        const k = Math.max(.03, nose(z)); let yb0 = ybAt(z), yt0 = ytAt(z); const ym = (yb0 + yt0) / 2, yb1 = ym + (yb0 - ym) * k, yt1 = ym + (yt0 - ym) * k, w = hw * k, th = yt1 - yb1;
        const rb = Math.min(.07, th * .3), rt = Math.min(.17, th * .45), cr = .025 * k, h = [];
        h.push([0, yb1], [w * .5, yb1], [w - rb, yb1]);
        for (const a of [-67.5, -45, -22.5, 0]) h.push([w - rb + rb * Math.cos(a * Math.PI / 180), yb1 + rb + rb * Math.sin(a * Math.PI / 180)]);
        for (const t of [1 / 3, 2 / 3]) h.push([w, yb1 + rb + (th - rt - rb) * t]);
        for (const a of [0, 22.5, 45, 67.5, 90]) h.push([w - rt + rt * Math.cos(a * Math.PI / 180), yt1 - rt + rt * Math.sin(a * Math.PI / 180)]);
        for (const f of [.66, .33, 0]) { const x = (w - rt) * f; h.push([x, yt1 + cr * (1 - (x / w) * (x / w))]); }
        const full = h.map(([x, y]) => [x, y, z]); for (let i = h.length - 2; i >= 1; i--) full.push([-h[i][0], h[i][1], z]); return full;
      };
      const zs = []; for (let z = -L / 2; z < L / 2 - .001; z += .04) zs.push(z); zs.push(L / 2);
      const body = loftGeo(zs.map(ring), true, (c) => new THREE.Vector3(c.x, c.y - .6, Math.sign(c.z) * Math.max(0, Math.abs(c.z) - 1.9) * 3));
      put('paint', body, 0, 0, 0);
      // habitaclu: loft cu tumblehome (vopsit) + geamuri ca benzi deasupra
      const gz = []; for (let z = .85; z > -1.82; z -= .04) gz.push(z);
      const wbG = hw - .1, wtG = .58, cG = .02;
      const gHalf = (z) => { const yb = ytAt(z) - .04, yt = Math.max(yb + .02, keyInterp([...HR].reverse().map(([a, b]) => [a, b]).sort((p1, p2) => p1[0] - p2[0]), z)); const L1 = (t) => [wbG + (wtG + .035 - wbG) * t, yb + (yt - .03 - yb) * t]; return [[0, yb], [wbG, yb], L1(.33), L1(.66), [wtG + .035, yt - .03], [wtG - .03, yt], [wtG * .5, yt + cG * .7], [0, yt + cG], L1, yb, yt]; };
      const mir = (hh, z) => { const f = hh.slice(0, 8).map(([x, y]) => [x, y, z]); for (let i = 6; i >= 1; i--) f.push([-hh[i][0], hh[i][1], z]); return f; };
      put('paint', loftGeo(gz.map((z) => mir(gHalf(z), z)), true, (c) => new THREE.Vector3(c.x, c.y - 1.05, 0)), 0, 0, 0);
      const side = (z0, z1, sg) => { const zz = []; for (let z = z0; z >= z1 - 1e-6; z -= .03) zz.push(z); put('glass', loftGeo(zz.map((z) => { const g = gHalf(z), a = g[1], b = g[4]; return [.14, .4, .7, .96].map((t) => [sg * (a[0] + (b[0] - a[0]) * t + .005), a[1] + (b[1] - a[1]) * t + .004, z]); }), false, () => new THREE.Vector3(sg, 0, 0)), 0, 0, 0); };
      for (const sg of [-1, 1]) { side(.6, -.14, sg); side(-.2, -.98, sg); side(-1.06, -1.4, sg); }
      const top = (z0, z1) => { const zz = []; for (let z = z0; z >= z1 - 1e-6; z -= .02) zz.push(z); put('glass', loftGeo(zz.map((z) => {
        const g = gHalf(z), a = g[1], b = g[4], full = z > .6 || z < -1.4, Lp = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const R = (full ? [Lp(.1), Lp(.55)] : [b, b]).concat([b, g[5], g[6]]), o = ([x, y], sg) => [sg * (x + .004), y + .005, z];
        return R.map((p) => o(p, -1)).concat([o(g[7], 1)], R.slice().reverse().map((p) => o(p, 1))); }), false, () => new THREE.Vector3(0, 1, 0)), 0, 0, 0); };
      top(.84, -.02); top(-1.38, -1.8);
      // stâlp B negru, panou POLITIA pe girofar
      for (const sg of [-1, 1]) { const zz = [-.13, -.17, -.21]; put('blk', loftGeo(zz.map((z) => { const g = gHalf(z), a = g[1], b = g[4]; return [.1, .5, .98].map((t) => [sg * (a[0] + (b[0] - a[0]) * t + .006), a[1] + (b[1] - a[1]) * t + .005, z]); }), false, () => new THREE.Vector3(sg, 0, 0)), 0, 0, 0); }

      // ---- detalii față/spate/laterale ----
      for (const sd of [-1, 1]) put(sd < 0 ? 'dec0' : 'dec1', new THREE.PlaneGeometry(4.3, .68), sd * (W / 2 + .006), .22 + .34, 0, 0, sd * Math.PI / 2, 0);
      const zb = mid + .2;
      put('bar', new THREE.BoxGeometry(1.0, .04, .26), 0, H + .03, zb);
      for (const x of [-.38, -.16]) put('blueL', new RoundedBoxGeometry(.2, .07, .22, 2, .025), x, H + .075, zb);
      for (const x of [.16, .38]) put('blueR', new RoundedBoxGeometry(.2, .07, .22, 2, .025), x, H + .075, zb);
      put('paint', new RoundedBoxGeometry(.3, .07, .2, 2, .02), 0, H + .09, zb);
      const FZ = (x, y, fr) => { const ym = fr ? .505 : .54, hh = fr ? .175 : .24, dn = fr ? dnF : dnR, k = Math.min(.999, Math.max(Math.abs(x) / hw, Math.abs(y - ym) / hh)), z = L / 2 - dn + dn * Math.pow(1 - k * k * k, 1 / 3); return fr ? z : -z; };
      const FF = (x, y, fr) => { const e = .012, dzx = (FZ(x + e, y, fr) - FZ(x - e, y, fr)) / (2 * e), dzy = (FZ(x, y + e, fr) - FZ(x, y - e, fr)) / (2 * e); return { z: FZ(x, y, fr), ry: fr ? Math.atan(-dzx) : Math.PI + Math.atan(-dzx), rx: fr ? Math.atan(dzy) : -Math.atan(dzy) }; };
      const flat = (pts, sd, depth, bev) => { const sh = new THREE.Shape(); pts.forEach(([x, y], i) => i ? sh.lineTo(x * sd, y) : sh.moveTo(x * sd, y)); return new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 2 }); };
      const onFace = (key, geo, x, y, fr, dz = 0, rz = 0) => { const f = FF(x, y, fr); put(key, geo, x, y, f.z + dz * (fr ? 1 : -1), f.rx, f.ry, rz); };
      const HLs = [[-.22, -.028], [-.22, .03], [-.05, .052], [.2, .05], [.285, .02], [.2, -.022], [-.02, -.03]];
      for (const sd of [-1, 1]) {
        const hx = sd * .66, hy = .59;
        onFace('blk', flat(HLs.map(([x, y]) => [x * 1.08, y * 1.25]), sd, .02, .008), hx, hy, true, -.015);
        onFace('glass', flat(HLs.map(([x, y]) => [x * .96, y * .9]), sd, .01, .006), hx, hy + .002, true, .002);
        onFace('head', new THREE.BoxGeometry(.4, .011, .012), hx + sd * .03, hy + .036, true, .028, sd * .03);
        for (const o of [-.03, .12]) { onFace('head', new THREE.TorusGeometry(.021, .0048, 6, 14), hx + sd * o, hy - .004, true, .026); onFace('chrome', new THREE.CylinderGeometry(.012, .012, .012, 12).rotateX(Math.PI / 2), hx + sd * o, hy - .004, true, .018); }
        onFace('head', new THREE.BoxGeometry(.2, .009, .01), hx - sd * .02, hy - .03, true, .027, sd * .06);
        onFace('blk', flat([[-.022, .07], [.022, .07], [.022, -.06], [-.022, -.06]], sd, .012, .006), sd * .66, .43, true, -.004); onFace('blk', flat([[-.07, .02], [.07, .02], [.07, -.02], [-.07, -.02]], sd, .012, .006), sd * .57, .385, true, -.004); onFace('chrome', new THREE.BoxGeometry(.1, .008, .008), sd * .57, .39, true, .012);
      }
      const KID = [[.012, .066], [.2, .066], [.215, .045], [.18, -.066], [.012, -.066]];
      for (const sd of [-1, 1]) {
        const kx = sd * .007, ky = .535;
        onFace('chrome', flat(KID.map(([x, y]) => [x * 1.07, y * 1.13]), sd, .012, .008), kx, ky, true, .004);
        onFace('blk', flat(KID, sd, .012, .006), kx, ky, true, .016);
        for (let i = 0; i < 7; i++) onFace('chrome', new THREE.BoxGeometry(.004, .11, .008), sd * (.04 + i * .024), ky, true, .03);
      }
      onFace('blk', flat([[-.5, .04], [.5, .04], [.44, -.03], [-.44, -.03]], 1, .02, .008), 0, .385, true, -.01);
      onFace('blk', flat([[-.34, .05], [.34, .05], [.3, -.04], [-.3, -.04]], 1, .02, .006), 0, .335, true, -.01);
      put('blk', new THREE.BoxGeometry(W * .5, .03, .1), 0, .245, L / 2 - .3);
      onFace('plate', new THREE.PlaneGeometry(.52, .113), 0, .31, true, .02);
      for (const sd of [-1, 1]) { onFace('stripe', flat([[0, -.07], [.22, -.05], [.28, .07], [.04, .05]], sd, .012, .006), sd * .5, .36, true, .0); onFace('yel', new THREE.BoxGeometry(.2, .03, .014), sd * .62, .46, true, .01, -sd * .15); }
      put('chrome', new THREE.CylinderGeometry(.045, .045, .01, 20), 0, ytAt(2.22) + .018, 2.22, Math.PI / 2 - .1, 0, 0);
      put('blk', new THREE.CylinderGeometry(.034, .034, .012, 20), 0, ytAt(2.22) + .02, 2.22, Math.PI / 2 - .1, 0, 0);
      const hz0 = 2.05, hz1 = .95, hy0 = ytAt(hz0) + .028, hy1 = ytAt(hz1) + .038, hang = Math.atan2(hy1 - hy0, hz0 - hz1), hl = hz0 - hz1;
      const hood = (key, pts, dy) => { const sh = new THREE.Shape(); pts.forEach(([x, z], i) => i ? sh.lineTo(x, -z) : sh.moveTo(x, -z)); const g = new THREE.ShapeGeometry(sh); g.rotateX(-Math.PI / 2); put(key, g, 0, hy0 + dy, hz0, hang, 0, 0); };
      hood('yel', [[-.66, 0], [.66, 0], [.5, -hl * .55], [.12, -hl], [-.12, -hl], [-.5, -hl * .55]], .003);
      hood('stripe', [[-.54, -.01], [.54, -.01], [.4, -hl * .55], [.06, -hl + .02], [-.06, -hl + .02], [-.4, -hl * .55]], .008);
      const TLs = [[-.24, -.03], [-.24, .035], [.0, .05], [.23, .045], [.29, .012], [.2, -.03], [-.02, -.026]];
      for (const sd of [-1, 1]) {
        const tx = sd * .66, ty = .66;
        onFace('blk', flat(TLs.map(([x, y]) => [x * 1.08, y * 1.3]), sd, .02, .008), tx, ty, false, -.015);
        onFace('tail', flat(TLs.map(([x, y]) => [x * .95, y * .92]), sd, .012, .006), tx, ty, false, .004);
        put('chrome', new THREE.CylinderGeometry(.036, .036, .12, 14).rotateX(Math.PI / 2), sd * .5, .34, -L / 2 + .16);
        put('blk', new THREE.CylinderGeometry(.027, .027, .122, 12).rotateX(Math.PI / 2), sd * .5, .34, -L / 2 + .162);
      }
      onFace('stripe', flat([[-.42, .035], [.42, .035], [.42, -.035], [-.42, -.035]], 1, .01, .006), 0, .6, false, .006);
      onFace('plate', new THREE.PlaneGeometry(.52, .113), 0, .47, false, .0);
      onFace('blk', flat([[-.55, .035], [.55, .035], [.5, -.035], [-.5, -.035]], 1, .02, .006), 0, .31, false, -.01);
      put('yel', new THREE.BoxGeometry(W * .7, .035, .04), 0, ytAt(-2.1) + .035, -2.1);
      put('chrome', new THREE.CylinderGeometry(.04, .04, .01, 20), 0, ytAt(-2.22) + .02, -2.22);
    }
    // ornamente negre: bandou sub geamuri, praguri, bări, grilă, oglinzi, cusături de uși, ștergătoare
    for (const s of [-1, 1]) {
      put('blk', new THREE.BoxGeometry(.02, .03, P.cowl - P.back), s * (W / 2 - .005), hb - .02, (P.cowl + P.back) / 2);
      put('blk', new THREE.BoxGeometry(.04, .1, P.zf - P.zr - 2 * R - .05), s * (W / 2 - .01), gc + .1, (P.zf + P.zr) / 2);
      for (const z of [zBp + .05, P.cowl + .02, type === 'van' ? P.back + .5 : zBp - (zBp - P.back) * .95]) put('blk', new THREE.BoxGeometry(.012, hb - gc - .28, .012), s * (W / 2 + .002), (hb + gc + .1) / 2, z);
      for (const z of [zBp + .3, zBp - .45]) put('blk', new THREE.BoxGeometry(.03, .035, .16), s * (W / 2 + .012), hb - .14, z);
      // oglinda
      put('blk', new THREE.BoxGeometry(.12, .04, .06), s * (W / 2 + .05), hb + .04, P.cowl - .2);
      put('paint', new RoundedBoxGeometry(.2, .13, .09, 2, .03), s * (W / 2 + .13), hb + .08, P.cowl - .22);
      put('glass', new THREE.PlaneGeometry(.16, .1), s * (W / 2 + .13), hb + .08, P.cowl - .268, 0, Math.PI, 0);
      // căptușeala arcadelor
    }
    for (const az of [P.zr, P.zf]) { const lin = new THREE.CylinderGeometry(R - .015, R - .015, W - .04, 16, 1, true, 0, Math.PI); lin.rotateZ(Math.PI / 2); put('blk', lin, 0, r, az); }
    if (!police) { put('blk', new THREE.BoxGeometry(W - .1, .14, .08), 0, gc + .17, L / 2 - .03); put('blk', new THREE.BoxGeometry(W - .1, .14, .08), 0, gc + .17, -L / 2 + .03); }
    if (!police) { put('blk', new RoundedBoxGeometry(W * .42, .16, .06, 2, .03), 0, hf - .2, L / 2 - .01);
    put('blk', new THREE.BoxGeometry(W * .5, .08, .04), 0, gc + .3, L / 2); }
    for (const x of [-.25, .35]) put('blk', new THREE.BoxGeometry(.6, .015, .02), x, hb + .03, P.cowl - .06, 0, 0, .06);
    // lumini
    if (!police) for (const s of [-1, 1]) {
      put('head', new RoundedBoxGeometry(.38, .12, .12, 2, .04), s * (W / 2 - .3), hf - .12, L / 2 - .07, 0, s * .12, 0);
      put('head', new THREE.BoxGeometry(.15, .05, .04), s * (W / 2 - .3), gc + .3, L / 2 - .005);
      put('tail', new RoundedBoxGeometry(.34, .14, .12, 2, .04), s * (W / 2 - .2), (type === 'sedan' ? P.deck : hb) - .14, -L / 2 + .07, 0, -s * .2, 0);
      put('tail', new THREE.BoxGeometry(.1, .06, .04), s * (W / 2 - .2), gc + .23, -L / 2 + .005);
    }
    if (type !== 'sedan') put('tail', new THREE.BoxGeometry(.3, .04, .05), 0, H - .06, P.rr + .03);
    // roți: anvelope rotunjite + jante (din atlas)
    // numerele și semnul de taxi
    const plate = (z, ry, y) => { const g = new THREE.PlaneGeometry(.52, .115); const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, .5 + uv.getX(i) * .5, 1 - (plateI * 64 + 4) / 256 - (1 - uv.getY(i)) * 56 / 256); put('atlas', g, 0, y, z, 0, ry, 0); };
    if (!police) { plate(L / 2 + .012, 0, gc + .38 - .1); plate(-L / 2 - .012, Math.PI, (type === 'sedan' ? P.deck : hb) - .36); }
    if (taxi) { put('paint', new THREE.BoxGeometry(.5, .04, .18), 0, H + .015, mid); for (const ry of [0, Math.PI]) { const g = new THREE.PlaneGeometry(.46, .11); const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, .5 + uv.getX(i) * .5, uv.getY(i) * 56 / 256 + 4 / 256); put('atlas', g, 0, H + .09, mid + (ry ? -.051 : .051), 0, ry, 0); }
      put('blk', new THREE.BoxGeometry(.46, .12, .1), 0, H + .09, mid); }
    const xw = W / 2 - .15, out = { len: L, wid: W, taxi: !!taxi, type, police: !!police, r, wp: [[xw, P.zf, true], [-xw, P.zf, true], [xw, P.zr, false], [-xw, P.zr, false]] };
    for (const k of Object.keys(G)) if (G[k].length) out[k] = mergeGeometries(G[k], false);
    carGeos.push(out);
  }
}
const carWheelMat = std({ roughness: .55, metalness: .3 });
const carWheelGeos = new Map();
function carWheelGeo(r) {
  if (carWheelGeos.has(r)) return carWheelGeos.get(r);
  const tire = new THREE.LatheGeometry([[.62 * r, -.1], [.93 * r, -.105], [r, -.075], [r, .075], [.93 * r, .105], [.62 * r, .1]].map(([x, y]) => new THREE.Vector2(x, y)), 22); tire.rotateZ(Math.PI / 2);
  { const uv = tire.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, 12 / 512, 1 - 12 / 256); } // colț închis al atlasului
  const rim = new THREE.CircleGeometry(.66 * r, 22); rim.rotateY(Math.PI / 2); rim.translate(.093, 0, 0); { const uv = rim.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * .5, uv.getY(i)); }
  const g = mergeGeometries([tire, rim], false); carWheelGeos.set(r, g); return g;
}
const policeMats = {};
const carGlass = new THREE.MeshPhysicalMaterial({ color: 0x0e1418, roughness: .08, metalness: .1, envMapIntensity: .8, side: THREE.DoubleSide });
const carBlack = std({ color: 0x131416, roughness: .7, side: THREE.DoubleSide });
const carAtlasMat = std({ roughness: .35, metalness: .45 });
const carHead = std({ color: 0xe8eaec, emissive: 0xfff2d8, emissiveIntensity: .1, roughness: .1, metalness: .3 });
const carTail = std({ color: 0x6a0a0a, emissive: 0xff1a0a, emissiveIntensity: .2, roughness: .2 });

// ---------------------------------------------------------------- poliția: după un accident autobuzul stă pe loc până vine o mașină de poliție (5–10 s)
const police = { state: 'idle', g: null, wh: null, c: null, pts: null, cum: null, len: 0, s: 0, v: 0, vc: 14, t: 0, keep: 0, sirenT: 0 };
function busEdge() {
  let best = null, bd = 1e9;
  for (const e of edges) {
    const r = segDist(B.x, B.z, e.a.x, e.a.z, e.b.x, e.b.z); if (r.d >= bd) continue; bd = r.d;
    const dir = Math.cos(angDiff(B.h, Math.atan2(e.dx, e.dz))) > 0 ? 1 : -1, ts = dir > 0 ? e.trimA : e.trimB;
    best = { e, dir, s: clamp((dir > 0 ? r.t : 1 - r.t) * e.len - ts, 0, laneLen(e)) };
  }
  return best;
}
// model 3D real pentru poliție (police.glb lângă game.js); dacă lipsește, rămâne modelul generat din cod
const POLICE_GLB = { file: 'police.glb', rotY: 0, len: 4.72, obj: null, top: 1.42 };
new GLTFLoader().load(POLICE_GLB.file, (gl) => {
  const root = gl.scene, box = new THREE.Box3().setFromObject(root), size = box.getSize(new THREE.Vector3());
  const pivot = new THREE.Group(); pivot.add(root);
  if (size.x > size.z) root.rotation.y = Math.PI / 2;
  root.rotation.y += POLICE_GLB.rotY; root.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(root), s2 = b2.getSize(new THREE.Vector3()), k = POLICE_GLB.len / s2.z, c2 = b2.getCenter(new THREE.Vector3());
  root.scale.setScalar(k); root.position.set(-c2.x * k, -b2.min.y * k, -c2.z * k);
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  POLICE_GLB.top = s2.y * k; POLICE_GLB.obj = pivot;
  if (police.g) { const old = police.g, oc = police.c; scene.remove(old); police.g = null; policeAttach(); police.g.visible = old.visible; police.g.position.copy(old.position); police.g.rotation.copy(old.rotation); Object.assign(police.c, { x: oc.x, z: oc.z, h: oc.h, v: oc.v }); }
}, undefined, () => {});
function policeAttach() {
  const geo = carGeos.find((g) => g.police);
  if (POLICE_GLB.obj) {
    const g = new THREE.Group(); g.add(POLICE_GLB.obj.clone(true));
    const zb = -.3, y = POLICE_GLB.top;
    g.add(new THREE.Mesh(new THREE.BoxGeometry(1.0, .05, .26), policeMats.bar).translateY(y + .02).translateZ(zb));
    for (const [x, m] of [[-.3, policeMats.evL], [.3, policeMats.evR]]) { const o = new THREE.Mesh(new RoundedBoxGeometry(.4, .07, .22, 2, .025), m); o.position.set(x, y + .08, zb); g.add(o); }
    police.g = g; police.wh = null; police.c = { geo, v: 0, h: 0, wh: null };
  } else { const m = makeCarMesh(geo, 0xc4cbd1, true); police.g = m.g; police.wh = m.wh; police.c = { geo, v: 0, h: 0, wh: m.wh }; }
  scene.add(police.g);
}
function policeReset() { police.state = 'idle'; if (police.g) police.g.visible = false; B.wait = 0; }
function policeStart() {
  const geo = carGeos.find((g) => g.police); if (!geo || police.state === 'drive') return;
  if (!police.g) policeAttach();
  const T = rr(5, 10), bl = busEdge(); if (!bl) return;
  let best = null;
  const near = edges.filter((e) => e !== bl.e && laneLen(e) >= 30 && Math.hypot((e.a.x + e.b.x) / 2 - B.x, (e.a.z + e.b.z) / 2 - B.z) < 330);
  for (let i = 0; i < 40 && near.length; i++) {
    const e0 = pick(near), d0 = R() < .5 ? 1 : -1;
    const path = findRoute(e0, d0, bl.e, bl.dir), rp = routePoly(path, rr(2, laneLen(e0) * .4), clamp(bl.s - 9, 0, laneLen(bl.e)));
    if (rp.pts.length < 2) continue;
    const far = Math.hypot(rp.pts[0].x - B.x, rp.pts[0].z - B.z) > 50, score = Math.abs(rp.len - (18 * T - 27)) + (far ? 0 : 400);
    if (!best || score < best.score) best = { rp, score };
  }
  if (!best) { B.wait = T; police.state = 'none'; return; }
  let { pts, cum, len } = best.rp;
  // ruta e prea lungă pentru timpul tras la sorți: poliția pornește de mai aproape, pe același traseu
  const want = Math.max(45, 18 * T - 27); // mers constant la 18 m/s și frânare de 6 m/s² → sosește după ≈T secunde
  if (len > want + 40) {
    let i = 1; while (i < cum.length - 1 && cum[i] < len - want) i++;
    const t = clamp((len - want - cum[i - 1]) / Math.max(.001, cum[i] - cum[i - 1]), 0, 1), a0 = pts[i - 1], b0 = pts[i];
    pts = [{ x: lerp(a0.x, b0.x, t), z: lerp(a0.z, b0.z, t) }, ...pts.slice(i)];
    cum = [0]; for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z));
    len = cum[cum.length - 1];
  }
  Object.assign(police, { state: 'drive', pts, cum, len, s: 0, v: 18, vc: 18, t: 0, keep: 0 });
  B.wait = T; police.g.visible = true; policePose(0);
}
function policePose(sNow) {
  const at = (sv) => { sv = clamp(sv, 0, police.len); const cum = police.cum; let i = 1; while (i < cum.length - 1 && cum[i] < sv) i++; const a = police.pts[i - 1], b = police.pts[i], t = (sv - cum[i - 1]) / Math.max(.001, cum[i] - cum[i - 1]); return { x: lerp(a.x, b.x, clamp(t, 0, 1)), z: lerp(a.z, b.z, clamp(t, 0, 1)) }; };
  const p = at(sNow), q = at(Math.min(police.len, sNow + 3)), q0 = at(Math.max(0, sNow - 3));
  const hx = sNow >= police.len - .5 ? p.x - q0.x : q.x - p.x, hz = sNow >= police.len - .5 ? p.z - q0.z : q.z - p.z;
  if (Math.hypot(hx, hz) > .01) police.c.h = Math.atan2(hx, hz);
  police.c.x = p.x; police.c.z = p.z; police.g.position.set(p.x, ROAD_Y, p.z); police.g.rotation.y = police.c.h;
}
function policeStep(dt, time) {
  const L = policeMats.evL, Rr = policeMats.evR;
  if (police.state === 'drive' || police.keep > 0) {
    const ph = Math.floor(time * 7) % 2; L.emissiveIntensity = ph ? 5.5 : .2; Rr.emissiveIntensity = ph ? .2 : 5.5;
  }
  if (police.state === 'drive') {
    const vm = Math.min(police.vc, Math.sqrt(2 * 6 * Math.max(police.len - police.s, 0)) + 1.5);
    police.v += clamp(vm - police.v, -9 * dt, 6 * dt); police.s = Math.min(police.len, police.s + police.v * dt);
    police.c.v = police.v; policePose(police.s); spinWheels(police.c, dt);
    // sirenă ( două tonuri ), mai încet cu distanța
    police.sirenT -= dt;
    if (AC && police.sirenT <= 0) { police.sirenT = .42; const d = Math.hypot(police.c.x - B.x, police.c.z - B.z); tone(Math.floor(time / .42) % 2 ? 960 : 720, .4, .1 * clamp(1 - d / 260, 0, 1), 'sawtooth'); }
    if (police.s >= police.len - .02) { police.state = 'arrived'; police.v = 0; police.keep = 14; }
  } else if (police.state === 'arrived' && police.keep > 0) {
    police.c.v = 0; spinWheels(police.c, dt);
    police.keep -= dt; if (police.keep <= 0) { police.state = 'idle'; police.g.visible = false; }
  }
  if (B.wait > 0) {
    B.wait -= dt; police.t -= dt;
    if (police.t <= 0 && B.wait > 0) { police.t = 1; msg(police.state === 'arrived' ? '🚓 Poliția întocmește procesul-verbal…' : `🚓 Aștepți poliția… ${Math.ceil(B.wait)} s`, 'bad', 1.3); }
    if (B.wait <= 0) { B.wait = 0; police.t = 0; msg('🚓 Poliția a terminat. Poți pleca!', 'good', 3); if (police.state === 'none') police.state = 'idle'; }
  }
}
function laneLen(e) { return e.len - e.trimA - e.trimB; }
function lanePos(e, dir, k, s, out) {
  const from = dir > 0 ? e.a : e.b, dx = e.dx * dir, dz = e.dz * dir, ts = dir > 0 ? e.trimA : e.trimB;
  const off = LANE * (k + .5);
  out.x = from.x + dx * (ts + s) - dz * off; out.z = from.z + dz * (ts + s) + dx * off; out.h = Math.atan2(dx, dz); return out;
}
const endNode = (e, dir) => dir > 0 ? e.b : e.a;
function makeCarMesh(geo, color, ev) {
  const paint = new THREE.MeshPhysicalMaterial({ color, roughness: .28, metalness: .5, clearcoat: 1, clearcoatRoughness: .08 });
  const g = new THREE.Group();
  const b = new THREE.Mesh(geo.paint, paint); b.castShadow = true; b.receiveShadow = true; g.add(b);
  const L = ev ? policeMats.evL : policeMats.blueL, Rr = ev ? policeMats.evR : policeMats.blueR;
  for (const [k, m] of [['glass', carGlass], ['blk', carBlack], ['atlas', carAtlasMat], ['head', carHead], ['tail', carTail], ['stripe', policeMats.stripe], ['yel', policeMats.yel], ['chrome', policeMats.chrome], ['plate', policeMats.plate], ['dec0', policeMats.dec0], ['dec1', policeMats.dec1], ['bar', policeMats.bar], ['blueL', L], ['blueR', Rr]]) { if (!geo[k]) continue; const o = new THREE.Mesh(geo[k], m); o.castShadow = k === 'blk'; g.add(o); }
  const wh = [], wg = carWheelGeo(geo.r);
  for (const [x, z, front] of geo.wp) { const piv = new THREE.Group(); piv.position.set(x, geo.r, z); const sp = new THREE.Group(); const m = new THREE.Mesh(wg, carWheelMat); m.castShadow = true; if (x < 0) m.rotation.y = Math.PI; sp.add(m); piv.add(sp); g.add(piv); wh.push({ piv, sp, front }); }
  return { g, wh };
}
// roțile se învârt cu viteza mașinii, cele din față virează după rata de rotire a caroseriei
function spinWheels(c, dt) {
  if (!c.wh) return;
  const dh = c.ph === undefined ? 0 : angDiff(c.h, c.ph); c.ph = c.h;
  const yr = dt > 0 ? dh / dt : 0, st = clamp(Math.atan2(yr * 2.6, Math.max(c.v, 1.5)), -.5, .5);
  c.st = lerp(c.st || 0, st, clamp(dt * 12, 0, 1)); c.spin = (c.spin || 0) + c.v * dt / c.geo.r;
  for (const w of c.wh) { w.sp.rotation.x = c.spin; if (w.front) w.piv.rotation.y = c.st; }
}
function spawnCar(near) {
  const civ = carGeos.filter((g) => !g.police), polGeo = carGeos.find((g) => g.police);
  const geo = R() < .04 && polGeo ? polGeo : pick(civ);
  const { g, wh } = makeCarMesh(geo, geo.police ? 0xc4cbd1 : geo.taxi ? 0xf6c400 : geo.type === 'van' && R() < .6 ? 0xf2f2f0 : pick(CAR_COLORS));
  scene.add(g);
  const c = { g, wh, geo, len: geo.len, v: 0, vmax: rr(10, 14), box: obb(0, 0, 1, 2, 0), x: 0, z: 0, h: 0, turn: null };
  placeCar(c, near); cars.push(c); return c;
}
function placeCar(c, near) {
  for (let tries = 0; tries < 60; tries++) {
    const e = pick(edges), dir = R() < .5 ? 1 : -1, k = ri(0, e.lanes - 1), ll = laneLen(e);
    if (ll < 25) continue;
    const s = rr(5, ll - 12), p = lanePos(e, dir, k, s, {});
    const db = Math.hypot(p.x - B.x, p.z - B.z);
    if (near && (db < 60 || db > 420)) continue;
    if (!near && db < 40) continue;
    if (cars.some((o) => o !== c && Math.hypot(o.x - p.x, o.z - p.z) < 14)) continue;
    Object.assign(c, { e, dir, k, s, turn: null, v: c.vmax * .6, x: p.x, z: p.z, h: p.h, wait: 0, ph: undefined });
    return true;
  }
  return false;
}
function chooseNext(c) {
  const n = endNode(c.e, c.dir);
  let opts = n.edges.filter((e) => e !== c.e);
  if (!opts.length) opts = [c.e];
  // preferă mersul înainte
  const hin = Math.atan2(c.e.dx * c.dir, c.e.dz * c.dir);
  const w = opts.map((e) => { const d = outDir(e, n); const da = Math.abs(angDiff(Math.atan2(d.x, d.z), hin)); return (e === c.e ? .3 : 1) * (da < .5 ? 2.2 : 1) * (e.lanes > 1 ? 1.4 : 1); });
  let r = R() * w.reduce((a, b) => a + b, 0), i = 0; for (; i < opts.length - 1; i++) { r -= w[i]; if (r <= 0) break; }
  const e2 = opts[i], dir2 = e2.a === n ? 1 : -1, k2 = Math.min(c.k, e2.lanes - 1);
  const p0 = lanePos(c.e, c.dir, c.k, laneLen(c.e), {}), p3 = lanePos(e2, dir2, k2, 0, {});
  const d0 = { x: Math.sin(p0.h), z: Math.cos(p0.h) }, d3 = { x: Math.sin(p3.h), z: Math.cos(p3.h) };
  const dist = Math.hypot(p3.x - p0.x, p3.z - p0.z); const kk = e2 === c.e ? RT * .9 : dist * .45;
  const P = [p0, { x: p0.x + d0.x * kk, z: p0.z + d0.z * kk }, { x: p3.x - d3.x * kk, z: p3.z - d3.z * kk }, p3];
  let L = 0, prev = P[0]; for (let t = 1; t <= 12; t++) { const q = bez(P, t / 12); L += Math.hypot(q.x - prev.x, q.z - prev.z); prev = q; }
  c.turn = { P, L, t: 0, e2, dir2, k2 };
}
function bez(P, t) { const u = 1 - t; return { x: u * u * u * P[0].x + 3 * u * u * t * P[1].x + 3 * u * t * t * P[2].x + t * t * t * P[3].x, z: u * u * u * P[0].z + 3 * u * u * t * P[1].z + 3 * u * t * t * P[2].z + t * t * t * P[3].z }; }
const carTmp = {};
function trafficStep(dt, time) {
  const pp = police.state === 'drive' ? police.g.position : null;
  for (const c of cars) {
    // distanța liberă în față: alte mașini + autobuzul
    const fx = Math.sin(c.h), fz = Math.cos(c.h);
    let gap = 80;
    for (const o of cars) {
      if (o === c) continue; const dx = o.x - c.x, dz = o.z - c.z; const f = dx * fx + dz * fz; if (f <= 0 || f > 40) continue;
      const lat = Math.abs(dx * fz - dz * fx); if (lat < 2.1) gap = Math.min(gap, f - (c.len + o.len) / 2);
    }
    { // autobuzul: verific câteva puncte de-a lungul lui
      for (const k of [-3.2, 0, 2.6, 5.4, 8.4]) { const bx = B.x + Math.sin(B.h) * k, bz = B.z + Math.cos(B.h) * k; const dx = bx - c.x, dz = bz - c.z; const f = dx * fx + dz * fz; if (f <= 0 || f > 40) continue; const lat = Math.abs(dx * fz - dz * fx); if (lat < 2.6) gap = Math.min(gap, f - c.len / 2 - 1.3); }
    }
    let vt = c.vmax * (c.turn ? .55 : 1);
    vt = Math.min(vt, Math.max(0, (gap - 3) * .9));
    if (!c.turn) {
      const ll = laneLen(c.e), n = endNode(c.e, c.dir);
      const toEnd = ll - c.s;
      if (n.sig) {
        const ap = APPROACH.find((a) => a.n === n && a.e === c.e);
        const st = n.sig.state[ap.grp];
        const toStop = toEnd - 6.2;
        if (st !== 'g' && toStop > -.5) { if (st === 'r' || toStop > c.v * 1.6) vt = Math.min(vt, Math.max(0, toStop * .7)); }
      } else if (n.cap) vt = Math.min(vt, Math.max(4, toEnd * .5));
      if (toEnd < 30 && !n.sig) vt = Math.min(vt, Math.max(5, toEnd * .6));
    }
    const a = vt > c.v ? 2.4 : -7;
    c.v = clamp(c.v + a * dt, 0, c.vmax); if (vt < c.v && vt < .2 && gap < 6) c.v = Math.max(0, c.v - 9 * dt);
    if (pp && Math.hypot(c.x - pp.x, c.z - pp.z) < 11) c.v = Math.max(0, c.v - 14 * dt); // cedează poliției
    c.wait = c.v < .1 ? c.wait + dt : 0;
    if (c.turn) {
      const T = c.turn; T.t += c.v * dt / T.L;
      if (T.t >= 1) { c.e = T.e2; c.dir = T.dir2; c.k = T.k2; c.s = 0; c.turn = null; }
      else { const q = bez(T.P, T.t), q2 = bez(T.P, Math.min(1, T.t + .02)); c.x = q.x; c.z = q.z; if (Math.hypot(q2.x - q.x, q2.z - q.z) > 1e-4) c.h = Math.atan2(q2.x - q.x, q2.z - q.z); }
    }
    if (!c.turn) {
      c.s += c.v * dt; const ll = laneLen(c.e);
      if (c.s >= ll) { c.s = ll; chooseNext(c); }
      lanePos(c.e, c.dir, c.k, c.s, carTmp); c.x = carTmp.x; c.z = carTmp.z; c.h = carTmp.h;
    }
    // prea departe sau blocată de mult → reapare în altă parte
    const db = Math.hypot(c.x - B.x, c.z - B.z);
    if (db > 520 || c.wait > 45) placeCar(c, true);
    c.box = obb(c.x, c.z, c.geo.wid / 2, c.len / 2, c.h);
    c.g.position.set(c.x, ROAD_Y, c.z); c.g.rotation.y = c.h; c.g.visible = db < 650;
    if (c.g.visible) spinWheels(c, dt);
  }
}

// ---------------------------------------------------------------- linii, stații, pasageri
// stația: [nume, nod de plecare, nod de sosire, poziția pe stradă 0..1]
const LINES = [
  { no: '1', from: 'Gară', to: 'Agronomie', stops: [['Gară', 'GARA', 'ARCU', .3], ['Piața Unirii', 'ARCU', 'UNI', .62], ['Universitate', 'UNI', 'CAR1', .55], ['Fundație', 'CAR1', 'FUND', .72], ['Copou', 'FUND', 'COPOU', .72], ['Agronomie', 'COPOU', 'COPN', .55]] },
  { no: '3', from: 'Copou', to: 'CUG', stops: [['Copou', 'COPOU', 'FUND', .28], ['Fundație', 'FUND', 'CAR1', .3], ['Universitate', 'CAR1', 'UNI', .45], ['Mitropolie', 'UNI', 'MITR', .55], ['Trei Ierarhi', 'MITR', 'TREI', .6], ['Palatul Culturii', 'TREI', 'PAL', .72], ['Palas', 'PAL', 'PALAS', .55], ['Podu Roș', 'PALAS', 'PROS', .84], ['Nicolina', 'PROS', 'NIC', .55], ['CUG', 'NIC', 'CUG', .72]] },
  { no: '5', from: 'Tătărași', to: 'Gară', stops: [['Tătărași', 'TAT2', 'TAT', .5], ['Târgu Cucu', 'TAT', 'CUCU', .7], ['Piața Mihai Eminescu', 'CUCU', 'EMIN', .68], ['Independenței', 'EMIN', 'IND1', .5], ['Piața Unirii', 'IND1', 'UNI', .68], ['Arcu', 'UNI', 'ARCU', .55], ['Gară', 'ARCU', 'GARA', .75]] },
];
function edgeBetween(a, b) { const e = edges.find((q) => (q.a.id === a && q.b.id === b) || (q.a.id === b && q.b.id === a)); return { e, dir: e.a.id === a ? 1 : -1 }; }
const ALLSTOPS = new Map();
function stopObj(name, a, b, t) {
  const key = a + '>' + b + '@' + t.toFixed(2); if (ALLSTOPS.has(key)) return ALLSTOPS.get(key);
  const { e, dir } = edgeBetween(a, b); const ts = dir > 0 ? e.trimA : e.trimB;
  const s = clamp(t * e.len - ts, 14, laneLen(e) - 16);
  const from = dir > 0 ? e.a : e.b, dx = e.dx * dir, dz = e.dz * dir, rx = -dz, rz = dx;
  const cx = from.x + dx * (ts + s), cz = from.z + dz * (ts + s);
  const st = { name, e, dir, s, k: e.lanes - 1, dx, dz, rx, rz, curb: { x: cx + rx * e.hw, z: cz + rz * e.hw }, shelter: { x: cx + rx * (e.hw + SW * .62), z: cz + rz * (e.hw + SW * .62) }, h: Math.atan2(dx, dz), waiting: [] };
  ALLSTOPS.set(key, st); return st;
}
for (const L of LINES) {
  L.fwd = L.stops.map(([n, a, b, t]) => stopObj(n, a, b, t));
  L.back = L.stops.slice().reverse().map(([n, a, b, t]) => stopObj(n, b, a, 1 - t));
}
function buildShelters() {
  const g = new GB(), gl = new GB(), yl = new GB();
  for (const st of ALLSTOPS.values()) {
    const { shelter: p, h, rx, rz, dx, dz } = st;
    const back = { x: p.x + rx * 1.1, z: p.z + rz * 1.1 };
    g.color('#3b4148').box(back.x, 2.55, back.z, .9 + .2, .12, 4.4, h); // acoperiș (lățime pe axa x locală = spre stradă)
    for (const k of [-2, 2]) for (const q of [-.3, .5]) g.box(back.x + dx * k + rx * q, 1.25, back.z + dz * k + rz * q, .08, 2.5, .08, h);
    g.color('#6c5a44').box(back.x + rx * .1, .48, back.z + rz * .1, .4, .06, 3.2, h);
    gl.color('#ffffff').box(back.x + rx * .5, 1.35, back.z + rz * .5, .03, 1.9, 4.1, h);
    // stâlpul cu indicatorul stației
    const sp = { x: st.curb.x + rx * .5 + dx * 4, z: st.curb.z + rz * .5 + dz * 4 };
    g.color('#5d636a').add(new THREE.CylinderGeometry(.05, .05, 3, 8), sp.x, 1.6, sp.z);
    const tt = textTex('STAȚIE', 256, 64, '#ffffff', '#1a5aa8', '900 40px system-ui');
    const sg = new THREE.Mesh(new THREE.BoxGeometry(.06, .45, .9), [std({ map: tt }), std({ map: tt }), std({ color: 0x1a5aa8 }), std({ color: 0x1a5aa8 }), std({ color: 0x1a5aa8 }), std({ color: 0x1a5aa8 })]);
    sg.position.set(sp.x, 2.9, sp.z); sg.rotation.y = h + Math.PI / 2; scene.add(sg);
    const nt = textTex(st.name, 512, 64, '#111', '#f2f2ee', '800 34px system-ui');
    const nm = new THREE.Mesh(new THREE.PlaneGeometry(2.6, .32), std({ map: nt, emissiveMap: nt, emissive: 0xffffff, emissiveIntensity: .05 }));
    nm.position.set(back.x - rx * .42, 2.35, back.z - rz * .42); nm.rotation.y = Math.atan2(-rx, -rz); scene.add(nm); NIGHT_SIGNS.push(nm.material);
    // marcajul galben de pe carosabil
    const z0 = -8, z1 = 14;
    for (const [a0, a1] of [[z0, z1]]) {
      const cx = st.curb.x - rx * 2.9, cz = st.curb.z - rz * 2.9;
      for (const [o, s0, s1] of [[0, a0, a1]]) { const A = { x: cx + dx * s0, z: cz + dz * s0 }, Bp = { x: cx + dx * s1, z: cz + dz * s1 };
        const ww = .15; yl.quad([A.x - rx * ww, ROAD_Y + .012, A.z - rz * ww, 0, 0], [A.x + rx * ww, ROAD_Y + .012, A.z + rz * ww, 0, 0], [Bp.x + rx * ww, ROAD_Y + .012, Bp.z + rz * ww, 0, 0], [Bp.x - rx * ww, ROAD_Y + .012, Bp.z - rz * ww, 0, 0], [0, 1, 0]); }
      for (let s2 = a0; s2 <= a1; s2 += 2.5) { const A = { x: cx + dx * s2, z: cz + dz * s2 }, Bp = { x: st.curb.x + dx * (s2 + 1.25), z: st.curb.z + dz * (s2 + 1.25) };
        const ww = .1, l = Math.hypot(Bp.x - A.x, Bp.z - A.z), nx = -(Bp.z - A.z) / l, nz = (Bp.x - A.x) / l;
        yl.quad([A.x - nx * ww, ROAD_Y + .012, A.z - nz * ww, 0, 0], [A.x + nx * ww, ROAD_Y + .012, A.z + nz * ww, 0, 0], [Bp.x + nx * ww, ROAD_Y + .012, Bp.z + nz * ww, 0, 0], [Bp.x - nx * ww, ROAD_Y + .012, Bp.z - nz * ww, 0, 0], [0, 1, 0]); }
    }
    addObst(obb(back.x, back.z, .55, 2.2, h));
  }
  g.mesh(M.metal); const gm = gl.mesh(new THREE.MeshPhysicalMaterial({ color: 0xbfd4dd, roughness: .05, transparent: true, opacity: .3, vertexColors: true, depthWrite: false }), false, false); gm.renderOrder = 3;
  yl.mesh(std({ color: 0xf2c418, roughness: .8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8, vertexColors: true }), false);
}

// rute: Dijkstra pe stări (nod, muchia pe care am venit), fără întoarceri decât în bucle de capăt
function findRoute(e0, dir0, e1, dir1) {
  const goal = dir1 > 0 ? e1.a : e1.b;
  const start = endNode(e0, dir0);
  const key = (n, e) => n.id + '|' + e.i;
  const dist = new Map(), prev = new Map(), open = [{ n: start, e: e0, dir: dir0, c: 0 }];
  dist.set(key(start, e0), 0);
  while (open.length) {
    open.sort((a, b) => a.c - b.c); const cur = open.shift();
    if (cur.n === goal && (cur.e !== e1 || cur.n.cap)) {
      const path = [[e1, dir1]]; let k = key(cur.n, cur.e), st = cur;
      while (st && !(st.n === start && st.e === e0)) { path.unshift([st.e, st.dir]); k = prev.get(key(st.n, st.e)); st = k; }
      path.unshift([e0, dir0]);
      // primul element duplicat dacă am pornit chiar din starea inițială
      const out = []; for (const p of path) if (!out.length || out[out.length - 1][0] !== p[0] || out[out.length - 1][1] !== p[1]) out.push(p);
      return out;
    }
    for (const e of cur.n.edges) {
      if (e === cur.e && !cur.n.cap) continue;
      const dir = e.a === cur.n ? 1 : -1, nn = dir > 0 ? e.b : e.a;
      const c = cur.c + e.len + 25, k = key(nn, e);
      if (c < (dist.get(k) ?? 1e9)) { dist.set(k, c); const ns = { n: nn, e, dir, c }; prev.set(k, cur); open.push(ns); }
    }
  }
  return [[e0, dir0], [e1, dir1]];
}
// polilinia rutei pe banda din dreapta, cu manevrele (viraje)
function routePoly(path, s0, s1) {
  const pts = [], man = [];
  const push = (p) => { const l = pts[pts.length - 1]; if (l && Math.hypot(l.x - p.x, l.z - p.z) < .3) return; pts.push({ x: p.x, z: p.z }); };
  path.forEach(([e, dir], i) => {
    const k = e.lanes - 1, ll = laneLen(e);
    const a = i === 0 ? s0 : 0, b = i === path.length - 1 ? s1 : ll;
    for (let s = a; s < b; s += 8) push(lanePos(e, dir, k, s, {}));
    push(lanePos(e, dir, k, b, {}));
    if (i < path.length - 1) {
      const [e2, dir2] = path[i + 1], k2 = e2.lanes - 1;
      const p0 = lanePos(e, dir, k, ll, {}), p3 = lanePos(e2, dir2, k2, 0, {});
      const d0 = { x: Math.sin(p0.h), z: Math.cos(p0.h) }, d3 = { x: Math.sin(p3.h), z: Math.cos(p3.h) };
      const kk = e2 === e ? RT * .9 : Math.hypot(p3.x - p0.x, p3.z - p0.z) * .45;
      const P = [p0, { x: p0.x + d0.x * kk, z: p0.z + d0.z * kk }, { x: p3.x - d3.x * kk, z: p3.z - d3.z * kk }, p3];
      const cr = d0.x * d3.z - d0.z * d3.x, dt = d0.x * d3.x + d0.z * d3.z;
      man.push({ idx: pts.length - 1, turn: dt > .9 ? 'înainte' : e2 === e ? 'întoarce' : cr > 0 ? 'dreapta' : 'stânga', name: e2.name });
      for (let t = 1; t < 12; t++) push(bez(P, t / 12));
    }
  });
  const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  return { pts, cum, man, len: cum[cum.length - 1] };
}
// pe ce stradă / sens e autobuzul acum
function busLane() {
  let best = null, bd = 1e9;
  for (const e of edges) {
    const r = segDist(B.x, B.z, e.a.x, e.a.z, e.b.x, e.b.z); if (r.d > e.hw + 3) continue;
    const dir = Math.cos(angDiff(B.h, Math.atan2(e.dx, e.dz))) > 0 ? 1 : -1;
    if (r.d < bd) { bd = r.d; const ts = dir > 0 ? e.trimA : e.trimB; const s = (dir > 0 ? r.t : 1 - r.t) * e.len - ts; best = { e, dir, s: clamp(s, 0, laneLen(e)) }; }
  }
  return best;
}

// ---------------------------------------------------------------- cursa: stații, pasageri, bani, punctualitate
const run = { line: null, back: false, stops: [], idx: 0, pax: [], money: 0, rating: 5, legT: 0, legTarget: 60, served: 0, onTime: 0, late: 0, tickets: 0, alighted: 0, svc: null, bell: false, leg: null, prog: 0 };
let saved = { money: 0, best: 0 };
try { saved = Object.assign(saved, JSON.parse(localStorage.getItem('bussim2026') || '{}')); } catch (e) {}
const save = () => { try { localStorage.setItem('bussim2026', JSON.stringify(saved)); } catch (e) {} };
const paxCount = () => run.pax.length;
const walkers = []; // oameni care coboară / urcă
function populateStops() {
  for (const st of ALLSTOPS.values()) { for (const p of st.waiting) scene.remove(p); st.waiting = []; }
  const S = run.stops;
  S.forEach((st, i) => {
    if (i === S.length - 1) return;
    const busy = /Unirii|Gară|Universitate|Palas|Podu Roș|Târgu Cucu/.test(st.name) ? 3 : 0;
    const n = ri(1, 4 + busy);
    for (let k = 0; k < n; k++) {
      const p = makePerson(); p.dest = ri(i + 1, S.length - 1);
      const a = rr(-2.2, 3.5), o = rr(-.6, 1.0);
      p.position.set(st.shelter.x + st.dx * a + st.rx * o - st.rx * .3, CURB, st.shelter.z + st.dz * a + st.rz * o - st.rz * .3);
      p.rotation.y = Math.atan2(-st.rx, -st.rz) + rr(-.8, .8);
      scene.add(p); st.waiting.push(p);
    }
  });
}
function startLine(L, back, fromHere) {
  run.line = L; run.back = back; run.stops = back ? L.back : L.fwd; run.idx = 0; run.pax = []; run.svc = null;
  run.served = 0; run.onTime = 0; run.late = 0; run.tickets = 0; run.alighted = 0; run.lineMoney = 0; run.bell = false;
  for (const m of bus.seatMeshes) m.visible = false; for (const m of bus.standMeshes) m.visible = false;
  const first = run.stops[0];
  if (!fromHere) {
    const s = Math.max(2, first.s - 55);
    const p = lanePos(first.e, first.dir, first.k, s, {});
    Object.assign(B, { x: p.x, z: p.z, h: p.h, v: 0, steer: 0, steerIn: 0, gear: 1, mode: 'D', doorsOpen: false, door: 0, brake: 0 });
    B.x -= Math.sin(B.h) * 2.6; B.z -= Math.cos(B.h) * 2.6; // punctul de referință e pe puntea spate
  }
  populateStops();
  setDest(L.no, back ? L.from : L.to);
  $('lno').textContent = L.no; $('ldest').textContent = (back ? L.to + ' → ' + L.from : L.from + ' → ' + L.to);
  newLeg();
  msg(`Linia ${L.no}: ${back ? L.to : L.from} → ${back ? L.from : L.to}. Prima stație: ${first.name}`, 'gold', 4);
}
function newLeg() {
  const st = run.stops[run.idx]; if (!st) { run.leg = null; return; }
  const cur = busLane() || { e: st.e, dir: st.dir, s: 0 };
  let path; let s0 = cur.s + 5;
  if (cur.e === st.e && cur.dir === st.dir && cur.s < st.s - 5) path = [[st.e, st.dir]];
  else path = findRoute(cur.e, cur.dir, st.e, st.dir);
  if (path.length === 1) s0 = Math.min(cur.s + 5, st.s - 1);
  run.leg = routePoly(path, s0, st.s); run.prog = 0;
  run.legT = 0; run.legTarget = Math.round(run.leg.len / 8.5 + 20);
  buildRibbon(run.leg);
  run.bell = false; run.bellAt = rr(4, 12);
}
function doorWorld(z, out) { const fx = Math.sin(B.h), fz = Math.cos(B.h), rx = -Math.cos(B.h), rz = Math.sin(B.h); out.x = B.x + fx * z + rx * (BUS.W / 2 + .3); out.z = B.z + fz * z + rz * (BUS.W / 2 + .3); return out; }
const dw = {}, dw2 = {};
function stopRelation(st) {
  doorWorld(7.6, dw);
  const u = (dw.x - st.curb.x) * st.dx + (dw.z - st.curb.z) * st.dz;
  const curbDist = -((dw.x - st.curb.x) * st.rx + (dw.z - st.curb.z) * st.rz);
  const al = Math.abs(angDiff(B.h, st.h));
  return { u, curbDist, al };
}
function serviceStep(dt) {
  const st = run.stops[run.idx]; if (!st) return;
  run.legT += dt;
  const r = stopRelation(st);
  const near = Math.abs(r.u) < 9 && r.curbDist > -.6 && r.curbDist < 2.9 && r.al < .4;
  const last = run.idx === run.stops.length - 1;
  const alight = run.pax.filter((d) => d === run.idx).length;
  // clopoțelul „Stop”
  if (!run.bell && alight && run.legT > run.bellAt) { run.bell = true; bell(); msg('🔔 Oprire solicitată la ' + st.name, '', 2.5); }
  const hint = $('stopHint');
  if (!run.svc) {
    if (near && Math.abs(B.v) < .3 && B.doorsOpen) {
      run.svc = { t: 0, cool: .4, alightLeft: alight, boarded: 0, total: st.waiting.length + alight };
      const late = run.legT - run.legTarget;
      if (late > 20) { run.late++; msg(`Ai ajuns cu ${Math.round(late)} s întârziere`, 'bad', 2.5); run.rating = Math.max(0, run.rating - .2); }
      else { run.onTime++; addMoney(5, 'la timp'); }
    } else if (near && Math.abs(B.v) < 3) {
      hint.style.display = 'block'; $('shTx').textContent = Math.abs(B.v) > .3 ? `Stația ${st.name}: oprește autobuzul` : `Stația ${st.name}: deschide ușile (O)`; $('shBar').style.width = '0%';
    } else if (Math.abs(r.u) < 30 && r.al < .5 && Math.abs(B.v) < 2 && r.curbDist > 2.9 && r.curbDist < 7) {
      hint.style.display = 'block'; $('shTx').textContent = 'Trage mai aproape de bordură'; $('shBar').style.width = '0%';
    } else hint.style.display = 'none';
    // a trecut de stație fără să oprească
    if (r.u > 25 && r.u < 80 && r.al < .6 && Math.abs(r.curbDist) < 12) {
      if (st.waiting.length || alight) { msg(`Ai sărit stația ${st.name}!`, 'bad', 3); run.rating = Math.max(0, run.rating - .6); addMoney(-20); }
      for (const p of st.waiting) scene.remove(p); st.waiting = [];
      run.pax = run.pax.filter((d) => d !== run.idx); updateSeats();
      nextStop();
    }
    return;
  }
  // îmbarcare / coborâre
  const S = run.svc; S.t += dt; S.cool -= dt;
  hint.style.display = 'block';
  if (!B.doorsOpen && (S.alightLeft || st.waiting.length)) { // a închis ușile prea devreme
    msg('Ai închis ușile înainte să urce toți!', 'bad', 2.5); run.rating = Math.max(0, run.rating - .4);
    for (const p of st.waiting) scene.remove(p); st.waiting = []; run.svc = null; nextStop(); return;
  }
  if (S.cool <= 0 && S.alightLeft > 0) {
    S.alightLeft--; S.cool = rr(.45, .75); run.alighted++;
    const i = run.pax.indexOf(run.idx); if (i >= 0) run.pax.splice(i, 1);
    const p = makePerson(); doorWorld(R() < .5 ? 2.4 : -2.3, dw2); p.position.set(dw2.x, CURB, dw2.z);
    p.wt = { x: dw2.x + st.rx * 3.5 + st.dx * rr(-3, 3), z: dw2.z + st.rz * 3.5 + st.dz * rr(-3, 3) }; p.life = 6; scene.add(p); walkers.push(p);
    updateSeats();
  }
  // cei din stație merg spre ușa din față, la rând
  doorWorld(7.6, dw);
  st.waiting.forEach((p, i) => {
    const tx = dw.x + st.rx * .4 - st.dx * (.75 * i), tz = dw.z + st.rz * .4 - st.dz * (.75 * i);
    const dx = tx - p.position.x, dz = tz - p.position.z, d = Math.hypot(dx, dz);
    const sp = d > .05 ? Math.min(1.5, d * 3) : 0;
    if (d > .05) { p.position.x += dx / d * sp * dt; p.position.z += dz / d * sp * dt; p.rotation.y = Math.atan2(dx, dz); }
    walkAnim(p, dt, sp);
  });
  if (st.waiting.length && S.alightLeft === 0 && S.cool <= 0) {
    const p = st.waiting[0];
    if (Math.hypot(p.position.x - dw.x - st.rx * .4, p.position.z - dw.z - st.rz * .4) < .5) {
      if (run.pax.length >= 95) { msg('Autobuzul e plin!', 'bad', 2); for (const q of st.waiting) scene.remove(q); st.waiting = []; }
      else { st.waiting.shift(); scene.remove(p); run.pax.push(p.dest); run.tickets++; S.boarded++; addMoney(3); validator(); S.cool = rr(.55, .9); updateSeats(); }
    }
  }
  const total = Math.max(1, S.total), done = total - S.alightLeft - st.waiting.length;
  $('shBar').style.width = Math.round(done / total * 100) + '%';
  if (!S.alightLeft && !st.waiting.length) {
    $('shTx').textContent = last ? 'Capăt de linie. Toți pasagerii au coborât.' : `Gata! Închide ușile (O) și pleacă spre ${run.stops[run.idx + 1].name}`;
    if (last && S.t > 1.2) { run.svc = null; hint.style.display = 'none'; endLine(); return; }
    if (!B.doorsOpen && B.door < .05) { run.svc = null; hint.style.display = 'none'; run.served++; nextStop(); }
  } else $('shTx').textContent = `Stația ${st.name}: ${S.alightLeft ? 'coboară ' + S.alightLeft : ''}${S.alightLeft && st.waiting.length ? ', ' : ''}${st.waiting.length ? 'urcă ' + st.waiting.length : ''}`;
}
function nextStop() { run.idx++; if (run.idx >= run.stops.length) { endLine(); return; } newLeg(); }
function updateSeats() {
  const n = run.pax.length;
  bus.seatMeshes.forEach((m, i) => { m.visible = i < n; });
  bus.standMeshes.forEach((m, i) => { m.visible = i < n - bus.seatMeshes.length; });
}
function walkersStep(dt) {
  for (let i = walkers.length - 1; i >= 0; i--) {
    const p = walkers[i]; p.life -= dt;
    const dx = p.wt.x - p.position.x, dz = p.wt.z - p.position.z, d = Math.hypot(dx, dz);
    if (d > .1) { p.position.x += dx / d * 1.3 * dt; p.position.z += dz / d * 1.3 * dt; p.rotation.y = Math.atan2(dx, dz); walkAnim(p, dt, 1.3); } else walkAnim(p, dt, 0);
    if (p.life <= 0) { scene.remove(p); walkers.splice(i, 1); }
  }
}
function addMoney(v, why) {
  run.money += v; run.lineMoney = (run.lineMoney || 0) + v; saved.money += v; save();
  if (why) msg(`+${v} lei ${why}`, 'good', 1.6);
}
function endLine() {
  playing = false; run.leg = null; if (ribbon) ribbon.visible = false; beacon.visible = false;
  const bonus = Math.round(run.rating * 10 + run.onTime * 4); addMoney(bonus);
  saved.best = Math.max(saved.best, run.rating); save();
  const L = run.line;
  $('endT').textContent = `Capăt de linie · ${run.stops[run.stops.length - 1].name}`;
  $('endS').textContent = `Linia ${L.no} terminată. ${run.rating >= 4.5 ? 'Pasagerii sunt foarte mulțumiți!' : run.rating >= 3 ? 'O cursă decentă.' : 'Pasagerii au avut un drum greu…'}`;
  $('endSum').innerHTML = [['Pasageri transportați', run.tickets], ['Stații deservite', run.served + 1 + ' / ' + run.stops.length], ['Ajuns la timp', run.onTime + ' stații'], ['Întârzieri', run.late], ['Bilete', run.tickets * 3 + ' lei'], ['Bonus de cursă', bonus + ' lei'], ['Câștig pe cursă', run.lineMoney + ' lei'], ['Total în cont', saved.money + ' lei'], ['Nota pasagerilor', stars(run.rating)]].map(([a, b]) => `<span>${a}</span><b>${b}</b>`).join('');
  $('endov').classList.add('show');
}
const stars = (r) => { const f = Math.round(r); return '★'.repeat(f) + '☆'.repeat(5 - f); };
// trecerea pe roșu
const apPrev = new Map();
let redCool = 0, speedT = 0, speedCool = 0, harshCool = 0;
function rulesStep(dt) {
  redCool -= dt; speedCool -= dt; harshCool -= dt;
  const fx = B.x + Math.sin(B.h) * BUS.front, fz = B.z + Math.cos(B.h) * BUS.front;
  for (const ap of APPROACH) {
    const n = ap.n; if (Math.abs(n.x - fx) > 60 || Math.abs(n.z - fz) > 60) continue;
    const t = ap.trim + 5.4; const px = n.x + ap.d.x * t, pz = n.z + ap.d.z * t; // linia de oprire
    const sgn = -((fx - px) * ap.d.x + (fz - pz) * ap.d.z); // >0 după linie (spre nod)
    const lat = -((fx - px) * ap.p.x + (fz - pz) * ap.p.z); // banda care intră e pe partea -p
    const prev = apPrev.get(ap); apPrev.set(ap, sgn);
    if (prev !== undefined && prev < 0 && sgn >= 0 && lat > -.5 && lat < ap.e.hw + .5 && B.v > 1.5) {
      const st = ap.sig.state[ap.grp];
      if (st === 'r' && redCool <= 0) { redCool = 4; window.__reds = (window.__reds || 0) + 1; msg('🚦 Ai trecut pe roșu! −30 lei', 'bad', 3); addMoney(-30); run.rating = Math.max(0, run.rating - .7); horn(.2, 330); }
    }
  }
  const kmh = Math.abs(B.v) * 3.6;
  speedT = kmh > 56 ? speedT + dt : 0;
  if (speedT > 2 && speedCool <= 0) { speedCool = 8; msg('Viteză prea mare! În oraș limita e 50 km/h. −10 lei', 'bad', 3); addMoney(-10); run.rating = Math.max(0, run.rating - .2); }
  if (B.acc < -4.6 && run.pax.length && harshCool <= 0) { harshCool = 5; msg('Frânare bruscă! Pasagerii s-au dezechilibrat', 'bad', 2.5); run.rating = Math.max(0, run.rating - .25); }
  if (Math.abs(B.lat) > 3.2 && run.pax.length && harshCool <= 0) { harshCool = 5; msg('Viraj prea strâns, pasagerii cad pe scaune!', 'bad', 2.5); run.rating = Math.max(0, run.rating - .2); }
  run.rating = Math.min(5, run.rating + dt * .004);
}
function onCrash(impact, hit) {
  B.crashT = 1.5; shake = Math.min(1, impact / 8);
  const isCar = !!hit.g;
  const pen = Math.round((isCar ? 60 : 30) + impact * 4);
  msg(`💥 Accident${isCar ? ' cu o mașină' : ''}! −${pen} lei`, 'bad', 3); addMoney(-pen); run.rating = Math.max(0, run.rating - (isCar ? .9 : .5));
  thump(impact); (window.__crashLog || (window.__crashLog = [])).push([isCar ? 'car' : (hit.k || '?'), Math.round(B.x), Math.round(B.z), Math.round(impact * 3.6)]);
  if (isCar) setTimeout(() => placeCar(hit, true), 2500);
  if (B.wait <= 0 && police.state !== 'drive' && police.state !== 'arrived') policeStart();
}

// ---------------------------------------------------------------- ghidaj: banda verde pe asfalt + coloana de lumină la stație
let ribbon = null;
const arrowTex = ctex(64, 64, (g) => { g.clearRect(0, 0, 64, 64); g.fillStyle = 'rgba(80,255,140,.55)'; g.fillRect(0, 0, 64, 64); g.fillStyle = 'rgba(220,255,230,.95)'; g.beginPath(); g.moveTo(32, 10); g.lineTo(54, 34); g.lineTo(42, 34); g.lineTo(42, 54); g.lineTo(22, 54); g.lineTo(22, 34); g.lineTo(10, 34); g.closePath(); g.fill(); });
const ribbonMat = new THREE.MeshBasicMaterial({ map: arrowTex, transparent: true, opacity: .75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -12 });
function buildRibbon(leg) {
  if (ribbon) { scene.remove(ribbon); ribbon.geometry.dispose(); }
  const g = new GB(), P = leg.pts, w = .7;
  for (let i = 0; i < P.length - 1; i++) {
    const a = P[i], b = P[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z) || 1, nx = -(b.z - a.z) / l * w, nz = (b.x - a.x) / l * w;
    const v0 = leg.cum[i] / 2.4, v1 = leg.cum[i + 1] / 2.4, y = ROAD_Y + .03;
    g.quad([a.x - nx, y, a.z - nz, 1, v0], [a.x + nx, y, a.z + nz, 0, v0], [b.x + nx, y, b.z + nz, 0, v1], [b.x - nx, y, b.z - nz, 1, v1], [0, 1, 0]);
  }
  ribbon = new THREE.Mesh(g.build(), ribbonMat); ribbon.renderOrder = 4; scene.add(ribbon);
  const st = run.stops[run.idx]; beacon.position.set(st.curb.x - st.rx * 1.6, 0, st.curb.z - st.rz * 1.6); beacon.visible = true;
}
const beaconTex = ctex(4, 128, (g) => { const gr = g.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, 'rgba(80,255,140,0)'); gr.addColorStop(1, 'rgba(80,255,140,.45)'); g.fillStyle = gr; g.fillRect(0, 0, 4, 128); });
const beacon = new THREE.Mesh(new THREE.CylinderGeometry(.7, .7, 40, 16, 1, true).translate(0, 20, 0), new THREE.MeshBasicMaterial({ map: beaconTex, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
beacon.visible = false; scene.add(beacon);
function progressStep() {
  const L = run.leg; if (!L) return;
  let best = run.prog, bd = 1e9;
  const fx = B.x + Math.sin(B.h) * 4, fz = B.z + Math.cos(B.h) * 4;
  for (let i = Math.max(0, run.prog - 5); i < Math.min(L.pts.length, run.prog + 40); i++) { const d = Math.hypot(L.pts[i].x - fx, L.pts[i].z - fz); if (d < bd) { bd = d; best = i; } }
  if (bd > 45) { // a ieșit de pe traseu: recalculez
    if (!run.reroute || performance.now() - run.reroute > 3000) { run.reroute = performance.now(); const keep = run.legT, tgt = run.legTarget; newLeg(); run.legT = keep; run.legTarget = tgt; msg('Recalculez traseul…', '', 1.5); }
    return;
  }
  run.prog = best;
}

// ---------------------------------------------------------------- sunet (WebAudio, totul sintetizat)
let AC = null, eng = null, master = null;
function initAudio() {
  if (AC) return; try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
  master = AC.createGain(); master.gain.value = .6; master.connect(AC.destination);
  const o1 = AC.createOscillator(), o2 = AC.createOscillator(), o3 = AC.createOscillator(); o1.type = 'sawtooth'; o2.type = 'square'; o3.type = 'sawtooth';
  const f = AC.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 400; f.Q.value = 2;
  const g = AC.createGain(); g.gain.value = 0;
  const g2 = AC.createGain(); g2.gain.value = .35; const g3 = AC.createGain(); g3.gain.value = .25;
  o1.connect(f); o2.connect(g2); g2.connect(f); o3.connect(g3); g3.connect(f); f.connect(g); g.connect(master);
  // zgomot pentru „huruitul” dieselului
  const nb = AC.createBuffer(1, AC.sampleRate * 2, AC.sampleRate), d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const ns = AC.createBufferSource(); ns.buffer = nb; ns.loop = true; const nf = AC.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 180; nf.Q.value = .8; const ng = AC.createGain(); ng.gain.value = 0;
  ns.connect(nf); nf.connect(ng); ng.connect(master);
  // vânt / rulare
  const ws = AC.createBufferSource(); ws.buffer = nb; ws.loop = true; const wf = AC.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 600; const wg = AC.createGain(); wg.gain.value = 0; ws.connect(wf); wf.connect(wg); wg.connect(master);
  [o1, o2, o3, ns, ws].forEach((o) => o.start());
  eng = { o1, o2, o3, f, g, ng, nf, wg, nb };
}
function audioStep(gas) {
  if (!AC || !eng) return;
  const t = AC.currentTime, base = B.rpm / 60 * 3; // 6 cilindri, 4 timpi
  eng.o1.frequency.setTargetAtTime(base, t, .05); eng.o2.frequency.setTargetAtTime(base / 2, t, .05); eng.o3.frequency.setTargetAtTime(base * 1.505, t, .05);
  eng.f.frequency.setTargetAtTime(250 + B.rpm * .25 + gas * 500, t, .08);
  const vol = playing ? (.05 + gas * .08 + B.rpm / 2300 * .05) : .02;
  eng.g.gain.setTargetAtTime(vol, t, .1); eng.ng.gain.setTargetAtTime(playing ? .025 + gas * .04 : .01, t, .1); eng.nf.frequency.setTargetAtTime(120 + B.rpm * .12, t, .1);
  eng.wg.gain.setTargetAtTime(Math.min(.12, Math.abs(B.v) * .006), t, .2);
}
function noiseBurst(dur, f0, f1, vol, type = 'bandpass') {
  if (!AC) return; const t = AC.currentTime, s = AC.createBufferSource(); s.buffer = eng.nb;
  const f = AC.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur); f.Q.value = 1;
  const g = AC.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + dur);
  s.connect(f); f.connect(g); g.connect(master); s.start(t, Math.random()); s.stop(t + dur + .05);
}
function tone(freq, dur, vol = .12, type = 'sine', at = 0) {
  if (!AC) return; const t = AC.currentTime + at, o = AC.createOscillator(), g = AC.createGain(); o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .01); g.gain.exponentialRampToValueAtTime(.001, t + dur); o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + .05);
}
const beep = (f = 1000, d = .1) => tone(f, d, .08, 'square');
const doorChime = () => { tone(880, .25, .1); tone(660, .35, .1, 'sine', .25); };
const hiss = () => noiseBurst(.9, 3000, 800, .25, 'highpass');
const bell = () => { tone(1320, .6, .12); tone(1760, .5, .05); };
const validator = () => { tone(1800, .08, .06, 'square'); };
const thump = (k) => { noiseBurst(.4, 400, 60, Math.min(.9, .3 + k * .06), 'lowpass'); tone(70, .3, .3, 'sine'); };
let hornNode = null;
function horn(dur = 0, f = 370) {
  if (!AC) return; if (hornNode) return;
  const t = AC.currentTime, g = AC.createGain(); g.gain.value = .12; g.connect(master);
  const os = [f, f * 1.26].map((q) => { const o = AC.createOscillator(); o.type = 'square'; o.frequency.value = q; o.connect(g); o.start(); return o; });
  hornNode = { g, os };
  if (dur) setTimeout(hornOff, dur * 1000);
}
function hornOff() { if (!hornNode) return; const { g, os } = hornNode; g.gain.setTargetAtTime(0, AC.currentTime, .03); setTimeout(() => os.forEach((o) => o.stop()), 120); hornNode = null; }

// ---------------------------------------------------------------- cer, lumină, ceață, zi/noapte
const sky = new Sky(); sky.scale.setScalar(5000); scene.add(sky);
const envScene = new THREE.Scene(); const envSky = new Sky(); envSky.scale.setScalar(1000); envScene.add(envSky);
const pmrem = new THREE.PMREMGenerator(renderer);
const sun = new THREE.DirectionalLight(0xffffff, 3); sun.castShadow = true; scene.add(sun, sun.target);
sun.shadow.camera.left = -110; sun.shadow.camera.right = 110; sun.shadow.camera.top = 110; sun.shadow.camera.bottom = -110; sun.shadow.camera.near = 1; sun.shadow.camera.far = 900;
sun.shadow.bias = -.0004; sun.shadow.normalBias = .6;
const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x5a5040, .6); scene.add(hemi);
scene.fog = new THREE.Fog(0xb9c7d3, 250, 1900);
const starField = (() => { const n = 1500, p = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const a = Math.random() * TAU, e = Math.acos(Math.random() * .95); p[i * 3] = Math.sin(e) * Math.cos(a) * 3000; p[i * 3 + 1] = Math.cos(e) * 3000; p[i * 3 + 2] = Math.sin(e) * Math.sin(a) * 3000; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); const m = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, fog: false, transparent: true, opacity: 0 })); scene.add(m); return m; })();
const moon = new THREE.Mesh(new THREE.CircleGeometry(40, 32), new THREE.MeshBasicMaterial({ color: 0xf4f1e2, fog: false })); moon.visible = false; scene.add(moon);
const TOD = [
  { name: 'Zi', elev: 38, az: 150, sun: 3.4, sunCol: 0xfff3e0, hemi: .65, fog: 0xbccbd6, near: 300, far: 2100, exp: .82, night: 0, turb: 5, ray: 1.4 },
  { name: 'Apus', elev: 3.5, az: 255, sun: 2.2, sunCol: 0xffa864, hemi: .32, fog: 0xc89a7c, near: 200, far: 1800, exp: .95, night: .55, turb: 9, ray: 2.6 },
  { name: 'Noapte', elev: -14, az: 200, sun: .35, sunCol: 0x9fb4e0, hemi: .1, fog: 0x0c121c, near: 120, far: 1100, exp: 1.05, night: 1, turb: 2, ray: .4 },
];
let tod = 0, nightK = 0;
function setTOD(i) {
  tod = i; const T0 = TOD[i]; nightK = T0.night;
  const phi = THREE.MathUtils.degToRad(90 - T0.elev), th = THREE.MathUtils.degToRad(T0.az);
  const sp = new THREE.Vector3().setFromSphericalCoords(1, phi, th);
  for (const s of [sky, envSky]) { const u = s.material.uniforms; u.sunPosition.value.copy(sp); u.turbidity.value = T0.turb; u.rayleigh.value = T0.ray; u.mieCoefficient.value = .005; u.mieDirectionalG.value = .8; }
  sun.color.set(T0.sunCol); sun.intensity = T0.sun;
  sun.userData.dir = T0.elev > 0 ? sp.clone() : new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(50), th + 1);
  hemi.intensity = T0.hemi; hemi.color.set(i === 2 ? 0x34466e : 0xcfe3ff); hemi.groundColor.set(i === 2 ? 0x101418 : 0x5a5040);
  scene.fog.color.set(T0.fog); scene.fog.near = T0.near; scene.fog.far = T0.far;
  renderer.toneMappingExposure = T0.exp;
  if (scene.environment) scene.environment.dispose();
  scene.environment = pmrem.fromScene(envScene, 0, .1, 1000).texture;
  scene.environmentIntensity = i === 2 ? .25 : 1;
  starField.material.opacity = nightK > .9 ? .9 : 0; moon.visible = nightK > .9;
  moon.position.copy(sun.userData.dir).multiplyScalar(2800); moon.lookAt(0, 0, 0);
  for (const m of NIGHT_MATS) m.emissiveIntensity = nightK * (m === M.shop ? 1.6 : 1.1);
  for (const m of NIGHT_SIGNS) m.emissiveIntensity = .25 + nightK * 1.2;
  if (lampHeadMat) lampHeadMat.emissiveIntensity = nightK * 6;
  if (lampPoolMat) lampPoolMat.opacity = nightK * .5;
  carHead.emissiveIntensity = .1 + nightK * 4; carTail.emissiveIntensity = .2 + nightK * 2;
  if (bloom) bloom.strength = .18 + nightK * .55;
  document.querySelectorAll('[data-tod]').forEach((b) => b.classList.toggle('sel', +b.dataset.tod === i));
  if (nightK > .5 && !B.lights) toggleLights(true);
}

// ---------------------------------------------------------------- calitate grafică
let composer = null, bloom = null, quality = 1;
function setQuality(q) {
  quality = q;
  renderer.setPixelRatio(q === 0 ? Math.min(devicePixelRatio, 1) : q === 1 ? Math.min(devicePixelRatio, 1.5) : Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = q > 0;
  const ms = q === 2 ? 4096 : 2048; if (sun.shadow.mapSize.x !== ms) { sun.shadow.mapSize.set(ms, ms); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
  scene.traverse((o) => { if (o.material) { const ms2 = Array.isArray(o.material) ? o.material : [o.material]; ms2.forEach((m) => m.needsUpdate = true); } });
  if (!composer) {
    composer = new EffectComposer(renderer); composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), .25, .5, .9); composer.addPass(bloom); composer.addPass(new OutputPass());
  }
  composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(innerWidth, innerHeight);
  bloom.enabled = q > 0; bloom.strength = .18 + nightK * .55;
  camera.far = q === 0 ? 2500 : 6000; camera.updateProjectionMatrix();
  document.querySelectorAll('[data-q]').forEach((b) => b.classList.toggle('sel', +b.dataset.q === q));
  try { localStorage.setItem('bussim2026q', q); } catch (e) {}
}

// ---------------------------------------------------------------- cameră
let camMode = 0, camYaw = 0, camPitch = .28, camDist = 19, dragging = false, lastDrag = 0, shake = 0;
const CAMS = ['Cameră din spate', 'Cabina șoferului', 'Cameră la ușa din față', 'Cameră de sus'];
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), tv = new THREE.Vector3(), tv2 = new THREE.Vector3();
let camOverride = null; // doar pentru capturi de test: [poziție, țintă] în coordonatele autobuzului
function cameraStep(dt, snap) {
  if (camOverride) { bus.body.updateMatrixWorld(); tv.set(...camOverride[0]); bus.body.localToWorld(tv); tv2.set(...camOverride[1]); bus.body.localToWorld(tv2); camera.position.copy(tv); camera.lookAt(tv2); return; }
  if (!dragging && performance.now() - lastDrag > 2500 && Math.abs(B.v) > 2 && camMode !== 1) camYaw *= Math.exp(-dt * 1.2);
  const fx = Math.sin(B.h), fz = Math.cos(B.h);
  if (camMode === 1) {
    bus.body.updateMatrixWorld();
    tv.set(.62, 1.95, 7.5); bus.body.localToWorld(tv);
    tv2.set(.62 + Math.sin(camYaw) * 10, 1.95 - (camPitch - .28) * 8 - 2.4, 7.5 + Math.cos(camYaw) * 10); bus.body.localToWorld(tv2);
    camera.position.copy(tv); camera.lookAt(tv2); camera.fov = 70;
  } else {
    let pos, look;
    if (camMode === 0) {
      const a = B.h + Math.PI + camYaw, d = camDist;
      look = tv2.set(B.x + fx * 3.5, 2.4, B.z + fz * 3.5);
      pos = tv.set(look.x + Math.sin(a) * Math.cos(camPitch) * d, look.y + Math.sin(camPitch) * d, look.z + Math.cos(a) * Math.cos(camPitch) * d);
    } else if (camMode === 2) {
      bus.body.updateMatrixWorld();
      pos = tv.set(-3.6 + Math.sin(camYaw) * 3, 2.0, 10.5); bus.body.localToWorld(pos);
      look = tv2.set(-1.2, 1.3, 5.5); bus.body.localToWorld(look);
    } else {
      const a = B.h + Math.PI + camYaw;
      look = tv2.set(B.x + fx * 2.6, 0, B.z + fz * 2.6);
      pos = tv.set(look.x + Math.sin(a) * 18, 70 + camDist * 1.5, look.z + Math.cos(a) * 18);
    }
    pos.y = Math.max(pos.y, 1.2);
    if (camMode === 0) { // camera nu intră în clădiri: o trag spre autobuz
      const dx = pos.x - look.x, dy = pos.y - look.y, dz = pos.z - look.z, L = Math.hypot(dx, dz);
      const cand = queryObst((pos.x + look.x) / 2, (pos.z + look.z) / 2, L / 2 + 2, []);
      let tHit = 1;
      for (let t = .2; t <= 1; t += .04) {
        const x = look.x + dx * t, y = look.y + dy * t, z = look.z + dz * t;
        if (cand.some((o) => o.k === 'b' && o.top && o.top > y && circObb(x, z, .8, o))) { tHit = Math.max(.42, t - .06); break; }
      }
      if (tHit < 1) pos.set(look.x + dx * tHit, Math.max(look.y + dy * tHit, 1.2) + (1 - tHit) * 9, look.z + dz * tHit);
    }
    const k = snap ? 1 : 1 - Math.exp(-dt * (camMode === 0 ? 7 : 10));
    camPos.lerp(pos, k); camLook.lerp(look, snap ? 1 : 1 - Math.exp(-dt * 12));
    if (snap) { camPos.copy(pos); camLook.copy(look); }
    camera.position.copy(camPos); camera.lookAt(camLook); camera.fov = 60;
  }
  if (shake > 0) { camera.position.x += (Math.random() - .5) * shake * .5; camera.position.y += (Math.random() - .5) * shake * .4; shake = Math.max(0, shake - dt * 1.5); }
  camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------- HUD: mesaje, ceas de bord, minimapă
function msg(text, cls = '', dur = 2.5) {
  const el = document.createElement('div'); el.className = 'msg ' + cls; el.textContent = text; $('toast').appendChild(el);
  while ($('toast').children.length > 3) $('toast').firstChild.remove();
  setTimeout(() => { el.style.opacity = 0; setTimeout(() => el.remove(), 500); }, dur * 1000);
}
const gctx = $('gauge').getContext('2d');
function drawGauge() {
  const g = gctx, W = 380, c = W / 2; g.clearRect(0, 0, W, W);
  g.fillStyle = 'rgba(14,17,23,.82)'; g.beginPath(); g.arc(c, c, c - 4, 0, TAU); g.fill();
  g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 4; g.stroke();
  const a0 = Math.PI * .75, a1 = Math.PI * 2.25, maxK = 100;
  const kmh = Math.abs(B.v) * 3.6;
  g.lineWidth = 14; g.strokeStyle = 'rgba(255,255,255,.08)'; g.beginPath(); g.arc(c, c, c - 34, a0, a1); g.stroke();
  g.strokeStyle = kmh > 52 ? '#ff5a4a' : '#f2a31b'; g.beginPath(); g.arc(c, c, c - 34, a0, a0 + (a1 - a0) * Math.min(1, kmh / maxK)); g.stroke();
  g.fillStyle = '#c9ced6'; g.font = '700 20px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let k = 0; k <= maxK; k += 20) { const a = a0 + (a1 - a0) * k / maxK; g.fillText(k, c + Math.cos(a) * (c - 66), c + Math.sin(a) * (c - 66)); }
  // limita de 50
  const a5 = a0 + (a1 - a0) * .5; g.strokeStyle = '#ff5a4a'; g.lineWidth = 4; g.beginPath(); g.moveTo(c + Math.cos(a5) * (c - 50), c + Math.sin(a5) * (c - 50)); g.lineTo(c + Math.cos(a5) * (c - 18), c + Math.sin(a5) * (c - 18)); g.stroke();
  g.fillStyle = '#fff'; g.font = '900 72px system-ui'; g.fillText(Math.round(kmh), c, c + 4);
  g.font = '700 20px system-ui'; g.fillStyle = '#9aa3b2'; g.fillText('km/h', c, c + 52);
  g.font = '900 30px system-ui'; g.fillStyle = B.mode === 'R' ? '#ff7a6a' : '#79f08e'; g.fillText(B.mode === 'R' ? 'R' : 'D' + B.gear, c, c + 100);
  // turometru mic
  g.lineWidth = 6; g.strokeStyle = 'rgba(255,255,255,.1)'; g.beginPath(); g.arc(c, c, c - 104, Math.PI * .8, Math.PI * 2.2); g.stroke();
  g.strokeStyle = '#4aa8ff'; g.beginPath(); g.arc(c, c, c - 104, Math.PI * .8, Math.PI * .8 + Math.PI * 1.4 * (B.rpm / 2400)); g.stroke();
}
let mapCanvas = null, MAPX0 = -1650, MAPZ0 = -1550, MAPS = .42;
function renderMapBase() {
  const w = Math.round(3450 * MAPS), h = Math.round(2900 * MAPS);
  mapCanvas = document.createElement('canvas'); mapCanvas.width = w; mapCanvas.height = h;
  const g = mapCanvas.getContext('2d'), X = (x) => (x - MAPX0) * MAPS, Z = (z) => (z - MAPZ0) * MAPS;
  g.fillStyle = '#39432f'; g.fillRect(0, 0, w, h);
  { const [a, b, c, d] = ZONES.copou; g.fillStyle = '#4c6b37'; g.fillRect(X(a), Z(b), (c - a) * MAPS, (d - b) * MAPS); }
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = '#3c7fae'; g.lineWidth = RW * 2.2 * MAPS + 2; g.beginPath(); RIVER.forEach((p, i) => i ? g.lineTo(X(p.x), Z(p.z)) : g.moveTo(X(p.x), Z(p.z))); g.stroke();
  for (const [cs, col] of MAPRECTS) { g.fillStyle = col; g.beginPath(); cs.forEach((p, i) => i ? g.lineTo(X(p.x), Z(p.z)) : g.moveTo(X(p.x), Z(p.z))); g.closePath(); g.fill(); }
  for (const pass of [0, 1]) for (const e of edges) {
    g.strokeStyle = pass ? '#e9e4d6' : '#6e695e'; g.lineWidth = (e.hw * 2 + (pass ? 0 : 3)) * MAPS + (pass ? 1 : 3);
    g.beginPath(); g.moveTo(X(e.a.x), Z(e.a.z)); g.lineTo(X(e.b.x), Z(e.b.z)); g.stroke();
  }
  for (const n of Object.values(nodes)) if (n.cap) { g.fillStyle = '#e9e4d6'; g.beginPath(); g.arc(X(n.x), Z(n.z), RT * MAPS, 0, TAU); g.fill(); }
  g.font = '700 13px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const l of LANDMARKS) { g.fillStyle = 'rgba(0,0,0,.6)'; const tw = g.measureText(l.n).width; g.fillRect(X(l.x) - tw / 2 - 4, Z(l.z) - 9, tw + 8, 18); g.fillStyle = '#ffe9a8'; g.fillText(l.n, X(l.x), Z(l.z)); }
  g.font = '600 11px system-ui'; g.fillStyle = 'rgba(255,255,255,.55)';
  for (const k of ['TAT', 'PAC2', 'NIC', 'CUG', 'PROS', 'CUCU', 'GALATA', 'ALEX', 'SOC', 'COPN', 'EMIN', 'PPW']) { const n = nodes[k]; g.fillText(NODE_NAMES[k], X(n.x), Z(n.z) - 14); }
}
const mctx = $('mm').getContext('2d');
function drawRoute(g, X, Z, lw) {
  const L = run.leg; if (!L) return;
  g.strokeStyle = '#4dff8a'; g.lineWidth = lw; g.beginPath(); for (let i = run.prog; i < L.pts.length; i++) { const p = L.pts[i]; i === run.prog ? g.moveTo(X(p.x), Z(p.z)) : g.lineTo(X(p.x), Z(p.z)); } g.stroke();
  run.stops.forEach((st, i) => { if (i < run.idx) return; g.fillStyle = i === run.idx ? '#4dff8a' : '#ffd34d'; g.strokeStyle = '#111'; g.lineWidth = 2; g.beginPath(); g.arc(X(st.curb.x), Z(st.curb.z), i === run.idx ? 7 : 5, 0, TAU); g.fill(); g.stroke(); });
}
function drawMinimap() {
  const g = mctx, W = 420, c = W / 2, sc = 1.6; // px de minimapă pe px de hartă
  g.save(); g.clearRect(0, 0, W, W); g.beginPath(); g.arc(c, c, c, 0, TAU); g.clip();
  g.fillStyle = '#39432f'; g.fillRect(0, 0, W, W);
  g.translate(c, c + 50); g.rotate(B.h - Math.PI);
  g.save(); g.rotate(0);
  g.scale(sc, sc); g.translate(-(B.x - MAPX0) * MAPS, -(B.z - MAPZ0) * MAPS);
  g.drawImage(mapCanvas, 0, 0);
  const X = (x) => (x - MAPX0) * MAPS, Z = (z) => (z - MAPZ0) * MAPS;
  drawRoute(g, X, Z, 4 / sc);
  // semafoare apropiate
  for (const ap of APPROACH) { if (Math.abs(ap.n.x - B.x) > 260 || Math.abs(ap.n.z - B.z) > 260) continue; const st = ap.sig.state[ap.grp]; const t = ap.trim + 5.5; g.fillStyle = st === 'g' ? '#3dff7a' : st === 'y' ? '#ffd23d' : '#ff3d3d'; g.beginPath(); g.arc(X(ap.n.x + ap.d.x * t - ap.p.x * ap.e.hw / 2), Z(ap.n.z + ap.d.z * t - ap.p.z * ap.e.hw / 2), 2.2, 0, TAU); g.fill(); }
  for (const cc of cars) { if (!cc.g.visible) continue; g.fillStyle = '#cfd6df'; g.beginPath(); g.arc(X(cc.x), Z(cc.z), 1.6, 0, TAU); g.fill(); }
  g.restore();
  g.restore();
  // autobuzul (săgeata, mereu în sus)
  g.save(); g.translate(c, c + 50); g.fillStyle = '#f2a31b'; g.strokeStyle = '#111'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, -16); g.lineTo(11, 12); g.lineTo(0, 6); g.lineTo(-11, 12); g.closePath(); g.fill(); g.stroke(); g.restore();
  g.fillStyle = '#fff'; g.font = '800 22px system-ui'; g.textAlign = 'center'; { const th = B.h - Math.PI, nx = c + Math.sin(th) * (c - 24), ny = c + 50 - Math.cos(th) * (c - 24); g.fillStyle = 'rgba(0,0,0,.6)'; g.beginPath(); g.arc(nx, ny, 15, 0, TAU); g.fill(); g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText('N', nx, ny + 1); }
}
function drawBigMap() {
  const cv = $('bm'), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  const s = Math.min(W / mapCanvas.width, H / mapCanvas.height);
  g.fillStyle = '#20261c'; g.fillRect(0, 0, W, H);
  g.save(); g.translate((W - mapCanvas.width * s) / 2, (H - mapCanvas.height * s) / 2); g.scale(s, s); g.drawImage(mapCanvas, 0, 0);
  const X = (x) => (x - MAPX0) * MAPS, Z = (z) => (z - MAPZ0) * MAPS;
  if (run.line) { const S = run.stops; g.font = '700 12px system-ui'; S.forEach((st, i) => { g.fillStyle = i === run.idx ? '#4dff8a' : i < run.idx ? '#777' : '#ffd34d'; g.beginPath(); g.arc(X(st.curb.x), Z(st.curb.z), 6, 0, TAU); g.fill(); g.fillStyle = '#fff'; g.fillText(st.name, X(st.curb.x) + 8, Z(st.curb.z) - 8); }); }
  drawRoute(g, X, Z, 5);
  g.translate(X(B.x), Z(B.z)); g.rotate(Math.PI - B.h); g.fillStyle = '#f2a31b'; g.strokeStyle = '#111'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, -14); g.lineTo(9, 10); g.lineTo(0, 5); g.lineTo(-9, 10); g.closePath(); g.fill(); g.stroke();
  g.restore();
  g.fillStyle = '#fff'; g.font = '800 22px system-ui'; g.textAlign = 'left'; g.fillText('Iași · harta liniilor (M sau click ca să închizi)', 16, 32);
}
let hudT = 0, lastStreet = '';
function hudStep(dt) {
  hudT -= dt; drawGauge(); drawMinimap();
  $('iDoor').classList.toggle('on', B.door > .02); $('iLight').classList.toggle('on', B.lights); $('iPark').classList.toggle('on', B.park);
  const blink = (performance.now() % 750) < 400;
  $('iInd').classList.toggle('on', (B.ind || B.hazard) && blink); $('iInd').textContent = B.hazard ? '⚠' : B.ind > 0 ? '⬅' : B.ind < 0 ? '➡' : '↔';
  if (hudT > 0) return; hudT = .15;
  $('money').textContent = `💰 ${saved.money} lei`; $('pax').textContent = `👥 ${run.pax.length}`; $('stars').textContent = stars(run.rating);
  const st = run.stops[run.idx];
  if (st && run.leg) {
    const rem = Math.max(0, run.leg.len - run.leg.cum[run.prog]); const left = run.legTarget - run.legT;
    const cls = left < -20 ? 'late' : left < 0 ? 'late' : 'ok';
    $('next').innerHTML = `Stația următoare: <b>${st.name}</b> · ${rem > 1000 ? (rem / 1000).toFixed(1) + ' km' : Math.round(rem / 10) * 10 + ' m'}<br><span class="${cls}">${left >= 0 ? '⏱ ' + fmtT(left) + ' până la ora din program' : '⏱ întârziere ' + fmtT(-left)}</span>${run.bell ? ' · 🔔 STOP' : ''}`;
    const m = run.leg.man.find((q) => q.idx > run.prog);
    if (m) { const d = run.leg.cum[m.idx] - run.leg.cum[run.prog]; $('nav').style.display = 'flex'; $('navar').textContent = m.turn === 'dreapta' ? '➡' : m.turn === 'stânga' ? '⬅' : m.turn === 'întoarce' ? '↩' : '⬆'; $('navtx').innerHTML = `În ${Math.max(10, Math.round(d / 10) * 10)} m ${m.turn === 'înainte' ? 'mergi înainte' : m.turn === 'întoarce' ? 'întoarce în buclă' : 'virează la ' + m.turn}<br><small>${m.name}</small>`; }
    else { $('nav').style.display = 'flex'; $('navar').textContent = '🚏'; $('navtx').textContent = `Oprește în stația ${st.name}`; }
  } else { $('next').textContent = 'Cursă încheiată'; $('nav').style.display = 'none'; }
  const bl = busLane(); const s = bl ? bl.e.name : 'În afara drumului'; if (s !== lastStreet) { lastStreet = s; $('street').textContent = '📍 ' + s; }
}
const fmtT = (s) => { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

// ---------------------------------------------------------------- comenzi
let playing = false;
function toggleDoors() {
  if (!playing) return;
  if (!B.doorsOpen && Math.abs(B.v) > 1.4) { msg('Ușile nu se deschid din mers', 'bad', 1.6); return; }
  B.doorsOpen = !B.doorsOpen; hiss(); doorChime();
}
function toggleLights(v) { B.lights = v === undefined ? !B.lights : v; }
const toggleInd = (d) => { B.hazard = false; B.ind = B.ind === d ? 0 : d; B.indPeak = 0; };
addEventListener('keydown', (e) => {
  initAudio(); if (AC && AC.state === 'suspended') AC.resume();
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) { keys[e.code] = true; return; }
  keys[e.code] = true;
  if (e.code === 'Escape') { if ($('bigmap').classList.contains('show')) { $('bigmap').classList.remove('show'); return; } openMenu(); return; }
  if (!playing) return;
  if (e.code === 'KeyO' || e.code === 'KeyF') toggleDoors();
  else if (e.code === 'KeyL') toggleLights();
  else if (e.code === 'KeyQ') toggleInd(1);
  else if (e.code === 'KeyE') toggleInd(-1);
  else if (e.code === 'KeyX') { B.hazard = !B.hazard; B.ind = 0; }
  else if (e.code === 'KeyH') horn();
  else if (e.code === 'KeyP') { B.park = !B.park; }
  else if (e.code === 'KeyC') { camMode = (camMode + 1) % 4; camYaw = 0; msg(CAMS[camMode], '', 1.2); cameraStep(0, true); }
  else if (e.code === 'KeyN') setTOD((tod + 1) % 3);
  else if (e.code === 'KeyG') { setQuality((quality + 1) % 3); msg('Grafică: ' + ['Rapidă', 'Bună', 'Ultra'][quality], '', 1.2); }
  else if (e.code === 'KeyM') toggleBigMap();
});
addEventListener('keyup', (e) => { keys[e.code] = false; if (e.code === 'KeyH') hornOff(); });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; hornOff(); });
function toggleBigMap() { const el = $('bigmap'); el.classList.toggle('show'); if (el.classList.contains('show')) drawBigMap(); }
$('bigmap').addEventListener('click', toggleBigMap); $('mm').addEventListener('click', toggleBigMap);
// mouse: rotesc camera
let px0 = 0, py0 = 0;
canvas.addEventListener('pointerdown', (e) => { if (isTouch) return; dragging = true; px0 = e.clientX; py0 = e.clientY; canvas.setPointerCapture(e.pointerId); initAudio(); });
canvas.addEventListener('pointermove', (e) => { if (!dragging) return; camYaw -= (e.clientX - px0) * .006; camPitch = clamp(camPitch + (e.clientY - py0) * .004, camMode === 1 ? -.4 : .05, camMode === 1 ? .6 : 1.3); px0 = e.clientX; py0 = e.clientY; lastDrag = performance.now(); });
canvas.addEventListener('pointerup', () => { dragging = false; lastDrag = performance.now(); });
canvas.addEventListener('wheel', (e) => { camDist = clamp(camDist + e.deltaY * .02, 9, 45); }, { passive: true });
// atingere
function holdBtn(id, on, off) { const el = $(id); el.addEventListener('pointerdown', (e) => { e.preventDefault(); initAudio(); if (AC && AC.state === 'suspended') AC.resume(); el.classList.add('on'); on(); el.setPointerCapture(e.pointerId); }); const up = () => { el.classList.remove('on'); off(); }; el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); }
holdBtn('tGas', () => touch.gas = 1, () => touch.gas = 0); holdBtn('tBrk', () => touch.brk = 1, () => touch.brk = 0);
holdBtn('tL', () => touch.l = 1, () => touch.l = 0); holdBtn('tR', () => touch.r = 1, () => touch.r = 0);
$('tDoor').onclick = toggleDoors; $('tLight').onclick = () => toggleLights(); $('tIndL').onclick = () => toggleInd(1); $('tIndR').onclick = () => toggleInd(-1);
$('tCam').onclick = () => { camMode = (camMode + 1) % 4; camYaw = 0; cameraStep(0, true); }; $('tMap').onclick = toggleBigMap;
$('bHelp').onclick = () => { const h = $('help'); h.style.display = h.style.display === 'block' ? 'none' : 'block'; };
$('bMenu').onclick = () => openMenu();

// ---------------------------------------------------------------- meniu
let selLine = 0, selTraffic = 1;
function openMenu() { playing = false; $('menu').classList.add('show'); $('goBtn').textContent = run.line ? '▶ Pornește cursa (de la început)' : '▶ Pornește cursa'; if (run.line && !$('resume')) { const b = document.createElement('button'); b.id = 'resume'; b.className = 'go alt'; b.textContent = '⏵ Continuă cursa'; b.onclick = () => { $('menu').classList.remove('show'); playing = true; }; $('goBtn').after(b); } }
function buildMenu() {
  $('lines').innerHTML = LINES.map((L, i) => `<button class="lc${i === selLine ? ' sel' : ''}" data-l="${i}"><span class="no">${L.no}</span><div class="tt">${L.from} → ${L.to}</div><div class="st">${L.stops.map((s) => s[0]).join(' · ')}</div></button>`).join('');
  $('lines').querySelectorAll('.lc').forEach((b) => b.onclick = () => { selLine = +b.dataset.l; $('lines').querySelectorAll('.lc').forEach((q) => q.classList.toggle('sel', q === b)); });
  document.querySelectorAll('[data-tod]').forEach((b) => b.onclick = () => setTOD(+b.dataset.tod));
  document.querySelectorAll('[data-tr]').forEach((b) => b.onclick = () => { selTraffic = +b.dataset.tr; document.querySelectorAll('[data-tr]').forEach((q) => q.classList.toggle('sel', q === b)); });
  document.querySelectorAll('[data-tr]').forEach((q) => q.classList.toggle('sel', +q.dataset.tr === selTraffic));
  document.querySelectorAll('[data-q]').forEach((b) => b.onclick = () => setQuality(+b.dataset.q));
  $('goBtn').onclick = () => { initAudio(); if (AC && AC.state === 'suspended') AC.resume(); $('menu').classList.remove('show'); $('resume')?.remove(); begin(LINES[selLine], false, false); };
  $('endBack').onclick = () => { $('endov').classList.remove('show'); begin(run.line, !run.back, true); };
  $('endMenu').onclick = () => { $('endov').classList.remove('show'); openMenu(); };
}
function setTraffic(n) {
  const want = [14, 34, 60][n] - (quality === 0 ? 8 : 0);
  while (cars.length > want) { const c = cars.pop(); scene.remove(c.g); }
  while (cars.length < want) spawnCar(false);
  for (const c of cars) placeCar(c, false);
}
function begin(L, back, fromHere) {
  B.doorsOpen = false; B.door = 0; B.park = false; policeReset();
  startLine(L, back, fromHere);
  if (!fromHere) setTraffic(selTraffic);
  playing = true; cameraStep(0, true);
}

// ---------------------------------------------------------------- lumini autobuz
function lightsStep(time, brk) {
  const on = B.lights;
  busMats.head.emissiveIntensity = on ? 6 : .15;
  for (const sp of bus.spots) sp.intensity = on ? (nightK > .5 ? 260 : 120) : 0;
  busMats.tail.emissiveIntensity = on ? 2.2 : .1;
  busMats.brake.emissiveIntensity = (brk > .05 || (Math.abs(B.v) < .1 && B.door > 0)) ? 5 : on ? .6 : .1;
  busMats.rev.emissiveIntensity = B.mode === 'R' ? 4 : 0;
  const blink = (time % .75) < .4;
  busMats.indL.emissiveIntensity = ((B.ind > 0 || B.hazard) && blink) ? 6 : 0;
  busMats.indR.emissiveIntensity = ((B.ind < 0 || B.hazard) && blink) ? 6 : 0;
  if ((B.ind || B.hazard) && AC) { const ph = blink ? 1 : 0; if (ph !== B.lastBlink) { B.lastBlink = ph; tone(ph ? 2400 : 1800, .03, .05, 'square'); } }
  // semnalizarea se anulează singură după viraj
  if (B.ind) { const st = B.steerIn * B.ind; if (st > .45) B.indPeak = 1; else if (B.indPeak && st < .08) { B.ind = 0; B.indPeak = 0; } }
  busMats.ceil.emissiveIntensity = nightK > .3 ? 1.6 : .15;
  bus.inner.intensity = nightK > .3 ? 6 : 0;
}

// ---------------------------------------------------------------- bucla principală
let time = 0, last = performance.now(), acc = 0, sigT = 0;
const sunOff = new THREE.Vector3();
function frame() {
  requestAnimationFrame(frame);
  const now = performance.now(); let dt = Math.min(.1, (now - last) / 1000); last = now;
  step(dt);
  render();
}
function step(dt) {
  if (playing) time += dt;
  let ctl = { gas: 0, brk: 0 };
  if (playing) {
    // pași de fizică egali care acoperă exact cadrul: fără „sacadare” când rata de cadre nu e multiplu de 120 Hz
    const n = Math.min(24, Math.max(1, Math.ceil(dt * 120 - 1e-6))), h = dt / n;
    for (let i = 0; i < n; i++) ctl = physics(h);
    B.door = clamp(B.door + (B.doorsOpen ? dt : -dt) / .9, 0, 1);
    trafficStep(dt, time); policeStep(dt, time); serviceStep(dt); walkersStep(dt); rulesStep(dt); progressStep();
  }
  sigT -= dt; if (sigT <= 0) { updateSignals(time); sigT = .2; }
  syncBus(); lightsStep(time, B.brake); audioStep(ctl.gas);
  cameraStep(dt);
  hudStep(dt); chunkCull();
  arrowTex.offset.y -= dt * .9; T.water.offset.y += dt * .02; T.water.offset.x = Math.sin(time * .3) * .02;
  // umbra urmărește autobuzul (aliniată la texeli ca să nu tremure)
  const dir = sun.userData.dir || new THREE.Vector3(0, 1, 0);
  const sx = Math.round(B.x / 2) * 2, sz = Math.round(B.z / 2) * 2;
  sun.target.position.set(sx, 0, sz); sun.position.set(sx + dir.x * 400, dir.y * 400, sz + dir.z * 400);
}
function render() {
  if (composer && quality > 0) composer.render(); else renderer.render(scene, camera);
}
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); if (composer) composer.setSize(innerWidth, innerHeight); });

// ---------------------------------------------------------------- pornire
async function init() {
  setLoad(.1); await nextFrame();
  buildLandmarks(); setLoad(.25); await nextFrame();
  buildShelters();
  genBuildings(); setLoad(.5); await nextFrame();
  for (const [st, ch] of Object.entries(facG)) ch.meshes(FM[st]);
  roofFlat.meshes(M.gravel); roofTin.meshes(M.tin); shopG.meshes(M.shop, false); plainG.meshes(M.plain);
  setLoad(.62); await nextFrame();
  genTreesLamps(); buildTreesLamps(); setLoad(.75); await nextFrame();
  buildSignals(); buildBus(); buildCarGeos(); setLoad(.85); await nextFrame();
  renderMapBase();
  let q = 1; try { const v = localStorage.getItem('bussim2026q'); if (v !== null) q = +v; else if (isTouch) q = 0; } catch (e) {}
  setQuality(q); setTOD(0);
  buildMenu();
  // autobuzul stă în Piața Unirii până se alege linia
  const st = LINES[selLine].fwd[0]; const p = lanePos(st.e, st.dir, st.k, Math.max(2, st.s - 55), {});
  Object.assign(B, { x: p.x - Math.sin(p.h) * 2.6, z: p.z - Math.cos(p.h) * 2.6, h: p.h });
  setTraffic(selTraffic);
  camMode = 0; camYaw = .9; cameraStep(0, true);
  setLoad(1); await nextFrame();
  $('load').remove(); $('menu').classList.add('show');
  frame();
}
// pentru teste automate
window.__bus = { police, forceCrash: () => onCrash(6, { k: 'test' }), camOver: (p, l) => { camOverride = p ? [p, l] : null; cameraStep(0, true); }, cam: camera, setCam: (y, p, d) => { camYaw = y; camPitch = p; camDist = d; cameraStep(0, true); }, info: () => ({ ...renderer.info.render, trees: TREES.length, lamps: LAMPS.length, bld: MAPRECTS.length }), B, run, LINES, nodes, edges, cars, stops: ALLSTOPS, begin: (i, back) => begin(LINES[i], !!back, false), physics, step: (dt) => step(dt), render, setTOD, setQuality, camera: (m) => { camMode = m; cameraStep(0, true); }, keys, scene, toggleDoors, OBST, bridges };
init().catch((e) => { console.error(e); $('load').innerHTML = '<div>Eroare la încărcare: ' + e.message + '</div>'; });
