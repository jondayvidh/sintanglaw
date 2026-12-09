import { BLOCKS, CONTEXT_BLOCKS, COURT_LAYOUT, IMAGE_HEIGHT, IMAGE_WIDTH, M, MAIN_CAMPUS_POLY, METERS_PER_PX, OFF_CAMPUS_IDS, PEDESTRIAN_LINKS, SITE_OFFSETS, SPECIAL_R, STREET_WALL, TREE_DATA, WORLD_H, WORLD_W, applySiteOffset, campusLocations, categoryOf, locById, pxToM } from "./locations.js";
import { matches, state } from "./appState.js";
import { dom, reduceMotion, showToast } from "./dom.js";

let ready = false;
let renderer, scene, camera, controls, pathGroup;
let fly = null;
let lastFrame = 0;
let hoverId = null;
let previewId = null;
let tipId = null, tipW = 0, tipH = 0;
let hoverLostAt = 0;
let dragging = false;
let homeLocked = false;
let campusPts = null;
let overlapFrame = 0;
let MAX_ANISO = 4;
let sun, sunDirV, shadowLocal = false;
const pins = new Map();

const pickables = [];

const pathTextures = [];

const keys = new Set();

const pointer = { x: 0, y: 0, moved: false, downX: 0, downY: 0, inside: false };

const MIN_ZOOM_DISTANCE = 8;
const MAX_ZOOM_DISTANCE = 230;
const ZOOM_STEP = 1.6;
const PATH_COLORS = [0xffffff, 0xd5d9df, 0xa4abb5];

const HOVER_GRACE = 90;
const TOUCH_SLOP = 26;
const VIEW_GAP = 12;

// One default Orbit composition, art-directed per viewport shape. Landscape looks at the campus from the south-south-west, so the long
// axis of the campus runs across the screen with the Oval in front, the academic spine behind it and the low sun over the camera's
// shoulder. Portrait turns to look in from the entrance along that axis so the campus fills the tall frame. Both are fitted to the
// space left free by the interface (see safeViewport).
const ORBIT_VIEW = {
  wide: { azimuth: -18, elevation: 35, fillX: 0.9, fillY: 0.9 },
  portrait: { azimuth: 104, elevation: 44, fillX: 0.94, fillY: 0.94 },
  maxDistance: MAX_ZOOM_DISTANCE * 0.98
};

function toWorld(c) {
  return new THREE.Vector3((c.x / IMAGE_WIDTH - 0.5) * WORLD_W, 0, (c.y / IMAGE_HEIGHT - 0.5) * WORLD_H);
}

function groundWorldPoint(px, py, y = 0) {
  return new THREE.Vector3((px / IMAGE_WIDTH - 0.5) * WORLD_W, y, (py / IMAGE_HEIGHT - 0.5) * WORLD_H);
}

function seeded(seed) {
  let t = seed >>> 0;
  return () => { t += 0x6d2b79f5; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
}

const inPart = (pt, x, z, margin = 0) => {
  const a = (pt.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), dx = x - pt.cx, dz = z - pt.cz;
  return Math.abs(dx * c + dz * s) <= pt.w / 2 + margin && Math.abs(-dx * s + dz * c) <= pt.d / 2 + margin;
};

function makeProceduralGrassTexture(repeatX = 11, repeatY = 6) {
  const S = 512, extent = S * 3, tile = document.createElement("canvas");
  tile.width = tile.height = extent;
  const g = tile.getContext("2d"), rnd = seeded(7319);
  g.fillStyle = "#626d4e";
  g.fillRect(0, 0, extent, extent);

  for (let i = 0; i < 180; i++) {
    const x = S + rnd() * S, y = S + rnd() * S, r = 18 + rnd() * 88;
    const shade = rnd() < 0.52 ? [38, 55, 31] : [157, 151, 105];
    const a = 0.025 + rnd() * 0.055;
    for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) {
      const px = x + dx, py = y + dy;
      const grad = g.createRadialGradient(px, py, 0, px, py, r);
      grad.addColorStop(0, `rgba(${shade[0]},${shade[1]},${shade[2]},${a})`);
      grad.addColorStop(1, `rgba(${shade[0]},${shade[1]},${shade[2]},0)`);
      g.fillStyle = grad;
      g.fillRect(px - r, py - r, r * 2, r * 2);
    }
  }

  for (let i = 0; i < 15500; i++) {
    const x = S + rnd() * S, y = S + rnd() * S, len = 1 + rnd() * 3.2;
    const color = rnd() < 0.58 ? `rgba(177,174,124,${0.035 + rnd() * 0.09})` : `rgba(29,43,25,${0.035 + rnd() * 0.09})`;
    const lineWidth = 0.45 + rnd() * 0.65, tilt = (rnd() - 0.5) * 1.8;
    for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) {
      g.strokeStyle = color;
      g.lineWidth = lineWidth;
      g.beginPath(); g.moveTo(x + dx, y + dy); g.lineTo(x + dx + tilt, y + dy - len); g.stroke();
    }
  }

  const c = document.createElement("canvas");
  c.width = c.height = S;
  c.getContext("2d").drawImage(tile, S, S, S, S, 0, 0, S, S);
  const t = toTex(c);
  t.repeat.set(repeatX, repeatY);
  t.anisotropy = MAX_ANISO;
  return t;
}

function makeGroundPatchTexture() {
  const c = cvs(1024, 560), g = c.getContext("2d"), rnd = seeded(913);
  [["58,84,36", 0.34, 70, 150], ["182,160,96", 0.26, 60, 130], ["126,156,76", 0.2, 50, 120]].forEach(([rgb, a, n, rMax]) => {
    for (let i = 0; i < n; i++) {
      const x = rnd() * c.width, y = rnd() * c.height, r = 40 + rnd() * rMax, gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, `rgba(${rgb},${a * (0.5 + rnd() * 0.5)})`); gr.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = gr; g.save(); g.translate(x, y); g.scale(1, 0.62); g.translate(-x, -y); g.fillRect(x - r, y - r, r * 2, r * 2); g.restore();
    }
  });
  const t = new THREE.CanvasTexture(c);
  t.encoding = THREE.sRGBEncoding; t.anisotropy = MAX_ANISO;
  return t;
}

function makeCourtTexture(isTennis = false) {
  const c = document.createElement("canvas");
  c.width = 512; c.height = 256;
  const g = c.getContext("2d");
  g.fillStyle = isTennis ? "#557b68" : "#456b7c";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "rgba(226,232,221,0.045)";
  g.fillRect(8, 8, 248, 240);
  g.strokeStyle = "rgba(244,241,226,0.9)";
  g.lineWidth = 3;
  g.strokeRect(16, 16, 480, 224);
  if (isTennis) {
    g.beginPath(); g.moveTo(256, 16); g.lineTo(256, 240); g.stroke();
    g.beginPath(); g.moveTo(108, 16); g.lineTo(108, 240); g.moveTo(404, 16); g.lineTo(404, 240); g.stroke();
    g.beginPath(); g.moveTo(108, 76); g.lineTo(404, 76); g.moveTo(108, 180); g.lineTo(404, 180); g.stroke();
  } else {
    g.beginPath(); g.moveTo(256, 16); g.lineTo(256, 240); g.stroke();
    g.beginPath(); g.arc(256, 128, 34, 0, Math.PI * 2); g.stroke();
    [88, 424].forEach((x) => {
      g.strokeRect(x - 44, 64, 88, 128);
      g.beginPath(); g.arc(x, 128, 27, -Math.PI / 2, Math.PI / 2); g.stroke();
      g.beginPath(); g.arc(x, 128, 27, Math.PI / 2, Math.PI * 1.5); g.stroke();
    });
  }
  const texture = new THREE.CanvasTexture(c);
  texture.encoding = THREE.sRGBEncoding;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = MAX_ANISO;
  return texture;
}

function makeDashTexture() {
  const c = document.createElement("canvas");
  c.width = 64; c.height = 16;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.beginPath();
  g.moveTo(6, 3); g.lineTo(40, 3); g.lineTo(52, 8); g.lineTo(40, 13); g.lineTo(6, 13); g.lineTo(14, 8);
  g.closePath(); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

const FACADE = {
  balcony:   { tw: 4.2, th: 3.4, wall: "#d7dadd", win: "balcony", frame: "#3f454c", glass: "#27323b", accent: "#eef0f2", rail: "#59606a" },
  redlab:    { tw: 3.2, th: 3.4, wall: "#8d949c", win: "punched", frame: "#eef0f2", glass: "#2a3640", accent: "#eef0f2", ww: 0.62, wh: 0.5 },
  whitemod:  { tw: 4.0, th: 3.5, wall: "#e9ecef", win: "ribbon", frame: "#454c54", glass: "#2f3b45", accent: "#cfd4d9" },
  terracotta:{ tw: 4.0, th: 3.4, wall: "#d9dde1", win: "ribbon", frame: "#383c41", glass: "#2b343c", band: "#7b838c", accent: "#e6e9ec" },
  colonial:  { tw: 3.6, th: 3.4, wall: "#e1e4e7", win: "shutter", frame: "#f3f5f6", glass: "#33414a", accent: "#f3f5f6" },
  greypunch: { tw: 3.4, th: 3.3, wall: "#c3c8cd", win: "punched", frame: "#383d42", glass: "#2d3943", accent: "#8f969d", ww: 0.55, wh: 0.5 },
  pinkhouse: { tw: 3.6, th: 3.4, wall: "#b9bec4", win: "punched", frame: "#f1f3f4", glass: "#2e3a43", accent: "#f1f3f4", ww: 0.5, wh: 0.55 },
  cream:     { tw: 3.8, th: 3.4, wall: "#e3e6e9", win: "ribbon", frame: "#4a5057", glass: "#2d3944", accent: "#f2f4f5" },
  louver:    { tw: 3.6, th: 3.4, wall: "#dfe3e6", win: "louver", frame: "#4e575f", glass: "#3a4852", accent: "#eff1f3" },
  brick:     { tw: 3.0, th: 3.2, wall: "#8a9097", win: "punched", frame: "#2b2f33", glass: "#2c3a42", accent: "#cfd3d7", ww: 0.5, wh: 0.6 },
  shop:      { tw: 3.0, th: 3.4, wall: "#d3d7db", win: "shopfront", frame: "#23262a", glass: "#394852", accent: "#f1f3f4" },
  heritage:  { tw: 3.4, th: 3.3, wall: "#c8ccd0", win: "capiz", frame: "#3e434a", glass: "#cfd4d8", accent: "#e8ebed" },
  esrc:      { tw: 4.5, th: 3.6, wall: "#aeb3b8", win: "steelframe", frame: "#4a5057", glass: "#2c3a43", accent: "#4a5057" },
  orange:    { tw: 3.6, th: 3.4, wall: "#c3c9ce", win: "ribbon", frame: "#2c343a", glass: "#2b3c46", accent: "#e6e9ec" },
  kubo:      { tw: 2.0, th: 2.4, wall: "#9ea5ab", win: "kubo", frame: "#3b4348", glass: "#2c363c", accent: "#b8bec3" },
  whitehall: { tw: 5.0, th: 4.0, wall: "#e4e7ea", win: "blank", frame: "#868c93", glass: "#3a464e", accent: "#cfd3d7" },
  whitered:  { tw: 3.8, th: 3.4, wall: "#eceff1", win: "whitered", frame: "#40474f", glass: "#2c3944", accent: "#40474f" },
  awning:    { tw: 3.6, th: 3.3, wall: "#a7acb2", win: "awning", frame: "#353c43", glass: "#2d3942", accent: "#4a525a" },
  condo:     { tw: 3.3, th: 3.2, wall: "#cdd1d5", win: "punched", frame: "#383d42", glass: "#2d3943", accent: "#5c636b", ww: 0.5, wh: 0.48 },
  ctxA:      { tw: 3.4, th: 3.3, wall: "#9aa1a8", win: "punched", frame: "#2e343a", glass: "#2d3943", accent: "#b3b9bf", ww: 0.5, wh: 0.5 },
  ctxB:      { tw: 4.0, th: 3.5, wall: "#adb3b9", win: "ribbon", frame: "#3a4046", glass: "#2f3b45", accent: "#c5cad0" },
  ctxC:      { tw: 3.6, th: 3.4, wall: "#8b9299", win: "louver", frame: "#2c3238", glass: "#33444d", accent: "#aab0b6" },
};

const TEX = {};

const cvs = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };

function toTex(c, srgb = true, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.encoding = THREE.sRGBEncoding;
  t.anisotropy = MAX_ANISO;
  return t;
}

function speckle(g, w, h, rnd, n, a, light = false) {
  for (let i = 0; i < n; i++) { const v = rnd() * 255 | 0; g.fillStyle = light ? `rgba(255,255,255,${a * rnd()})` : `rgba(${v * 0.3 | 0},${v * 0.3 | 0},${v * 0.3 | 0},${a * rnd()})`; g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2); }
}

function stains(g, w, h, rnd, n, a) {
  for (let i = 0; i < n; i++) { const x = rnd() * w, len = h * (0.2 + rnd() * 0.6), gr = g.createLinearGradient(0, 0, 0, len); gr.addColorStop(0, `rgba(30,25,20,${a})`); gr.addColorStop(1, "rgba(30,25,20,0)"); g.fillStyle = gr; g.save(); g.translate(x, rnd() * h * 0.4); g.fillRect(0, 0, 1 + rnd() * 3, len); g.restore(); }
}

function triCanvas(W, H, base, bump0, rough0) {
  const cm = cvs(W, H), cb = cvs(W, H), cr = cvs(W, H), m = cm.getContext("2d"), bm = cb.getContext("2d"), rm = cr.getContext("2d");
  const R = (x, y, w, h, col, bump, rough) => {
    m.fillStyle = col; m.fillRect(x, y, w, h);
    if (bump != null) { bm.fillStyle = `rgb(${bump},${bump},${bump})`; bm.fillRect(x, y, w, h); }
    if (rough != null) { rm.fillStyle = `rgb(0,${rough},0)`; rm.fillRect(x, y, w, h); }
  };
  R(0, 0, W, H, base, bump0, rough0);
  return { cm, cb, cr, m, bm, rm, R };
}

function pack(T) { return { map: toTex(T.cm), bump: toTex(T.cb, false), rough: toTex(T.cr, false) }; }

function facadeTex(name) {
  if (TEX["f:" + name]) return TEX["f:" + name];
  const st = FACADE[name], PPM = 64, W = Math.round(st.tw * PPM), H = Math.round(st.th * PPM);
  const T = triCanvas(W, H, st.wall, 128, 222), { m, bm, rm, R } = T, rnd = seeded(name.split("").reduce((a, c) => a + c.charCodeAt(0), 7));
  const glass = (x, y, w, h) => {
    const gr = m.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, "#8397a8"); gr.addColorStop(0.35, st.glass); gr.addColorStop(1, "#1b242b");
    m.fillStyle = gr; m.fillRect(x, y, w, h);
    bm.fillStyle = "rgb(30,30,30)"; bm.fillRect(x, y, w, h);
    rm.fillStyle = "rgb(0,38,0)"; rm.fillRect(x, y, w, h);
  };
  const win = (x, y, w, h, mull = 1) => {
    R(x - 4, y - 4, w + 8, h + 8, st.frame, 200, 150); glass(x, y, w, h);
    for (let i = 1; i <= mull; i++) R(x + (w * i) / (mull + 1) - 1.5, y, 3, h, st.frame, 205, 150);
    R(x - 6, y + h + 4, w + 12, 5, st.accent || "#ddd", 235, 215);
    const sg = m.createLinearGradient(0, y + h + 9, 0, y + h + 9 + 24); sg.addColorStop(0, "rgba(30,34,40,0.22)"); sg.addColorStop(1, "rgba(30,34,40,0)"); m.fillStyle = sg; m.fillRect(x, y + h + 9, w, 24);
  };
  const kind = st.win;
  if (kind === "punched" || kind === "louver" || kind === "awning") {
    const ww = (st.ww || 0.46) * W, wh = (st.wh || 0.5) * H, x = (W - ww) / 2, y = H * 0.2;
    win(x, y, ww, wh, kind === "louver" ? 0 : 1);
    if (kind === "louver") for (let k = 0; k < 9; k++) R(x, y + 4 + (k * (wh - 8)) / 9, ww, 3, st.frame, 215, 140);
    if (kind === "awning") R(x - 8, y - 16, ww + 16, 13, st.accent, 215, 160);
  } else if (kind === "ribbon" || kind === "whitered") {
    const y = H * 0.27, h = H * 0.44, pier = W * 0.06;
    if (st.band) R(0, H * 0.82, W, H * 0.16, st.band, 150, 200);
    R(pier, y - 5, W - 2 * pier, h + 10, st.frame, 200, 150);
    glass(pier + 4, y, W - 2 * pier - 8, h);
    for (let k = 1; k < 3; k++) R(pier + ((W - 2 * pier) * k) / 3 - 1.5, y, 3, h, st.frame, 205, 150);
    if (kind === "ribbon") R(0, y + h + 6, W, 5, st.accent, 230, 215);
  } else if (kind === "balcony") {
    const x = W * 0.2, w = W * 0.6, y = H * 0.1, h = H * 0.58;
    R(x - 5, y - 5, w + 10, h + 10, st.frame, 200, 150); glass(x, y, w, h); R(x + w / 2 - 2, y, 4, h, st.frame, 205, 150);
    R(0, H * 0.7, W, H * 0.27, st.rail, 168, 150);
    for (let k = 0; k < 22; k++) R((W * (k + 0.5)) / 22 - 1, H * 0.7, 2, H * 0.27, "#4a515a", 210, 140);
    R(0, H * 0.67, W, 5, st.accent, 230, 210);
    R(0, H * 0.97, W, H * 0.03, st.accent, 235, 215);
  } else if (kind === "shutter") {
    const ww = W * 0.34, wh = H * 0.52, x = (W - ww) / 2, y = H * 0.18;
    win(x, y, ww, wh, 1);
    [x - ww * 0.52, x + ww * 1.02].forEach((sx) => { R(sx, y - 2, ww * 0.5, wh + 4, st.frame, 190, 190); for (let k = 0; k < 14; k++) R(sx + 2, y + (k * wh) / 14, ww * 0.5 - 4, 2, "#d5d9dd", 120, 200); });
  } else if (kind === "shopfront") {
    R(W * 0.05, H * 0.12, W * 0.9, H * 0.72, st.frame, 200, 150); glass(W * 0.07, H * 0.14, W * 0.86, H * 0.68);
    R(W * 0.48, H * 0.14, 4, H * 0.68, st.frame, 205, 150); R(0, H * 0.02, W, H * 0.09, st.accent, 215, 200);
  } else if (kind === "capiz") {
    R(0, H * 0.64, W, H * 0.36, "#9aa1a8", 150, 200);
    R(W * 0.06, H * 0.14, W * 0.88, H * 0.44, st.frame, 195, 190);
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) R(W * 0.08 + i * (W * 0.84) / 6, H * 0.16 + j * (H * 0.4) / 3, (W * 0.84) / 6 - 4, (H * 0.4) / 3 - 4, st.glass, 110, 70);
  } else if (kind === "steelframe") {
    for (let k = 0; k < 4; k++) R(0, (k * H) / 4, W, 6, st.frame, 205, 110);
    for (let k = 0; k <= 3; k++) R((k * W) / 3 - 3, 0, 6, H, st.frame, 205, 110);
    R(W * 0.06, H * 0.28, W * 0.38, H * 0.42, st.glass, 30, 38); R(W * 0.56, H * 0.28, W * 0.38, H * 0.42, st.glass, 30, 38);
  } else if (kind === "kubo") {
    for (let k = 0; k < 20; k++) R((k * W) / 20, 0, 1.5, H, "#59636b", 90, 200);
    R(W * 0.3, H * 0.28, W * 0.4, H * 0.42, st.frame, 190, 190); R(W * 0.34, H * 0.32, W * 0.32, H * 0.34, st.glass, 110, 100);
  } else if (kind === "blank") {
    for (let k = 1; k < 4; k++) R((k * W) / 4 - 1, 0, 2, H, "#b3b8bd", 100, 230);
    R(0, H * 0.96, W, H * 0.04, st.accent, 220, 220);
  }
  if (name === "terracotta") R(0, 0, W, 6, st.band, 150, 200);
  stains(m, W, H, rnd, 5, 0.1); speckle(m, W, H, rnd, 500, 0.12); speckle(m, W, H, rnd, 200, 0.05, true);
  return (TEX["f:" + name] = pack(T));
}

