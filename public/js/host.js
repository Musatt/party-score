// ============================================================
//  主控台
// ============================================================
//  名稱：場（一整晚）→ 段落（一個遊戲或環節）→ 局（一把、一題）
//
//  兩個頁籤：
//    計分  最上面一條跨段落總分；下面切段落，段落裡是一張「玩家 × 局」的表格，
//          點格子調分。段落名稱點下去可以改名、改計分方式、結算、刪除；
//          局可以新增、刪除（刪掉有分數的局可以復原）
//    場    開新場、舊場查詢、刪除、清掉測試場
//
//  遊戲（例如選擇題問答）不是頁籤，是一種段落：「＋段落」時選它，
//  它的控制列會出現在那個段落的表格上方。遊戲自己的資料（題庫）在
//  選單 → 遊戲，另開一頁。遊戲清單在 js/games/index.js。
//
//  右下角的圓鈕是「復原上一步」：刪掉這一場最後一筆加減分。
//  右上角 📺 是螢幕網址、玩家加入的 QR code、螢幕要顯示什麼。
// ============================================================

import * as db from './db.js';
import { must } from './db.js';
import { requireHost } from './gate.js';
import { standings, resultText } from './score.js';
import { GAMES, gameOf } from './games/index.js';
import {
  limitChars,
  $, esc, signed, fmtDate, fmtTime, inkOn, modal, confirmBox, toast, errText,
  download, qrSVG, publicBase, PALETTE, TEAM_NAMES,
} from './ui.js';

const sb = db.init(true);

const LS_SESSION = 'ps.session';
const LS_TEST = 'ps.testMode';
const LS_TAB = 'ps.tab';

const S = {
  bundle: null,
  st: null,
  watcher: null,
  sessionId: localStorage.getItem(LS_SESSION),
  tab: ['score', 'sessions'].includes(localStorage.getItem(LS_TAB)) ? localStorage.getItem(LS_TAB) : 'score',
  testMode: localStorage.getItem(LS_TEST) === '1',
  pending: new Set(),
  overview: localStorage.getItem('ps.overview') === '1', // 計分頁看「總覽」（只影響這台，不動電視）
  cellPad: null, // 開著的格子鍵盤 { pid, n, draw }
  viewSegId: null, // 主控台正在看的段落（只影響這台；大家正在玩的段落是 session.current_segment_id）
  holding: false,  // 手指按著畫面時先不重畫，放開再畫
  dirty: false,
};
const LS_VIEW = 'ps.viewSeg';
const loadView = (sid) => { const [a, b] = (localStorage.getItem(LS_VIEW) || '').split(':'); return a === sid ? b : null; };
const saveView = () => { if (S.sessionId && S.viewSegId) localStorage.setItem(LS_VIEW, `${S.sessionId}:${S.viewSegId}`); };

// 給遊戲外掛用的工具箱（遊戲不直接碰主控台的內部）
const ctx = {
  sb,
  get bundle() { return S.bundle; },
  get st() { return S.st; },
  refetch: () => S.watcher?.refetch(0),
  rerender: () => renderTab(),
  isEnded: () => isEnded(),
  nextSort: () => S.bundle.segments.reduce((mx, g) => Math.max(mx, g.sort), 0) + 1,
  scoring: { fields: scoringFields, read: readScoring, bind: bindScoring },
  addSegment: () => openAddSegment(), // 遊戲設定畫面的「‹ 換一種」
  leaveOverview: () => { if (S.overview) setOverview(false); }, // 建好段落後直接看那一段
};

// ============================================================
//  開機
// ============================================================

function startApp() {
  bindChrome();
  db.syncClock();
  if (S.sessionId) openSession(S.sessionId);
  switchTab(S.tab);
}

// ============================================================
//  外框：頁籤、上方列、復原鍵
// ============================================================

function bindChrome() {
  document.querySelectorAll('.tabbar button').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
  $('undoBtn').onclick = undo;
  $('menuBtn').onclick = openMenu;
  $('screenBtn').onclick = openScreenPanel;
  $('sessChip').onclick = () => switchTab('sessions');
  bindScoreTab();
  bindSessionsTab();
}

function switchTab(t) {
  S.tab = t;
  localStorage.setItem(LS_TAB, t);
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach((s) => { s.hidden = s.id !== 'tab-' + t; });
  renderChrome();
  renderTab();
  window.scrollTo(0, 0);
}

function renderChrome() {
  const s = S.bundle?.session;
  $('sessName').textContent = s ? s.name : '選一場';
  $('sessCode').textContent = s ? s.code : '';
  $('sessChip').classList.toggle('test-flag', !!s?.is_test);
  // 「測試」標示跟著打開的這一場走；測試模式開著卻打開正式場時，紅字提醒
  const tf = $('testFlag');
  tf.hidden = !s?.is_test && !(S.testMode && s);
  tf.textContent = s?.is_test ? '測試' : '這是正式場，會用掉正式題';
  tf.classList.toggle('warn', !!(s && !s.is_test && S.testMode));
  $('undoBtn').hidden = !canUndo();
  $('screenBtn').hidden = !s;
}

function renderTab() {
  if (S.tab === 'score') renderScore();
  else if (S.tab === 'sessions') renderSessions();
}

function setNet(st) {
  $('net').className = 'net ' + (st === 'ok' ? 'ok' : 'bad');
}

// ============================================================
//  打開一場、即時同步
// ============================================================

function openSession(id) {
  S.watcher?.stop();
  S.sessionId = id;
  S.bundle = null;
  S.st = null;
  if (!id) {
    localStorage.removeItem(LS_SESSION);
    renderChrome();
    renderTab();
    return;
  }
  localStorage.setItem(LS_SESSION, id);
  S.viewSegId = loadView(id);
  S.liveSeen = undefined;
  S.watcher = db.watchSession(id, onBundle, setNet);
}

function onBundle(b) {
  if (!b.session) {
    toast('這一場已經不存在');
    openSession(null);
    return;
  }
  // 還在送出中的加減分先留著，畫面才不會倒退一下
  for (const e of S.pending) b.events.push(e);
  S.bundle = b;
  S.st = standings(b);
  if (S.viewSegId && !b.segments.some((g) => g.id === S.viewSegId)) S.viewSegId = null;
  // 大家正在看的段落換了（開新段落、遊戲出題、按「讓大家看這段」），主控台也跟過去
  const liveId = b.session.current_segment_id;
  if (S.liveSeen !== undefined && S.liveSeen !== liveId && liveId) { S.viewSegId = liveId; saveView(); }
  S.liveSeen = liveId;
  renderChrome();
  if (S.tab === 'score') renderScore();
  for (const g of GAMES) g.refresh?.(ctx);
  S.cellPad?.draw();
  if (S.afterLoad) { const f = S.afterLoad; S.afterLoad = null; f(); }
}

function recompute() {
  S.st = standings(S.bundle);
  if (S.tab === 'score') renderScore();
  S.cellPad?.draw();
}

