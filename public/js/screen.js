// ============================================================
//  顯示螢幕
// ============================================================
//  網址：screen.html?c=代碼
//  螢幕要顯示什麼，由主控台決定（📺 → 螢幕顯示）：
//    自動     進行中顯示總排行；問答出題時顯示題目；整場結束顯示頒獎台
//    總排行／本段排行／加入 QR／頒獎台  固定顯示那一個
//
//  加分時：數字往上跑、旁邊跳出「+3」、名次換了整列滑過去、配音效。
// ============================================================

import * as db from './db.js';
import { standings } from './score.js';
import { $, esc, signed, qrSVG, publicBase, LETTERS, sfx, unlockAudio, soundOn, setMuted } from './ui.js';
import { stageHTML as bdStage, ticker as bdTicker } from './games/bd/shared.js';

db.init(false);

const params = new URLSearchParams(location.search);
const code = (params.get('c') || '').toUpperCase();
if (params.get('back')) $('backBtn').hidden = false;

const V = {
  bundle: null,
  st: null,
  view: null,
  scores: new Map(),     // 上一次畫面上的分數（算 +3 用）
  order: '',             // 上一次的名次順序（判斷有沒有換位）
  quizKey: '',
  bdKey: '',
  bdStop: () => {},
  timer: null,
  ticked: -1,
  joinBase: '',
};

// ---------- 開始 ----------

$('muteBtn').textContent = soundOn() ? '🔊' : '🔇';
$('muteBtn').onclick = (e) => {
  e.stopPropagation();
  setMuted(soundOn());
  $('muteBtn').textContent = soundOn() ? '🔊' : '🔇';
};
$('tapStart').onclick = () => {
  unlockAudio();
  document.documentElement.requestFullscreen?.().catch(() => {});
  $('tapStart').hidden = true;
};

async function boot() {
  V.joinBase = await publicBase();
  if (!code) { askCode(); return; }
  let s;
  try { s = await db.findSessionByCode(code); } catch { msg('連不上資料庫'); return; }
  if (!s) { msg(`找不到代碼 ${esc(code)} 的場`); return; }
  db.syncClock();
  db.watchSession(s.id, onBundle, (st) => { $('net').className = 'net ' + (st === 'ok' ? 'ok' : 'bad'); });
}

function askCode() {
  $('tapStart').hidden = true;
  $('sMain').innerHTML = `<div class="s-msg"><div>輸入這一場的代碼<br><br><input id="codeIn" maxlength="4" autocomplete="off"></div></div>`;
  const i = $('codeIn');
  i.focus();
  i.onkeydown = (e) => { if (e.key === 'Enter' && i.value.trim()) location.search = '?c=' + i.value.trim().toUpperCase(); };
}

function msg(html) {
  V.view = 'msg';
  $('sMain').innerHTML = `<div class="s-msg"><div>${html}</div></div>`;
}

// ---------- 決定顯示什麼 ----------

const curSeg = (b) => b.segments.find((g) => g.id === b.session.current_segment_id) || null;

function decide(b) {
  const s = b.session;
  const cs = curSeg(b);
  if (s.screen_view && s.screen_view !== 'auto') {
    if (s.screen_view === 'segment' && !cs) return 'total';
    return s.screen_view;
  }
  if (s.status === 'ended') return 'podium';
  const lv = cs && b.live[cs.id];
  if (cs?.kind === 'quiz' && lv && ['question', 'locked', 'revealed'].includes(lv.phase)) return 'quiz';
  if (cs?.kind === 'quiz' && lv?.phase === 'finished') return 'segment';
  const bl = cs && b.bd?.[cs.id];
  if (cs?.kind === 'bd' && bl) return bl.phase === 'finished' ? 'segment' : 'bd';
  if (!b.participants.length) return 'join';
  return 'total';
}