function roofTex(kind) {
  if (TEX["r:" + kind]) return TEX["r:" + kind];
  const S = 128, rnd = seeded(kind.length * 977 + kind.charCodeAt(0));
  const cfg = { maroon: ["#7d8186", "#979ca1", "#5f6368", "rib"], pinkred: ["#8b8f94", "#a5a9ae", "#6c7075", "rib"], redtrim: ["#767a80", "#90949a", "#585c62", "rib"], steel: ["#9aa0a3", "#b6bcbf", "#7b8184", "rib"],
    clay: ["#7a8087", "#939aa1", "#585e65", "tile"], thatch: ["#4a4e54", "#686d74", "#2c2f34", "thatch"], tent: ["#dcdad4", "#f1efe9", "#9b9a95", "tent"] }[kind];
  const T = triCanvas(S, S, cfg[0], 128, 175), { m, bm, R } = T;
  if (cfg[3] === "rib") for (let k = 0; k < 8; k++) { const x = (k * S) / 8; R(x, 0, S / 16, S, cfg[1], 205, 130); R(x + S / 16, 0, S / 24, S, cfg[2], 60, 190); }
  if (cfg[3] === "tile") for (let r = 0; r < 8; r++) for (let c = 0; c < 6; c++) { const x = c * (S / 6) + (r % 2) * (S / 12), y = r * (S / 8); R(x + 1, y + 1, S / 6 - 2, S / 8 - 2, rnd() < 0.5 ? cfg[0] : cfg[1], 170 + rnd() * 30, 170); R(x, y + S / 8 - 3, S / 6, 3, cfg[2], 40, 200); }
  if (cfg[3] === "thatch") for (let k = 0; k < 420; k++) { const x = rnd() * S; m.strokeStyle = rnd() < 0.5 ? cfg[1] : cfg[2]; m.globalAlpha = 0.6; m.lineWidth = 1 + rnd() * 1.5; m.beginPath(); m.moveTo(x, 0); m.lineTo(x + (rnd() - 0.5) * 8, S); m.stroke(); bm.strokeStyle = rnd() < 0.5 ? "#d0d0d0" : "#303030"; bm.lineWidth = 1.5; bm.globalAlpha = 0.6; bm.beginPath(); bm.moveTo(x, 0); bm.lineTo(x, S); bm.stroke(); }
  if (cfg[3] === "tent") for (let k = 0; k < 8; k++) { const x = (k * S) / 8; R(x, 0, 3, S, cfg[2], 80, 190); }
  m.globalAlpha = 1; bm.globalAlpha = 1;
  speckle(m, S, S, rnd, 160, 0.1); stains(m, S, S, rnd, 3, 0.12);
  return (TEX["r:" + kind] = pack(T));
}

function surfTex(name) {
  if (TEX["s:" + name]) return TEX["s:" + name];
  const S = 256, rnd = seeded(name.length * 313 + name.charCodeAt(1) * 17);
  const P = {
    concrete: ["#b4b8bd", 225, 900], pavement: ["#a7abb0", 238, 1200], track: ["#585e66", 220, 900], trackMark: ["#a4abb4", 205, 240], concreteWhite: ["#dbdee1", 215, 600], plinth: ["#686d74", 230, 900], trim: ["#e6e8eb", 215, 400], canopy: ["#cdd1d5", 215, 500], column: ["#cacdd1", 215, 400],
    columnred: ["#3a3f46", 200, 300], slab: ["#d7dade", 215, 400], ceiling: ["#8b9096", 235, 500], soffit: ["#b3b7bc", 235, 500], roofflat: ["#6b6f75", 240, 1800], stagefloor: ["#8a857c", 220, 700],
    stepconcrete: ["#a9a69f", 225, 700], seat: ["#52667a", 160, 500], coping: ["#cfcbc2", 200, 400], curb: ["#a7a49c", 230, 700], tower: ["#9b9a95", 235, 1100], obelisk: ["#ecebe5", 210, 200],
    muralwall: ["#7d848c", 225, 700], wallred: ["#4a515a", 220, 600], pylon: ["#e3e0d6", 190, 300], signplate: ["#4a4034", 150, 200], wood: ["#6f747b", 215, 500], darkstone: ["#3b3b39", 215, 600],
    stone: ["#8d8a80", 225, 1200], tile: ["#6f7e8a", 120, 300], deckpink: ["#8d939a", 200, 600], courtred: ["#4d555e", 215, 700], pavers: ["#9ba0a6", 215, 600], brick: ["#8a9097", 215, 400],
    backboard: ["#f2f2ee", 150, 100], metal: ["#8d9296", 120, 200], solar: ["#1b2a4a", 90, 100], rail: ["#59606a", 190, 200], whitefence: ["#f0eee8", 190, 100], door: ["#18222a", 70, 0], glassdoor: ["#18222a", 70, 0],
    skyglass: ["#1d2d38", 60, 0], water: ["#5fb6c0", 40, 0], void: ["#1c2125", 240, 0], relief: ["#3a3832", 170, 500],
    asphalt: ["#454548", 236, 1800], roadline: ["#e8eaed", 200, 100], roadyellow: ["#c9cdd2", 200, 100],
  }[name] || ["#b0aca3", 225, 500];
  const SW = name === "signplate" ? 520 : S, SH = name === "signplate" ? 180 : S;
  const T = triCanvas(SW, SH, P[0], 128, P[1]), { m, bm, R } = T;
  if (name === "brick") for (let r = 0; r < 16; r++) for (let c = 0; c < 16; c++) { const horiz = (r + c) % 2 === 0, x = c * 16, y = r * 16; m.fillStyle = ["#8a9097", "#7d848b", "#979ea5", "#838990"][(rnd() * 4) | 0]; if (horiz) { m.fillRect(x + 1, y + 1, 14, 6); m.fillRect(x + 1, y + 9, 14, 6); } else { m.fillRect(x + 1, y + 1, 6, 14); m.fillRect(x + 9, y + 1, 6, 14); } }
  if (name === "pavers" || name === "deckpink" || name === "tile" || name === "stepconcrete") { const n = name === "tile" ? 16 : 8, s = S / n; m.strokeStyle = name === "tile" ? "rgba(220,235,240,.5)" : "rgba(60,50,45,.35)"; m.lineWidth = 1.5; for (let k = 0; k <= n; k++) { m.beginPath(); m.moveTo(k * s, 0); m.lineTo(k * s, S); m.stroke(); m.beginPath(); m.moveTo(0, k * s); m.lineTo(S, k * s); m.stroke(); bm.strokeStyle = "#555"; bm.lineWidth = 2; bm.beginPath(); bm.moveTo(k * s, 0); bm.lineTo(k * s, S); bm.stroke(); bm.beginPath(); bm.moveTo(0, k * s); bm.lineTo(S, k * s); bm.stroke(); } }
  if (name === "stone") for (let r = 0; r < 8; r++) for (let c = 0; c < 4; c++) { const x = c * 64 + (r % 2) * 32, y = r * 32; m.strokeStyle = "rgba(40,36,30,.55)"; m.lineWidth = 2; m.strokeRect(x, y, 64, 32); bm.strokeStyle = "#444"; bm.lineWidth = 3; bm.strokeRect(x, y, 64, 32); }
  if (name === "seat") for (let k = 0; k < 16; k++) R(0, k * 16 + 12, S, 3, "#3b4c5c", 90, 190);
  if (name === "relief") for (let k = 0; k < 60; k++) { m.strokeStyle = rnd() < 0.5 ? "#8d9096" : "#26241f"; m.lineWidth = 2 + rnd() * 5; m.beginPath(); m.moveTo(rnd() * S, rnd() * S); m.bezierCurveTo(rnd() * S, rnd() * S, rnd() * S, rnd() * S, rnd() * S, rnd() * S); m.stroke(); bm.strokeStyle = rnd() < 0.5 ? "#e0e0e0" : "#202020"; bm.lineWidth = 3 + rnd() * 5; bm.beginPath(); bm.moveTo(rnd() * S, rnd() * S); bm.bezierCurveTo(rnd() * S, rnd() * S, rnd() * S, rnd() * S, rnd() * S, rnd() * S); bm.stroke(); }
  if (name === "wallred") { R(0, 0, S, S * 0.2, "#eef0f2", 160, 220); R(0, S * 0.2, S, 4, "#3a3f46", 100, 220); }
  if (name === "tower") stains(m, S, S, rnd, 22, 0.22);
  if (name === "courtred") { m.strokeStyle = "rgba(255,255,255,.7)"; m.lineWidth = 3; m.strokeRect(14, 14, S - 28, S - 28); }
  if (name === "solar") { m.strokeStyle = "#5d7aa8"; m.lineWidth = 1; for (let k = 0; k <= 6; k++) { m.beginPath(); m.moveTo((k * S) / 6, 0); m.lineTo((k * S) / 6, S); m.stroke(); m.beginPath(); m.moveTo(0, (k * S) / 6); m.lineTo(S, (k * S) / 6); m.stroke(); } }
  if (name === "signplate") { m.fillStyle = "#e4e7ea"; m.textAlign = "center"; m.font = "800 62px Georgia, serif"; m.fillText("P.U.P. LINEAR PARK", SW / 2, SH / 2 - 8); m.font = "700 42px Georgia, serif"; m.fillText("2009", SW / 2, SH / 2 + 54); }
  speckle(m, SW, SH, rnd, P[2], 0.14); if (P[2] > 300) speckle(m, SW, SH, rnd, P[2] / 3, 0.06, true);
  return (TEX["s:" + name] = pack(T));
}

function letterTex(letter) {
  if (TEX["l:" + letter]) return TEX["l:" + letter];
  const T = triCanvas(128, 256, "#e3e0d6", 128, 190), { m, bm } = T, rnd = seeded(letter.charCodeAt(0));
  speckle(m, 128, 256, rnd, 500, 0.1); stains(m, 128, 256, rnd, 6, 0.14);
  m.fillStyle = "#2b2a28"; m.font = "700 86px Georgia, 'Times New Roman', serif"; m.textAlign = "center"; m.textBaseline = "middle"; m.fillText(letter, 64, 70);
  bm.fillStyle = "#101010"; bm.font = m.font; bm.textAlign = "center"; bm.textBaseline = "middle"; bm.fillText(letter, 64, 70);
  return (TEX["l:" + letter] = pack(T));
}

function fenceTex() {
  if (TEX.fence) return TEX.fence;
  const c = cvs(64, 64), g = c.getContext("2d"); g.strokeStyle = "rgba(150,155,158,0.95)"; g.lineWidth = 1.6;
  for (let k = -64; k < 128; k += 8) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k + 64, 64); g.stroke(); g.beginPath(); g.moveTo(k + 64, 0); g.lineTo(k, 64); g.stroke(); }
  return (TEX.fence = toTex(c, true));
}

FACADE.stone = { tw: 3.8, th: 4.4, wall: "#cfd2d6", win: "punched", frame: "#4a4f56", glass: "#2c353b", accent: "#e4e6e9", ww: 0.42, wh: 0.62 };

const ENV_INT = 0.55;

const GLASSY = new Set(["door", "glassdoor", "skyglass", "water"]);

function makeMaterial(key) {
  const [kind, arg] = key.split(":");
  const std = (o) => new THREE.MeshStandardMaterial({ vertexColors: true, envMapIntensity: ENV_INT, ...o });
  if (kind === "wall") { const t = facadeTex(arg); return std({ map: t.map, bumpMap: t.bump, bumpScale: 2.2, roughnessMap: t.rough, roughness: 1, metalness: 0 }); }
  if (kind === "roof") { const t = roofTex(arg), metal = arg === "maroon" || arg === "pinkred" || arg === "redtrim" || arg === "steel"; return std({ map: t.map, bumpMap: t.bump, bumpScale: arg === "thatch" ? 3 : 2, roughnessMap: t.rough, roughness: 1, metalness: metal ? 0.35 : 0.0, side: THREE.DoubleSide }); }
  if (kind === "pier" || kind === "parapet") return std({ color: arg, roughness: 0.82, metalness: 0 });
  if (kind === "pylonP" || kind === "pylonU") { const t = letterTex(kind === "pylonU" ? "U" : "P"); return std({ map: t.map, bumpMap: t.bump, bumpScale: 2, roughness: 0.8, metalness: 0 }); }
  if (key === "fence") return new THREE.MeshStandardMaterial({ map: fenceTex(), transparent: true, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.4, vertexColors: true });
  if (key === "water") return new THREE.MeshStandardMaterial({ color: 0x5fb6c0, transparent: true, opacity: 0.82, roughness: 0.05, metalness: 0.05, envMapIntensity: 1.5, vertexColors: true });
  const t = surfTex(key);
  const glassy = GLASSY.has(key);
  return std({ map: t.map, bumpMap: t.bump, bumpScale: key === "stone" || key === "relief" || key === "brick" ? 3 : 1.6, roughnessMap: t.rough, roughness: 1, metalness: key === "metal" || key === "solar" ? 0.55 : glassy ? 0.35 : 0, envMapIntensity: glassy ? 1.3 : ENV_INT });
}

const MAT_CACHE = {};

const materialFor = (key) => MAT_CACHE[key] || (MAT_CACHE[key] = makeMaterial(key));