/** 大家（手機、電視）正在玩的段落 */
const liveSeg = () => S.bundle?.segments.find((g) => g.id === S.bundle.session.current_segment_id) || null;
/** 主控台正在看的段落：自己點過的那段，沒點過就跟著大家 */
const cur = () => {
  const b = S.bundle;
  if (!b) return null;
  return b.segments.find((g) => g.id === S.viewSegId) || liveSeg() || b.segments[b.segments.length - 1] || null;
};
const isEnded = () => S.bundle?.session.status === 'ended';
/** 遊戲段落還在作答中（寫答案、投票、出題中） */
function gameBusy(sg) {
  if (!sg || !S.bundle) return false;
  const bd = S.bundle.bd?.[sg.id];
  if (bd && ['write', 'vote'].includes(bd.phase)) return true;
  const q = S.bundle.live?.[sg.id];
  return !!(q && ['question', 'locked'].includes(q.phase));
}
/** 復原只管「正在看的手動段落」裡主持人手動加的分 */
const undoable = () => {
  const sg = cur();
  if (!sg || sg.kind !== 'manual' || S.overview) return [];
  return S.bundle.events.filter((e) => typeof e.id === 'number' && e.segment_id === sg.id && e.source === 'manual');
};
const canUndo = () => !!S.bundle && S.tab === 'score' && !isEnded() && !S.overview && cur()?.kind === 'manual';
const segRounds = (sg) => S.st.segs.find((x) => x.seg.id === sg.id)?.maxRound || sg.rounds || 1;
const roundLabel = (sg, n) => gameOf(sg.kind)?.roundLabel?.(n) || `第 ${n} 局`;
const canEditRounds = (sg) => sg.kind === 'manual' || !gameOf(sg.kind)?.fixedRounds;
/** 表格裡亮起來的那一欄：手動段落＝目前在打的局；問答＝現在出到第幾題 */
function curRound(sg) {
  const live = S.bundle.live[sg.id] || S.bundle.bd?.[sg.id];
  if (live) return live.idx >= 0 && live.phase !== 'finished' ? live.idx + 1 : 0;
  return sg.current_round;
}

function noSession(el) {
  el.innerHTML = `<div class="empty"><div>還沒有打開任何一場</div>
    <button class="btn-primary big" data-act="new-session">開新場</button>
    <button class="btn-dark" data-act="goto-sessions">打開以前的場</button></div>`;
}

// ============================================================
//  計分頁
// ============================================================

function bindScoreTab() {
  const el = $('tab-score');
  // 手指按著的時候不要重畫（不然按鈕會被換掉、按不到），放開再補畫
  el.addEventListener('pointerdown', () => { S.holding = true; });
  const release = () => { if (!S.holding) return; S.holding = false; if (S.dirty) { S.dirty = false; setTimeout(renderScore, 0); } };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    const sg = cur();
    if (a === 'cell') openCell(t.dataset.pid, Number(t.dataset.n));
    else if (a === 'person') openPerson(t.dataset.pid);
    else if (a === 'add-person') openAddPerson();
    else if (a === 'seg') selectSegment(t.dataset.id);
    else if (a === 'go-live') goLive(sg);
    else if (a === 'overview') setOverview(true);
    else if (a === 'add-seg') openAddSegment();
    else if (a === 'seg-menu') openSegMenu(sg);
    else if (a === 'round') openRoundMenu(sg, Number(t.dataset.n));
    else if (a === 'add-round') addRound(sg);
    else if (a === 'log') openLog();
    else if (a === 'copy') copyResult();
    else if (a === 'end') endSession();
    else if (a === 'resume') setEnded(false);
    else if (a === 'new-session') openNewSession();
    else if (a === 'goto-sessions') switchTab('sessions');
    else if (sg && gameOf(sg.kind)) gameOf(sg.kind).act(ctx, sg, a, t);
  });
}

function renderScore() {
  const el = $('tab-score');
  if (S.holding) { S.dirty = true; return; }
  renderChrome();
  if (!S.sessionId) { S.lastScore = ''; return noSession(el); }
  if (!S.bundle) { S.lastScore = ''; el.innerHTML = '<div class="empty">讀取中…</div>'; return; }
  const { participants, segments, session } = S.bundle;
  const liveId = session.current_segment_id;
  const sg = cur();
  const ended = isEnded();
  const team = session.mode === 'team';
  const keepScroll = el.querySelector('.matrix-wrap')?.scrollLeft;

  // 跨段落總分：最上面一條，小小的
  const totals = `<div class="totals">${S.st.rows.map((r) => `
    <button class="tchip" style="--c:${r.p.color}" data-act="person" data-pid="${r.p.id}">
      <span class="rk num">${r.rank}</span><span class="nm">${esc(r.p.name)}</span><b class="num">${r.total}</b></button>`).join('')}
    ${ended ? '' : `<button class="tchip add" data-act="add-person">＋ ${team ? '隊伍' : '加人'}</button>`}</div>`;

  const chips = segments.map((g) => {
    const game = gameOf(g.kind);
    const isLive = g.id === liveId && (S.overview || g.id !== sg?.id);
    return `<button class="seg-chip ${!S.overview && g.id === sg?.id ? 'on' : ''} ${g.status === 'done' ? 'done' : ''} ${isLive ? 'live' : ''}" data-act="seg" data-id="${g.id}">
      ${isLive ? '<span class="k">📺</span> ' : ''}${game ? game.icon + ' ' : ''}${esc(g.name)}${g.status === 'done' ? ' <span class="k">✓</span>' : ''}</button>`;
  }).join('');

  let body = `<div class="empty" style="padding:30px">這一場還沒有段落<button class="btn-primary" data-act="add-seg">＋ 新增段落</button></div>`;
  if (S.overview && segments.length) body = overviewTable(team);
  else if (sg) {
    const game = gameOf(sg.kind);
    const segSt = S.st.segs.find((x) => x.seg.id === sg.id);
    const N = segRounds(sg);
    const curN = curRound(sg);
    const rank = sg.scoring === 'rank';
    const editRounds = canEditRounds(sg) && !ended;

    const head = `<div class="seg-head">
      <button class="seg-title" data-act="seg-menu" title="改名、計分方式、結算、刪除">
        ${game ? `<span>${game.icon}</span>` : ''}<span>${esc(sg.name)}</span><span class="ed">✎</span></button>
      ${rank ? `<span class="pill gold">名次換算 ${sg.rank_points.join('·')}</span>` : '<span class="pill dark">直接加總</span>'}
      ${sg.status === 'done' ? '<span class="pill good">已結算</span>' : ''}
      ${game ? `<span class="pill dark">${esc(game.name)}</span>` : ''}
      ${sg.id === liveId ? '<span class="pill good">📺 大家正在看這段</span>' : ended ? '' : '<button class="btn-dark" data-act="go-live">📺 讓大家看這段</button>'}
    </div>`;

    const ths = Array.from({ length: N }, (_, i) => i + 1).map((n) => `
      <th class="rc ${n === curN ? 'cur' : ''}" ${canEditRounds(sg) ? `data-act="round" data-n="${n}"` : ''}>${roundLabel(sg, n)}</th>`).join('');
    const rows = participants.map((p) => {
      const r = segSt.by.get(p.id) || { rounds: new Map(), raw: 0, rank: '-', award: 0 };
      const cells = Array.from({ length: N }, (_, i) => i + 1).map((n) => {
        const v = r.rounds.get(n) || 0;
        const has = r.rounds.has(n);
        return `<td class="cell num ${n === curN ? 'cur' : ''} ${v < 0 ? 'neg' : ''}" ${ended ? '' : `data-act="cell" data-pid="${p.id}" data-n="${n}"`}>${has ? v : '<span class="z">·</span>'}</td>`;
      }).join('');
      return `<tr><td class="pn" ${ended ? '' : `data-act="person" data-pid="${p.id}"`}><span class="dot" style="background:${p.color}"></span>${esc(p.name)}</td>
        ${cells}
        ${editRounds ? '<td class="add-col"></td>' : ''}
        <td class="tot num">${r.raw}<small> 第${r.rank}</small></td>
        ${rank ? `<td class="tot num">${segSt.pending ? '<small>結算後</small>' : r.award}</td>` : ''}</tr>`;
    }).join('');

    body = `${head}
      ${game ? game.bar(ctx, sg) : ''}
      ${participants.length ? `<div class="matrix-wrap"><table class="matrix edit">
        <tr><th>${team ? '隊伍' : '玩家'}</th>${ths}
          ${editRounds ? '<th class="add-col"><button data-act="add-round" title="多一局">＋局</button></th>' : ''}
          <th>本段</th>${rank ? '<th>換算</th>' : ''}</tr>
        ${rows}</table></div>
        ${ended ? '<p class="hint">這一場已經結束，要改分數請先按上面的「繼續這一場」</p>' : editRounds ? '<p class="hint">點格子調分・點「第幾局」可以刪掉那一局</p>' : '<p class="hint">點格子可以修正分數</p>'}`
        : `<div class="empty" style="padding:30px">還沒有${team ? '隊伍' : '玩家'}${ended ? '' : `<button class="btn-primary" data-act="add-person">＋ ${team ? '加隊伍' : '加人'}</button>`}</div>`}`;
  }

  const html = `
    ${ended ? `<div class="banner">🏁 這一場已經結束<span class="spacer"></span><button class="btn-primary" data-act="resume">繼續這一場</button></div>` : ''}
    ${participants.length ? totals : ''}
    <div class="seg-bar">${segments.length ? `<button class="seg-chip sum ${S.overview ? 'on' : ''}" data-act="overview">Σ 總覽</button>` : ''}${chips}${ended ? '' : '<button class="seg-chip add" data-act="add-seg">＋ 段落</button>'}</div>
    ${body}
    <div class="page-actions">
      <button class="btn-dark" data-act="log">📜 加減分紀錄</button>
      <button class="btn-dark" data-act="copy">📋 複製結果</button>
      ${ended ? '' : '<button class="btn-hot" data-act="end">🏁 結束這一場</button>'}
    </div>`;
  // 內容沒變就不重設，按鈕才不會一直被換掉
  if (html === S.lastScore && el.firstElementChild) return;
  S.lastScore = html;
  el.innerHTML = html;

  // 局很多的時候，讓目前那一局留在看得到的地方
  const wrap = el.querySelector('.matrix-wrap');
  if (wrap) {
    if (keepScroll != null) wrap.scrollLeft = keepScroll;
    const c = wrap.querySelector('th.cur');
    if (c && (c.offsetLeft + c.offsetWidth > wrap.scrollLeft + wrap.clientWidth || c.offsetLeft < wrap.scrollLeft + 120)) {
      wrap.scrollLeft = Math.max(0, c.offsetLeft - wrap.clientWidth / 2);
    }
  }
}