function onBundle(b) {
  if (!b.session) { msg('這一場已經被刪除了'); return; }
  V.bundle = b;
  V.st = standings(b);
  const view = decide(b);
  const changed = view !== V.view;
  V.view = view;

  const cs = curSeg(b);
  $('sTitle').textContent = b.session.name;
  $('sSeg').textContent = (view === 'segment' || view === 'quiz' || view === 'bd') && cs ? cs.name : '';
  const showJoin = b.session.status === 'live' && (view === 'total' || view === 'segment');
  $('sJoin').innerHTML = showJoin ? `<span>加入</span><b class="num">${b.session.code}</b><span class="mini-qr">${qrSVG(V.joinBase + 'play.html?c=' + b.session.code)}</span>` : '';
  document.title = `${b.session.name}・螢幕`;

  if (view !== 'quiz') { clearInterval(V.timer); V.quizKey = ''; }
  if (view !== 'bd') { V.bdStop(); V.bdStop = () => {}; V.bdKey = ''; }
  if (view === 'total' || view === 'segment') renderBoard(changed);
  else if (view === 'quiz') renderQuiz();
  else if (view === 'bd') renderBd();
  else if (view === 'join') renderJoin();
  else if (view === 'podium') { if (changed) renderPodium(); }
}

// ============================================================
//  排行榜（含動畫）
// ============================================================

function boardRows() {
  const b = V.bundle;
  if (V.view === 'segment') {
    const cs = curSeg(b);
    const x = V.st.segs.find((y) => y.seg.id === cs.id);
    return x.rows.map((r) => ({
      id: r.p.id, name: r.p.name, color: r.p.color, score: r.raw, rank: r.rank,
      sub: `總 ${V.st.by.get(r.p.id)?.total ?? 0}`,
    }));
  }
  return V.st.rows.map((r) => ({ id: r.p.id, name: r.p.name, color: r.p.color, score: r.total, rank: r.rank, sub: '' }));
}

function renderBoard(fresh) {
  const main = $('sMain');
  const rows = boardRows();
  let lb = main.querySelector('.lb');
  const ids = rows.map((r) => r.id);
  if (fresh || !lb || lb.dataset.view !== V.view || lb.children.length !== rows.length || rows.some((r) => !lb.querySelector(`[data-id="${r.id}"]`))) {
    main.innerHTML = `<div class="lb" data-view="${V.view}"></div>`;
    lb = main.querySelector('.lb');
    fresh = true;
  }
  // 列高：塞得下就盡量大
  const n = Math.max(rows.length, 1);
  const H = main.clientHeight - 2 * parseFloat(getComputedStyle(main).paddingTop);
  const gap = Math.min(window.innerHeight * 0.014, 14);
  const rh = Math.max(window.innerHeight * 0.045, Math.min(window.innerHeight * 0.13, (H - gap * (n - 1)) / n));
  lb.style.setProperty('--rh', rh + 'px');
  lb.style.setProperty('--gap', gap + 'px');

  if (!rows.length) {
    lb.innerHTML = '';
    return;
  }

  // FLIP 第一步：記住每一列現在的位置
  const before = new Map();
  for (const el of lb.children) before.set(el.dataset.id, el.getBoundingClientRect().top);

  let anyUp = false, anyDown = false;
  for (const r of rows) {
    let el = lb.querySelector(`[data-id="${r.id}"]`);
    if (!el) {
      el = document.createElement('div');
      el.className = 'lb-row';
      el.dataset.id = r.id;
      el.innerHTML = `<span class="lb-rank num"></span><span class="lb-color"></span><span class="lb-name"></span><span><span class="lb-score num"></span><span class="lb-sub num"></span></span>`;
    }
    el.className = `lb-row r${r.rank}`;
    el.style.setProperty('--c', r.color);
    el.querySelector('.lb-rank').textContent = r.rank;
    el.querySelector('.lb-name').textContent = r.name;
    el.querySelector('.lb-sub').textContent = r.sub;
    const key = V.view + ':' + r.id;
    const old = V.scores.get(key);
    const scoreEl = el.querySelector('.lb-score');
    if (fresh || old == null) scoreEl.textContent = r.score;
    else if (old !== r.score) {
      const d = r.score - old;
      if (d > 0) anyUp = true; else anyDown = true;
      countUp(scoreEl, old, r.score);
      el.querySelector('.lb-delta')?.remove();
      const chip = document.createElement('span');
      chip.className = 'lb-delta num ' + (d > 0 ? 'up' : 'down');
      chip.textContent = signed(d);
      el.appendChild(chip);
      setTimeout(() => chip.remove(), 1900);
      el.classList.remove('hit');
      void el.offsetWidth;
      el.classList.add('hit');
    }
    V.scores.set(key, r.score);
    lb.appendChild(el); // 依新順序排
  }

  // FLIP 第二、三步：從舊位置滑到新位置
  const order = ids.join(',');
  const swapped = !fresh && V.order && V.order !== order && V.order.split(',').length === ids.length;
  V.order = order;
  if (!fresh && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const el of lb.children) {
      const top0 = before.get(el.dataset.id);
      if (top0 == null) continue;
      const dy = top0 - el.getBoundingClientRect().top;
      if (!dy) continue;
      el.style.transition = 'none';
      el.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => {
        el.style.transition = 'transform .7s cubic-bezier(.2,.75,.25,1)';
        el.style.transform = '';
      });
    }
  }
  if (anyUp) sfx.up(); else if (anyDown) sfx.down();
  if (swapped) setTimeout(() => sfx.swap(), 250);
}