function addWhiteVertexColors(geometry) {
  const count = geometry.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  colors.fill(1);
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

class MeshBuilder {
  constructor() { this.g = {}; this.place(0, 0, 0); }
  place(x, z, deg) { const a = (deg * Math.PI) / 180; this.ox = x; this.oz = z; this.c = Math.cos(a); this.s = Math.sin(a); return this; }
  _w(lx, lz) { return [this.ox + lx * this.c - lz * this.s, this.oz + lx * this.s + lz * this.c]; }
  _grp(k) { return this.g[k] || (this.g[k] = { p: [], n: [], u: [], c: [], i: [] }); }
  quad(key, a, b, c, d, uv, col) {
    const G = this._grp(key), base = G.p.length / 3;
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ad = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let n = [ab[1] * ad[2] - ab[2] * ad[1], ab[2] * ad[0] - ab[0] * ad[2], ab[0] * ad[1] - ab[1] * ad[0]];
    const l = Math.hypot(n[0], n[1], n[2]);
    if (l < 1e-9) return;
    n = [n[0] / l, n[1] / l, n[2] / l];
    const nx = n[0] * this.c - n[2] * this.s, nz = n[0] * this.s + n[2] * this.c;
    [a, b, c, d].forEach((v, k) => {
      const w = this._w(v[0], v[2]);
      G.p.push(w[0], v[1], w[1]); G.n.push(nx, n[1], nz);
      G.u.push(uv[k][0], uv[k][1]);
      const cc = Array.isArray(col) ? col[k] : [col ?? 1, col ?? 1, col ?? 1];
      G.c.push(cc[0], cc[1], cc[2]);
    });
    G.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  tri(key, a, b, c, uv, col) { this.quad(key, a, b, c, c, [uv[0], uv[1], uv[2], uv[2]], col); this._dropDegenerate(key); }
  _dropDegenerate(key) { const G = this.g[key]; if (!G) return; G.i.length -= 3; }
  wall(key, x0, z0, x1, z1, y0, y1, tw, th, o = {}) {
    const len = Math.hypot(x1 - x0, z1 - z0), uo = (o.uo || 0) / tw, u1 = uo + len / tw;
    const ao = o.ao ?? 0.74, band = Math.min(2.5, y1 - y0);
    const rows = ao < 1 && y1 - y0 > 0.01 ? [[y0, y0 + band, ao, 1], [y0 + band, y1, 1, 1]] : [[y0, y1, 1, 1]];
    rows.forEach(([ya, yb, ca, cb]) => {
      if (yb - ya < 1e-4) return;
      this.quad(key, [x0, ya, z0], [x1, ya, z1], [x1, yb, z1], [x0, yb, z0],
        [[uo, (ya - y0) / th + (o.vo || 0)], [u1, (ya - y0) / th + (o.vo || 0)], [u1, (yb - y0) / th + (o.vo || 0)], [uo, (yb - y0) / th + (o.vo || 0)]],
        [[ca, ca, ca], [ca, ca, ca], [cb, cb, cb], [cb, cb, cb]]);
    });
  }
  top(key, x0, z0, x1, z1, y, tw, th, col) {
    this.quad(key, [x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0], [[x0 / tw, z0 / th], [x0 / tw, z1 / th], [x1 / tw, z1 / th], [x1 / tw, z0 / th]], col ?? 1);
  }
  bottom(key, x0, z0, x1, z1, y, tw, th) {
    this.quad(key, [x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], [[x0 / tw, z0 / th], [x1 / tw, z0 / th], [x1 / tw, z1 / th], [x0 / tw, z1 / th]], 0.7);
  }
  box(keys, cx, cz, w, d, y0, y1, tw = 4, th = 3.4, o = {}) {
    const k = typeof keys === "string" ? { wall: keys, top: keys } : keys;
    const x0 = cx - w / 2, x1 = cx + w / 2, z0 = cz - d / 2, z1 = cz + d / 2;
    this.wall(k.wall, x0, z1, x1, z1, y0, y1, tw, th, o);
    this.wall(k.wall, x1, z1, x1, z0, y0, y1, tw, th, { ...o, uo: (o.uo || 0) + w });
    this.wall(k.wall, x1, z0, x0, z0, y0, y1, tw, th, { ...o, uo: (o.uo || 0) + w + d });
    this.wall(k.wall, x0, z0, x0, z1, y0, y1, tw, th, { ...o, uo: (o.uo || 0) + 2 * w + d });
    if (!o.noTop) this.top(k.top ?? k.wall, x0, z0, x1, z1, y1, o.rtw || tw, o.rth || th);
  }
  hipRoof(key, cx, cz, w, d, y0, rise, ov = 0.8, alongX = d <= w, tile = 1.2, soffitKey) {
    const W = (alongX ? w : d) / 2 + ov, D = (alongX ? d : w) / 2 + ov, ridge = Math.max(W - D, 0);
    const map = alongX ? (u, v) => [cx + u, cz + v] : (u, v) => [cx - v, cz + u];
    const P = (u, y, v) => { const m = map(u, v); return [m[0], y, m[1]]; };
    const sl = Math.hypot(D, rise), y1 = y0 + rise;
    const slopeUV = [[0, 0], [(2 * W) / tile, 0], [(2 * W + 2 * ridge) / 2 / tile, sl / tile], [(2 * W - 2 * ridge) / 2 / tile, sl / tile]];
    this.quad(key, P(-W, y0, D), P(W, y0, D), P(ridge, y1, 0), P(-ridge, y1, 0), slopeUV, 1);
    this.quad(key, P(W, y0, -D), P(-W, y0, -D), P(-ridge, y1, 0), P(ridge, y1, 0), slopeUV, 1);
    const ends = [[P(W, y0, D), P(W, y0, -D), P(ridge, y1, 0)], [P(-W, y0, -D), P(-W, y0, D), P(-ridge, y1, 0)]];
    ends.forEach(([a, b, c]) => this.tri(key, a, b, c, [[0, 0], [2 * D / tile, 0], [D / tile, sl / tile]], 1));
    const sk = soffitKey || key;
    this.quad(sk, P(-W, y0, -D), P(W, y0, -D), P(W, y0, D), P(-W, y0, D), [[0, 0], [2 * W / tile, 0], [2 * W / tile, 2 * D / tile], [0, 2 * D / tile]], 0.55);
    const eave = [[-W, D], [W, D], [W, -D], [-W, -D]], thatch = key === "roof:thatch";
    for (let k = 0; k < 4 && !thatch; k++) {
      const [ua, va] = eave[k], [ub, vb] = eave[(k + 1) % 4], el = Math.hypot(ub - ua, vb - va);
      this.quad("trim", P(ua, y0 - 0.22, va), P(ub, y0 - 0.22, vb), P(ub, y0 + 0.07, vb), P(ua, y0 + 0.07, va), [[0, 0], [el / 2, 0], [el / 2, 0.15], [0, 0.15]], 1);
    }
    if (ridge > 0.6 && !thatch) {
      const rl = 2 * ridge + 0.6;
      if (alongX) this.box(key, cx, cz, rl, 0.34, y1 - 0.04, y1 + 0.2, 1.2, 1.2, { ao: 1 });
      else this.box(key, cx, cz, 0.34, rl, y1 - 0.04, y1 + 0.2, 1.2, 1.2, { ao: 1 });
    }
    return y1;
  }
  barrel(key, cx, cz, len, wid, y0, rise, segs = 16, tile = 1.2, endKey) {
    const R = (wid * wid / 4 + rise * rise) / (2 * rise), yc = y0 + rise - R, L = len / 2;
    const pt = (t) => { const z = -wid / 2 + (wid * t) / segs; return [z, yc + Math.sqrt(Math.max(R * R - z * z, 0))]; };
    let arc = 0;
    for (let t = 0; t < segs; t++) {
      const [z0, h0] = pt(t), [z1, h1] = pt(t + 1), seg = Math.hypot(z1 - z0, h1 - h0);
      this.quad(key, [cx - L, h0, cz + z0], [cx - L, h1, cz + z1], [cx + L, h1, cz + z1], [cx + L, h0, cz + z0],
        [[0, arc / tile], [0, (arc + seg) / tile], [len / tile, (arc + seg) / tile], [len / tile, arc / tile]], 1);
      arc += seg;
      const ek = endKey || key;
      this.quad(ek, [cx + L, y0, cz + z1], [cx + L, y0, cz + z0], [cx + L, h0, cz + z0], [cx + L, h1, cz + z1], [[z1 / tile, 0], [z0 / tile, 0], [z0 / tile, (h0 - y0) / tile], [z1 / tile, (h1 - y0) / tile]], 0.9);
      this.quad(ek, [cx - L, y0, cz + z0], [cx - L, y0, cz + z1], [cx - L, h1, cz + z1], [cx - L, h0, cz + z0], [[z0 / tile, 0], [z1 / tile, 0], [z1 / tile, (h1 - y0) / tile], [z0 / tile, (h0 - y0) / tile]], 0.9);
    }
  }
  cyl(key, cx, cz, r0, r1, y0, y1, segs = 16, tile = 2, capTop = true, col = 1, ao = 0, inward = false) {
    for (let k = 0; k < segs; k++) {
      const a0 = (k / segs) * Math.PI * 2 + ao, a1 = ((k + 1) / segs) * Math.PI * 2 + ao;
      const p = (a, r, y) => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
      const u0 = (a0 * r0) / tile, u1 = (a1 * r0) / tile;
      if (inward) this.quad(key, p(a0, r0, y0), p(a1, r0, y0), p(a1, r1, y1), p(a0, r1, y1), [[u0, 0], [u1, 0], [u1, (y1 - y0) / tile], [u0, (y1 - y0) / tile]], col);
      else this.quad(key, p(a1, r0, y0), p(a0, r0, y0), p(a0, r1, y1), p(a1, r1, y1), [[u1, 0], [u0, 0], [u0, (y1 - y0) / tile], [u1, (y1 - y0) / tile]], col);
    }
    if (capTop && r1 > 0.001) for (let k = 0; k < segs; k++) {
      const a0 = (k / segs) * Math.PI * 2 + ao, a1 = ((k + 1) / segs) * Math.PI * 2 + ao;
      this.tri(key, [cx, y1, cz], [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1], [cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1], [[0.5, 0.5], [0.5 + Math.cos(a1) * 0.5, 0.5 + Math.sin(a1) * 0.5], [0.5 + Math.cos(a0) * 0.5, 0.5 + Math.sin(a0) * 0.5]], col);
    }
  }
  slab(key, cx, cz, w, d, yLow, yHigh, th = 0.25, tile = 2) {
    const x0 = cx - w / 2, x1 = cx + w / 2, zs = cz + d / 2, zn = cz - d / 2;
    const a = [x0, yLow, zs], b = [x1, yLow, zs], c = [x1, yHigh, zn], e = [x0, yHigh, zn];
    const dn = (p) => [p[0], p[1] - th, p[2]];
    const uv = [[0, 0], [w / tile, 0], [w / tile, d / tile], [0, d / tile]];
    this.quad(key, e, a, b, c, [[0, d / tile], [0, 0], [w / tile, 0], [w / tile, d / tile]], 1);
    this.quad(key, dn(a), dn(e), dn(c), dn(b), uv, 0.6);
    this.quad(key, dn(a), dn(b), b, a, [[0, 0], [w / tile, 0], [w / tile, th / tile], [0, th / tile]], 0.9);
    this.quad(key, dn(c), dn(e), e, c, [[0, 0], [w / tile, 0], [w / tile, th / tile], [0, th / tile]], 0.9);
    this.quad(key, dn(b), dn(c), c, b, [[0, 0], [d / tile, 0], [d / tile, th / tile], [0, th / tile]], 0.9);
    this.quad(key, dn(e), dn(a), a, e, [[0, 0], [d / tile, 0], [d / tile, th / tile], [0, th / tile]], 0.9);
  }
  pyramid(key, cx, cz, r, y0, y1, n = 8, tile = 2, col = 1, ao = 0) {
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2 + ao, a1 = ((k + 1) / n) * Math.PI * 2 + ao;
      this.tri(key, [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r], [cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], [cx, y1, cz],
        [[1, 0], [0, 0], [0.5, 1]].map(([u, v]) => [u * (r * 2 * Math.sin(Math.PI / n)) / tile, v * Math.hypot(r, y1 - y0) / tile]), col);
    }
  }
  disc(key, cx, cz, rx, rz, y, segs = 28, tile = 3, col = 1) {
    for (let k = 0; k < segs; k++) {
      const a0 = (k / segs) * Math.PI * 2, a1 = ((k + 1) / segs) * Math.PI * 2;
      this.tri(key, [cx, y, cz], [cx + Math.cos(a1) * rx, y, cz + Math.sin(a1) * rz], [cx + Math.cos(a0) * rx, y, cz + Math.sin(a0) * rz],
        [[cx / tile, cz / tile], [(cx + Math.cos(a1) * rx) / tile, (cz + Math.sin(a1) * rz) / tile], [(cx + Math.cos(a0) * rx) / tile, (cz + Math.sin(a0) * rz) / tile]], col);
    }
  }
  ring(key, cx, cz, rIn, rOut, y, segs = 32, tile = 2, col = 1) {
    for (let k = 0; k < segs; k++) {
      const a0 = (k / segs) * Math.PI * 2, a1 = ((k + 1) / segs) * Math.PI * 2;
      const P = (a, r) => [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
      this.quad(key, P(a0, rIn), P(a1, rIn), P(a1, rOut), P(a0, rOut), [[0, 0], [0, 1], [1, 1], [1, 0]].map(([u, v]) => [(cx + u * 2) / tile, (cz + v * 2) / tile]), col);
    }
  }
  arrays(scale = 1) {
    const out = {};
    Object.entries(this.g).forEach(([k, G]) => { out[k] = { p: G.p.map((v) => v * scale), n: G.n, u: G.u, c: G.c, i: G.i }; });
    return out;
  }
}

function makeGeo(G) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(G.p), 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(G.n), 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(G.u), 2));
  geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(G.c), 3));
  geo.setIndex(new THREE.BufferAttribute(G.p.length / 3 > 65535 ? new Uint32Array(G.i) : new Uint16Array(G.i), 1));
  geo.computeBoundingSphere();
  return geo;
}

function mergeInto(dst, key, G) {
  const D = dst[key] || (dst[key] = { p: [], n: [], u: [], c: [], i: [] }), off = D.p.length / 3;
  for (let k = 0; k < G.p.length; k++) D.p.push(G.p[k]);
  for (let k = 0; k < G.n.length; k++) D.n.push(G.n[k]);
  for (let k = 0; k < G.u.length; k++) D.u.push(G.u[k]);
  for (let k = 0; k < G.c.length; k++) D.c.push(G.c[k]);
  for (let k = 0; k < G.i.length; k++) D.i.push(G.i[k] + off);
}


function blockDims(p) {
  const minD = p.minD ?? (p.floors >= 3 ? 10 : 6.5);
  return [Math.max(p.w * METERS_PER_PX, p.minW ?? 6), Math.max(p.d * METERS_PER_PX, minD)];
}

function buildBlock(b, p, seed = 1) {
  const rnd = seeded(seed * 7919 + (p.cx | 0));
  const [x, z] = pxToM(p.cx, p.cy);
  const [W, D] = blockDims(p);
  const st = FACADE[p.style], fh = p.fh || st.th, tw = st.tw, th = fh;
  const y0 = p.pilotis ? fh : 0, H = p.floors * fh + (p.extraH || 0);
  const wallKey = "wall:" + p.style;
  const hex = (n) => (n === "accent" ? st.accent : n === "red" ? "#3a3f46" : n === "white" ? "#f2f4f5" : n || st.accent);
  b.place(x, z, p.rot || 0);
  b.box({ wall: "plinth", top: "plinth" }, 0, 0, W + 0.5, D + 0.5, 0, 0.55, 3, 3, { ao: 1 });
  if (p.pilotis) {
    b.bottom("ceiling", -W / 2, -D / 2, W / 2, D / 2, y0, 3, 3);
    for (let cx = -W / 2 + 1; cx <= W / 2 - 0.9; cx += Math.max(W / Math.round(W / 5), 3)) {
      b.box("column", cx, D / 2 - 1.2, 0.55, 0.55, 0, y0, 1, 1, { ao: 1 });
      b.box("column", cx, -D / 2 + 1.2, 0.55, 0.55, 0, y0, 1, 1, { ao: 1 });
    }
    b.box("glassdoor", 0, 0, W * 0.35, D * 0.6, 0, y0 - 0.2, 3, 3, { noTop: true, ao: 1 });
  }
  b.box({ wall: wallKey, top: "roofflat" }, 0, 0, W, D, y0, H, tw, th, { noTop: true, uo: p.uo || 0, vo: 0 });
  if (p.bands !== false && p.floors > 1) for (let f = 1; f < p.floors; f++) b.box("trim", 0, 0, W + 0.28, D + 0.28, f * fh - 0.14, f * fh + 0.14, 2, 1, { ao: 1 });
  b.box("trim", 0, 0, W + 0.5, D + 0.5, H - 0.1, H + 0.32, 2, 1, { ao: 1 });
  if (!p.ctx && !p.pilotis && p.floors >= 2) b.box({ wall: "plinth", top: "plinth" }, 0, 0, W + 0.14, D + 0.14, 0.5, 1.25, 3, 2, { ao: 1 });
  if (!p.ctx && !p.pilasters && p.floors >= 3 && W > 20 && rnd() < 0.55) {
    const n = Math.max(3, Math.round(W / 6.5)), fk = "pier:#dfe3e6";
    for (let k = 0; k < n; k++) { const fx = -W / 2 + (W / n) * (k + 0.5); b.box(fk, fx, D / 2 + 0.14, 0.38, 0.28, y0 + 1.25, H, 1, 1, { ao: 0.8 }); b.box(fk, fx, -D / 2 - 0.14, 0.38, 0.28, y0 + 1.25, H, 1, 1, { ao: 0.8 }); }
  }
  if (!p.pilasters && p.floors >= 2 && p.style !== "kubo") {
    const ck = "pier:" + hex();
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => b.box(ck, sx * W / 2, sz * D / 2, 0.7, 0.7, y0, H, 1, 1, { ao: 0.85 }));
  }
  if (p.pilasters) {
    const pw = p.pilasters.w || 0.7, key = "pier:" + hex(p.pilasters.color), step = p.pilasters.every || 0;
    const xs = [-W / 2 + pw / 2, W / 2 - pw / 2];
    if (step) for (let px = -W / 2 + step; px < W / 2 - step / 2; px += step) xs.push(px);
    xs.forEach((px) => { b.box(key, px, D / 2 + 0.08, pw, 0.3, y0, H, 1, 1, { ao: 0.8 }); b.box(key, px, -D / 2 - 0.08, pw, 0.3, y0, H, 1, 1, { ao: 0.8 }); });
  }
  if (p.balcony) {
    const bw = W - 1.0, by = D / 2 + (p.balcony.depth || 1.5) / 2;
    for (let f = 1; f < p.floors; f++) {
      b.box("slab", 0, by, bw, p.balcony.depth || 1.5, f * fh - 0.28, f * fh, 2, 2, { ao: 1 });
      b.box("rail", 0, D / 2 + (p.balcony.depth || 1.5) - 0.04, bw, 0.08, f * fh, f * fh + 0.95, 2, 1, { ao: 1 });
    }
  }
  if (p.balconyBack) for (let f = 1; f < p.floors; f++) b.box("slab", 0, -D / 2 - 0.7, W - 1, 1.4, f * fh - 0.25, f * fh, 2, 2, { ao: 1 });
  if (p.entrance) {
    const e = p.entrance, ex = (e.x || 0) * (W / 2 - 3), ew = e.w || 3.2, eh = Math.min(fh - 0.6, 3.0);
    const zf = D / 2;
    b.box("door", ex, zf + 0.07, ew, 0.14, y0, y0 + eh, 2, 2, { noTop: true, ao: 1 });
    b.box("trim", ex, zf + 0.1, ew + 0.4, 0.2, y0 + eh, y0 + eh + 0.35, 2, 1, { ao: 1 });
    b.box("concrete", ex, zf + 1.2, ew + 1.6, 1.6, 0, 0.32, 2, 2, { ao: 1 });
    b.box("concrete", ex, zf + 1.45, ew + 1.0, 1.0, 0.32, 0.55, 2, 2, { ao: 1 });
    if (e.canopy !== false) {
      b.box("canopy", ex, zf + 1.9, ew + 2.4, 3.0, y0 + eh + 0.35, y0 + eh + 0.6, 2, 2, { ao: 1 });
      [-1, 1].forEach((s) => b.box("column", ex + s * (ew / 2 + 0.7), zf + 3.2, 0.32, 0.32, 0, y0 + eh + 0.35, 1, 1, { ao: 0.85 }));
    }
  }
  const r = p.roof || { type: "flat" };
  let top;
  if (r.type === "hip") {
    const rise = r.rise ?? Math.min(D * 0.28, 3.4), ov = r.ov ?? 0.9, rk = "roof:" + (r.mat || "maroon");
    top = b.hipRoof(rk, 0, 0, W, D, H + 0.3, rise, ov, undefined, 1.2, "soffit");
    if (r.skylight) {
      b.box("skyglass", 0, 0, 0.9, Math.max(W, D) * 0.5, top - 0.06, top + 0.5, 2, 2, { noTop: false, ao: 1 });
    }
  } else if (r.type === "barrel") {
    top = H + r.rise;
    b.barrel("roof:" + (r.mat || "maroon"), 0, 0, W, D, H, r.rise, 16, 1.2, wallKey);
  } else {
    b.top("roofflat", -W / 2, -D / 2, W / 2, D / 2, H + 0.3, 3, 3);
    const ph = r.parapet ?? 0.9, pk = "parapet:" + hex(r.parapetColor);
    b.box(pk, 0, D / 2 - 0.15, W, 0.3, H + 0.3, H + 0.3 + ph, 3, 1, { ao: 1 });
    b.box(pk, 0, -D / 2 + 0.15, W, 0.3, H + 0.3, H + 0.3 + ph, 3, 1, { ao: 1 });
    b.box(pk, W / 2 - 0.15, 0, 0.3, D - 0.6, H + 0.3, H + 0.3 + ph, 3, 1, { ao: 1 });
    b.box(pk, -W / 2 + 0.15, 0, 0.3, D - 0.6, H + 0.3, H + 0.3 + ph, 3, 1, { ao: 1 });
    const cpY = H + 0.3 + ph;
    b.box("coping", 0, D / 2 - 0.15, W + 0.1, 0.46, cpY, cpY + 0.1, 2, 1, { ao: 1 });
    b.box("coping", 0, -D / 2 + 0.15, W + 0.1, 0.46, cpY, cpY + 0.1, 2, 1, { ao: 1 });
    b.box("coping", W / 2 - 0.15, 0, 0.46, D - 0.5, cpY, cpY + 0.1, 2, 1, { ao: 1 });
    b.box("coping", -W / 2 + 0.15, 0, 0.46, D - 0.5, cpY, cpY + 0.1, 2, 1, { ao: 1 });
    top = cpY + 0.1;
    if (!p.ctx && p.floors >= 3 && W > 16 && D > 10) {
      if (rnd() < 0.6) {
        const aw = W * (0.34 + rnd() * 0.2), ad = D * 0.5, ax = (rnd() - 0.5) * (W - aw - 4), ah = fh * 0.85, ay = H + 0.3;
        b.box({ wall: wallKey, top: "roofflat" }, ax, 0, aw, ad, ay, ay + ah, tw, th, { noTop: false, ao: 1 });
        b.box("trim", ax, 0, aw + 0.4, ad + 0.4, ay + ah - 0.05, ay + ah + 0.25, 2, 1, { ao: 1 });
        top = Math.max(top, ay + ah + 0.25);
      }
      if (rnd() < 0.75) {
        const cx = (rnd() < 0.5 ? -1 : 1) * (W / 2 - 4.2), cz = -D / 2 + 3.4, ch = fh * 0.9;
        b.box("concrete", cx, cz, 3.6, 3.2, H + 0.3, H + 0.3 + ch, 3, 3, { ao: 1 });
        b.box("coping", cx, cz, 3.9, 3.5, H + 0.3 + ch, H + 0.4 + ch, 2, 1, { ao: 1 });
        top = Math.max(top, H + 0.4 + ch);
      }
    }
    if (r.inner) {
      const iw = W - 5, id = D - 5;
      if (iw > 4 && id > 3) top = Math.max(top, b.hipRoof("roof:maroon", 0, 0, iw, id, H + 0.3, Math.min(id * 0.3, 2.4), 0.4, undefined, 1.2, "soffit"));
    }
    if (r.lightwells) {
      const n = r.lightwells, lw = Math.min((W - 8) / n, 14);
      for (let k = 0; k < n; k++) {
        const lx = -W / 2 + (W / (n + 1)) * (k + 1), lz = 0;
        b.box("void", lx, lz, lw * 0.55, D * 0.42, H + 0.3, H + 0.34, 2, 2, { ao: 1 });
        b.box("parapet:" + hex("accent"), lx, lz + D * 0.21, lw * 0.55 + 0.4, 0.25, H + 0.3, H + 1.3, 2, 1, { ao: 1 });
        b.box("parapet:" + hex("accent"), lx, lz - D * 0.21, lw * 0.55 + 0.4, 0.25, H + 0.3, H + 1.3, 2, 1, { ao: 1 });
        b.box("parapet:" + hex("accent"), lx + lw * 0.275, lz, 0.25, D * 0.42, H + 0.3, H + 1.3, 2, 1, { ao: 1 });
        b.box("parapet:" + hex("accent"), lx - lw * 0.275, lz, 0.25, D * 0.42, H + 0.3, H + 1.3, 2, 1, { ao: 1 });
      }
    }
    if (r.solar) {
      const cols = Math.floor((W - 6) / 2.4), rows = Math.max(1, Math.floor((D - 5) / 3.0));
      for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) b.box("solar", -W / 2 + 3.3 + i * 2.4, -D / 2 + 3.2 + j * 3.0, 2.1, 2.5, H + 0.45, H + 0.52, 1, 1, { ao: 1 });
    }
    if (r.plant !== false) {
      b.box("concrete", -W / 2 + 3.5 + rnd() * (W - 8), (rnd() - 0.5) * (D - 4), 3.2, 3.0, H + 0.3, H + 3.0, 3, 3, { ao: 1 });
      const tx = -W / 2 + 3 + rnd() * (W - 6);
      b.cyl("metal", tx, (rnd() - 0.5) * (D - 5), 0.9, 0.9, H + 0.3, H + 2.0, 12, 2, true);
      for (let k = 0; k < 3; k++) b.box("metal", -W / 2 + 2 + rnd() * (W - 4), (rnd() - 0.5) * (D - 3), 1.2, 0.8, H + 0.3, H + 1.2, 1, 1, { ao: 1 });
      top = Math.max(top, H + 3.0);
    }
  }
  return { topY: top, cx: x, cz: z, rot: p.rot || 0, w: W, d: D, h: H };
}