// ---------- 加減分 ----------

let tmpId = 0;
async function addPoints(pid, pts, roundNo, reason) {
  if (!pts || !S.bundle || isEnded()) return;
  const sg = cur();
  if (!sg) return;
  const row = {
    session_id: S.bundle.session.id,
    segment_id: sg.id,
    participant_id: pid,
    points: pts,
    round_no: roundNo,
    reason: reason || (sg.kind === 'manual' ? '手動' : '主持人修正'),
    source: 'manual',
  };
  const temp = { ...row, id: 'tmp' + ++tmpId, created_at: new Date().toISOString() };
  S.pending.add(temp);
  S.bundle.events.push(temp);
  recompute();
  try {
    must(await sb.from('score_events').insert(row));
  } catch (e) {
    toast('沒有存到：' + errText(e), { err: true });
    S.bundle.events = S.bundle.events.filter((x) => x !== temp);
    recompute();
  } finally {
    S.pending.delete(temp);
    S.watcher?.refetch(0);
  }
}

async function undo() {
  if (!S.bundle || !canUndo()) return;
  if (S.pending.size) { setTimeout(undo, 300); return; }
  const evs = undoable();
  const last = evs[evs.length - 1];
  const sg = cur();
  if (!last) { toast(`「${sg?.name ?? ''}」沒有可以復原的手動加減分`); return; }
  const p = S.bundle.participants.find((x) => x.id === last.participant_id);
  S.bundle.events = S.bundle.events.filter((e) => e !== last);
  recompute();
  try {
    must(await sb.from('score_events').delete().eq('id', last.id));
    toast(`已復原：${sg.name}・${roundLabel(sg, last.round_no || 1)}・${p?.name ?? ''} ${signed(last.points)}`, {
      action: '取消復原',
      ms: 8000,
      onAction: async () => {
        const { id, created_at, ...rest } = last;
        try { must(await sb.from('score_events').insert(rest)); S.watcher?.refetch(0); } catch (e) { toast(errText(e), { err: true }); }
      },
    });
  } catch (e) {
    toast('復原失敗：' + errText(e), { err: true });
  }
  S.watcher?.refetch(0);
}

/** 點格子：這個人在這一局的分數。快速鍵按了馬上加、面板不關，可以連按 */
function openCell(pid, n) {
  const sg = cur();
  if (!sg || isEnded()) return;
  const p = S.bundle.participants.find((x) => x.id === pid);
  if (!p) return;
  // 點了手動段落的某一局，就把那一局當成「目前在打的局」
  if (sg.kind === 'manual' && sg.current_round !== n) setCurrentRound(sg, n);
  let val = '';
  let neg = false;
  const m = modal(`
    <h3><span class="dot" style="background:${p.color}"></span>${esc(p.name)}<span class="pill dark">${esc(sg.name)}・${roundLabel(sg, n)}</span><button class="x" data-close>✕</button></h3>
    <div class="cell-now"><span>這一格</span><b class="num" data-now></b></div>
    <div class="pad-quick">
      ${[1, 2, 3, 5].map((k) => `<button class="btn-good" data-q="${k}">+${k}</button>`).join('')}
      ${[-1, -2, -3, -5].map((k) => `<button style="background:#ffd6dc" data-q="${k}">−${-k}</button>`).join('')}
    </div>
    <div class="pad-show num" data-show>±0</div>
    <div class="pad-keys">
      ${[7, 8, 9].map((k) => `<button data-k="${k}">${k}</button>`).join('')}<button data-k="neg">±</button>
      ${[4, 5, 6].map((k) => `<button data-k="${k}">${k}</button>`).join('')}<button data-k="del">⌫</button>
      ${[1, 2, 3].map((k) => `<button data-k="${k}">${k}</button>`).join('')}<button data-k="0">0</button>
    </div>
    <div class="actions"><button data-clear>清空這格</button><span style="flex:1"></span><button class="btn-primary big" data-ok>加進去</button></div>`,
  { onClose: () => { S.cellPad = null; } });
  const cellEvents = () => S.bundle.events.filter((e) => e.segment_id === sg.id && e.participant_id === pid && e.round_no === n);
  const draw = () => {
    const v = cellEvents().reduce((s, e) => s + e.points, 0);
    m.el.querySelector('[data-now]').textContent = v;
  };
  S.cellPad = { draw };
  draw();
  const show = m.el.querySelector('[data-show]');
  const num = () => (neg ? -1 : 1) * (parseInt(val || '0', 10));
  const upd = () => { show.textContent = signed(num()) || '±0'; };
  m.el.addEventListener('click', (e) => {
    const q = e.target.closest('[data-q]');
    if (q) { addPoints(pid, Number(q.dataset.q), n); return; }
    const k = e.target.closest('[data-k]')?.dataset.k;
    if (!k) return;
    if (k === 'neg') neg = !neg;
    else if (k === 'del') val = val.slice(0, -1);
    else if (val.length < 4) val = (val + k).replace(/^0+(?=\d)/, '');
    upd();
  });
  m.el.querySelector('[data-ok]').onclick = () => { const k = num(); if (k) addPoints(pid, k, n); m.close(); };
  m.el.querySelector('[data-clear]').onclick = async () => {
    // 遊戲自動給的分不能直接清（重算時會被加回來），要修正請用加減
    const evs = cellEvents().filter((e) => typeof e.id === 'number' && e.source === 'manual');
    if (!evs.length) { m.close(); if (cellEvents().length) toast('這格是遊戲給的分，要修正請用加減'); return; }
    m.close();
    try {
      must(await sb.from('score_events').delete().in('id', evs.map((e) => e.id)));
      toast(`已清空 ${p.name} 的${roundLabel(sg, n)}`, {
        action: '復原',
        onAction: async () => {
          try { must(await sb.from('score_events').insert(evs.map(({ id, ...rest }) => rest))); S.watcher?.refetch(0); }
          catch (err) { toast(errText(err), { err: true }); }
        },
      });
      S.watcher?.refetch(0);
    } catch (err) { toast(errText(err), { err: true }); }
  };
}