function countUp(el, from, to) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = to; return; }
  const t0 = performance.now();
  const dur = 700;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

window.addEventListener('resize', () => { if (V.view === 'total' || V.view === 'segment') renderBoard(true); });

// ============================================================
//  題目
// ============================================================

function renderQuiz() {
  const b = V.bundle;
  const cs = curSeg(b);
  const lv = b.live[cs.id];
  const key = `${cs.id}:${lv.idx}:${lv.phase}`;
  const main = $('sMain');
  const answered = new Set(lv.answered || []);
  const revealed = lv.phase === 'revealed';

  if (key !== V.quizKey) {
    const prev = V.quizKey;
    V.quizKey = key;
    const res = lv.results || {};
    const list = lv.options || [];
    // 只要有一個選項是圖，整排都改成「整格是圖」的排法
    const imgs = list.some((o) => o.img);
    const opts = list.map((o, i) => {
      const who = revealed ? b.participants.filter((p) => res[p.id] === i).map((p) => `<span style="background:${p.color}"></span>`).join('') : '';
      const state = revealed ? (i === lv.answer ? 'right' : 'wrong') : '';
      const whoHtml = who ? `<span class="who">${who}</span>` : '';
      if (imgs) {
        return `<div class="qz-opt pic ${state}">${o.img ? `<img src="${esc(o.img)}" alt="">` : ''}
          <span class="opt-l opt-${i}">${LETTERS[i]}</span>
          ${o.t ? `<span class="cap ${o.img ? '' : 'mid'}">${esc(o.t)}</span>` : ''}${whoHtml}</div>`;
      }
      return `<div class="qz-opt ${state}">
        <span class="opt-l opt-${i}">${LETTERS[i]}</span><span>${esc(o.t || '')}</span>${whoHtml}</div>`;
    }).join('');
    main.innerHTML = `<div class="qz ${imgs ? 'imgs' : ''}" style="--n:${list.length || 1}">
      <div class="qz-bar"><span class="num">第 ${lv.idx + 1} / ${lv.total} 題</span>
        ${lv.type_name ? `<span class="tag">${esc(lv.type_name)}</span>` : ''}
        ${lv.is_double ? '<span class="tag dbl">×2</span>' : ''}
        <span class="tag pts">${lv.points} 分</span>
        <span class="qz-timer num" data-timer ${lv.phase === 'question' && lv.deadline ? '' : 'hidden'}></span></div>
      <div class="qz-q"><div class="qz-text">${esc(lv.prompt)}</div>${lv.image_url ? `<img class="qz-qimg" src="${esc(lv.image_url)}" alt="">` : ''}</div>
      <div class="qz-opts">${opts}</div>
      <div class="qz-foot" data-foot></div></div>`;
    if (lv.phase === 'question' && !prev.endsWith(':question')) sfx.show();
    if (revealed) sfx.reveal();
    if (lv.phase === 'locked' && prev.endsWith(':question')) sfx.buzz();
    startTimer(lv);
  }

  // 底下那排：作答中看誰答了；公布後看誰答對
  const foot = main.querySelector('[data-foot]');
  if (revealed) {
    const got = b.participants.filter((p) => b.events.some((e) => e.segment_id === cs.id && e.round_no === lv.idx + 1 && e.participant_id === p.id && e.source === 'quiz' && e.points > 0));
    foot.innerHTML = got.length
      ? `<span class="lbl">答對 ${signed(lv.points)}</span>${got.map((p) => `<span class="pc ok"><span class="dot" style="background:${p.color}"></span>${esc(p.name)}</span>`).join('')}`
      : '<span class="lbl">沒有人答對</span>';
  } else {
    foot.innerHTML = `<span class="lbl num">${lv.phase === 'locked' ? '停止作答' : '作答中'} ${answered.size}/${b.participants.length}</span>` +
      b.participants.map((p) => `<span class="pc ${answered.has(p.id) ? 'in' : ''}"><span class="dot" style="background:${p.color}"></span>${esc(p.name)}</span>`).join('');
  }
}