const at = (b, px, py, rot = 0) => { const [x, z] = pxToM(px, py); b.place(x, z, rot); return [x, z]; };

function fenceRun(b, x0, z0, x1, z1, h = 2.6, postGap = 3) {
  const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / postGap));
  for (let k = 0; k <= n; k++) { const t = k / n; b.box("metal", x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, 0.09, 0.09, 0, h, 1, 1, { noTop: false, ao: 1 }); }
  b.quad("fence", [x0, 0.1, z0], [x1, 0.1, z1], [x1, h, z1], [x0, h, z0], [[0, 0], [len / 1.5, 0], [len / 1.5, h / 1.5], [0, h / 1.5]], 1);
  b.quad("fence", [x1, 0.1, z1], [x0, 0.1, z0], [x0, h, z0], [x1, h, z1], [[0, 0], [len / 1.5, 0], [len / 1.5, h / 1.5], [0, h / 1.5]], 1);
}

function railRun(b, x0, z0, x1, z1, h = 1.15, postGap = 3.2) {
  const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / postGap)), dx = (x1 - x0) / len, dz = (z1 - z0) / len;
  for (let k = 0; k <= n; k++) b.box("whitefence", x0 + (x1 - x0) * (k / n), z0 + (z1 - z0) * (k / n), 0.14, 0.14, 0, h, 1, 1, { ao: 1 });
  [0.55, 0.95].forEach((yy) => {
    const nx = -dz * 0.04, nz = dx * 0.04;
    b.quad("whitefence", [x0 - nx, yy - 0.04, z0 - nz], [x1 - nx, yy - 0.04, z1 - nz], [x1 + nx, yy + 0.04, z1 + nz], [x0 + nx, yy + 0.04, z0 + nz], [[0, 0], [1, 0], [1, 1], [0, 1]], 1);
    b.quad("whitefence", [x1 + nx, yy - 0.04, z1 + nz], [x0 + nx, yy - 0.04, z0 + nz], [x0 - nx, yy + 0.04, z0 - nz], [x1 - nx, yy + 0.04, z1 - nz], [[0, 0], [1, 0], [1, 1], [0, 1]], 1);
  });
}

function courtFence(b, w, d, h = 3.0) {
  const hw = w / 2, hd = d / 2;
  fenceRun(b, -hw, hd, hw, hd, h); fenceRun(b, hw, hd, hw, -hd, h); fenceRun(b, hw, -hd, -hw, -hd, h); fenceRun(b, -hw, -hd, -hw, hd, h);
}

function hoop(b, x, z, facing) {
  b.box("metal", x, z, 0.16, 0.16, 0, 3.4, 1, 1, { ao: 1 });
  b.box("backboard", x - facing * 0.55, z, 0.06, 1.8, 2.6, 3.65, 1, 1, { ao: 1 });
  b.cyl("metal", x - facing * 0.9, z, 0.23, 0.23, 3.02, 3.06, 10, 1, false);
}

function buildSpecial(b, id) {
  switch (id) {
    case 1: {
      at(b, 1294, 678, -18);
      b.box("plinth", 0, 0, 7.6, 3.8, 0, 0.5, 3, 3, { ao: 1 });
      const hs = [7.6, 7.4, 7.0], names = ["pylonP", "pylonU", "pylonP"];
      hs.forEach((h, k) => {
        const cx = (k - 1) * 1.88, w = 1.8, d = 1.6;
        b.wall("pylon", cx + w / 2, d / 2, cx + w / 2, -d / 2, 0.5, h, 3, 3);
        b.wall("pylon", cx - w / 2, -d / 2, cx - w / 2, d / 2, 0.5, h, 3, 3);
        b.wall("pylon", cx + w / 2, -d / 2, cx - w / 2, -d / 2, 0.5, h, 3, 3);
        b.top("pylon", cx - w / 2, -d / 2, cx + w / 2, d / 2, h, 3, 3);
        b.quad(names[k], [cx - w / 2, 0.5, d / 2], [cx + w / 2, 0.5, d / 2], [cx + w / 2, h, d / 2], [cx - w / 2, h, d / 2], [[0, 0], [1, 0], [1, (h - 0.5) / 7.6], [0, (h - 0.5) / 7.6]], [[0.8, 0.8, 0.8], [0.8, 0.8, 0.8], [1, 1, 1], [1, 1, 1]]);
      });
      return { topY: 7.9 };
    }
    case 2: {
      at(b, 1205, 699, -18);
      b.box("plinth", 0, 0, 10.6, 0.8, 0, 0.35, 3, 3, { ao: 1 });
      b.box({ wall: "muralwall", top: "concrete" }, 0, 0, 10.2, 0.5, 0.35, 3.1, 3, 3, { ao: 0.8 });
      b.box("relief", 0, 0.3, 9.0, 0.14, 0.9, 2.5, 3, 3, { noTop: false, ao: 1 });
      return { topY: 3.4 };
    }
    case 3: case 7: case 9: return null;
    case 8: {
      at(b, 835, 489, 0);
      [[-2.6, -2.0], [2.6, -2.0], [-2.6, 2.0], [2.6, 2.0], [0, -2.0], [0, 2.0]].forEach(([x, z]) => b.cyl("wood", x, z, 0.13, 0.13, 0, 1.45, 8, 2, true));
      b.box("wood", 0, 0, 6.4, 5.2, 1.4, 1.6, 2, 2, { ao: 1 });
      b.box({ wall: "wall:kubo", top: "wood" }, 0, 0, 5.6, 4.4, 1.6, 4.0, 2.0, 2.4, { noTop: true, ao: 1 });
      b.hipRoof("roof:thatch", 0, 0, 5.6, 4.4, 4.0, 4.6, 1.2, true, 1.2, "soffit");
      for (let k = 0; k < 4; k++) b.box("wood", 0, 2.9 + (3 - k) * 0.32, 1.6, 0.34, 0, 0.4 * (k + 1), 1, 1, { ao: 1 });
      b.box("concrete", 5.2, 3.2, 1.0, 1.0, 0, 1.35, 1, 1, { ao: 1 });
      return { topY: 8.6 };
    }
    case 10: {
      at(b, 886, 452, 0);
      b.cyl("concrete", 0, 0, 5.0, 5.0, 0, 0.3, 28, 3, true); b.cyl("concrete", 0, 0, 4.2, 4.2, 0.3, 0.62, 28, 3, true);
      b.box("concrete", 0, 0, 1.8, 1.8, 0.62, 1.4, 2, 2, { ao: 1 });
      b.cyl("obelisk", 0, 0, 0.62, 0.26, 1.4, 11.4, 4, 3, false, 1, Math.PI / 4);
      b.pyramid("obelisk", 0, 0, 0.26 * 1.0, 11.4, 12.2, 4, 3, 1, Math.PI / 4);
      b.cyl("metal", 3.0, -0.6, 0.06, 0.05, 0.62, 12.0, 8, 1, true);
      return { topY: 12.4 };
    }
    case 11: {
      at(b, 683, 473, 8);
      b.box({ wall: "concrete", top: "brick" }, 0, 0, 15, 8, 0, 0.14, 3, 3, { ao: 1, rtw: 2.4, rth: 2.4 });
      [[-4.5, 3.3, 0], [4.5, 3.3, 0], [-4.5, -3.3, Math.PI], [4.5, -3.3, Math.PI]].forEach(([x, z]) => b.box("concrete", x, z, 1.9, 0.5, 0.14, 0.56, 1, 1, { ao: 1 }));
      return { topY: 0.6 };
    }
    case 12: {
      at(b, 566, 512, 0);
      b.cyl("stone", 0, 0, 5.4, 5.4, 0, 1.0, 36, 2, false);
      b.ring("stone", 0, 0, 4.3, 5.4, 1.0, 36, 2);
      b.cyl("stone", 0, 0, 4.3, 4.3, 0.55, 1.0, 36, 2, false, 1, 0, true);
      b.disc("tile", 0, 0, 4.3, 4.3, 0.55, 36, 2);
      [[-0.9, 0.2, 3.2], [0.2, -0.5, 2.8], [1.0, 0.5, 2.4]].forEach(([x, z, h]) => b.box("darkstone", x, z, 0.9, 0.7, 0.55, 0.55 + h, 1, 1, { ao: 1 }));
      return { topY: 3.6 };
    }
    case 13: {
      at(b, 330, 480, 0);
      b.cyl("plinth", 0, 0, 12.8, 12.8, 0, 0.5, 8, 3, true, 1, Math.PI / 8);
      b.cyl("wall:whitehall", 0, 0, 11.2, 11.2, 0.5, 3.4, 8, 5.0, false, 1, Math.PI / 8);
      b.pyramid("roof:tent", 0, 0, 11.9, 3.4, 14.2, 8, 2.4, 1, Math.PI / 8);
      b.cyl("metal", 0, 0, 0.22, 0.05, 14.2, 17.0, 8, 2, true);
      b.place(...pxToM(363, 519), 0);
      b.box("canopy", 0, 0, 9, 4.5, 3.6, 3.95, 3, 3, { ao: 1 });
      [[-3.6, -1.6], [3.6, -1.6], [-3.6, 1.6], [3.6, 1.6]].forEach(([x, z]) => b.box("column", x, z, 0.3, 0.3, 0, 3.6, 1, 1, { ao: 1 }));
      return { topY: 17.2, anchorY: 4.2 };
    }
    case 15: {
      [[116, 436, 0], [548, 558, 0]].forEach(([gx, gy, gr]) => {
        at(b, gx, gy, gr);
        b.cyl("concrete", 0, 0, 3.2, 3.2, 0, 0.28, 6, 2, true);
        for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; b.box("column", Math.cos(a) * 2.5, Math.sin(a) * 2.5, 0.22, 0.22, 0.28, 2.9, 1, 1, { ao: 1 }); }
        b.pyramid("roof:maroon", 0, 0, 3.8, 2.9, 4.7, 6, 1.2, 1);
      });
      return { topY: 4.9 };
    }
    case 16: {
      at(b, 718, 545, 2);
      const L = 40, Dp = 10;
      for (let t = 0; t < 7; t++) b.box({ wall: "seat", top: "seat" }, 0, Dp / 2 - 0.7 - t * 1.05, L, 1.05, 0, 0.45 * (t + 1), 3, 3, { ao: 0.85 });
      b.box({ wall: "wall:whitehall", top: "concrete" }, 0, -Dp / 2 + 0.3, L, 0.6, 0, 5.6, 5, 4, { ao: 0.8 });
      for (let c = -L / 2 + 2; c <= L / 2 - 1; c += 5) b.box("column", c, -Dp / 2 + 2.6, 0.4, 0.4, 3.2, 6.2, 1, 1, { ao: 1 });
      b.slab("roof:maroon", 0, -0.2, L + 1.2, Dp + 0.8, 5.9, 6.8, 0.3, 2.4);
      b.box("concrete", 0, Dp / 2 + 0.4, L, 0.5, 0, 0.9, 3, 3, { ao: 1 });
      return { topY: 7.0 };
    }
    case 25: {
      at(b, 630, 262, 0);
      b.box({ wall: "concrete", top: "pavers" }, 0, 0, 13, 2.6, 0, 0.12, 3, 3, { ao: 1, rtw: 2, rth: 2 });
      b.box("concrete", -4.8, -1.0, 3.4, 0.45, 0.12, 1.6, 3, 3, { ao: 0.85 });
      b.box("signplate", -4.8, -0.76, 2.6, 0.06, 0.4, 1.3, 2.6, 0.9, { ao: 1 });
      return { topY: 1.8 };
    }
    case 29: {
      at(b, 869, 252, 0);
      b.cyl("tower", 0, 0, 2.6, 2.6, 0, 0.5, 20, 3, true);
      b.cyl("tower", 0, 0, 1.7, 1.25, 0.5, 14.5, 20, 3, false);
      b.cyl("tower", 0, 0, 1.25, 4.6, 14.5, 17.0, 20, 3, false);
      b.cyl("tower", 0, 0, 4.6, 4.6, 17.0, 19.8, 20, 3, false);
      b.cyl("tower", 0, 0, 4.6, 0.5, 19.8, 21.4, 20, 3, true);
      b.cyl("metal", 0, 0, 0.5, 0.5, 21.4, 22.0, 10, 1, true);
      return { topY: 22.0 };
    }
    case 32: {
      at(b, 581, 363, 200);
      const rows = 6, r0 = 3.0, rs = 0.95, SEG = 14;
      for (let j = 0; j < rows; j++) {
        const rin = r0 + j * rs, rout = rin + rs, y = 0.28 * (j + 1);
        for (let k = 0; k < SEG; k++) {
          const a0 = -Math.PI / 2 + (k / SEG) * Math.PI, a1 = -Math.PI / 2 + ((k + 1) / SEG) * Math.PI;
          const P = (a, r, yy) => [Math.cos(a) * r, yy, Math.sin(a) * r];
          b.quad("stepconcrete", P(a0, rin, y), P(a1, rin, y), P(a1, rout, y), P(a0, rout, y), [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => [u * 2, v]), 1);
          b.quad("stepconcrete", P(a1, rin, y - 0.28), P(a0, rin, y - 0.28), P(a0, rin, y), P(a1, rin, y), [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => [u * 2, v * 0.3]), 0.9);
        }
      }
      b.box("stagefloor", 0, -1.2, 6.5, 4.2, 0, 0.35, 3, 3, { ao: 1 });
      return { topY: 2.2 };
    }
    case 37: {
      at(b, 1125, 425, 22);
      const W = 33, D = 12.5;
      b.box({ wall: "concrete", top: "deckpink" }, 0, 0, W + 8, D + 7, 0, 0.14, 3, 3, { ao: 1, rtw: 1.5, rth: 1.5 });
      [[0, D / 2 + 0.2, W + 0.8, 0.4], [0, -D / 2 - 0.2, W + 0.8, 0.4], [W / 2 + 0.2, 0, 0.4, D], [-W / 2 - 0.2, 0, 0.4, D]].forEach(([x, z, w, d]) => b.box("coping", x, z, w, d, 0, 0.32, 1, 1, { ao: 1 }));
      b.top("water", -W / 2, -D / 2, W / 2, D / 2, 0.2, 4, 4);
      for (let c = -W / 2; c <= W / 2; c += 5.5) b.box("column", c, -D / 2 - 2.4, 0.3, 0.3, 0.14, 3.6, 1, 1, { ao: 1 });
      b.box("concreteWhite", 0, -D / 2 - 2.9, W + 1, 3.2, 3.6, 3.9, 3, 3, { ao: 1 });
      return { topY: 4.2 };
    }
    case 38: {
      at(b, 1324, 468, 21.3);
      const L = 63, D = 20.5, hallH = 7.0, wallKey = "wall:whitemod";
      b.box({ wall: "plinth", top: "plinth" }, 0, 0, L + 0.5, D + 0.5, 0, 0.5, 3, 3, { ao: 1 });
      b.box({ wall: wallKey, top: "roofflat" }, 0, 0, L, D, 0, hallH, 4.0, 3.5, { noTop: true });
      b.barrel("roof:maroon", 0, 0, L + 1.2, D + 1.4, hallH, 5.6, 18, 1.2, wallKey);
      b.box("trim", 0, 0, L + 0.4, D + 0.4, hallH - 0.15, hallH + 0.2, 3, 1, { ao: 1 });
      for (let c = -L / 2 + 2; c <= L / 2 - 1.5; c += 4.5) b.box("columnred", c, D / 2 + 1.6, 0.5, 0.5, 0, 4.6, 1, 1, { ao: 1 });
      b.box("canopy", 0, D / 2 + 0.9, L, 2.4, 4.6, 4.9, 3, 3, { ao: 1 });
      b.box("door", 0, D / 2 + 0.06, L * 0.8, 0.12, 0.3, 3.6, 3, 3, { noTop: true, ao: 1 });
      return { topY: hallH + 5.6 };
    }
    case 45: {
      at(b, 1334, 129, 0);
      const L = 24, Wd = 14;
      b.box({ wall: "courtred", top: "courtred" }, 0, 0, L, Wd, 0, 0.12, 4, 4, { ao: 1, rtw: 4, rth: 4 });
      for (let c = -L / 2 + 1; c <= L / 2; c += L / 4) { b.box("metal", c, Wd / 2 - 0.5, 0.35, 0.35, 0, 6.2, 1, 1, { ao: 1 }); b.box("metal", c, -Wd / 2 + 0.5, 0.35, 0.35, 0, 6.2, 1, 1, { ao: 1 }); }
      b.barrel("roof:steel", 0, 0, L + 1, Wd + 1, 6.2, 2.8, 12, 1.2);
      return { topY: 9.0 };
    }
    case 4: case 5: case 6: case 44: {
      const C = COURT_LAYOUT.find((court) => court.id === id);
      at(b, C.x, C.y, C.rot);
      const w = C.w * METERS_PER_PX, d = Math.max(C.d * METERS_PER_PX, 8);
      courtFence(b, w, d, id === 5 || id === 44 ? 3.4 : 2.8);
      if (id === 4 || id === 6) { hoop(b, -w / 2 + 1.0, 0, -1); hoop(b, w / 2 - 1.0, 0, 1); }
      return { topY: 0.4, anchorY: 3.0 };
    }
    default: return null;
  }
}

function buildBoundary(b, runs = STREET_WALL, curb = true) {
  runs.forEach((run) => {
    for (let k = 0; k < run.length - 1; k++) {
      const [x0, z0] = pxToM(...run[k]), [x1, z1] = pxToM(...run[k + 1]);
      b.place(0, 0, 0);
      const len = Math.hypot(x1 - x0, z1 - z0), dx = (x1 - x0) / len, dz = (z1 - z0) / len, nx = -dz, nz = dx;
      const t = 0.18;
      const A = [x0 - nx * t, z0 - nz * t], B = [x1 - nx * t, z1 - nz * t], C = [x1 + nx * t, z1 + nz * t], D = [x0 + nx * t, z0 + nz * t];
      b.wall("wallred", B[0], B[1], A[0], A[1], 0, 1.35, 3, 1.35);
      b.wall("wallred", D[0], D[1], C[0], C[1], 0, 1.35, 3, 1.35);
      b.quad("concrete", [A[0], 1.35, A[1]], [D[0], 1.35, D[1]], [C[0], 1.35, C[1]], [B[0], 1.35, B[1]], [[0, 0], [0, 1], [len / 3, 1], [len / 3, 0]], 1);
      if (curb) b.quad("curb", [x0 + nx * 0.2, 0.17, z0 + nz * 0.2], [x0 + nx * 0.7, 0.17, z0 + nz * 0.7], [x1 + nx * 0.7, 0.17, z1 + nz * 0.7], [x1 + nx * 0.2, 0.17, z1 + nz * 0.2], [[0, 0], [1, 0], [1, len / 3], [0, len / 3]], 1);
      const n = Math.floor(len / 14);
      for (let q = 0; q <= n; q++) { const px = x0 + dx * (q * 14), pz = z0 + dz * (q * 14); if (q * 14 <= len) b.box("concrete", px, pz, 0.6, 0.6, 0, 1.75, 1, 1, { ao: 0.85 }); }
    }
  });
}

const ALLPARTS = [];
const LOC_GROUND_MATS = {};