// ---------- 局 ----------

async function setCurrentRound(sg, n) {
  sg.current_round = n;
  try { must(await sb.from('segments').update({ current_round: n }).eq('id', sg.id)); }
  catch (e) { toast(errText(e), { err: true }); }
}

async function addRound(sg) {
  if (!sg || !canEditRounds(sg)) return;
  const n = segRounds(sg) + 1;
  sg.rounds = n;
  sg.current_round = n;
  recompute();
  try { must(await sb.from('segments').update({ rounds: n, current_round: n }).eq('id', sg.id)); S.watcher?.refetch(0); }
  catch (e) { toast(errText(e), { err: true }); S.watcher?.refetch(0); }
}

function openRoundMenu(sg, n) {
  if (!sg || !canEditRounds(sg) || isEnded()) return;
  const N = segRounds(sg);
  const evs = S.bundle.events.filter((e) => e.segment_id === sg.id && e.round_no === n);
  const m = modal(`
    <h3>${esc(sg.name)}・第 ${n} 局<button class="x" data-close>✕</button></h3>
    <p class="note">${evs.length ? `這一局有 ${evs.length} 筆分數。` : '這一局還沒有分數。'}刪掉之後，後面的局會往前補。</p>
    <div class="actions">
      <button class="btn-danger" data-del ${N <= 1 ? 'disabled' : ''}>刪除第 ${n} 局</button><span style="flex:1"></span>
      ${sg.current_round === n ? '<button data-close>這是目前這一局</button>' : '<button class="btn-primary" data-cur>設成目前這一局</button>'}
    </div>`);
  m.el.querySelector('[data-cur]')?.addEventListener('click', () => { m.close(); setCurrentRound(sg, n).then(() => S.watcher?.refetch(0)); renderScore(); });
  m.el.querySelector('[data-del]').onclick = async () => {
    m.close();
    try {
      const removed = must(await sb.rpc('segment_delete_round', { p_segment: sg.id, p_round: n }));
      S.watcher?.refetch(0);
      toast(`已刪除「${sg.name}」第 ${n} 局${removed.length ? `（${removed.length} 筆分數）` : ''}`, {
        action: '復原',
        ms: 6000,
        onAction: async () => {
          try { must(await sb.rpc('segment_restore_round', { p_segment: sg.id, p_round: n, p_events: removed })); S.watcher?.refetch(0); }
          catch (err) { toast(errText(err), { err: true }); }
        },
      });
    } catch (e) { toast(/last round/.test(e.message) ? '至少要留一局' : errText(e), { err: true }); }
  };
}

// ---------- 參賽者 ----------

function colorPicker(sel, exceptId) {
  const used = new Set((S.bundle?.participants || []).filter((p) => p.id !== exceptId).map((p) => p.color));
  return `<div class="swatches">${PALETTE.map((c) => `<button class="swatch ${c === sel ? 'on' : ''} ${used.has(c) ? 'used' : ''}" data-color="${c}" style="background:${c}" title="${used.has(c) ? '已經有人用這個顏色' : ''}"></button>`).join('')}</div>`;
}
function bindSwatches(root, onPick) {
  root.querySelectorAll('[data-color]').forEach((b) => {
    b.onclick = () => {
      root.querySelectorAll('[data-color]').forEach((x) => x.classList.toggle('on', x === b));
      onPick(b.dataset.color);
    };
  });
}
function nextColor() {
  const used = new Set(S.bundle.participants.map((p) => p.color));
  // 隊伍賽：自訂隊名先避開還沒加的「紅隊、藍隊…」的顏色，免得之後紅隊變成藍色
  if (S.bundle.session.mode === 'team') {
    const names = new Set(S.bundle.participants.map((p) => p.name));
    const kept = new Set(TEAM_NAMES.filter((n) => !names.has(n)).map((n) => PALETTE[TEAM_NAMES.indexOf(n)]));
    const c = PALETTE.find((x) => !used.has(x) && !kept.has(x));
    if (c) return c;
  }
  return PALETTE.find((c) => !used.has(c)) || PALETTE[S.bundle.participants.length % PALETTE.length];
}

/** 快速隊伍的顏色：預設色被別隊用了就換一個沒人用的 */
function teamColor(name) {
  const c = PALETTE[TEAM_NAMES.indexOf(name)];
  return S.bundle.participants.some((p) => p.color === c) ? nextColor() : c;
}

function openAddPerson() {
  if (isEnded()) return;
  const team = S.bundle.session.mode === 'team';
  let color = nextColor();
  const quick = () => {
    if (!team) return '';
    const used = new Set(S.bundle.participants.map((p) => p.name));
    const left = TEAM_NAMES.filter((n) => !used.has(n));
    return left.length ? `<div class="row">${left.map((n) => `<button data-team="${n}" style="background:${teamColor(n)};color:${inkOn(teamColor(n))}">${n}</button>`).join('')}</div>` : '';
  };
  const m = modal(`
    <h3>${team ? '加隊伍' : '加人'}<button class="x" data-close>✕</button></h3>
    <div data-quick>${quick()}</div>
    <div class="row"><input data-name placeholder="${team ? '隊名' : '名字'}（12 字內）" enterkeyhint="done"></div>
    <div class="row" data-sw>${colorPicker(color)}</div>
    <div class="actions"><button data-close>完成</button><button class="btn-primary" data-ok>加入</button></div>`);
  const inp = m.el.querySelector('[data-name]');
  limitChars(inp, 12);
  const sw = m.el.querySelector('[data-sw]');
  bindSwatches(sw, (c) => { color = c; });
  const add = async (name, col) => {
    name = name.trim();
    if (!name) return;
    if (S.bundle.participants.some((p) => p.name === name)) { toast('名字重複了'); return; }
    try {
      must(await sb.from('participants').insert({
        session_id: S.bundle.session.id, name, color: col,
        sort: S.bundle.participants.reduce((mx, p) => Math.max(mx, p.sort), -1) + 1,
      }));
      S.bundle.participants.push({ id: 'tmp', name, color: col, sort: 999 });
      inp.value = '';
      color = nextColor();
      sw.innerHTML = colorPicker(color);
      bindSwatches(sw, (c) => { color = c; });
      m.el.querySelector('[data-quick]').innerHTML = quick();
      bindQuick();
      toast(`已加入 ${name}`);
      S.watcher?.refetch(0);
      if (matchMedia('(hover: hover)').matches) inp.focus();
    } catch (e) { toast(errText(e), { err: true }); }
  };
  const bindQuick = () => m.el.querySelectorAll('[data-team]').forEach((b) => {
    b.onclick = () => add(b.dataset.team, teamColor(b.dataset.team));
  });
  bindQuick();
  m.el.querySelector('[data-ok]').onclick = () => add(inp.value, color);
  inp.onkeydown = (e) => { if (e.key === 'Enter') add(inp.value, color); };
}

