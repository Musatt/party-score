// ============================================================
//  共用小工具：跳脫文字、彈出面板、提示、顏色、音效
// ============================================================

/** 參賽者可選的顏色。前四個是紅藍黃綠（隊伍預設用這四個） */
export const PALETTE = [
  '#ff4d4d', '#3d8bff', '#ffd23f', '#2ed47a', '#b06cff', '#ff9f1c',
  '#ff6fb5', '#22d3ee', '#c3e84a', '#ff7a59', '#7c8cff', '#f5f5f5',
];
export const TEAM_NAMES = ['紅隊', '藍隊', '黃隊', '綠隊', '紫隊', '橘隊'];
export const LETTERS = ['A', 'B', 'C', 'D'];

export const $ = (id) => document.getElementById(id);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** +3 / −2 / 0 */
export function signed(n) {
  return n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0';
}

export function fmtDate(d) {
  const x = typeof d === 'string' ? new Date(d.length === 10 ? d + 'T00:00:00' : d) : d;
  return `${x.getFullYear()}/${x.getMonth() + 1}/${x.getDate()}`;
}
export function fmtTime(d) {
  const x = new Date(d);
  return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0');
}

/** 深色或淺色字比較清楚（放在參賽者顏色上） */
export function inkOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 > 140 ? '#0b0920' : '#ffffff';
}

// ---------- 彈出面板 ----------

/**
 * 開一個彈出面板。html 是內容；回傳 { el, close }。
 * 內容裡 data-close 的按鈕按下去就關。
 */
export function modal(html, { wide = false, onClose } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${wide ? 'wide-m' : ''}" role="dialog">${html}</div>`;
  document.body.appendChild(back);
  const el = back.firstElementChild;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    back.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) back._down = true; });
  back.addEventListener('click', (e) => { if (e.target === back && back._down) close(); back._down = false; });
  el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  const first = el.querySelector('input:not([type=checkbox]), textarea');
  if (first && matchMedia('(hover: hover)').matches) setTimeout(() => first.focus(), 30);
  return { el, close };
}

/** 是／否確認。回傳 Promise<boolean> */
export function confirmBox(title, body = '', { ok = '確定', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal(`
      <h3>${esc(title)}</h3>
      ${body ? `<p class="note">${body}</p>` : ''}
      <div class="actions">
        <button data-close>取消</button>
        <button class="${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(ok)}</button>
      </div>`, { onClose: () => { if (!done) resolve(false); } });
    m.el.querySelector('[data-ok]').onclick = () => { done = true; m.close(); resolve(true); };
  });
}

/**
 * 名字框：限制「字數」（中文、emoji 都算一個字），跟資料庫算法一樣。
 * 不用 maxlength，因為 maxlength 把一個 emoji 算成 2～8 個。
 */
export function limitChars(input, n) {
  if (!input) return;
  input.addEventListener('input', () => {
    const chars = [...input.value];
    if (chars.length > n) input.value = chars.slice(0, n).join('');
  });
}
export const charLen = (s) => [...(s || '')].length;

// ---------- 提示 ----------

let toastTimer = null;
export function toast(msg, { action, onAction, err = false, ms = 3200 } = {}) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.onclick = () => { t.remove(); onAction?.(); };
    t.appendChild(b);
  }
  document.body.appendChild(t);
  toastTimer = setTimeout(() => t.remove(), err ? 6000 : ms);
}

/** 把 Supabase 的錯誤翻成人話 */
export function errText(e) {
  const m = String(e?.message || e || '');
  if (/row-level security|permission|not host|42501/i.test(m)) return '這台裝置沒有主控台權限';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return '連不上網路';
  if (/duplicate key/i.test(m)) return '名字重複了';
  if (/\bended\b/.test(m)) return '這一場已經結束，要改請先按「繼續這一場」';
  if (/violates foreign key.*question_types/i.test(m)) return '這個題型底下還有題目';
  return m || '發生錯誤';
}

// ---------- 下載檔案 ----------

export function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---------- QR code ----------

/** 產生 QR code 的 SVG 字串（用 js/vendor/qrcode.js） */
export function qrSVG(text, { dark = '#0b0920', light = '#ffffff' } = {}) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const q = 2; // 留白
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  const s = n + q * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s} ${s}" shape-rendering="crispEdges"><rect width="${s}" height="${s}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
}

/**
 * 玩家手機要開的網址。在自己電腦上預覽時（localhost），
 * 手機開不了 localhost，所以改用本機伺服器回報的區域網路位址。
 */
let lanBase = null;
export async function publicBase() {
  const here = location.origin + location.pathname.replace(/[^/]*$/, '');
  if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return here;
  if (lanBase) return lanBase;
  try {
    const r = await fetch('/__lan');
    const j = await r.json();
    if (j.ips?.length) lanBase = `http://${j.ips[0]}:${location.port}/`;
  } catch { /* 正式網站沒有 /__lan，就用原本的網址 */ }
  return lanBase || here;
}

// ---------- 音效（用瀏覽器內建合成，不用音檔） ----------

let ac = null;
let muted = localStorage.getItem('ps.mute') === '1';
export function soundOn() { return !muted; }
export function setMuted(v) { muted = v; localStorage.setItem('ps.mute', v ? '1' : '0'); }
export function unlockAudio() {
  if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
  if (ac.state === 'suspended') ac.resume();
}
function tone(freq, start, dur, { type = 'square', vol = 0.08 } = {}) {
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.type = type;
  o.frequency.value = freq;
  const t = ac.currentTime + start;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ac.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}
export const sfx = {
  up()     { if (!ac || muted) return; [523, 659, 784].forEach((f, i) => tone(f, i * 0.07, 0.16)); },
  down()   { if (!ac || muted) return; [392, 294].forEach((f, i) => tone(f, i * 0.09, 0.2, { type: 'sawtooth', vol: 0.06 })); },
  swap()   { if (!ac || muted) return; tone(880, 0, 0.08, { type: 'triangle', vol: 0.1 }); tone(1175, 0.06, 0.1, { type: 'triangle', vol: 0.1 }); },
  tick()   { if (!ac || muted) return; tone(1200, 0, 0.05, { type: 'square', vol: 0.05 }); },
  buzz()   { if (!ac || muted) return; tone(180, 0, 0.45, { type: 'sawtooth', vol: 0.08 }); },
  show()   { if (!ac || muted) return; [659, 988].forEach((f, i) => tone(f, i * 0.1, 0.18, { type: 'triangle', vol: 0.12 })); },
  reveal() { if (!ac || muted) return; [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.08, 0.22, { type: 'triangle', vol: 0.12 })); },
  fanfare(){ if (!ac || muted) return; [[523,0],[523,.15],[523,.3],[659,.45],[784,.75],[659,.95],[784,1.1],[1047,1.3]].forEach(([f, s]) => tone(f, s, 0.28, { type: 'square', vol: 0.07 })); },
};