function buildCampus() {
  const GL = {}, rec = {};
  const addBuilder = (b, group, mats, standalone = false) => {
    const entries = Object.entries(b.arrays(M));
    const whole = standalone && !entries.some(([key]) => key.startsWith("wall:") || key.startsWith("roof:"));
    entries.forEach(([key, G]) => {
      if (whole || key.startsWith("wall:") || key.startsWith("roof:")) {
        const mat = materialFor(key).clone(); mats.push(mat);
        const mesh = new THREE.Mesh(makeGeo(G), mat);
        mesh.castShadow = whole ? key !== "fence" && key !== "water" && key !== "void" : true;
        mesh.receiveShadow = whole ? key !== "fence" : true;
        group.add(mesh);
      } else mergeInto(GL, key, G);
    });
  };
  campusLocations.forEach((loc) => {
    const id = loc.id, b = new MeshBuilder();
    const off = OFF_CAMPUS_IDS.has(id);
    const ctxStyle = (n) => { const k = FACADE[n].win; return k === "punched" ? "ctxA" : k === "louver" ? "ctxC" : "ctxB"; };
    const parts = (BLOCKS[id] || []).map((p, i) => { const q = applySiteOffset(id, p); return buildBlock(b, off ? { ...q, ctx: true, style: ctxStyle(q.style) } : q, id * 10 + i); });
    const sp = buildSpecial(b, id);
    parts.forEach((p) => ALLPARTS.push({ id, ...p }));
    const group = new THREE.Group(), mats = [];
    addBuilder(b, group, mats, true);
    scene.add(group);
    rec[id] = { group, mats, parts, sp };
  });
  const ctx = new MeshBuilder();
  CONTEXT_BLOCKS.forEach((p, i) => { const r = buildBlock(ctx, p, 9000 + i); ALLPARTS.push({ id: 0, ...r }); });
  { const [x, z] = pxToM(562, 114); ctx.place(x, z, 0); for (let k = -2; k <= 2; k++) ctx.box("concreteWhite", k * 5.5, 56 * METERS_PER_PX / 2 + 2.2, 0.9, 0.9, 0, 14.5, 2, 2, { ao: 0.9 }); ctx.box("concreteWhite", 0, 56 * METERS_PER_PX / 2 + 2.2, 28, 1.6, 14.5, 15.6, 3, 3, { ao: 1 }); }
  buildBoundary(ctx, STREET_WALL, false);
  buildBoundary(ctx, PERIMETER_RUNS, false);
  { const rn = (a) => pxToM(668 + 428 * Math.sign(Math.cos(a)) * Math.pow(Math.abs(Math.cos(a)), 0.74), 672 + 105 * Math.sign(Math.sin(a)) * Math.pow(Math.abs(Math.sin(a)), 0.74));
    ctx.place(0, 0, 0); let prev = null;
    for (let k = 0; k <= 64; k++) { const a = Math.PI * 0.9 + ((Math.PI * 1.45) * k) / 64, pt = rn(a); if (prev) railRun(ctx, prev[0], prev[1], pt[0], pt[1]); prev = pt; } }
  const ground = new THREE.Group();
  addBuilder(ctx, ground, []);
  scene.add(ground);
  Object.entries(GL).forEach(([key, G]) => {
    const mesh = new THREE.Mesh(makeGeo(G), materialFor(key));
    mesh.castShadow = key !== "fence" && key !== "water" && key !== "void"; mesh.receiveShadow = key !== "fence";
    scene.add(mesh);
  });
  return rec;
}

function addGroundRibbon(points, widthPx, materialKey, y = 0.025) {
  if (!points || points.length < 2 || widthPx <= 0) return null;
  const centers = points.map(([x, z]) => groundWorldPoint(x, z, y));
  const halfWidth = widthPx * (WORLD_W / IMAGE_WIDTH) * 0.5;
  const positions = [], uvs = [], indices = [], colors = [];
  const cumulative = [0], normals = [];

  for (let i = 1; i < centers.length; i++) cumulative.push(cumulative[i - 1] + centers[i].distanceTo(centers[i - 1]));
  for (let i = 0; i < centers.length; i++) {
    const prev = centers[Math.max(0, i - 1)], next = centers[Math.min(centers.length - 1, i + 1)];
    let dx = next.x - prev.x, dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    normals.push([-dz, dx]);
  }

  centers.forEach((point, i) => {
    const before = normals[Math.max(0, i - 1)], after = normals[Math.min(normals.length - 1, i + 1)];
    let mx = before[0] + after[0], mz = before[1] + after[1];
    const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
    const denom = Math.max(0.35, Math.abs(mx * after[0] + mz * after[1]));
    const miter = Math.min(halfWidth / denom, halfWidth * 2.2);
    positions.push(point.x + mx * miter, y, point.z + mz * miter);
    positions.push(point.x - mx * miter, y, point.z - mz * miter);
    const u = cumulative[i] / 7.5;
    uvs.push(u, 0, u, 1);
    colors.push(1, 1, 1, 1, 1, 1);
  });

  for (let i = 0; i < centers.length - 1; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    indices.push(a, c, b, a, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, materialFor(materialKey));
  mesh.receiveShadow = true; mesh.castShadow = false;
  scene.add(mesh);
  return mesh;
}

function addOvalGroundBand(cx, cy, outerRx, outerRy, innerRx, innerRy, materialKey, y = 0.022, exponent = 0.74) {
  const segments = 220, positions = [], uvs = [], indices = [], colors = [];
  const point = (rx, ry, a) => {
    const ca = Math.cos(a), sa = Math.sin(a);
    return groundWorldPoint(cx + rx * Math.sign(ca) * Math.pow(Math.abs(ca), exponent), cy + ry * Math.sign(sa) * Math.pow(Math.abs(sa), exponent), y);
  };
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const outer = point(outerRx, outerRy, a), inner = point(innerRx, innerRy, a);
    positions.push(outer.x, y, outer.z, inner.x, y, inner.z);
    const u = (i / segments) * 18;
    uvs.push(u, 0, u, 1);
    colors.push(1, 1, 1, 1, 1, 1);
    if (i < segments) {
      const k = i * 2;
      indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, materialFor(materialKey));
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

function addCourtSurface(cx, cy, widthPx, depthPx, rotation, isTennis = false, locId = 0) {
  const center = groundWorldPoint(cx, cy, 0.035);
  const group = new THREE.Group();
  group.position.copy(center);
  group.rotation.y = -(rotation || 0) * Math.PI / 180;
  const geo = new THREE.PlaneGeometry(widthPx * WORLD_W / IMAGE_WIDTH, depthPx * WORLD_W / IMAGE_WIDTH);
  const mat = new THREE.MeshStandardMaterial({ map: makeCourtTexture(isTennis), roughness: 0.94, metalness: 0, side: THREE.DoubleSide });
  if (locId) (LOC_GROUND_MATS[locId] = LOC_GROUND_MATS[locId] || []).push(mat);
  const surface = new THREE.Mesh(geo, mat);
  surface.rotation.x = -Math.PI / 2;
  surface.receiveShadow = true;
  group.add(surface);
  scene.add(group);
}

function addBuildingGroundPads() {
  const addPad = (p) => {
    const [x, z] = pxToM(p.cx, p.cy);
    const [w, d] = blockDims(p);
    const group = new THREE.Group();
    group.position.set(x * M, 0.012, z * M);
    group.rotation.y = -(p.rot || 0) * Math.PI / 180;
    const geo = new THREE.PlaneGeometry((w + 1.2) * M, (d + 1.2) * M);
    addWhiteVertexColors(geo);
    const pad = new THREE.Mesh(geo, materialFor("pavement"));
    pad.rotation.x = -Math.PI / 2; pad.receiveShadow = true;
    group.add(pad); scene.add(group);

    if (p.entrance) {
      const ex = (p.entrance.x || 0) * (w / 2 - 3);
      const z0 = d / 2 + 0.6, z1 = z0 + 7.5;
      const a = (p.rot || 0) * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
      const toPx = (lx, lz) => [p.cx + (lx * c - lz * sn) / METERS_PER_PX, p.cy + (lx * sn + lz * c) / METERS_PER_PX];
      const walkWidthM = Math.max(3.0, (p.entrance.w || 3.0) + 0.6);
      addGroundRibbon([toPx(ex, z0), toPx(ex, z1)], walkWidthM / METERS_PER_PX, "pavement", 0.026);
    }
  };
  Object.entries(BLOCKS).forEach(([id, parts]) => parts.forEach((part) => addPad(applySiteOffset(Number(id), part))));
  CONTEXT_BLOCKS.forEach(addPad);
}

function buildGround() {
  const grassMap = makeProceduralGrassTexture(11, 6);
  const grassMat = new THREE.MeshStandardMaterial({ map: grassMap, roughness: 1, metalness: 0 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W, WORLD_H), grassMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const outerMap = makeProceduralGrassTexture(220, 220);
  const outer = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000), new THREE.MeshStandardMaterial({ map: outerMap, roughness: 1, metalness: 0 }));
  outer.rotation.x = -Math.PI / 2;
  outer.position.y = -0.055;
  outer.receiveShadow = true;
  scene.add(outer);

  const patches = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W, WORLD_H), new THREE.MeshStandardMaterial({ map: makeGroundPatchTexture(), transparent: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, roughness: 1, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  patches.rotation.x = -Math.PI / 2; patches.position.y = 0.012; patches.receiveShadow = true; patches.renderOrder = 1;
  scene.add(patches);

  LOC_GROUND_MATS[17] = [
    addOvalGroundBand(668, 672, 420, 98, 394, 72, "track", 0.022),
    addOvalGroundBand(668, 672, 414.5, 92.5, 412.5, 90.5, "trackMark", 0.024),
    addOvalGroundBand(668, 672, 401.5, 79.5, 399.5, 77.5, "trackMark", 0.024)
  ].map((mesh) => (mesh.material = mesh.material.clone()));

  COURT_LAYOUT.forEach((court) => addCourtSurface(court.x, court.y, court.w, court.d, court.rot, court.kind === "tennis", court.id));

  addBuildingGroundPads();
}

const createdPedestrianLinks = [];

function entranceEndpoint(id) {
  const original = (BLOCKS[id] || [])[0];
  if (!original || !original.entrance) return null;
  const p = applySiteOffset(id, original), [w, d] = blockDims(p);
  const lx = (p.entrance.x || 0) * (w / 2 - 3), lz = d / 2 + 0.6 + 7.5;
  const a = (p.rot || 0) * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
  return [p.cx + (lx * c - lz * sn) / METERS_PER_PX, p.cy + (lx * sn + lz * c) / METERS_PER_PX];
}

function segmentHitsRect(a, b, rect, margin = 0) {
  const angle = (rect.rot || 0) * Math.PI / 180, c = Math.cos(angle), sn = Math.sin(angle);
  const toLocal = ([x, z]) => { const dx = x - rect.cx, dz = z - rect.cz; return [dx * c + dz * sn, -dx * sn + dz * c]; };
  const p0 = toLocal(a), p1 = toLocal(b), dx = p1[0] - p0[0], dz = p1[1] - p0[1];
  const minX = -rect.w / 2 - margin, maxX = rect.w / 2 + margin, minZ = -rect.d / 2 - margin, maxZ = rect.d / 2 + margin;
  let t0 = 0, t1 = 1;
  const clip = (p, q) => { if (Math.abs(p) < 1e-9) return q >= 0; const r = q / p; if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; } return true; };
  return clip(-dx, p0[0] - minX) && clip(dx, maxX - p0[0]) && clip(-dz, p0[1] - minZ) && clip(dz, maxZ - p0[1]) && t1 >= t0;
}

function pxCourtRect(court) {
  return { cx: (court.x - IMAGE_WIDTH / 2) * METERS_PER_PX, cz: (court.y - IMAGE_HEIGHT / 2) * METERS_PER_PX, w: court.w * METERS_PER_PX, d: court.d * METERS_PER_PX, rot: court.rot };
}

function addCampusWalkways() {
  const partToPhotoRect = (pt) => ({ cx: pt.cx / METERS_PER_PX + IMAGE_WIDTH / 2, cz: pt.cz / METERS_PER_PX + IMAGE_HEIGHT / 2, w: pt.w / METERS_PER_PX, d: pt.d / METERS_PER_PX, rot: pt.rot || 0 });
  const courtToPhotoRect = (court) => ({ cx: court.x, cz: court.y, w: court.w, d: court.d, rot: court.rot });
  PEDESTRIAN_LINKS.forEach(([fromId, toId]) => {
    const a = entranceEndpoint(fromId), b = entranceEndpoint(toId);
    if (!a || !b) return;
    const blockedByBuilding = ALLPARTS.some((pt) => pt.id !== fromId && pt.id !== toId && segmentHitsRect(a, b, partToPhotoRect(pt), 1.5));
    const blockedByCourt = COURT_LAYOUT.some((court) => segmentHitsRect(a, b, courtToPhotoRect(court), 1.5));
    if (blockedByBuilding || blockedByCourt) return;
    addGroundRibbon([a, b], 8.5, "pavement", 0.028);
    createdPedestrianLinks.push({ from: fromId, to: toId, points: [a, b] });
  });
}

function rectsOverlap(a, b, padding = 0) {
  const axes = (r) => { const t = (r.rot || 0) * Math.PI / 180; return [[Math.cos(t), Math.sin(t)], [-Math.sin(t), Math.cos(t)]]; };
  const A = axes(a), B = axes(b);
  for (const axis of A.concat(B)) {
    const ra = Math.abs(axis[0] * A[0][0] + axis[1] * A[0][1]) * a.w / 2 + Math.abs(axis[0] * A[1][0] + axis[1] * A[1][1]) * a.d / 2;
    const rb = Math.abs(axis[0] * B[0][0] + axis[1] * B[0][1]) * b.w / 2 + Math.abs(axis[0] * B[1][0] + axis[1] * B[1][1]) * b.d / 2;
    const distance = Math.abs((b.cx - a.cx) * axis[0] + (b.cz - a.cz) * axis[1]);
    if (distance >= ra + rb + padding) return false;
  }
  return true;
}

function partRect(pt) { return { cx: pt.cx, cz: pt.cz, w: pt.w, d: pt.d, rot: pt.rot || 0 }; }

function runSpatialAudit() {
  const buildingCollisions = [];
  for (let i = 0; i < ALLPARTS.length; i++) for (let j = i + 1; j < ALLPARTS.length; j++) {
    const a = ALLPARTS[i], b = ALLPARTS[j];
    if (a.id === b.id || (a.id === 0 && b.id === 0)) continue;
    if (rectsOverlap(partRect(a), partRect(b), 0.12)) buildingCollisions.push({ a: a.id, b: b.id, type: "building-footprint" });
  }
  const courtCollisions = [], courtBuildingCollisions = [], roadBuildingCollisions = [];
  const roadCenterPaths = STREET_WALL.map((wallRun) => wallRun.map(([x, y], i) => {
    const prev = wallRun[Math.max(0, i - 1)], next = wallRun[Math.min(wallRun.length - 1, i + 1)];
    const dx = next[0] - prev[0], dy = next[1] - prev[1], len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len, ny = dx / len; if (ny < 0) { nx *= -1; ny *= -1; }
    return [x + nx * 34, y + ny * 34];
  }));
  ALLPARTS.forEach((pt) => {
    const rectPx = { cx: pt.cx / METERS_PER_PX + IMAGE_WIDTH / 2, cz: pt.cz / METERS_PER_PX + IMAGE_HEIGHT / 2, w: pt.w / METERS_PER_PX, d: pt.d / METERS_PER_PX, rot: pt.rot || 0 };
    const onRoad = roadCenterPaths.some((path) => path.slice(1).some((point, i) => segmentHitsRect(path[i], point, rectPx, 41)));
    if (onRoad) roadBuildingCollisions.push({ building: pt.id, type: "road-or-sidewalk-footprint" });
  });
  for (let i = 0; i < COURT_LAYOUT.length; i++) {
    const court = COURT_LAYOUT[i], rect = pxCourtRect(court);
    for (let j = i + 1; j < COURT_LAYOUT.length; j++) if (rectsOverlap(rect, pxCourtRect(COURT_LAYOUT[j]), 0.12)) courtCollisions.push([court.id, COURT_LAYOUT[j].id]);
    ALLPARTS.forEach((pt) => { if (pt.id !== court.id && rectsOverlap(rect, partRect(pt), 0.12)) courtBuildingCollisions.push({ court: court.id, building: pt.id }); });
  }

  const specialFootprints = [
    { id: 16, name: "Grandstand", x: 718, y: 545, w: 41.2, d: 10.8, rot: 2 },
    { id: 29, name: "Water Tower", x: 869, y: 252, w: 9.2, d: 9.2, rot: 0 },
    { id: 32, name: "Amphitheater", x: 581, y: 363, w: 17.4, d: 14.5, rot: 200 },
    { id: 37, name: "Swimming Pool", x: 1125, y: 425, w: 41, d: 19.5, rot: 22 },
    { id: 38, name: "Multi-Purpose Building", x: 1324, y: 468, w: 64.2, d: 23.5, rot: 21.3 },
    { id: 45, name: "NDC Covered Court", x: 1334, y: 129, w: 25, d: 15, rot: 0 }
  ].map((item) => ({ ...item, cx: (item.x - IMAGE_WIDTH / 2) * METERS_PER_PX, cz: (item.y - IMAGE_HEIGHT / 2) * METERS_PER_PX, w: item.w / METERS_PER_PX, d: item.d / METERS_PER_PX }));
  const specialReview = [];
  specialFootprints.forEach((special) => ALLPARTS.forEach((pt) => {
    if (pt.id !== special.id && rectsOverlap(special, partRect(pt), 0.12)) specialReview.push({ structure: special.name, id: special.id, nearbyBuilding: pt.id, type: "approximate-special-footprint-review" });
  }));

  const report = {
    generatedAt: new Date().toISOString(),
    coordinateNote: "Image-space footprint estimates; METERS_PER_PX is not surveyed. Special-structure extents are approximate.",
    siteOffsets: Object.entries(SITE_OFFSETS).map(([id, offset]) => ({ id: Number(id), dxPx: offset[0], dyPx: offset[1] })),
    courtLayout: COURT_LAYOUT.map(({ id, x, y, w, d, rot }) => ({ id, x, y, w, d, rot })),
    buildingCollisions, courtCollisions, courtBuildingCollisions, roadBuildingCollisions, specialReview,
    pedestrianLinksCreated: createdPedestrianLinks.map(({ from, to }) => [from, to]),
    pedestrianLinksRequested: PEDESTRIAN_LINKS.map((pair) => pair.slice()),
    status: buildingCollisions.length || courtCollisions.length || courtBuildingCollisions.length || roadBuildingCollisions.length ? "review-required" : specialReview.length ? "approximate-special-review-required" : "clear"
  };
  window.__PUP_CAMPUS_SPATIAL_AUDIT__ = report;
  console.groupCollapsed("PUP campus spatial audit");
  console.info("Building footprint conflicts:", buildingCollisions);
  console.info("Court conflicts:", courtCollisions);
  console.info("Court/building conflicts:", courtBuildingCollisions);
  console.info("Road/building conflicts:", roadBuildingCollisions);
  console.info("Approximate special-structure review:", specialReview);
  console.info("Pedestrian links created:", report.pedestrianLinksCreated);
  console.groupEnd();
  return report;
}

const MPP = METERS_PER_PX;
const CAMPUS_HALF = [(IMAGE_WIDTH * MPP) / 2, (IMAGE_HEIGHT * MPP) / 2];
const mToPx = (x, z) => [x / MPP + IMAGE_WIDTH / 2, z / MPP + IMAGE_HEIGHT / 2];

const ST = (() => {
  const run = STREET_WALL[STREET_WALL.length - 1], a = pxToM(...STREET_WALL[0][0]), b = pxToM(...run[run.length - 1]);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), dx = (b[0] - a[0]) / len, dz = (b[1] - a[1]) / len;
  return { ox: a[0], oz: a[1], dx, dz, nx: -dz, nz: dx, deg: (Math.atan2(dz, dx) * 180) / Math.PI };
})();
const stToWorld = (u, v) => [ST.ox + ST.dx * u + ST.nx * v, ST.oz + ST.dz * u + ST.nz * v];
const stFromWorld = (x, z) => { const rx = x - ST.ox, rz = z - ST.oz; return [rx * ST.dx + rz * ST.dz, rx * ST.nx + rz * ST.nz]; };

const PERIMETER_RUNS = [[[1640, 584], [1640, 500], [1580, 440], [1300, 370], [1130, 315], [1040, 255], [930, 175], [690, 150], [560, 180], [330, 228], [60, 360], [60, 390], [150, 600], [255, 860], [403, 922], [440, 912]]];
const GATE_U = [168, 206];
const URBAN_TREES = [];
const createdTrails = [];