function openPerson(pid) {
  const p = S.bundle.participants.find((x) => x.id === pid);
  if (!p) return;
  if (isEnded()) { toast('這一場已經結束，要改請先按「繼續這一場」'); return; }
  let color = p.color;
  const m = modal(`
    <h3><span class="dot" style="background:${p.color}"></span>${esc(p.name)}<button class="x" data-close>✕</button></h3>
    <div class="row"><input data-name value="${esc(p.name)}"></div>
    <div class="row" data-sw>${colorPicker(color, pid)}</div>
    <div class="actions">
      <button class="btn-danger" data-del>移除</button><span class="spacer" style="flex:1"></span>
      <button class="btn-primary" data-ok>儲存</button>
    </div>`);
  bindSwatches(m.el.querySelector('[data-sw]'), (c) => { color = c; });
  limitChars(m.el.querySelector('[data-name]'), 12);
  m.el.querySelector('[data-ok]').onclick = async () => {
    const name = m.el.querySelector('[data-name]').value.trim();
    if (!name) return;
    if (S.bundle.participants.some((x) => x.id !== pid && x.name === name)) { toast('名字重複了', { err: true }); return; }
    try { must(await sb.from('participants').update({ name, color }).eq('id', pid)); m.close(); S.watcher?.refetch(0); }
    catch (e) { toast(errText(e), { err: true }); }
  };
  m.el.querySelector('[data-del]').onclick = async () => {
    const n = S.bundle.events.filter((e) => e.participant_id === pid).length;
    if (!await confirmBox(`移除「${p.name}」？`, n ? `他的 ${n} 筆加減分紀錄會一起刪掉，不能復原。` : '', { ok: '移除', danger: true })) return;
    try { must(await sb.from('participants').delete().eq('id', pid)); m.close(); S.watcher?.refetch(0); }
    catch (e) { toast(errText(e), { err: true }); }
  };
}

// ---------- 段落 ----------

function setOverview(on) {
  S.overview = on;
  localStorage.setItem('ps.overview', on ? '1' : '0');
  renderScore();
}

/** 總覽：一列一個人、一欄一個段落，格子是那段算進總分的分數 */
function overviewTable(team) {
  const { st } = S;
  const head = st.segs.map((x) => {
    const g = x.seg;
    const game = gameOf(g.kind);
    return `<th class="rc" data-act="seg" data-id="${g.id}" title="打開這段">${game ? game.icon + ' ' : ''}${esc(g.name)}
      <small class="sub">${g.scoring === 'rank' ? (x.pending ? '名次・未結算' : '名次換算') : '直接加總'}</small></th>`;
  }).join('');
  const rows = st.rows.map((r) => {
    const cells = st.segs.map((x) => {
      const c = x.by.get(r.p.id);
      if (!c) return '<td class="cell num">·</td>';
      const champ = c.rank === 1 && x.rows.some((y) => y.raw);
      if (x.seg.scoring !== 'rank') return `<td class="cell num ${champ ? 'champ' : ''} ${c.raw < 0 ? 'neg' : ''}" data-act="seg" data-id="${x.seg.id}">${c.raw}</td>`;
      // 名次換算的段落：大字是算進總分的分數，小字是這段實際拿幾分和名次
      return `<td class="cell num ${champ ? 'champ' : ''}" data-act="seg" data-id="${x.seg.id}">${x.pending ? '<span class="z">—</span>' : c.award}<small class="sub">${c.raw} 分・第${c.rank}</small></td>`;
    }).join('');
    return `<tr><td class="pn" data-act="person" data-pid="${r.p.id}"><span class="rk num">${r.rank}</span><span class="dot" style="background:${r.p.color}"></span>${esc(r.p.name)}</td>${cells}<td class="tot num">${r.total}</td></tr>`;
  }).join('');
  return `<div class="seg-head"><span class="seg-title static">Σ 總覽</span><span class="pill dark">每段算進總分幾分</span></div>
    <div class="matrix-wrap"><table class="matrix edit overview"><tr><th>${team ? '隊伍' : '玩家'}</th>${head}<th>總分</th></tr>${rows}</table></div>
    <p class="hint">黃底＝那段第一名・名次換算的段落：大字是換算後的分數，小字是那段實際拿幾分和名次・點一欄打開那段</p>`;
}

/** 點段落：只換主控台自己看的那段，手機和電視不動 */
function selectSegment(id) {
  if (S.overview) { S.overview = false; localStorage.setItem('ps.overview', '0'); }
  if (!S.bundle) return;
  S.viewSegId = id;
  saveView();
  renderScore();
}

/** 「📺 讓大家看這段」：手機和電視才換到這段 */
async function goLive(sg) {
  if (!sg || !S.bundle || isEnded()) return;
  const now = liveSeg();
  if (now && now.id !== sg.id && gameBusy(now)) {
    if (!await confirmBox(`「${now.name}」還在進行中`, '切過去的話，大家手機上的作答畫面會換掉。確定要換？', { ok: '換過去' })) return;
  }
  S.bundle.session.current_segment_id = sg.id;
  S.viewSegId = sg.id;
  saveView();
  renderScore();
  try { must(await sb.from('sessions').update({ current_segment_id: sg.id }).eq('id', S.bundle.session.id)); S.watcher?.refetch(0); }
  catch (e) { toast(errText(e), { err: true }); }
}

function scoringFields(sg) {
  const sc = sg?.scoring || 'direct';
  return `
    <div class="row"><label>計分</label><div class="seg" data-scoring>
      <button class="${sc === 'direct' ? 'on' : ''}" data-v="direct">直接加進總分</button>
      <button class="${sc === 'rank' ? 'on' : ''}" data-v="rank">依段落名次換算</button></div></div>
    <div class="row" data-rp ${sc === 'rank' ? '' : 'hidden'}><label>名次分</label>
      <input data-points value="${(sg?.rank_points || [5, 3, 1]).join(', ')}" style="max-width:220px" inputmode="numeric">
      <span class="note">第一名、第二名…</span></div>`;
}
function readScoring(root) {
  const scoring = root.querySelector('[data-scoring] .on').dataset.v;
  const pts = root.querySelector('[data-points]').value.split(/[,，、\s]+/).map((x) => parseInt(x, 10)).filter((x) => !isNaN(x));
  return { scoring, rank_points: pts.length ? pts : [5, 3, 1] };
}
function bindScoring(root) {
  root.querySelectorAll('[data-scoring] button').forEach((b) => {
    b.onclick = () => {
      root.querySelectorAll('[data-scoring] button').forEach((x) => x.classList.toggle('on', x === b));
      root.querySelector('[data-rp]').hidden = b.dataset.v !== 'rank';
    };
  });
}