function startTimer(lv) {
  clearInterval(V.timer);
  V.ticked = -1;
  if (lv.phase !== 'question' || !lv.deadline) return;
  const end = new Date(lv.deadline).getTime();
  const tick = () => {
    const el = document.querySelector('[data-timer]');
    const left = Math.max(0, Math.ceil((end - db.serverNow()) / 1000));
    if (el) { el.textContent = left; el.classList.toggle('low', left <= 5); }
    if (left !== V.ticked) {
      if (left <= 5 && left > 0) sfx.tick();
      if (left === 0 && V.ticked > 0) sfx.buzz();
      V.ticked = left;
    }
    if (left <= 0) clearInterval(V.timer);
  };
  tick();
  V.timer = setInterval(tick, 200);
}

// ============================================================
//  瞎掰字典（畫面跟主控台的主持畫面是同一份：games/bd/shared.js）
// ============================================================

function renderBd() {
  const b = V.bundle;
  const cs = curSeg(b);
  const lv = b.bd[cs.id];
  const qr = lv.phase === 'lobby' ? qrSVG(V.joinBase + 'play.html?c=' + b.session.code) : '';
  $('sMain').innerHTML = bdStage(b, cs, lv, { qr });
  const key = `${cs.id}:${lv.idx}:${lv.phase}`;
  if (key !== V.bdKey) {
    const prev = V.bdKey;
    V.bdKey = key;
    if (prev) {
      if (lv.phase === 'write') sfx.show();
      else if (lv.phase === 'vote') sfx.show();
      else if (lv.phase === 'voted') sfx.buzz();
      else if (lv.phase === 'reveal1' || lv.phase === 'reveal2') sfx.reveal();
    }
  }
  V.bdStop();
  V.bdStop = bdTicker(lv, () => db.sb.rpc('bd_tick', { p_segment: cs.id }).then(() => {}));
}

// ============================================================
//  加入畫面、頒獎台
// ============================================================

function renderJoin() {
  const b = V.bundle;
  const url = V.joinBase + 'play.html?c=' + b.session.code;
  $('sMain').innerHTML = `<div class="join">
    <div class="qr">${qrSVG(url)}</div>
    <div><h2>手機掃 QR code 加入</h2>
      <div class="code num">${b.session.code}</div>
      <div class="url">${esc(url)}</div>
      <div class="who">${b.participants.map((p) => `<span style="background:${p.color};color:${p.color === '#f5f5f5' ? '#000' : 'var(--ink)'}">${esc(p.name)}</span>`).join('')}</div>
    </div></div>`;
}

function renderPodium() {
  const st = V.st;
  const top = st.rows.slice(0, 3);
  const place = (r, cls) => r ? `
    <div class="pod ${cls}" style="--c:${r.p.color}">
      <div class="top"><div class="who">${esc(r.p.name)}</div><div class="pts num" style="text-align:center">${r.total} 分</div></div>
      <div class="blk num">${r.rank}</div></div>` : '<div></div>';
  const winners = st.segs.map((x) => {
    const w = x.rows.filter((r) => r.rank === 1 && x.rows.some((y) => y.raw)).map((r) => r.p.name);
    return w.length ? `<span>${esc(x.seg.name)}：${esc(w.join('、'))}</span>` : '';
  }).join('');
  $('sMain').innerHTML = `<div class="podium">
    <div class="pod-stage">${place(top[1], 'p2')}${place(top[0], 'p1')}${place(top[2], 'p3')}</div>
    <div>
      ${st.rows.length > 3 ? `<div class="pod-rest">${st.rows.slice(3).map((r) => `<span>${r.rank}. <b>${esc(r.p.name)}</b> ${r.total}</span>`).join('')}</div>` : ''}
      ${winners ? `<div class="pod-segs">${winners}</div>` : ''}
    </div></div>`;
  setTimeout(() => sfx.fanfare(), 1900);
}

boot();