function buildStreet(b) {
  b.place(ST.ox, ST.oz, ST.deg);
  const U0 = -560, U1 = 820;
  const slab = (key, u0, u1, v0, v1, y1, tile) => b.box({ wall: "curb", top: key }, (u0 + u1) / 2, (v0 + v1) / 2, u1 - u0, v1 - v0, -0.15, y1, tile, tile, { ao: 1, rtw: tile, rth: tile });
  slab("pavement", U0, GATE_U[0], 0.2, 3.3, 0.2, 3); slab("pavement", GATE_U[1], U1, 0.2, 3.3, 0.2, 3);
  slab("pavers", GATE_U[0], GATE_U[1], -6, 3.3, 0.06, 2);
  slab("asphalt", U0, U1, 3.3, 16.1, 0.05, 6);
  slab("pavement", U0, U1, 16.1, 19.4, 0.2, 3);
  const line = (key, u0, u1, v0, v1) => b.top(key, u0, v0, u1, v1, 0.06, 4, 4);
  const zebra = [181, 193];
  line("roadline", U0, U1, 3.65, 3.8); line("roadline", U0, U1, 15.6, 15.75);
  line("roadyellow", U0, zebra[0] - 1, 9.55, 9.69); line("roadyellow", U0, zebra[0] - 1, 9.71, 9.85);
  line("roadyellow", zebra[1] + 1, U1, 9.55, 9.69); line("roadyellow", zebra[1] + 1, U1, 9.71, 9.85);
  for (let u = U0; u < U1; u += 9) if (u < zebra[0] - 4 || u > zebra[1] + 1) { line("roadline", u, u + 3, 6.4, 6.52); line("roadline", u, u + 3, 12.9, 13.02); }
  for (let k = 0; k < 12; k++) line("roadline", zebra[0] + k, zebra[0] + k + 0.5, 4.1, 15.3);
  for (let u = U0 + 14; u < U1; u += 28) {
    if (u > GATE_U[0] - 6 && u < GATE_U[1] + 6) continue;
    b.cyl("metal", u, 18.5, 0.1, 0.07, 0.2, 7.4, 8, 2, false);
    b.box("metal", u, 17.7, 0.1, 1.7, 7.25, 7.37, 1, 1, { ao: 1 }); b.box("canopy", u, 16.9, 0.4, 0.9, 7.1, 7.28, 1, 1, { ao: 1 });
    const u2 = u + 14;
    if (u2 > GATE_U[0] - 6 && u2 < GATE_U[1] + 6) continue;
    b.cyl("metal", u2, 2.3, 0.1, 0.07, 0.2, 7.4, 8, 2, false);
    b.box("metal", u2, 3.1, 0.1, 1.7, 7.25, 7.37, 1, 1, { ao: 1 }); b.box("canopy", u2, 3.9, 0.4, 0.9, 7.1, 7.28, 1, 1, { ao: 1 });
  }
  const trng = seeded(31);
  for (let u = U0 + 5; u < U1; u += 15) {
    if (!(u > GATE_U[0] - 10 && u < GATE_U[1] + 10)) { const [x, z] = stToWorld(u + trng() * 3, 1.8); URBAN_TREES.push({ x, z, r: 3 + trng() * 1.2 }); }
    const [x2, z2] = stToWorld(u + 7 + trng() * 3, 17.9); URBAN_TREES.push({ x: x2, z: z2, r: 3 + trng() * 1.2 });
  }
  const prng = seeded(53);
  PERIMETER_RUNS.forEach((run) => {
    for (let i = 0; i < run.length - 1; i++) {
      const a = pxToM(...run[i]), c = pxToM(...run[i + 1]), len = Math.hypot(c[0] - a[0], c[1] - a[1]), dx = (c[0] - a[0]) / len, dz = (c[1] - a[1]) / len;
      for (let t = 4; t < len - 4; t += 11 + prng() * 4) {
        const px = a[0] + dx * t, pz = a[1] + dz * t, nx = -dz, nz = dx, sgn = nx * px + nz * pz >= 0 ? 1 : -1;
        const x = px + nx * sgn * 5.5, z = pz + nz * sgn * 5.5;
        if (stFromWorld(x, z)[1] > -6) continue;
        URBAN_TREES.push({ x, z, r: 3.2 + prng() * 1.3 });
      }
    }
  });
}

function liteBlock(b, x, z, rot, w, d, floors, style, hip) {
  const st = FACADE[style], H = floors * st.th;
  b.place(x, z, rot);
  b.box({ wall: "wall:" + style, top: "roofflat" }, 0, 0, w, d, 0, H, st.tw, st.th, { ao: 0.85, rtw: 3, rth: 3, noTop: !!hip });
  if (hip) b.hipRoof("roof:" + hip, 0, 0, w, d, H, Math.min(d * 0.28, 3), 0.6, undefined, 1.2, "soffit");
  else b.box("trim", 0, 0, w + 0.4, d + 0.4, H - 0.1, H + 0.3, 2, 1, { ao: 1 });
}

function planSurroundings(near, far) {
  const rnd = seeded(4172), [hx, hz] = CAMPUS_HALF, CU = 34, RV = 34;
  const STYLES = ["ctxA", "ctxB", "ctxC"];
  let idx = 0;
  for (const side of [1, -1]) for (let k = 0; k < 46; k++) for (let iu = -48; iu <= 48; iu++) {
    const w = 13 + rnd() * 14, d = 12 + rnd() * 12, lu = iu * CU + (rnd() - 0.5) * 3;
    const lv = side > 0 ? 21.5 + d / 2 + k * RV : -(7 + d / 2 + k * RV);
    const [x, z] = stToWorld(lu, lv), dist = Math.hypot(x, z), r = Math.hypot(w, d) / 2;
    if (dist > 1550) continue;
    if (side < 0 && Math.abs(x) < hx + 16 + r * 0.7 && Math.abs(z) < hz + 16 + r * 0.7) continue;
    const roll = rnd(), openLot = side > 0 && k === 0 && lu + w / 2 > GATE_U[0] - 10 && lu - w / 2 < GATE_U[1] + 10;
    if (openLot || roll > (dist < 300 ? 0.8 : 0.9) - 0.3 * Math.min(1, dist / 1400)) {
      if (!openLot && rnd() < 0.55) continue;
      if (dist > 800) continue;
      for (let t = 0, n = 3 + ((rnd() * 4) | 0); t < n; t++) URBAN_TREES.push({ x: x + (rnd() - 0.5) * w, z: z + (rnd() - 0.5) * d, r: 3 + rnd() * 2.6 });
      continue;
    }
    const maxF = dist < 260 ? 3 : dist < 520 ? 4 : dist < 900 ? 6 : 8;
    let floors = 2 + Math.floor(Math.pow(rnd(), 1.4) * (maxF - 1)), bw = w, bd = d;
    if (dist > 650 && rnd() < 0.05) { floors = 9 + ((rnd() * 6) | 0); bw = 16 + rnd() * 6; bd = 16 + rnd() * 6; }
    let style = STYLES[(rnd() * STYLES.length) | 0];
    if (floors <= 2 && rnd() < 0.2) style = "ctxA";
    const hip = floors <= 3 && rnd() < 0.55 ? "steel" : null;
    const rot = ST.deg + (side > 0 ? 180 : 0) + (k > 0 && rnd() < 0.5 ? 180 : 0);
    const dr = Math.max(Math.abs(x) - hx, Math.abs(z) - hz, 0);
    if (dr < 170) {
      near.place(x, z, rot);
      near.box({ wall: "concrete", top: "pavement" }, 0, 0, bw + 5, bd + 5, -0.15, 0.04, 3, 3, { ao: 1, rtw: 3, rth: 3 });
      const [cx, cy] = mToPx(x, z);
      buildBlock(near, { cx, cy, w: bw / MPP, d: bd / MPP, rot, floors, style, roof: hip ? { type: "hip", mat: hip, rise: 1.6 + rnd() * 1.2 } : { type: "flat", parapet: 0.6 + rnd() * 0.5 }, bands: floors > 2, minD: 8, ctx: true, entrance: floors <= 4 ? { x: 0, w: 3 } : undefined }, 7000 + idx++);
    } else liteBlock(far, x, z, rot, bw, bd, floors, style, hip);
  }
}

function buildStreetAndSurroundings() {
  const street = new MeshBuilder(), near = new MeshBuilder(), far = new MeshBuilder(), decals = {};
  buildStreet(street);
  planSurroundings(near, far);
  const flush = (b, cast, receive) => Object.entries(b.arrays(M)).forEach(([key, G]) => {
    let mat = materialFor(key);
    if (key.startsWith("road")) mat = decals[key] || (decals[key] = Object.assign(materialFor(key).clone(), { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    const mesh = new THREE.Mesh(makeGeo(G), mat);
    mesh.castShadow = cast && key !== "fence"; mesh.receiveShadow = receive;
    scene.add(mesh);
  });
  flush(street, false, true);
  flush(near, true, true);
  flush(far, false, false);
}

const TRAIL_LINKS = [[1, 3], [3, 7], [9, 8], [8, 10], [12, 13], [13, 14], [14, 21], [24, 25], [25, 26], [26, 27], [29, 30], [30, 34], [30, 31], [34, 35], [33, 11], [38, 39], [40, 41], [41, 42], [20, 15]];
const TRAIL_SPECIALS = [[16, 718, 545, 45.2, 14.8, 2], [37, 1125, 425, 41, 19.5, 22], [38, 1324, 468, 64.2, 23.5, 21.3], [32, 581, 363, 19, 16, 200], [45, 1334, 129, 25, 15, 0], [12, 566, 512, 12, 12, 0],
  [11, 683, 473, 16, 9, 8], [10, 886, 452, 11, 11, 0], [8, 835, 489, 9, 8, 0], [13, 330, 480, 15, 15, 0], [29, 869, 252, 10, 10, 0], [25, 630, 262, 14, 4, 0], [1, 1294, 678, 9, 5, -18], [2, 1205, 699, 11, 3, -18], [15, 116, 436, 8, 8, 0]];

function addCampusTrails() {
  const rects = [
    ...ALLPARTS.map((pt) => ({ id: pt.id, cx: pt.cx / MPP + IMAGE_WIDTH / 2, cz: pt.cz / MPP + IMAGE_HEIGHT / 2, w: pt.w / MPP, d: pt.d / MPP, rot: pt.rot || 0 })),
    ...COURT_LAYOUT.map((c) => ({ id: c.id, cx: c.x, cz: c.y, w: c.w, d: c.d, rot: c.rot })),
    ...TRAIL_SPECIALS.map(([id, x, y, w, d, rot]) => ({ id, cx: x, cz: y, w: w / MPP, d: d / MPP, rot }))
  ];
  const onOval = (a, b) => { for (let i = 0; i <= 40; i++) { const t = i / 40, x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t; if (Math.pow(Math.abs(x - 668) / 442, 2 / 0.74) + Math.pow(Math.abs(y - 672) / 120, 2 / 0.74) <= 1) return true; } return false; };
  const point = (id) => entranceEndpoint(id) || [locById.get(id).coordinates.center.x, locById.get(id).coordinates.center.y];
  TRAIL_LINKS.forEach(([from, to]) => {
    const a = point(from), b = point(to);
    if (onOval(a, b) || rects.some((r) => r.id !== from && r.id !== to && segmentHitsRect(a, b, r, 11))) return;
    addGroundRibbon([a, b], 10, "pavement", 0.027);
    createdTrails.push([a, b]);
  });
}

const SUN = [0.60, 0.24, 0.52];
const HAZE = [188, 195, 206];
const HAZE_HEX = (HAZE[0] << 16) | (HAZE[1] << 8) | HAZE[2];

const SKY_RAMP = [[-90, [96, 102, 112]], [-8, [150, 158, 170]], [-2, HAZE], [1.5, HAZE], [7, [176, 186, 200]], [16, [150, 164, 184]], [32, [118, 135, 160]], [55, [92, 110, 138]], [90, [70, 86, 114]]];

const skyRamp = (e) => {
  let i = 1;
  while (i < SKY_RAMP.length - 1 && SKY_RAMP[i][0] < e) i++;
  const [e0, c0] = SKY_RAMP[i - 1], [e1, c1] = SKY_RAMP[i], t = Math.min(1, Math.max(0, (e - e0) / (e1 - e0)));
  return [c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t];
};

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const hash2 = (ix, iy) => { let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbm(x, y, oct) {
  let s = 0, a = 0.5;
  for (let i = 0; i < oct; i++) { s += a * vnoise(x, y); const nx = x * 1.62 - y * 1.21 + 17.1, ny = x * 1.21 + y * 1.62 + 5.3; x = nx; y = ny; a *= 0.5; }
  return s;
}

function paintSky(c) {
  // Seamless neutral gradient dome: horizon haze fading to a deeper cool zenith, a soft low sun glow, and dithering to prevent banding.
  const W = c.width, H = c.height, g = c.getContext("2d"), D = 180 / Math.PI;
  const sn = Math.hypot(...SUN), sd = SUN.map((v) => v / sn), rnd = seeded(5);
  const im = g.createImageData(W, H), d = im.data;
  for (let y = 0; y < H; y++) {
    const el = (0.5 - (y + 0.5) / H) * Math.PI, e = el * D, ce = Math.cos(el), dy = Math.sin(el), base = skyRamp(e);
    for (let x = 0; x < W; x++) {
      const az = ((x + 0.5) / W - 0.5) * Math.PI * 2;
      const th = Math.acos(Math.min(1, Math.max(-1, ce * Math.cos(az) * sd[0] + dy * sd[1] + ce * Math.sin(az) * sd[2]))) * D;
      const glow = 0.2 * Math.exp(-((th / 34) ** 2)) + 0.16 * Math.exp(-((th / 9) ** 2));
      const hz = 0.1 * Math.exp(-Math.abs(e - 2) / 5) * (e > -6 ? 1 : 0);
      const o = (y * W + x) * 4, n = (rnd() + rnd() - 1) * 1.1;
      d[o] = base[0] + (250 - base[0]) * (glow + hz) + n;
      d[o + 1] = base[1] + (248 - base[1]) * (glow + hz) + n;
      d[o + 2] = base[2] + (244 - base[2]) * (glow + hz) + n;
      d[o + 3] = 255;
    }
  }
  g.putImageData(im, 0, 0);
}

let skyDome = null;

function makeSkyTexture() {
  const W = 2048, c = cvs(W, W / 2);
  paintSky(c);
  const t = new THREE.CanvasTexture(c);
  t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
  const e = cvs(1024, 512);
  e.getContext("2d").drawImage(c, 0, 0, 1024, 512);
  const env = new THREE.CanvasTexture(e);
  env.mapping = THREE.EquirectangularReflectionMapping; env.encoding = THREE.sRGBEncoding;
  return { dome: t, env };
}

function makeSkyDome(tex) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex } }, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    vertexShader: "varying vec3 vDir; void main() { vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }",
    fragmentShader: "uniform sampler2D map; varying vec3 vDir; void main() { vec3 d = normalize(vDir); float u = atan(d.z, d.x) * 0.15915494 + 0.5; float v = asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5; gl_FragColor = vec4(texture2D(map, vec2(u, v)).rgb, 1.0); }"
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(450, 48, 32), mat);
  mesh.renderOrder = -1000; mesh.frustumCulled = false;
  return mesh;
}

function setShadowFrustum(center, half) {
  const c = sun.shadow.camera;
  c.left = -half; c.right = half; c.top = half * 0.75; c.bottom = -half * 0.75; c.near = 20; c.far = 560;
  c.updateProjectionMatrix();
  sun.target.position.copy(center);
  sun.position.copy(center).addScaledVector(sunDirV, 280);
  sun.target.updateMatrixWorld();
}

function setupLighting() {
  sunDirV = new THREE.Vector3(...SUN).normalize();
  scene.add(new THREE.HemisphereLight(0xdde5f0, 0x5d636c, 0.7));
  sun = new THREE.DirectionalLight(0xfff0de, 2.3);
  sun.castShadow = true;
  const SH = renderer.capabilities.maxTextureSize >= 4096 && Math.min(screen.width, screen.height) > 700 ? 4096 : 2048;
  sun.shadow.mapSize.set(SH, SH); sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.06; sun.shadow.radius = 2.5;
  scene.add(sun, sun.target);
  setShadowFrustum(new THREE.Vector3(8, 0, 8), 112);
  const fill = new THREE.DirectionalLight(0xa9b8d4, 0.34); fill.position.set(-90, 40, -70); scene.add(fill);
  const tex = makeSkyTexture();
  skyDome = makeSkyDome(tex.dome);
  scene.add(skyDome);
  renderer.setClearColor(HAZE_HEX);
  try { const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromEquirectangular(tex.env).texture; pm.dispose(); } catch (e) { console.warn("environment lighting unavailable", e); }
  tex.env.dispose();
  scene.fog = new THREE.Fog(HAZE_HEX, 210, 820);
}

let selRing = null;
const ringMat = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });

function addMarkerRings() {
  const geo = new THREE.RingGeometry(1.5, 1.85, 48).rotateX(-Math.PI / 2);
  pins.forEach((p, id) => {
    if (categoryOf(locById.get(id)) !== "landmark") return;
    const ring = new THREE.Mesh(geo, ringMat(0xffffff, 0.55));
    ring.position.set(p.base.x, 0.09, p.base.z); ring.renderOrder = 3;
    scene.add(ring);
  });
  selRing = new THREE.Mesh(new THREE.RingGeometry(2.1, 2.45, 56).rotateX(-Math.PI / 2), ringMat(0xffffff, 0.9));
  selRing.renderOrder = 4; selRing.visible = false;
  scene.add(selRing);
}

function addCampusEmphasis() {
  // Veil everything outside the Main Campus boundary and trace the boundary with a thin neutral line.
  const toW = ([px, py]) => { const [x, z] = pxToM(px, py); return [x * M, z * M]; };
  const poly = MAIN_CAMPUS_POLY.map(toW), big = 1500;
  const veil = new THREE.Shape([new THREE.Vector2(-big, -big), new THREE.Vector2(big, -big), new THREE.Vector2(big, big), new THREE.Vector2(-big, big)]);
  veil.holes.push(new THREE.Path(poly.map(([x, z]) => new THREE.Vector2(x, -z))));
  const mk = (geo, color, opacity, y, order = 2) => {
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
    mesh.position.y = y; mesh.renderOrder = order; scene.add(mesh);
  };
  mk(new THREE.ShapeGeometry(veil).rotateX(-Math.PI / 2), 0x12161f, 0.46, 0.06);
  const pos = [], hw = 0.3;
  poly.forEach((a, k) => {
    const c = poly[(k + 1) % poly.length], dx = c[0] - a[0], dz = c[1] - a[1], len = Math.hypot(dx, dz) || 1, nx = (-dz / len) * hw, nz = (dx / len) * hw;
    const A = [a[0] - nx, a[1] - nz], B = [a[0] + nx, a[1] + nz], C = [c[0] + nx, c[1] + nz], D = [c[0] - nx, c[1] - nz];
    [A, B, C, A, C, D].forEach((p) => pos.push(p[0], 0, p[1]));
    const j = 0.42; [[-j, -j], [j, -j], [j, j], [-j, -j], [j, j], [-j, j]].forEach(([ox, oz]) => pos.push(a[0] + ox, 0, a[1] + oz));
  });
  const lg = new THREE.BufferGeometry(); lg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  mk(lg, 0xffffff, 0.6, 0.07, 3);
}

function addContactShadows() {
  const c = cvs(64, 64), g = c.getContext("2d"), gr = g.createRadialGradient(32, 32, 6, 32, 32, 32);
  gr.addColorStop(0, "rgba(0,0,0,0.55)"); gr.addColorStop(0.55, "rgba(0,0,0,0.38)"); gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  ALLPARTS.forEach((pt) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(pt.cx * M, 0.03, pt.cz * M);
    m.rotation.y = (-pt.rot * Math.PI) / 180;
    m.scale.set((pt.w + 7) * M, 1, (pt.d + 7) * M);
    m.renderOrder = 1;
    scene.add(m);
  });
}