/** ＋段落：第一步只選種類，點了就直接進那一種的設定 */
function openAddSegment() {
  if (!S.bundle || isEnded()) return;
  const m = modal(`
    <h3>新增段落<button class="x" data-close>✕</button></h3>
    <div class="kind-list">
      <button class="kind" data-kind="manual"><b>✏️ 手動計分</b><span>撲克牌、桌遊、真人遊戲…主持人自己打分</span></button>
      ${GAMES.map((g) => `<button class="kind" data-kind="${g.id}"><b>${g.icon} ${esc(g.name)}</b><span>${esc(g.blurb || '')}</span></button>`).join('')}
    </div>`);
  m.el.querySelectorAll('[data-kind]').forEach((b) => {
    b.onclick = () => {
      m.close();
      if (b.dataset.kind === 'manual') openAddManual();
      else gameOf(b.dataset.kind).create(ctx);
    };
  });
}

function openAddManual() {
  const n = S.bundle.segments.length + 1;
  const m = modal(`
    <h3>✏️ 手動計分<button class="x" data-close>✕</button></h3>
    <div class="row"><label>名稱</label><input data-name maxlength="16" placeholder="例如：撲克牌"></div>
    ${scoringFields(null)}
    <div class="actions"><button data-back>‹ 換一種</button><span style="flex:1"></span><button class="btn-primary" data-ok>建立</button></div>`);
  bindScoring(m.el);
  if (matchMedia('(hover: hover)').matches) m.el.querySelector('[data-name]').focus();
  m.el.querySelector('[data-back]').onclick = () => { m.close(); openAddSegment(); };
  m.el.querySelector('[data-ok]').onclick = async (ev) => {
    ev.target.disabled = true;
    const name = m.el.querySelector('[data-name]').value.trim() || `第 ${n} 段`;
    try {
      const sg = must(await sb.from('segments').insert({
        session_id: S.bundle.session.id, kind: 'manual', name, sort: ctx.nextSort(), rounds: 1, current_round: 1, ...readScoring(m.el),
      }).select().single());
      must(await sb.from('sessions').update({ current_segment_id: sg.id }).eq('id', S.bundle.session.id));
      S.viewSegId = sg.id;
      saveView();
      if (S.overview) setOverview(false);
      m.close();
      S.watcher?.refetch(0);
    } catch (e) { toast(errText(e), { err: true }); ev.target.disabled = false; }
  };
}

function openSegMenu(sg) {
  if (!sg) return;
  // 結束後連計分方式、結算都不能動（會改到定格的名次）
  if (isEnded()) { toast('這一場已經結束，要改請先按「繼續這一場」'); return; }
  const game = gameOf(sg.kind);
  const n = S.bundle.events.filter((e) => e.segment_id === sg.id).length;
  const m = modal(`
    <h3>段落設定<button class="x" data-close>✕</button></h3>
    <div class="row"><label>名稱</label><input data-name maxlength="16" value="${esc(sg.name)}"></div>
    ${scoringFields(sg)}
    ${game ? `<p class="note">這是「${esc(game.name)}」段落。</p>` : ''}
    <hr>
    <div class="row">
      ${sg.status === 'done'
        ? '<button data-reopen>重新開啟這段</button>'
        : `<button class="btn-good" data-done>結算這段</button><span class="note">${sg.scoring === 'rank' ? '結算後才依名次換算進總分' : '標記這段玩完了'}</span>`}
    </div>
    <div class="actions">
      <button class="btn-danger" data-del>刪除段落</button><span style="flex:1"></span>
      <button class="btn-primary" data-ok>儲存</button>
    </div>`);
  bindScoring(m.el);
  const upd = async (patch) => {
    try { must(await sb.from('segments').update(patch).eq('id', sg.id)); m.close(); S.watcher?.refetch(0); }
    catch (e) { toast(errText(e), { err: true }); }
  };
  m.el.querySelector('[data-ok]').onclick = () => upd({ name: m.el.querySelector('[data-name]').value.trim() || sg.name, ...readScoring(m.el) });
  m.el.querySelector('[data-done]')?.addEventListener('click', () => upd({ status: 'done', ended_at: new Date().toISOString() }));
  m.el.querySelector('[data-reopen]')?.addEventListener('click', () => upd({ status: 'active', ended_at: null }));
  m.el.querySelector('[data-del]').onclick = async () => {
    m.close();
    if (game) {
      // 遊戲段落還連著遊戲自己的資料（抽好的題目、作答），沒辦法原樣放回去，所以先確認
      if (!await confirmBox(`刪除「${sg.name}」？`, `這段的 ${n} 筆分數、抽好的題目和大家的作答會一起刪掉，<b>不能復原</b>。題庫本身不受影響。`, { ok: '刪除', danger: true })) return;
      try { must(await sb.from('segments').delete().eq('id', sg.id)); toast(`已刪除「${sg.name}」`); S.watcher?.refetch(0); }
      catch (e) { toast(errText(e), { err: true }); }
      return;
    }
    deleteManualSegment(sg);
  };
}

/** 手動段落：直接刪，跳出「復原」可以整段放回去（含分數） */
async function deleteManualSegment(sg) {
  const evs = S.bundle.events.filter((e) => e.segment_id === sg.id && typeof e.id === 'number');
  const wasCur = S.bundle.session.current_segment_id === sg.id;
  const { ...segRow } = sg;
  try {
    must(await sb.from('segments').delete().eq('id', sg.id));
    S.watcher?.refetch(0);
    toast(`已刪除「${sg.name}」${evs.length ? `（${evs.length} 筆分數）` : ''}`, {
      action: '復原',
      ms: 6000,
      onAction: async () => {
        try {
          must(await sb.from('segments').insert(segRow));
          if (evs.length) must(await sb.from('score_events').insert(evs.map(({ id, ...rest }) => rest)));
          if (wasCur) must(await sb.from('sessions').update({ current_segment_id: sg.id }).eq('id', sg.session_id));
          S.watcher?.refetch(0);
        } catch (err) { toast(errText(err), { err: true }); }
      },
    });
  } catch (e) { toast(errText(e), { err: true }); }
}

// ---------- 這一場：紀錄、結果、結束 ----------

function openLog() {
  const { participants, segments } = S.bundle;
  const pName = new Map(participants.map((p) => [p.id, p]));
  const sMap = new Map(segments.map((g) => [g.id, g]));
  const m = modal('<h3>加減分紀錄<button class="x" data-close>✕</button></h3><p class="note">遊戲自動給的分不能在這裡刪，要修正請點計分表的格子加減。</p><div class="log" data-log></div>', { wide: true });
  const draw = () => {
    const evs = S.bundle.events.filter((e) => typeof e.id === 'number').slice().reverse();
    m.el.querySelector('[data-log]').innerHTML = evs.length ? evs.slice(0, 300).map((e) => {
      const p = pName.get(e.participant_id);
      const g = sMap.get(e.segment_id);
      return `<div class="log-row"><span class="t num">${fmtTime(e.created_at)}</span>
        <span><span class="dot" style="background:${p?.color}"></span> ${esc(p?.name ?? '')} <span class="why">${esc(g?.name ?? '')}${e.round_no && g ? `・${roundLabel(g, e.round_no)}` : ''}${e.reason && !['手動', '主持人修正'].includes(e.reason) ? `・${esc(e.reason)}` : ''}</span></span>
        <span class="pts num ${e.points < 0 ? 'neg' : 'pos'}">${signed(e.points)}</span>
        ${isEnded() ? '' : e.source === 'manual' ? `<button data-del="${e.id}">✕</button>` : '<span class="why" title="遊戲給的分，要修正請點格子加減">遊戲</span>'}</div>`;
    }).join('') : '<div class="empty" style="padding:20px">還沒有紀錄</div>';
  };
  draw();
  m.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    const ev = S.bundle.events.find((x) => x.id === Number(b.dataset.del));
    if (!ev || ev.source !== 'manual' || isEnded()) return;
    try {
      must(await sb.from('score_events').delete().eq('id', ev.id));
      S.bundle.events = S.bundle.events.filter((x) => x !== ev);
      recompute();
      draw();
      toast(`已刪掉：${pName.get(ev.participant_id)?.name ?? ''} ${signed(ev.points)}`, {
        action: '復原',
        onAction: async () => {
          const { id, created_at, ...rest } = ev;
          try { must(await sb.from('score_events').insert(rest)); S.watcher?.refetch(0); } catch (err) { toast(errText(err), { err: true }); }
        },
      });
      S.watcher?.refetch(0);
    } catch (err) { toast(errText(err), { err: true }); }
  });
}