function addTrees() {
  const raw = TREE_DATA.split(";").map((s) => s.split(",").map(Number));
  const courtRects = COURT_LAYOUT.map(pxCourtRect);
  const streetPaths = STREET_WALL.map((wallRun) => wallRun.map(([x, y], i) => {
    const prev = wallRun[Math.max(0, i - 1)], next = wallRun[Math.min(wallRun.length - 1, i + 1)];
    const dx = next[0] - prev[0], dy = next[1] - prev[1], len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len, ny = dx / len; if (ny < 0) { nx *= -1; ny *= -1; }
    return [x + nx * 34, y + ny * 34];
  }));
  const distanceToSegment = (p, a, b) => { const dx=b[0]-a[0], dy=b[1]-a[1], l2=dx*dx+dy*dy || 1; const t=Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/l2)); return Math.hypot(p[0]-(a[0]+t*dx),p[1]-(a[1]+t*dy)); };
  const nearRoad = (px, py) => streetPaths.some((path) => path.slice(1).some((point, i) => distanceToSegment([px, py], path[i], point) < 42));
  const taken = (x, z, px, py) => ALLPARTS.some((pt) => inPart(pt, x, z, 4.0)) ||
    Object.values(SPECIAL_R).some(([sx, sy, r]) => { const [wx, wz] = pxToM(sx, sy); return Math.hypot(x - wx, z - wz) < r + 3; }) ||
    courtRects.some((rect) => rectsOverlap(rect, { cx: x, cz: z, w: 1.8, d: 1.8, rot: 0 }, 0.25)) || nearRoad(px, py);
  const ovalEdge = Array.from({ length: 720 }, (_, i) => { const a = (i / 720) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a); return [668 + 420 * Math.sign(ca) * Math.pow(Math.abs(ca), 0.74), 672 + 98 * Math.sign(sa) * Math.pow(Math.abs(sa), 0.74)]; });
  const onOval = (px, py, rp) => Math.pow(Math.abs(px - 668) / 420, 2 / 0.74) + Math.pow(Math.abs(py - 672) / 98, 2 / 0.74) <= 1 || ovalEdge.some(([ex, ey]) => Math.hypot(px - ex, py - ey) < rp * 0.95);
  const rnd = seeded(2024), list = [];
  raw.forEach(([px, py, rp]) => { const [x, z] = pxToM(px, py); if (stFromWorld(x, z)[1] < -2 && !taken(x, z, px, py) && !onOval(px, py, rp)) list.push({ x, z, r: Math.max(2.2, rp * METERS_PER_PX * 0.95) }); });
  { const irnd = seeded(77), [hx, hz] = CAMPUS_HALF;
    for (let k = 0, added = 0; k < 7000 && added < 260; k++) {
      const x = (irnd() * 2 - 1) * (hx - 5), z = (irnd() * 2 - 1) * (hz - 5), [px, py] = mToPx(x, z);
      if (stFromWorld(x, z)[1] > -9 || vnoise(x * 0.035 + 4, z * 0.035 + 9) < 0.5) continue;
      if (taken(x, z, px, py) || onOval(px, py, 14) || list.some((t) => Math.hypot(t.x - x, t.z - z) < 7.5)) continue;
      if (createdTrails.some(([a, b]) => distanceToSegment([px, py], a, b) < 24)) continue;
      list.push({ x, z, r: 2.8 + irnd() * 2.2 }); added++;
    } }
  const far = URBAN_TREES.slice();
  const all = list.concat(far), N = all.length * 3;
  const leaf = cvs(64, 64), lg = leaf.getContext("2d");
  lg.fillStyle = "#6a8a3c"; lg.fillRect(0, 0, 64, 64);
  for (let k = 0; k < 420; k++) { lg.fillStyle = `rgba(${20 + rnd() * 40 | 0},${50 + rnd() * 70 | 0},${10 + rnd() * 30 | 0},${0.25 + rnd() * 0.4})`; lg.fillRect(rnd() * 64, rnd() * 64, 2 + rnd() * 5, 2 + rnd() * 5); }
  const foliage = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial({ map: toTex(leaf), roughness: 0.95, metalness: 0 }), N);
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.22, 0.34, 1, 6), new THREE.MeshStandardMaterial({ color: 0x5a4430, roughness: 1 }), all.length);
  const dummy = new THREE.Object3D(), col = new THREE.Color(), pal = [0x5d7f34, 0x4d6e2b, 0x6b8a3a, 0x3f5f27, 0x72923f];
  all.forEach((t, i) => {
    const th = 2.6 + t.r * 0.55 + rnd() * 1.2;
    dummy.position.set(t.x * M, (th / 2) * M, t.z * M); dummy.rotation.set(0, 0, 0); dummy.scale.set(M, th * M, M); dummy.updateMatrix(); trunks.setMatrixAt(i, dummy.matrix);
    [[0, 0, 0, 1], [0.5, -0.12, 0.3, 0.72], [-0.45, -0.18, -0.35, 0.68]].forEach(([ox, oy, oz, s], k) => {
      const rr = t.r * s;
      dummy.position.set((t.x + ox * t.r) * M, (th + t.r * 0.55 + oy * t.r) * M, (t.z + oz * t.r) * M);
      dummy.rotation.set(rnd() * 3, rnd() * 3, 0); dummy.scale.set(rr * M, rr * 0.82 * M, rr * M); dummy.updateMatrix();
      foliage.setMatrixAt(i * 3 + k, dummy.matrix);
      foliage.setColorAt(i * 3 + k, col.setHex(pal[(rnd() * pal.length) | 0]).offsetHSL(0, 0, (rnd() - 0.5) * 0.08));
    });
  });
  [foliage, trunks].forEach((m) => { m.castShadow = true; m.receiveShadow = true; m.instanceMatrix.needsUpdate = true; scene.add(m); });
  foliage.instanceColor.needsUpdate = true;
  const near = list, sc = cvs(64, 64), sg = sc.getContext("2d"), gr = sg.createRadialGradient(32, 32, 4, 32, 32, 32);
  gr.addColorStop(0, "rgba(0,0,0,0.5)"); gr.addColorStop(1, "rgba(0,0,0,0)"); sg.fillStyle = gr; sg.fillRect(0, 0, 64, 64);
  const sh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), near.length);
  near.forEach((t, i) => { dummy.position.set(t.x * M, 0.04, t.z * M); dummy.rotation.set(0, 0, 0); dummy.scale.set(t.r * 2.3 * M, 1, t.r * 2.3 * M); dummy.updateMatrix(); sh.setMatrixAt(i, dummy.matrix); });
  sh.renderOrder = 1; scene.add(sh);
}

const PIN_PX = 26;

const PIN_GLASS = {
  landmark: { top: [246, 247, 249], bottom: [204, 208, 216], litTop: [255, 255, 255], litBottom: [228, 231, 237], shade: [40, 44, 52], edge: [255, 255, 255], edgeLit: [255, 255, 255], glow: [255, 255, 255], ink: "#14161a" },
  academic: { top: [74, 80, 92], bottom: [34, 38, 46], litTop: [104, 112, 126], litBottom: [52, 58, 70], shade: [0, 0, 0], edge: [226, 229, 235], edgeLit: [255, 255, 255], glow: [255, 255, 255], ink: "#ffffff" }
};
const mixRgb = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