async function copyResult() {
  const txt = resultText(S.bundle);
  try { await navigator.clipboard.writeText(txt); toast('結果已複製，可以貼到群組'); }
  catch { modal(`<h3>結果<button class="x" data-close>✕</button></h3><textarea rows="10">${esc(txt)}</textarea>`); }
}

async function endSession() {
  const busy = S.bundle.segments.filter(gameBusy);
  const warn = busy.length ? `<br><b>「${busy.map((g) => esc(g.name)).join('、')}」還在進行中，結束後玩家就不能作答。</b>` : '';
  if (await confirmBox('結束這一場？', `定格最後名次，螢幕會出頒獎台。之後還可以按「繼續這一場」。${warn}`, { ok: '結束' })) setEnded(true);
}

async function setEnded(end) {
  try {
    must(await sb.from('sessions').update({ status: end ? 'ended' : 'live', ended_at: end ? new Date().toISOString() : null, screen_view: 'auto' }).eq('id', S.bundle.session.id));
    S.watcher?.refetch(0);
  } catch (e) { toast(errText(e), { err: true }); }
}

// ============================================================
//  場頁：開新場、舊場查詢、刪除
// ============================================================

function bindSessionsTab() {
  $('tab-sessions').addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    if (a === 'open-detail') openSessionDetail(t.dataset.id);
    else if (a === 'clear-test') clearTestSessions();
    else if (a === 'new-session') openNewSession();
  });
}

async function renderSessions() {
  const el = $('tab-sessions');
  el.innerHTML = `<div class="sec-title">${S.testMode ? '<span class="test-flag">測試場</span>' : '所有的場'}<span class="spacer"></span>
    ${S.testMode ? '<button class="btn-danger" data-act="clear-test">清掉全部測試場</button>' : ''}
    <button class="btn-primary" data-act="new-session">＋ 開新場</button></div><div class="glist" data-list><div class="empty">讀取中…</div></div>`;
  try {
    const list = must(await sb.from('sessions').select('*, participants(count)').eq('is_test', S.testMode).order('created_at', { ascending: false }));
    const box = el.querySelector('[data-list]');
    if (!box) return;
    box.innerHTML = list.length ? list.map((g) => `
      <button class="card grow ${g.id === S.sessionId ? 'cur' : ''}" data-act="open-detail" data-id="${g.id}">
        <span class="gn">${esc(g.name)}</span>
        <span>${g.status === 'live' ? '<span class="pill good">進行中</span>' : '<span class="pill">已結束</span>'}</span>
        <span class="gm"><span class="num">${fmtDate(g.play_date)}</span>・${g.participants[0]?.count ?? 0} ${g.mode === 'team' ? '隊' : '人'}・代碼 <b class="num">${g.code}</b>${g.id === S.sessionId ? '・<b>目前打開</b>' : ''}</span>
      </button>`).join('') : `<div class="empty">${S.testMode ? '沒有測試場' : '還沒有任何一場'}</div>`;
  } catch (e) { toast(errText(e), { err: true }); }
}

function randomCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => A[x % A.length]).join('');
}

function openNewSession() {
  const d = new Date();
  const m = modal(`
    <h3>開新場${S.testMode ? ' <span class="test-flag">測試</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>名稱</label><input data-name maxlength="24" value="${d.getMonth() + 1}/${d.getDate()} 聚會${S.testMode ? '（測試）' : ''}"></div>
    <div class="row"><label>計分</label><div class="seg" data-mode>
      <button class="on" data-v="individual">個人</button><button data-v="team">隊伍</button></div></div>
    ${S.testMode ? '<p class="note">測試場只會抽測試題庫，不會留下正式題庫的出題紀錄。</p>' : ''}
    <div class="actions"><button data-close>取消</button><button class="btn-primary big" data-ok>開場</button></div>`);
  let mode = 'individual';
  m.el.querySelectorAll('[data-mode] button').forEach((b) => {
    b.onclick = () => { mode = b.dataset.v; m.el.querySelectorAll('[data-mode] button').forEach((x) => x.classList.toggle('on', x === b)); };
  });
  m.el.querySelector('[data-ok]').onclick = async (ev) => {
    ev.target.disabled = true;
    const name = m.el.querySelector('[data-name]').value.trim() || '聚會';
    try {
      let s = null;
      for (let i = 0; i < 6 && !s; i++) {
        const r = await sb.from('sessions').insert({ name, mode, code: randomCode(), is_test: S.testMode }).select().single();
        if (r.error && !/duplicate/.test(r.error.message)) throw r.error;
        s = r.data;
      }
      const sg = must(await sb.from('segments').insert({ session_id: s.id, kind: 'manual', name: '自由計分', sort: 1, rounds: 1, current_round: 1 }).select().single());
      must(await sb.from('sessions').update({ current_segment_id: sg.id }).eq('id', s.id));
      m.close();
      S.afterLoad = openAddPerson;
      openSession(s.id);
      switchTab('score');
    } catch (e) { toast(errText(e), { err: true }); ev.target.disabled = false; }
  };
}

async function openSessionDetail(id) {
  let b;
  try { b = await db.loadBundle(id); } catch (e) { toast(errText(e), { err: true }); return; }
  if (!b.session) return;
  const st = standings(b);
  const s = b.session;
  const isCur = id === S.sessionId;
  const m = modal(`
    <h3>${esc(s.name)}${s.is_test ? ' <span class="test-flag">測試</span>' : ''}<button class="x" data-close>✕</button></h3>
    <p class="note">${fmtDate(s.play_date)}・代碼 ${s.code}・${s.status === 'live' ? '進行中' : '已結束'}・${b.segments.length} 個段落・${b.events.length} 筆紀錄</p>
    <div class="board" style="margin:12px 0">${st.rows.map((r) => `
      <div class="brow" style="--c:${r.p.color};padding:6px 12px"><span class="rk num" style="font-size:20px">${r.rank}</span><span class="nm" style="font-size:18px">${esc(r.p.name)}</span><span class="tt num" style="font-size:24px">${r.total}</span></div>`).join('') || '<p class="note">沒有參賽者</p>'}</div>
    ${st.segs.length ? `<p class="note">${st.segs.map((x) => { const w = x.rows.filter((r) => r.rank === 1 && x.rows.some((y) => y.raw)).map((r) => r.p.name); return `${esc(x.seg.name)}${w.length ? `：${esc(w.join('、'))}` : ''}`; }).join('　')}</p>` : ''}
    <hr>
    <div data-delbox hidden>
      <p class="note">刪掉之後雲端沒有備份、不能復原。${s.is_test ? '' : '先下載這一場的備份檔，刪除鍵才會打開。'}</p>
      <div class="row">${s.is_test ? '' : '<button data-backup>⬇ 下載這一場的備份</button>'}<button class="btn-danger" data-del2 ${s.is_test ? '' : 'disabled'}>確定刪除</button></div>
    </div>
    <div class="actions">
      <button class="btn-danger" data-del>刪除這一場</button><span style="flex:1"></span>
      ${isCur ? '<button data-close>這一場正打開著</button>' : '<button class="btn-primary" data-open>打開這一場</button>'}
    </div>`);
  m.el.querySelector('[data-open]')?.addEventListener('click', () => { m.close(); openSession(id); switchTab('score'); });
  m.el.querySelector('[data-del]').onclick = () => { m.el.querySelector('[data-delbox]').hidden = false; m.el.querySelector('[data-del]').hidden = true; };
  m.el.querySelector('[data-backup]')?.addEventListener('click', () => {
    download(`派對計分-${s.name}-${s.play_date}.json`, JSON.stringify(b, null, 2));
    m.el.querySelector('[data-del2]').disabled = false;
  });
  m.el.querySelector('[data-del2]').onclick = async () => {
    try {
      must(await sb.from('sessions').delete().eq('id', id));
      m.close();
      toast(`已刪除「${s.name}」`);
      if (isCur) openSession(null);
      renderSessions();
    } catch (e) { toast(errText(e), { err: true }); }
  };
}

async function clearTestSessions() {
  if (!await confirmBox('清掉全部測試場？', '所有標記為測試的場（含它們的分數和作答）都會刪掉。正式的場和題庫不受影響。', { ok: '全部清掉', danger: true })) return;
  try {
    must(await sb.from('sessions').delete().eq('is_test', true));
    if (S.bundle?.session.is_test) openSession(null);
    toast('測試場已清空');
    renderSessions();
  } catch (e) { toast(errText(e), { err: true }); }
}

// ============================================================
//  📺 螢幕與加入、☰ 選單
// ============================================================

async function openScreenPanel() {
  const s = S.bundle?.session;
  if (!s) return;
  const base = await publicBase();
  const play = `${base}play.html?c=${s.code}`;
  const screen = `${base}screen.html?c=${s.code}`;
  const views = [['auto', '自動'], ['total', '總排行'], ['segment', '本段排行'], ['join', '加入 QR'], ['podium', '頒獎台']];
  const m = modal(`
    <h3>📺 螢幕與加入<button class="x" data-close>✕</button></h3>
    <div class="row"><label>螢幕顯示</label><div class="seg" data-view>${views.map(([v, n]) => `<button class="${s.screen_view === v ? 'on' : ''}" data-v="${v}">${n}</button>`).join('')}</div></div>
    <hr>
    <div class="qr-box">${qrSVG(play)}</div>
    <p style="text-align:center;font-size:28px;font-weight:900;letter-spacing:6px;margin:8px 0" class="num">${s.code}</p>
    <div class="link-line"><b>手機</b><code>${esc(play)}</code><button data-copy="${esc(play)}">複製</button></div>
    <div class="link-line"><b>螢幕</b><code>${esc(screen)}</code><button data-copy="${esc(screen)}">複製</button></div>
    <div class="actions">
      <a href="${esc(screen)}" target="_blank" rel="noopener"><button>在新分頁開螢幕</button></a>
      <button class="btn-primary" data-self>這台切成顯示畫面</button>
    </div>`);
  m.el.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-copy]');
    if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); toast('已複製'); } catch { toast('複製不了，長按網址自己複製'); } }
    const v = e.target.closest('[data-view] button');
    if (v) {
      m.el.querySelectorAll('[data-view] button').forEach((x) => x.classList.toggle('on', x === v));
      try { must(await sb.from('sessions').update({ screen_view: v.dataset.v }).eq('id', s.id)); S.watcher?.refetch(0); }
      catch (err) { toast(errText(err), { err: true }); }
    }
  });
  m.el.querySelector('[data-self]').onclick = () => { location.href = `screen.html?c=${s.code}&back=1`; };
}

function openMenu() {
  const m = modal(`
    <h3>選單<button class="x" data-close>✕</button></h3>
    <div class="menu-list">
      <button data-test>🧪 測試模式<span class="r">${S.testMode ? '<span class="test-flag">開</span>' : '關'}</span></button>
    </div>
    <div class="sec-title">遊戲</div>
    <div class="menu-list">
      ${GAMES.map((g) => `<a href="${g.manage.href}"><button>${g.icon} ${esc(g.name)}<span class="r">${esc(g.manage.label)} ›</span></button></a>`).join('')}
    </div>
    <div class="sec-title">這台裝置</div>
    <div class="menu-list">
      <button data-pass>🔑 改主控台通行碼</button>
      <button data-out>🚪 這台裝置登出主控台</button>
    </div>
    <p class="note" style="margin-top:12px">測試模式：開新場會變成測試場，問答只抽測試題庫，也不寫正式題庫的出題紀錄。測試場在「場」頁可以一鍵清掉。</p>`);
  m.el.querySelector('[data-test]').onclick = () => {
    S.testMode = !S.testMode;
    localStorage.setItem(LS_TEST, S.testMode ? '1' : '0');
    m.close();
    toast(S.testMode ? '測試模式開啟' : '測試模式關閉');
    // 打開的場和模式不一樣（例如測試模式開著卻開著正式場），先關掉，回到「場」列表
    if (S.bundle && !!S.bundle.session.is_test !== S.testMode) { openSession(null); switchTab('sessions'); return; }
    renderChrome();
    renderTab();
  };
  m.el.querySelector('[data-pass]').onclick = () => {
    m.close();
    const m2 = modal(`
      <h3>改主控台通行碼<button class="x" data-close>✕</button></h3>
      <div class="row"><input type="password" data-old placeholder="目前的通行碼" autocomplete="current-password"></div>
      <div class="row"><input type="password" data-new placeholder="新的通行碼（至少 4 個字）" autocomplete="new-password"></div>
      <p class="note">改完之後，其他已經登記的主控台裝置都要重新輸入。</p>
      <div class="actions"><button data-close>取消</button><button class="btn-primary" data-ok>改</button></div>`);
    m2.el.querySelector('[data-ok]').onclick = async () => {
      try {
        const r = must(await sb.rpc('host_change_pass', { p_old: m2.el.querySelector('[data-old]').value, p_new: m2.el.querySelector('[data-new]').value }));
        if (r === 'ok') { m2.close(); toast('通行碼已更改'); }
        else toast(r === 'wrong' ? '目前的通行碼不對' : r === 'too_short' ? '新的通行碼至少 4 個字' : '改不了', { err: true });
      } catch (e) { toast(errText(e), { err: true }); }
    };
  };
  m.el.querySelector('[data-out]').onclick = async () => {
    if (!await confirmBox('這台裝置登出主控台？', '之後要再輸入通行碼才能當主控台。')) return;
    // 先把資料庫裡這台裝置的登記刪掉，再清本機
    try { must(await sb.rpc('host_logout')); } catch (e) { console.warn(e); }
    localStorage.removeItem('ps.hostToken');
    location.reload();
  };
}

requireHost(sb, startApp);