function drawPin(c, loc, h, a) {
  const lm = categoryOf(loc) === "landmark", P = PIN_GLASS[lm ? "landmark" : "academic"], g = c.getContext("2d");
  const cx = 64, cy = 62, r = 46, lit = Math.min(1, 0.45 * h + a), alpha = Math.min(0.96, 0.78 + 0.06 * h + 0.16 * a);
  const body = new Path2D();
  body.arc(cx, cy, r, 0, Math.PI * 2); body.moveTo(cx - 24, cy + 36); body.lineTo(cx + 24, cy + 36); body.lineTo(cx, 154); body.closePath();
  g.clearRect(0, 0, c.width, c.height);

  g.save(); g.fillStyle = "#000";
  g.shadowColor = `rgba(0,0,0,${0.34 + 0.14 * a})`; g.shadowBlur = 12 + 3 * a; g.shadowOffsetY = 5 + 2 * a; g.fill(body);
  const glow = 0.5 * h + 0.4 * a;
  if (glow > 0.01) { g.shadowColor = rgba(P.glow, glow); g.shadowBlur = 13; g.shadowOffsetY = 0; g.fill(body); }
  g.restore();
  g.globalCompositeOperation = "destination-out"; g.fillStyle = "#000"; g.fill(body); g.globalCompositeOperation = "source-over";

  const fillG = g.createLinearGradient(cx - 34, cy - 40, cx + 30, 154);
  fillG.addColorStop(0, rgba(mixRgb(P.top, P.litTop, lit), alpha)); fillG.addColorStop(1, rgba(mixRgb(P.bottom, P.litBottom, lit), alpha));
  g.fillStyle = fillG; g.fill(body);

  const w = 5 + h + 2 * a;
  g.save(); g.clip(body);
  const shade = g.createRadialGradient(cx - 14, cy - 18, r * 0.5, cx - 14, cy - 18, r * 1.5);
  shade.addColorStop(0, rgba(P.shade, 0)); shade.addColorStop(1, rgba(P.shade, 0.22));
  g.fillStyle = shade; g.fillRect(0, 0, c.width, c.height);
  g.save(); g.translate(cx - 8, cy - 24); g.rotate(-0.45); g.beginPath(); g.ellipse(0, 0, 34, 19, 0, 0, Math.PI * 2);
  const sheen = g.createLinearGradient(0, -19, 0, 19);
  sheen.addColorStop(0, `rgba(255,255,255,${0.34 + 0.1 * lit})`); sheen.addColorStop(1, "rgba(255,255,255,0.02)");
  g.fillStyle = sheen; g.fill(); g.restore();
  const rim = g.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  rim.addColorStop(0, "rgba(255,255,255,0.8)"); rim.addColorStop(0.55, "rgba(255,255,255,0.18)"); rim.addColorStop(1, "rgba(255,255,255,0.06)");
  g.lineWidth = 3; g.strokeStyle = rim; g.beginPath(); g.arc(cx, cy, r - w / 2 - 1.8, 0, Math.PI * 2); g.stroke();
  g.restore();

  g.lineWidth = w; g.strokeStyle = rgba(mixRgb(mixRgb(P.edge, P.edgeLit, h), [255, 255, 255], a), 0.94);
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
  if (a > 0.01) { g.lineWidth = 4; g.strokeStyle = rgba(P.edge, a); g.beginPath(); g.arc(cx, cy, r - 9, 0, Math.PI * 2); g.stroke(); }

  g.save(); g.fillStyle = P.ink; g.font = `700 ${String(loc.id).length > 1 ? 52 : 62}px Manrope, Arial, sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
  if (!lm) { g.shadowColor = "rgba(0,0,0,0.4)"; g.shadowBlur = 4; g.shadowOffsetY = 2; }
  g.fillText(String(loc.id), cx, cy + 3); g.restore();
}

function makePinTexture(loc) {
  const c = cvs(128, 160);
  drawPin(c, loc, 0, 0);
  const t = new THREE.CanvasTexture(c); t.encoding = THREE.sRGBEncoding; t.anisotropy = MAX_ANISO;
  return t;
}

function buildPin(loc) {
  const group = new THREE.Group(), spriteMat = new THREE.SpriteMaterial({ transparent: true, depthWrite: false });
  const tex = makePinTexture(loc);
  spriteMat.map = tex;
  const sprite = new THREE.Sprite(spriteMat);
  sprite.center.set(0.5, 0); sprite.renderOrder = 10; sprite.userData.id = loc.id;
  group.add(sprite);
  return { group, sprite, spriteMat, tex, lvl: { h: 0, a: 0 }, tgt: { h: 0, a: 0 }, state: "idle" };
}

// "Selected" only exists while the place card is open; closing the card returns the map to its neutral state.
const selectedId = () => (state.cardOpen ? state.activeId : null);

const isGuide = (id) => state.destIds.includes(id) || (state.destIds.length > 0 && id === state.activeId);

const isHot = (id) => id !== selectedId() && (id === hoverId || id === previewId);

function applyPinTexture(p, loc) {
  const st = loc.id === selectedId() ? "active" : isHot(loc.id) ? "hover" : "idle";
  if (p.state === st) return;
  p.state = st;
  p.tgt.h = st === "hover" ? 1 : 0; p.tgt.a = st === "active" ? 1 : 0;
  p.spriteMat.depthTest = st !== "active";
}

function resolvePinOverlap() {
  const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight, v = new THREE.Vector3();
  const order = [...pins.keys()].sort((a, b) => {
    const sa = (a === selectedId() ? 4 : 0) + (isGuide(a) ? 3 : 0) + (isHot(a) ? 2 : 0) + (categoryOf(locById.get(a)) === "landmark" ? 1 : 0);
    const sb = (b === selectedId() ? 4 : 0) + (isGuide(b) ? 3 : 0) + (isHot(b) ? 2 : 0) + (categoryOf(locById.get(b)) === "landmark" ? 1 : 0);
    return sb - sa || a - b;
  });
  const placed = [], rad = PIN_PX * 0.55;
  order.forEach((id) => {
    const p = pins.get(id);
    v.copy(p.worldPos).project(camera);
    if (v.z > 1 || v.z < -1) { p.collapsed = false; return; }
    const sx = (v.x * 0.5 + 0.5) * w, sy = (-v.y * 0.5 + 0.5) * h - rad;
    const hit = placed.some((q) => Math.hypot(q[0] - sx, q[1] - sy) < rad * 2 - 2);
    p.collapsed = hit && targetOf(id) <= 1.0;
    if (!p.collapsed || targetOf(id) > 1.0) placed.push([sx, sy]);
  });
}

const targetOf = (id) => (id === selectedId() ? 1.35 : isGuide(id) ? 1.15 : isHot(id) ? 1.12 : 1);

function refreshPinStates() {
  if (ready) pins.forEach((p, id) => applyPinTexture(p, locById.get(id)));
}

function clearPaths() {
  while (pathGroup.children.length) {
    const m = pathGroup.children.pop();
    m.geometry.dispose();
    if (m.material.map) m.material.map.dispose();
    m.material.dispose();
  }
  pathTextures.length = 0;
}

function rebuildPaths() {
  if (!ready) return;
  clearPaths();
  const a = pins.get(state.activeId).base;
  const dashTex = makeDashTexture();
  state.destIds.forEach((id, i) => {
    if (id === state.activeId || !pins.has(id)) return;
    const b = pins.get(id).base;
    const color = PATH_COLORS[i % PATH_COLORS.length];
    const dx = b.x - a.x, dz = b.z - a.z, full = Math.hypot(dx, dz);
    const len = full - 3.2;
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.7, 2.0, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false }));
    ring.position.set(b.x, 0.1, b.z); ring.renderOrder = 4;
    pathGroup.add(ring);
    if (len < 0.6) return;
    const ux = dx / full, uz = dz / full;
    const mid = new THREE.Vector3(a.x + ux * (1.6 + len / 2), 0.12, a.z + uz * (1.6 + len / 2));
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(len, 1.5).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.2, depthTest: false, depthWrite: false }));
    const tex = dashTex.clone(); tex.needsUpdate = true;
    tex.repeat.set(len / 1.8, 1);
    const band = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.62).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, map: tex, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false }));
    [glow, band].forEach((m, k) => {
      m.position.copy(mid); m.position.y += k * 0.01;
      m.rotation.y = -Math.atan2(dz, dx);
      m.renderOrder = 3 + k;
      pathGroup.add(m);
    });
    pathTextures.push(tex);
  });
  dashTex.dispose();
}

export function updateVisualState() {
  const sel = selectedId();
  if (selRing) {
    const ap = pins.get(state.activeId);
    selRing.visible = !!(sel != null && ap);
    if (ap) selRing.position.set(ap.base.x, 0.11, ap.base.z);
  }
  if (!ready) return;
  pins.forEach((p, id) => {
    const isSel = id === sel;
    p.targetOpacity = matches(locById.get(id)) ? 1 : 0.16;
    p.keep = isSel || isGuide(id);
    applyPinTexture(p, locById.get(id));
    p.build.mats.forEach((m) => m.emissive && m.emissive.setHex(isSel ? 0x3a2208 : 0));
  });
  rebuildPaths();
  syncHover();
}

function orbitAngles(aspect) {
  const t = smooth(0.8, 1.4, aspect), V = ORBIT_VIEW, mix = (k) => THREE.MathUtils.lerp(V.portrait[k], V.wide[k], t);
  return { azimuth: mix("azimuth"), elevation: mix("elevation"), fill: [mix("fillX"), mix("fillY")] };
}

function obliqueDir(len, aspect = camera ? camera.aspect : 2) {
  const { azimuth, elevation } = orbitAngles(aspect), a = THREE.MathUtils.degToRad(azimuth), e = THREE.MathUtils.degToRad(elevation);
  return new THREE.Vector3(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)).multiplyScalar(len);
}

// The part of the viewport the interface leaves free: below the brand/search/filter stack, above the dock, and clear of the place card
// (beside it on wide screens, above it when it becomes a bottom sheet on narrow ones).
function safeViewport() {
  const vw = window.innerWidth, vh = window.innerHeight;
  let top = vh * 0.14, bottom = vh * 0.9, left = 0, right = vw;
  const nav = dom.topnav && dom.topnav.getBoundingClientRect(), dock = dom.dock && dom.dock.getBoundingClientRect();
  if (nav && nav.height) top = nav.bottom + VIEW_GAP;
  if (dock && dock.height) bottom = dock.top - VIEW_GAP;
  if (state.cardOpen) {
    const c = dom.placeCard.getBoundingClientRect();
    if (c.width) { if (vw <= 760) bottom = Math.min(bottom, c.top - VIEW_GAP); else left = Math.max(left, c.right + VIEW_GAP); }
  }
  if (bottom - top < vh * 0.25) { top = vh * 0.14; bottom = vh * 0.9; }
  if (right - left < vw * 0.3) left = 0;
  return { vw, vh, left, right, top, bottom };
}

// What the composition is built around: the Main Campus boundary (ground and roof height) plus the roofs of its buildings.
function campusFramePoints() {
  if (campusPts) return campusPts;
  const pts = [];
  MAIN_CAMPUS_POLY.forEach(([px, py]) => { const [x, z] = pxToM(px, py); pts.push(new THREE.Vector3(x * M, 0, z * M), new THREE.Vector3(x * M, 9, z * M)); });
  ALLPARTS.forEach((pt) => { if (pt.id !== 0 && !OFF_CAMPUS_IDS.has(pt.id)) pts.push(new THREE.Vector3(pt.cx * M, pt.topY * M, pt.cz * M)); });
  return (campusPts = pts);
}

// Offsets a look-at point so that `point` lands in the middle of the unobstructed viewport instead of the middle of the screen.
function lookTargetFor(point, dir, dist) {
  const s = safeViewport(), fwd = dir.clone().negate().normalize();
  const cx = ((s.left + s.right) / 2 / s.vw) * 2 - 1, cy = 1 - ((s.top + s.bottom) / 2 / s.vh) * 2;
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize(), ground = new THREE.Vector3(fwd.x, 0, fwd.z).normalize();
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), tanH = tanV * camera.aspect, sinE = Math.max(-fwd.y, 0.2);
  return point.clone().addScaledVector(right, -cx * tanH * dist).addScaledVector(ground, (-cy * tanV * dist) / sinE);
}

function orbitHomePose(aspect = camera.aspect) {
  const { fill } = orbitAngles(aspect), dir = obliqueDir(1, aspect), fwd = dir.clone().negate();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize(), up = new THREE.Vector3().crossVectors(right, fwd);
  const ground = new THREE.Vector3(fwd.x, 0, fwd.z).normalize(), sinE = Math.max(-fwd.y, 0.2);
  const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), tanH = tanV * aspect;
  const s = safeViewport();
  const l = (s.left / s.vw) * 2 - 1, r = (s.right / s.vw) * 2 - 1, t = 1 - (s.top / s.vh) * 2, b = 1 - (s.bottom / s.vh) * 2;
  const cx = (l + r) / 2, cy = (t + b) / 2, hw = ((r - l) / 2) * fill[0], hh = ((t - b) / 2) * fill[1];
  // Markers may sit just outside the campus boundary, but their pins must still clear the interface.
  const l2 = l + (2 * PIN_PX * 0.5) / s.vw, r2 = r - (2 * PIN_PX * 0.5) / s.vw, t2 = t - (2 * (PIN_PX * 1.25 + 6)) / s.vh, b2 = b;
  const pts = campusFramePoints(), tips = [...pins.values()].map((p) => p.worldPos), q = new THREE.Vector3();
  const focus = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3());
  focus.y = 1;
  let dist = 150;
  for (let i = 0; i < 30; i++) {
    let xlo = Infinity, xhi = -Infinity, ylo = Infinity, yhi = -Infinity, zs = 0;
    for (const P of pts) {
      q.copy(P).sub(focus);
      const x = q.dot(right), y = q.dot(up), z = q.dot(fwd), d = Math.max(dist + z, 1), nx = x / (tanH * d), ny = y / (tanV * d);
      xlo = Math.min(xlo, nx); xhi = Math.max(xhi, nx); ylo = Math.min(ylo, ny); yhi = Math.max(yhi, ny); zs += z;
    }
    focus.addScaledVector(right, ((xlo + xhi) / 2 - cx) * tanH * dist);
    focus.addScaledVector(ground, (((ylo + yhi) / 2 - cy) * tanV * dist) / sinE);
    const za = zs / pts.length;
    let need = Math.max((xhi - xlo) / (2 * hw), (yhi - ylo) / (2 * hh)) * (dist + za) - za;
    for (const P of tips) {
      q.copy(P).sub(focus);
      const x = q.dot(right), y = q.dot(up), z = q.dot(fwd);
      if (x > 0 && r2 > 0.02) need = Math.max(need, x / (tanH * r2) - z);
      if (x < 0 && l2 < -0.02) need = Math.max(need, x / (tanH * l2) - z);
      if (y > 0 && t2 > 0.02) need = Math.max(need, y / (tanV * t2) - z);
      if (y < 0 && b2 < -0.02) need = Math.max(need, y / (tanV * b2) - z);
    }
    dist += (need - dist) * 0.7;
  }
  dist = THREE.MathUtils.clamp(dist, MIN_ZOOM_DISTANCE, ORBIT_VIEW.maxDistance);
  return { pos: focus.clone().addScaledVector(dir, dist), target: focus };
}

function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (!ready || fly) return;
  if (state.mode === "topdown") {
    const p = topDownPose();
    camera.position.copy(p.pos);
    controls.target.copy(p.target);
    applyLimits("topdown");
  } else if (state.mode === "orbit" && homeLocked) {
    const home = orbitHomePose();
    camera.position.copy(home.pos);
    controls.target.copy(home.target);
  }
}

function topDownPose() {
  const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const height = Math.max(WORLD_H / 2 / half, WORLD_W / 2 / (half * camera.aspect)) * 1.02;
  return { pos: new THREE.Vector3(0, height, 0.01), target: new THREE.Vector3(0, 0, 0), height };
}

function setFogEnabled(on) {
  scene.fog.near = on ? 170 : 1e6;
  scene.fog.far = on ? 760 : 2e6;
}

// Depth precision: a fixed 0.12 near plane leaves only ~0.3 units of depth resolution at campus-overview distances, so thin
// ground layers and coplanar surfaces z-fight and shimmer. Scale the near plane with how far the camera is from the ground.
function updateDepthRange() {
  const reach = Math.min(camera.position.distanceTo(controls.target), Math.max(camera.position.y, 1) * 2);
  const near = THREE.MathUtils.clamp(reach * 0.012, 0.12, 2.4);
  if (Math.abs(camera.near - near) / camera.near < 0.04) return;
  camera.near = near;
  camera.updateProjectionMatrix();
}

function setCameraFar(far) {
  if (camera.far === far) return;
  camera.far = far;
  camera.updateProjectionMatrix();
}

function flyTo(pos, target, dur = 950, onDone) {
  if (!ready) return;
  homeLocked = false;
  hoverLostAt = 0;
  setHover(null);
  if (reduceMotion) {
    camera.position.copy(pos); controls.target.copy(target); controls.update();
    if (onDone) onDone();
    return;
  }
  fly = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos.clone(), t1: target.clone(), s: performance.now(), d: dur, done: onDone };
}

function goHome(dur = 950) {
  const home = orbitHomePose();
  flyTo(home.pos, home.target, dur, () => { applyLimits("orbit"); homeLocked = true; });
}

function applyLimits(m) {
  const c = controls;
  c.enableRotate = c.enableZoom = c.enablePan = true;
  const panPrimary = state.mode === "topdown";
  c.mouseButtons.LEFT = panPrimary ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  c.touches.ONE = panPrimary ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  c.rotateSpeed = 0.7;
  c.minDistance = MIN_ZOOM_DISTANCE;
  c.maxDistance = m === "free" ? 2000 : MAX_ZOOM_DISTANCE;
  if (m !== "free" && m !== "topdown") setCameraFar(900);
  c.minPolarAngle = m === "free" ? 0 : 0.12;
  c.maxPolarAngle = m === "free" ? Math.PI / 2 : Math.PI / 2.08;
  if (m === "topdown") {
    const h = topDownPose().height;
    setCameraFar(Math.max(900, h * 2.5));
    c.enableRotate = false; c.minPolarAngle = 0; c.maxPolarAngle = 0;
    c.maxDistance = Math.max(MAX_ZOOM_DISTANCE, h * 1.5);
  }
  if (m === "walking") {
    c.enableZoom = false; c.enablePan = false; c.rotateSpeed = -0.45;
    c.minDistance = 0.1; c.maxDistance = 2; c.minPolarAngle = 1.0; c.maxPolarAngle = 2.1;
  }
  if (m === "free") c.minDistance = 0.1;
}

function activeBase() {
  const p = pins.get(state.activeId).base;
  return new THREE.Vector3(p.x, 1, p.z);
}

function walkingEye(a) {
  const eye = new THREE.Vector3(a.x, 1.7 * M, Math.min(a.z + 8, WORLD_H / 2 - 1));
  const dir = new THREE.Vector3(a.x - eye.x, 0, a.z - eye.z);
  if (dir.lengthSq() < 0.01) dir.set(0, 0, -1);
  dir.normalize();
  return { eye, target: eye.clone().addScaledVector(dir, 0.5) };
}

function setMode(mode, opts = {}) {
  const prev = state.mode;
  state.mode = mode;
  syncDock();
  if (!ready) return;
  setFogEnabled(mode !== "topdown");
  const a = activeBase();
  applyLimits("free");
  if (mode === "orbit") {
    if (prev === "topdown" || prev === "walking" || opts.force) goHome(950);
    else applyLimits("orbit");
  } else if (mode === "topdown") {
    const p = topDownPose();
    setCameraFar(Math.max(900, p.height * 2.5));
    flyTo(p.pos, p.target, 950, () => applyLimits("topdown"));
  } else if (mode === "walking") {
    const w = walkingEye(a);
    flyTo(w.eye, w.target, 1100, () => applyLimits("walking"));
    showToast("Drag to look around. Use W A S D or the arrow keys to move.", 3200);
  }
}

export function focusLocation(id) {
  if (!ready) return;
  const p = pins.get(id).base;
  const t = new THREE.Vector3(p.x, 1, p.z);
  applyLimits("free");
  const done = () => applyLimits(state.mode);
  if (state.mode === "walking") {
    const w = walkingEye(t);
    flyTo(w.eye, w.target, 900, done);
  } else if (state.mode === "topdown") {
    flyTo(new THREE.Vector3(t.x, Math.max(camera.position.y, 40), t.z + 0.01), new THREE.Vector3(t.x, 0, t.z), 900, done);
  } else {
    const dist = Math.min(Math.max(camera.position.distanceTo(controls.target), 30), 60);
    const off = camera.position.clone().sub(controls.target).normalize().multiplyScalar(dist);
    if (off.y < dist * 0.25) off.copy(obliqueDir(dist));
    const look = lookTargetFor(t, off, dist);
    flyTo(look.clone().add(off), look, 900, done);
  }
}

function maxZoomDistance() {
  return state.mode === "topdown" ? Math.max(MAX_ZOOM_DISTANCE, topDownPose().height * 1.5) : MAX_ZOOM_DISTANCE;
}

function zoomBy(factor) {
  if (!ready || state.mode === "walking") return;
  const target = (fly ? fly.t1 : controls.target).clone();
  const off = (fly ? fly.p1 : camera.position).clone().sub(target);
  const dist = off.length();
  const next = THREE.MathUtils.clamp(dist * factor, MIN_ZOOM_DISTANCE, maxZoomDistance());
  if (Math.abs(next - dist) < 0.01) return;
  flyTo(target.clone().add(off.setLength(next)), target, 450, fly ? fly.done : undefined);
}

const zoomIn = () => zoomBy(1 / ZOOM_STEP);

const zoomOut = () => zoomBy(ZOOM_STEP);

function syncZoomButtons() {
  if (!ready) return;
  const d = camera.position.distanceTo(controls.target);
  dom.zoomIn.disabled = state.mode === "walking" || d <= MIN_ZOOM_DISTANCE + 0.5;
  dom.zoomOut.disabled = state.mode === "walking" || d >= maxZoomDistance() - 0.5;
}

export function syncDock() {
  document.querySelectorAll("[data-mode]").forEach((b) => {
    const on = b.dataset.mode === state.mode;
    b.setAttribute("aria-pressed", String(on));
  });
  syncZoomButtons();
}

export function bindCameraControls({ onEscape }) {
  document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.mode === state.mode && b.dataset.mode !== "topdown") return;
    setMode(b.dataset.mode, { force: true });
  }));

  dom.zoomIn.addEventListener("click", zoomIn);
  dom.zoomOut.addEventListener("click", zoomOut);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { onEscape(); return; }
    if (e.target.matches("input")) return;
    keys.add(e.key.toLowerCase());
  });
  window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
  window.addEventListener("blur", () => keys.clear());
}

const raycaster = typeof THREE !== "undefined" ? new THREE.Raycaster() : null;

const ndc = typeof THREE !== "undefined" ? new THREE.Vector2() : null;

const tipV = new THREE.Vector3();

function nearestPin(cx, cy, slop) {
  const r = renderer.domElement.getBoundingClientRect();
  let best = null, bd = slop;
  pins.forEach((p, id) => {
    if (p.targetOpacity <= 0.5 || (p.collapsed && !p.keep)) return;
    tipV.copy(p.worldPos).project(camera);
    if (tipV.z > 1 || tipV.z < -1) return;
    const sx = r.left + (tipV.x * 0.5 + 0.5) * r.width, sy = r.top + (-tipV.y * 0.5 + 0.5) * r.height - PIN_PX * 0.6 * p.scale, d = Math.hypot(sx - cx, sy - cy);
    if (d < bd) { bd = d; best = id; }
  });
  return best;
}

function pickAt(cx, cy, slop = 0) {
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects(pickables, false);
  for (const h of hits) {
    const id = h.object.userData.id;
    if (pins.get(id).targetOpacity > 0.5) return id;
  }
  return slop ? nearestPin(cx, cy, slop) : null;
}

// Hover is only light assistance: the marker lifts and a name-only tooltip follows it. Everything else lives in the place card.
function setHover(id) {
  if (id === hoverId) return;
  hoverId = id;
  refreshPinStates();
  if (renderer) renderer.domElement.style.cursor = id != null ? "pointer" : "";
  renderTooltip();
}

function syncHover() {
  if (hoverId != null && pins.get(hoverId) && pins.get(hoverId).targetOpacity <= 0.5) hoverId = null;
  refreshPinStates();
  renderTooltip();
}

// Highlights a marker without a tooltip, for directory hover and keyboard focus.
export function previewLocation(id) {
  const next = id != null && locById.has(id) ? id : null;
  if (next === previewId) return;
  previewId = next;
  refreshPinStates();
}

function renderTooltip() {
  const id = hoverId != null && hoverId !== selectedId() ? hoverId : null;
  if (id === tipId) return;
  tipId = id;
  if (id == null) { dom.tooltip.classList.remove("is-visible"); return; }
  dom.tTitle.textContent = locById.get(id).title;
  tipW = dom.tooltip.offsetWidth; tipH = dom.tooltip.offsetHeight;
  placeTooltip();
  dom.tooltip.classList.add("is-visible");
}

function placeTooltip() {
  const p = pins.get(tipId);
  if (!p) return;
  const w = window.innerWidth, h = window.innerHeight, pad = 12;
  tipV.copy(p.worldPos).project(camera);
  const sx = (tipV.x * 0.5 + 0.5) * w, sy = (-tipV.y * 0.5 + 0.5) * h;
  let x = THREE.MathUtils.clamp(sx - tipW / 2, pad, Math.max(pad, w - tipW - pad)), y = sy - PIN_PX * 1.25 * p.scale - tipH - 8;
  if (y < pad) y = sy + 10;
  dom.tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

export function initScene({ onSelectLocation }) {
  if (!window.THREE || !THREE.OrbitControls) throw new Error("The 3D library couldn’t load. Check your connection or network settings.");
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  } catch {
    throw new Error("WebGL isn’t available in this browser.");
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  MAX_ANISO = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  dom.host.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(42, 1, 0.12, 900);

  setupLighting();
  buildGround();
  const rec = buildCampus();
  addCampusWalkways();
  addCampusTrails();
  buildStreetAndSurroundings();
  addCampusEmphasis();
  runSpatialAudit();
  addContactShadows();
  addTrees();

  campusLocations.forEach((loc) => {
    const r = rec[loc.id], [mx, mz] = pxToM(loc.coordinates.center.x, loc.coordinates.center.y);
    const own = r.parts.find((pt) => inPart(pt, mx, mz, 1)), hosts = ALLPARTS.filter((pt) => pt.id !== 0 && inPart(pt, mx, mz, 1));
    const anchor = r.sp ? (r.sp.anchorY ?? (own ? own.topY : r.sp.topY)) : own ? own.topY : r.parts.length ? Math.max(...r.parts.map((pt) => pt.topY)) : hosts.length ? Math.max(...hosts.map((pt) => pt.topY)) : 1.8;
    const base = toWorld(loc.coordinates.center), pin = buildPin(loc);
    pin.group.position.set(base.x, (anchor + 0.5) * M, base.z);
    scene.add(pin.group);
    pickables.push(pin.sprite);
    pins.set(loc.id, { ...pin, build: { mats: r.mats.concat(LOC_GROUND_MATS[loc.id] || []) }, base, worldPos: pin.group.position, scale: 1, opacity: 1, targetOpacity: 1, collapsed: false, keep: false });
  });

  pathGroup = new THREE.Group();
  scene.add(pathGroup);
  addMarkerRings();

  controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.addEventListener("start", () => {
    const interrupted = fly;
    fly = null; homeLocked = false; dragging = true; hoverLostAt = 0;
    setHover(null);
    if (interrupted && state.mode !== "walking") applyLimits(state.mode);
  });
  controls.addEventListener("end", () => { dragging = false; pointer.moved = true; });
  controls.addEventListener("change", syncZoomButtons);

  onResize();

  const el = renderer.domElement;
  el.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch") return;
    pointer.x = e.clientX; pointer.y = e.clientY; pointer.moved = true; pointer.inside = true;
  });
  el.addEventListener("pointerleave", () => { pointer.inside = false; hoverLostAt = 0; setHover(null); });
  el.addEventListener("pointerdown", (e) => { pointer.downX = e.clientX; pointer.downY = e.clientY; });
  el.addEventListener("pointerup", (e) => {
    if (Math.hypot(e.clientX - pointer.downX, e.clientY - pointer.downY) > 5) return;
    const id = pickAt(e.clientX, e.clientY, e.pointerType === "touch" ? TOUCH_SLOP : 0);
    if (id != null) onSelectLocation(id);
  });
  window.addEventListener("resize", onResize);
  ready = true;

  // Opening shot: ease in from a slightly wider frame onto the same composition Orbit and Reset return to.
  const home = orbitHomePose();
  if (reduceMotion) {
    camera.position.copy(home.pos);
    controls.target.copy(home.target);
    applyLimits("orbit");
    homeLocked = true;
  } else {
    camera.position.copy(home.target).addScaledVector(home.pos.clone().sub(home.target), 1.16);
    controls.target.copy(home.target);
    applyLimits("free");
    flyTo(home.pos, home.target, 1600, () => { applyLimits("orbit"); homeLocked = true; });
  }
}

export function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - lastFrame) / 1000 || 0.016);
  lastFrame = now;

  if (fly) {
    const k = Math.min(1, Math.max(0, (now - fly.s) / fly.d));
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    camera.position.lerpVectors(fly.p0, fly.p1, e);
    controls.target.lerpVectors(fly.t0, fly.t1, e);
    if (k >= 1) { const d = fly.done; fly = null; pointer.moved = true; if (d) d(); }
  } else if (state.mode === "walking" && keys.size) {
    const dir = new THREE.Vector3().subVectors(controls.target, camera.position).setY(0);
    if (dir.lengthSq() > 0) {
      dir.normalize();
      const right = new THREE.Vector3(-dir.z, 0, dir.x);
      const mv = new THREE.Vector3();
      if (keys.has("w") || keys.has("arrowup")) mv.add(dir);
      if (keys.has("s") || keys.has("arrowdown")) mv.sub(dir);
      if (keys.has("d") || keys.has("arrowright")) mv.add(right);
      if (keys.has("a") || keys.has("arrowleft")) mv.sub(right);
      if (mv.lengthSq() > 0) {
        mv.normalize().multiplyScalar((keys.has("shift") ? 11 : 4.5) * M * dt);
        camera.position.add(mv); controls.target.add(mv);
        camera.position.x = THREE.MathUtils.clamp(camera.position.x, -WORLD_W / 2, WORLD_W / 2);
        camera.position.z = THREE.MathUtils.clamp(camera.position.z, -WORLD_H / 2, WORLD_H / 2);
      }
    }
  }
  if (!fly && state.mode !== "walking") {
    controls.target.x = THREE.MathUtils.clamp(controls.target.x, -WORLD_W / 2 - 10, WORLD_W / 2 + 10);
    controls.target.z = THREE.MathUtils.clamp(controls.target.z, -WORLD_H / 2 - 10, WORLD_H / 2 + 10);
  }
  controls.update();

  const k = 1 - Math.exp(-dt * 10);
  const perPx = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / (renderer.domElement.clientHeight || 800);
  if (overlapFrame++ % 6 === 0) resolvePinOverlap();
  pins.forEach((p, id) => {
    const tgt = p.collapsed && !p.keep && !isHot(id) ? 0.45 : targetOf(id);
    const L = p.lvl, T = p.tgt;
    if (L.h !== T.h || L.a !== T.a) {
      const kp = reduceMotion ? 1 : k;
      L.h += (T.h - L.h) * kp; L.a += (T.a - L.a) * kp;
      if (Math.abs(T.h - L.h) < 0.01) L.h = T.h;
      if (Math.abs(T.a - L.a) < 0.01) L.a = T.a;
      drawPin(p.tex.image, locById.get(id), L.h, L.a); p.tex.needsUpdate = true;
    }
    p.scale += (tgt - p.scale) * k;
    const dist = camera.position.distanceTo(p.worldPos), sz = dist * perPx * PIN_PX * p.scale;
    p.sprite.scale.set(sz, sz * 1.25, 1);
    const fade = state.mode === "walking" ? 1 - 0.9 * THREE.MathUtils.clamp((dist - 45) / 40, 0, 1) : 1;
    const to = p.targetOpacity * fade * (p.collapsed && !p.keep ? 0.8 : 1);
    if (Math.abs(to - p.opacity) > 0.002) { p.opacity += (to - p.opacity) * k; p.spriteMat.opacity = p.opacity; }
  });
  if (state.mode === "walking") { setShadowFrustum(controls.target, 46); shadowLocal = true; }
  else if (shadowLocal) { setShadowFrustum(new THREE.Vector3(8, 0, 8), 112); shadowLocal = false; }
  pathTextures.forEach((t) => { t.offset.x -= dt * 0.9; });
  if (selRing && selRing.visible) {
    const pulse = reduceMotion ? 0 : (Math.sin(now / 520) + 1) / 2;
    selRing.scale.setScalar(1 + 0.14 * pulse); selRing.material.opacity = 0.9 - 0.45 * pulse;
  }

  if (skyDome) skyDome.position.copy(camera.position);
  updateDepthRange();
  renderer.render(scene, camera);

  if (tipId != null) placeTooltip();

  if (!fly && !dragging) {
    if (pointer.moved && pointer.inside) {
      pointer.moved = false;
      const id = pickAt(pointer.x, pointer.y);
      if (id != null) { hoverLostAt = 0; setHover(id); }
      else if (hoverId != null && !hoverLostAt) hoverLostAt = now;
    }
    if (hoverLostAt && now - hoverLostAt > HOVER_GRACE) { hoverLostAt = 0; setHover(null); }
  }
}

export function resetCameraView() {
  if (!ready) return;
  setFogEnabled(true);
  applyLimits("free");
  goHome(1000);
}
