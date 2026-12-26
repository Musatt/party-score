// ============================================================
//  主控台
// ============================================================
//  五個頁籤：
//    計分  每位玩家／隊伍一張大卡片，+1 −1 自訂；上面切段落、切第幾把
//    排行  總排行、各段落得分表、每把明細、加減分紀錄（可以單筆刪）
//    問答  選擇題問答：設定 → 抽題 → 出題 → 公布 → 下一題
//    局    開新局、舊局查詢、刪除、清掉測試局
//    題庫  依題型分類的題目，翻閱時答案隱藏；封存、刪除、新增
//
//  右下角的圓鈕是「復原上一步」：刪掉這一局最後一筆加減分紀錄。
//  右上角 📺 是螢幕網址、玩家加入的 QR code、螢幕要顯示什麼。
// ============================================================

import * as db from './db.js';
import { must } from './db.js';
import { standings, resultText } from './score.js';
import {
  $, esc, signed, fmtDate, fmtTime, inkOn, modal, confirmBox, toast, errText,
  download, qrSVG, publicBase, PALETTE, TEAM_NAMES, LETTERS,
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
  tab: localStorage.getItem(LS_TAB) || 'score',
  testMode: localStorage.getItem(LS_TEST) === '1',
  types: [],
  boardView: 'total',
  bank: { type: 'all', status: 'active', sort: 'used', list: [], uses: new Map() },
  bankBackedUp: false,
  pending: new Set(),
  answerCache: new Map(),
  timer: null,
};

// ============================================================
//  開機：先確認這台是不是主控台
// ============================================================

async function boot() {
  let st;
  try {
    st = must(await sb.rpc('host_status'));
  } catch (e) {
    showGate(true, '連不上資料庫，檢查網路後重新整理。', true);
    return;
  }
  if (!st.is_host) { showGate(st.has_pass); return; }
  startApp();
}

function showGate(hasPass, msg, isErr) {
  $('gate').hidden = false;
  $('app').hidden = true;
  const m = $('gateMsg');
  m.textContent = msg || (hasPass
    ? '輸入主控台通行碼，這台裝置之後就會記住。'
    : '第一次使用：設定一組主控台通行碼（至少 4 個字）。之後每台要當主控台的裝置輸入一次就會記住。');
  m.classList.toggle('err', !!isErr);
  $('gateGo').textContent = hasPass ? '進入主控台' : '設定通行碼並進入';
  $('gatePass').autocomplete = hasPass ? 'current-password' : 'new-password';
  const go = async () => {
    const pass = $('gatePass').value;
    $('gateGo').disabled = true;
    try {
      const label = (navigator.userAgentData?.platform || navigator.platform || '') + ' ' + new Date().toLocaleDateString();
      const r = must(await sb.rpc('host_login', { p_pass: pass, p_token: db.hostToken(), p_label: label }));
      if (r === 'ok' || r === 'created') { $('gate').hidden = true; startApp(); return; }
      m.textContent = r === 'wrong' ? '通行碼不對。' : r === 'too_short' ? '通行碼至少 4 個字。' : '登記失敗，重新整理再試一次。';
      m.classList.add('err');
    } catch (e) {
      m.textContent = errText(e);
      m.classList.add('err');
    }
    $('gateGo').disabled = false;
  };
  $('gateGo').onclick = go;
  $('gatePass').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

async function startApp() {
  $('app').hidden = false;
  bindChrome();
  db.syncClock();
  await loadTypes();
  if (S.sessionId) openSession(S.sessionId);
  switchTab(S.tab);
}

async function loadTypes() {
  try {
    S.types = must(await sb.from('question_types').select('*').order('sort').order('created_at'));
  } catch (e) { toast(errText(e), { err: true }); }
}

// ============================================================
//  外框：頁籤、上方列、復原鍵
// ============================================================

function bindChrome() {
  document.querySelectorAll('.tabbar button').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
  $('undoBtn').onclick = undo;
  $('menuBtn').onclick = openMenu;
  $('screenBtn').onclick = openScreenPanel;
  $('sessChip').onclick = () => switchTab('games');
  bindScoreTab();
  bindBoardTab();
  bindQuizTab();
  bindGamesTab();
  bindBankTab();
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
  $('sessName').textContent = s ? s.name : '還沒開局';
  $('sessCode').textContent = s ? s.code : '';
  $('sessChip').classList.toggle('test-flag', !!s?.is_test);
  $('testFlag').hidden = !S.testMode;
  $('undoBtn').hidden = !s || !['score', 'board', 'quiz'].includes(S.tab);
  $('screenBtn').hidden = !s;
}

function renderTab() {
  if (S.tab === 'score') renderScore();
  else if (S.tab === 'board') renderBoard();
  else if (S.tab === 'quiz') renderQuiz();
  else if (S.tab === 'games') renderGames();
  else if (S.tab === 'bank') renderBank();
}

function setNet(st) {
  $('net').className = 'net ' + (st === 'ok' ? 'ok' : 'bad');
}

// ============================================================
//  打開一局、即時同步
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
  S.watcher = db.watchSession(id, onBundle, setNet);
}

function onBundle(b) {
  if (!b.session) {
    // 這局被刪掉了（可能是另一台主控台刪的）
    toast('這一局已經不存在');
    openSession(null);
    return;
  }
  // 還在送出中的加減分先留著，畫面才不會倒退一下
  for (const e of S.pending) b.events.push(e);
  S.bundle = b;
  S.st = standings(b);
  renderChrome();
  if (['score', 'board', 'quiz'].includes(S.tab)) renderTab();
  if (S.afterLoad) { const f = S.afterLoad; S.afterLoad = null; f(); }
}

function recompute() {
  S.st = standings(S.bundle);
  renderTab();
}

const cur = () => {
  const b = S.bundle;
  if (!b) return null;
  return b.segments.find((g) => g.id === b.session.current_segment_id) || b.segments[b.segments.length - 1] || null;
};
const isEnded = () => S.bundle?.session.status === 'ended';

function noSession(el) {
  el.innerHTML = `<div class="empty"><div>還沒有打開任何一局</div>
    <button class="btn-primary big" data-act="new-game">開新局</button>
    <button class="btn-dark" data-act="goto-games">打開以前的局</button></div>`;
}

// ============================================================
//  計分頁
// ============================================================

function bindScoreTab() {
  const el = $('tab-score');
  el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const pid = t.closest('[data-pid]')?.dataset.pid;
    const a = t.dataset.act;
    if (a === 'plus') addPoints(pid, 1);
    else if (a === 'minus') addPoints(pid, -1);
    else if (a === 'custom') openPad(pid);
    else if (a === 'person') openPerson(pid);
    else if (a === 'add-person') openAddPerson();
    else if (a === 'seg') selectSegment(t.dataset.id);
    else if (a === 'add-seg') openAddSegment();
    else if (a === 'seg-menu') openSegMenu(cur());
    else if (a === 'round-') setRound(-1);
    else if (a === 'round+') setRound(1);
    else if (a === 'resume') setEnded(false);
    else commonAct(a);
  });
}

function commonAct(a) {
  if (a === 'new-game') openNewGame();
  else if (a === 'goto-games') switchTab('games');
  else if (a === 'goto-quiz') switchTab('quiz');
}

function renderScore() {
  const el = $('tab-score');
  if (!S.sessionId) return noSession(el);
  if (!S.bundle) { el.innerHTML = '<div class="empty">讀取中…</div>'; return; }
  const { participants, segments, session } = S.bundle;
  const sg = cur();
  const segSt = sg && S.st.segs.find((x) => x.seg.id === sg.id);
  const ended = isEnded();

  const chips = segments.map((g) => `
    <button class="seg-chip ${g.id === sg?.id ? 'on' : ''} ${g.status === 'done' ? 'done' : ''}" data-act="seg" data-id="${g.id}">
      ${g.kind === 'quiz' ? '❓' : ''}${esc(g.name)}${g.status === 'done' ? ' <span class="k">✓</span>' : ''}
    </button>`).join('');

  let info = '';
  if (sg) {
    const tag = sg.scoring === 'rank' ? `<span class="pill gold">名次換算 ${sg.rank_points.join('·')}</span>` : '<span class="pill dark">直接加總</span>';
    const round = sg.kind === 'manual'
      ? `<span class="round"><button data-act="round-">‹</button><b>第 ${sg.current_round} 把</b><button data-act="round+">›</button></span>`
      : `<button class="btn-dark" data-act="goto-quiz">❓ 到問答控制</button>`;
    info = `<div class="seg-info"><h2>${esc(sg.name)}</h2>${tag}
      ${sg.status === 'done' ? '<span class="pill good">已結算</span>' : ''}
      ${round}<span class="spacer"></span><button class="btn-dark" data-act="seg-menu">⋯ 段落</button></div>`;
  }

  const cards = participants.map((p) => {
    const tot = S.st.by.get(p.id);
    const sr = segSt?.by.get(p.id);
    const sub = sg ? `本段 ${sr ? sr.raw : 0}${sg.scoring === 'rank' && sr ? `（第 ${sr.rank}）` : ''}` : '';
    return `<div class="pcard" data-pid="${p.id}" style="--c:${p.color};--fg:${inkOn(p.color)}">
      <div class="pc-head" data-act="person"><span class="pc-name">${esc(p.name)}</span><span class="pc-rank">#${tot?.rank ?? '-'}</span></div>
      <div class="pc-body"><span class="pc-score num">${tot?.total ?? 0}</span><span class="pc-sub num">${sub}</span></div>
      <div class="pc-btns">
        <button class="minus" data-act="minus" ${ended || !sg ? 'disabled' : ''}>−1</button>
        <button class="plus" data-act="plus" ${ended || !sg ? 'disabled' : ''}>+1</button>
        <button class="custom" data-act="custom" ${ended || !sg ? 'disabled' : ''}>±</button>
      </div></div>`;
  }).join('');

  el.innerHTML = `
    ${ended ? `<div class="banner">🏁 這一局已經結束<span class="spacer"></span><button class="btn-primary" data-act="resume">繼續這一局</button></div>` : ''}
    <div class="seg-bar">${chips}<button class="seg-chip" data-act="add-seg">＋ 段落</button></div>
    ${info}
    <div class="pgrid">${cards}
      <button class="add-card" data-act="add-person">＋ ${session.mode === 'team' ? '加隊伍' : '加人'}</button>
    </div>`;
}

// ---------- 加減分 ----------

let tmpId = 0;
async function addPoints(pid, pts, reason) {
  if (!pts || !S.bundle || isEnded()) return;
  const sg = cur();
  if (!sg) return;
  const live = S.bundle.live[sg.id];
  const row = {
    session_id: S.bundle.session.id,
    segment_id: sg.id,
    participant_id: pid,
    points: pts,
    round_no: sg.kind === 'manual' ? sg.current_round : (live && live.idx >= 0 ? live.idx + 1 : null),
    reason: reason || '手動',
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
  if (!S.bundle) return;
  if (S.pending.size) { setTimeout(undo, 300); return; }
  const evs = S.bundle.events.filter((e) => typeof e.id === 'number');
  const last = evs[evs.length - 1];
  if (!last) { toast('沒有可以復原的紀錄'); return; }
  const p = S.bundle.participants.find((x) => x.id === last.participant_id);
  S.bundle.events = S.bundle.events.filter((e) => e !== last);
  recompute();
  try {
    must(await sb.from('score_events').delete().eq('id', last.id));
    toast(`已復原：${p?.name ?? ''} ${signed(last.points)}`, {
      action: '取消復原',
      onAction: async () => {
        const { id, created_at, ...rest } = last;
        try { must(await sb.from('score_events').insert(rest)); } catch (e) { toast(errText(e), { err: true }); }
      },
    });
  } catch (e) {
    toast('復原失敗：' + errText(e), { err: true });
  }
  S.watcher?.refetch(0);
}

/** 自訂分數：數字鍵盤＋常用值 */
function openPad(pid) {
  const p = S.bundle.participants.find((x) => x.id === pid);
  let val = '';
  let neg = false;
  const m = modal(`
    <h3><span class="dot" style="background:${p.color}"></span>${esc(p.name)}<button class="x" data-close>✕</button></h3>
    <div class="pad-show num" data-show>0</div>
    <div class="pad-quick">
      ${[2, 3, 5, 10].map((n) => `<button class="btn-good" data-q="${n}">+${n}</button>`).join('')}
      ${[-2, -3, -5, -10].map((n) => `<button style="background:#ffd6dc" data-q="${n}">−${-n}</button>`).join('')}
    </div>
    <div class="pad-keys">
      ${[7, 8, 9].map((n) => `<button data-k="${n}">${n}</button>`).join('')}<button data-k="neg">±</button>
      ${[4, 5, 6].map((n) => `<button data-k="${n}">${n}</button>`).join('')}<button data-k="del">⌫</button>
      ${[1, 2, 3].map((n) => `<button data-k="${n}">${n}</button>`).join('')}<button data-k="0">0</button>
    </div>
    <div class="actions"><button class="btn-primary big wide" data-ok>加進去</button></div>`);
  const show = m.el.querySelector('[data-show]');
  const num = () => (neg ? -1 : 1) * (parseInt(val || '0', 10));
  const upd = () => { show.textContent = signed(num()); };
  m.el.addEventListener('click', (e) => {
    const q = e.target.closest('[data-q]');
    if (q) { addPoints(pid, Number(q.dataset.q)); m.close(); return; }
    const k = e.target.closest('[data-k]')?.dataset.k;
    if (!k) return;
    if (k === 'neg') neg = !neg;
    else if (k === 'del') val = val.slice(0, -1);
    else if (val.length < 4) val = (val + k).replace(/^0+(?=\d)/, '');
    upd();
  });
  m.el.querySelector('[data-ok]').onclick = () => { const n = num(); if (n) addPoints(pid, n); m.close(); };
}

// ---------- 參賽者 ----------

function colorPicker(sel) {
  return `<div class="swatches">${PALETTE.map((c) => `<button class="swatch ${c === sel ? 'on' : ''}" data-color="${c}" style="background:${c}"></button>`).join('')}</div>`;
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
  return PALETTE.find((c) => !used.has(c)) || PALETTE[S.bundle.participants.length % PALETTE.length];
}

function openAddPerson() {
  const team = S.bundle.session.mode === 'team';
  let color = nextColor();
  const quick = () => {
    if (!team) return '';
    const used = new Set(S.bundle.participants.map((p) => p.name));
    const left = TEAM_NAMES.filter((n) => !used.has(n));
    return left.length ? `<div class="row">${left.map((n, i) => `<button data-team="${n}" style="background:${PALETTE[TEAM_NAMES.indexOf(n)]};color:${inkOn(PALETTE[TEAM_NAMES.indexOf(n)])}">${n}</button>`).join('')}</div>` : '';
  };
  const m = modal(`
    <h3>${team ? '加隊伍' : '加人'}<button class="x" data-close>✕</button></h3>
    <div data-quick>${quick()}</div>
    <div class="row"><input data-name maxlength="12" placeholder="${team ? '隊名' : '名字'}" enterkeyhint="done"></div>
    <div class="row" data-sw>${colorPicker(color)}</div>
    <div class="actions"><button data-close>完成</button><button class="btn-primary" data-ok>加入</button></div>`);
  const inp = m.el.querySelector('[data-name]');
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
    b.onclick = () => add(b.dataset.team, PALETTE[TEAM_NAMES.indexOf(b.dataset.team)]);
  });
  bindQuick();
  m.el.querySelector('[data-ok]').onclick = () => add(inp.value, color);
  inp.onkeydown = (e) => { if (e.key === 'Enter') add(inp.value, color); };
}

function openPerson(pid) {
  const p = S.bundle.participants.find((x) => x.id === pid);
  let color = p.color;
  const m = modal(`
    <h3><span class="dot" style="background:${p.color}"></span>${esc(p.name)}<button class="x" data-close>✕</button></h3>
    <div class="row"><input data-name maxlength="12" value="${esc(p.name)}"></div>
    <div class="row" data-sw>${colorPicker(color)}</div>
    <div class="actions">
      <button class="btn-danger" data-del>移除</button><span class="spacer" style="flex:1"></span>
      <button class="btn-primary" data-ok>儲存</button>
    </div>`);
  bindSwatches(m.el.querySelector('[data-sw]'), (c) => { color = c; });
  m.el.querySelector('[data-ok]').onclick = async () => {
    const name = m.el.querySelector('[data-name]').value.trim();
    if (!name) return;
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

async function selectSegment(id) {
  if (!S.bundle || S.bundle.session.current_segment_id === id) return;
  S.bundle.session.current_segment_id = id;
  renderTab();
  try { must(await sb.from('sessions').update({ current_segment_id: id }).eq('id', S.bundle.session.id)); }
  catch (e) { toast(errText(e), { err: true }); }
}

async function setRound(d) {
  const sg = cur();
  if (!sg) return;
  const n = Math.max(1, sg.current_round + d);
  sg.current_round = n;
  renderTab();
  try { must(await sb.from('segments').update({ current_round: n }).eq('id', sg.id)); }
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

function openAddSegment() {
  const n = S.bundle.segments.length + 1;
  const m = modal(`
    <h3>新段落<button class="x" data-close>✕</button></h3>
    <div class="row"><label>遊戲</label><div class="seg" data-kind>
      <button class="on" data-v="manual">手動計分</button><button data-v="quiz">❓ 選擇題問答</button></div></div>
    <div data-manual>
      <div class="row"><label>名稱</label><input data-name maxlength="16" placeholder="例如：撲克牌" value=""></div>
      ${scoringFields(null)}
    </div>
    <div class="actions"><button data-close>取消</button><button class="btn-primary" data-ok>開始</button></div>`);
  bindScoring(m.el);
  let kind = 'manual';
  m.el.querySelectorAll('[data-kind] button').forEach((b) => {
    b.onclick = () => {
      kind = b.dataset.v;
      m.el.querySelectorAll('[data-kind] button').forEach((x) => x.classList.toggle('on', x === b));
      m.el.querySelector('[data-manual]').hidden = kind !== 'manual';
    };
  });
  m.el.querySelector('[data-ok]').onclick = async () => {
    if (kind === 'quiz') { m.close(); openQuizSetup(); return; }
    const name = m.el.querySelector('[data-name]').value.trim() || `第 ${n} 段`;
    try {
      const sg = must(await sb.from('segments').insert({
        session_id: S.bundle.session.id, kind: 'manual', name, sort: n, ...readScoring(m.el),
      }).select().single());
      must(await sb.from('sessions').update({ current_segment_id: sg.id }).eq('id', S.bundle.session.id));
      m.close();
      S.watcher?.refetch(0);
    } catch (e) { toast(errText(e), { err: true }); }
  };
}

function openSegMenu(sg) {
  if (!sg) return;
  const n = S.bundle.events.filter((e) => e.segment_id === sg.id).length;
  const m = modal(`
    <h3>段落設定<button class="x" data-close>✕</button></h3>
    <div class="row"><label>名稱</label><input data-name maxlength="16" value="${esc(sg.name)}"></div>
    ${scoringFields(sg)}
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
    if (!await confirmBox(`刪除段落「${sg.name}」？`, n ? `這段的 ${n} 筆加減分紀錄會一起刪掉，不能復原。` : '', { ok: '刪除', danger: true })) return;
    try { must(await sb.from('segments').delete().eq('id', sg.id)); m.close(); S.watcher?.refetch(0); }
    catch (e) { toast(errText(e), { err: true }); }
  };
}

async function setEnded(end) {
  try {
    must(await sb.from('sessions').update({ status: end ? 'ended' : 'live', ended_at: end ? new Date().toISOString() : null, screen_view: 'auto' }).eq('id', S.bundle.session.id));
    S.watcher?.refetch(0);
  } catch (e) { toast(errText(e), { err: true }); }
}

// ============================================================
//  排行頁
// ============================================================

function bindBoardTab() {
  $('tab-board').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    if (a === 'view') { S.boardView = t.dataset.v; renderBoard(); }
    else if (a === 'del-ev') deleteEvent(Number(t.dataset.id));
    else if (a === 'end') { if (await confirmBox('結束這一局？', '定格最後名次，螢幕會出頒獎台。之後還可以按「繼續這一局」。', { ok: '結束' })) setEnded(true); }
    else if (a === 'resume') setEnded(false);
    else if (a === 'copy') copyResult();
    else commonAct(a);
  });
}

async function copyResult() {
  const txt = resultText(S.bundle);
  try { await navigator.clipboard.writeText(txt); toast('結果已複製，可以貼到群組'); }
  catch { modal(`<h3>結果<button class="x" data-close>✕</button></h3><textarea rows="10">${esc(txt)}</textarea>`); }
}

async function deleteEvent(id) {
  const ev = S.bundle.events.find((e) => e.id === id);
  if (!ev) return;
  const p = S.bundle.participants.find((x) => x.id === ev.participant_id);
  if (!await confirmBox(`刪掉這筆：${p?.name ?? ''} ${signed(ev.points)}？`, '', { ok: '刪掉', danger: true })) return;
  try { must(await sb.from('score_events').delete().eq('id', id)); S.watcher?.refetch(0); }
  catch (e) { toast(errText(e), { err: true }); }
}

function renderBoard() {
  const el = $('tab-board');
  if (!S.sessionId) return noSession(el);
  if (!S.bundle) { el.innerHTML = '<div class="empty">讀取中…</div>'; return; }
  const { participants, segments, events, session } = S.bundle;
  if (S.boardView !== 'total' && !segments.some((g) => g.id === S.boardView)) S.boardView = 'total';
  const v = S.boardView;
  const pName = new Map(participants.map((p) => [p.id, p]));
  const sName = new Map(segments.map((g) => [g.id, g.name]));

  const views = `<div class="seg-bar">
    <button class="seg-chip ${v === 'total' ? 'on' : ''}" data-act="view" data-v="total">總分</button>
    ${segments.map((g) => `<button class="seg-chip ${v === g.id ? 'on' : ''}" data-act="view" data-v="${g.id}">${esc(g.name)}</button>`).join('')}
  </div>`;

  let main = '';
  if (v === 'total') {
    main = `<div class="board">${S.st.rows.map((r) => `
      <div class="brow" style="--c:${r.p.color}"><span class="rk num">${r.rank}</span><span class="nm">${esc(r.p.name)}</span><span class="tt num">${r.total}</span></div>`).join('')}</div>
      <div class="sec-title">各段落得分</div>
      <div class="matrix-wrap"><table class="matrix num"><tr><th></th>${S.st.segs.map((x) => `<th>${esc(x.seg.name)}${x.seg.scoring === 'rank' ? `<br><small>${x.pending ? '結算後換算' : '名次換算'}</small>` : ''}</th>`).join('')}<th>總分</th></tr>
      ${S.st.rows.map((r) => `<tr><td><span class="dot" style="background:${r.p.color}"></span> ${esc(r.p.name)}</td>
        ${S.st.segs.map((x) => { const c = x.by.get(r.p.id); const win = c.rank === 1 && x.rows.some((y) => y.raw !== 0);
          return `<td class="${win ? 'win' : ''}">${x.seg.scoring === 'rank' ? `${x.pending ? '–' : c.award} <small>(${c.raw}・第${c.rank})</small>` : c.award}</td>`; }).join('')}
        <td class="tot">${r.total}</td></tr>`).join('')}
      </table></div>`;
  } else {
    const x = S.st.segs.find((y) => y.seg.id === v);
    const rounds = Array.from({ length: x.maxRound }, (_, i) => i + 1);
    const isQuiz = x.seg.kind === 'quiz';
    main = `<div class="board">${x.rows.map((r) => `
      <div class="brow" style="--c:${r.p.color}"><span class="rk num">${r.rank}</span><span class="nm">${esc(r.p.name)}</span>
      <span class="tt num">${r.raw}${x.seg.scoring === 'rank' && !x.pending ? ` <small style="font-size:16px">→ ${r.award}</small>` : ''}</span></div>`).join('')}</div>
      <div class="sec-title">${isQuiz ? '每題' : '每把'}明細</div>
      <div class="matrix-wrap"><table class="matrix num"><tr><th></th>${rounds.map((n) => `<th>${n}</th>`).join('')}<th>合計</th></tr>
      ${x.rows.map((r) => `<tr><td><span class="dot" style="background:${r.p.color}"></span> ${esc(r.p.name)}</td>
        ${rounds.map((n) => { const val = r.rounds.get(n); return `<td>${val ? signed(val) : '<small>·</small>'}</td>`; }).join('')}
        <td class="tot">${r.raw}</td></tr>`).join('')}</table></div>`;
  }

  const evs = events.filter((e) => typeof e.id === 'number' && (v === 'total' || e.segment_id === v)).slice().reverse();
  const log = evs.length ? evs.slice(0, 200).map((e) => {
    const p = pName.get(e.participant_id);
    return `<div class="log-row"><span class="t num">${fmtTime(e.created_at)}</span>
      <span><span class="dot" style="background:${p?.color}"></span> ${esc(p?.name ?? '')} <span class="why">${esc(sName.get(e.segment_id) ?? '')}${e.round_no ? ` · ${e.round_no}` : ''}${e.reason && e.reason !== '手動' ? ` · ${esc(e.reason)}` : ''}</span></span>
      <span class="pts num ${e.points < 0 ? 'neg' : 'pos'}">${signed(e.points)}</span>
      <button data-act="del-ev" data-id="${e.id}">✕</button></div>`;
  }).join('') : '<div class="empty" style="padding:20px">還沒有紀錄</div>';

  el.innerHTML = `${views}${main}
    <div class="sec-title">加減分紀錄<span class="spacer"></span><span class="pill dark">${evs.length} 筆</span></div>
    <div class="log">${log}</div>
    <div class="sec-title"></div>
    <div class="row" style="display:flex;gap:10px;flex-wrap:wrap">
      <button class="btn-dark" data-act="copy">📋 複製結果文字</button>
      ${session.status === 'live' ? '<button class="btn-hot" data-act="end">🏁 結束這一局</button>' : '<button class="btn-primary" data-act="resume">繼續這一局</button>'}
    </div>`;
}

// ============================================================
//  局頁：開新局、舊局查詢、刪除
// ============================================================

function bindGamesTab() {
  $('tab-games').addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    if (a === 'open-detail') openGameDetail(t.dataset.id);
    else if (a === 'clear-test') clearTestGames();
    else commonAct(a);
  });
}

async function renderGames() {
  const el = $('tab-games');
  el.innerHTML = `<div class="sec-title">${S.testMode ? '<span class="test-flag">測試局</span>' : '所有的局'}<span class="spacer"></span>
    ${S.testMode ? '<button class="btn-danger" data-act="clear-test">清掉全部測試局</button>' : ''}
    <button class="btn-primary" data-act="new-game">＋ 開新局</button></div><div class="glist" data-list><div class="empty">讀取中…</div></div>`;
  try {
    const list = must(await sb.from('sessions').select('*, participants(count)').eq('is_test', S.testMode).order('created_at', { ascending: false }));
    const box = el.querySelector('[data-list]');
    if (!box) return;
    box.innerHTML = list.length ? list.map((g) => `
      <button class="card grow ${g.id === S.sessionId ? 'cur' : ''}" data-act="open-detail" data-id="${g.id}">
        <span class="gn">${esc(g.name)}</span>
        <span>${g.status === 'live' ? '<span class="pill good">進行中</span>' : '<span class="pill">已結束</span>'}</span>
        <span class="gm"><span class="num">${fmtDate(g.play_date)}</span>・${g.participants[0]?.count ?? 0} ${g.mode === 'team' ? '隊' : '人'}・代碼 <b class="num">${g.code}</b>${g.id === S.sessionId ? '・<b>目前打開</b>' : ''}</span>
      </button>`).join('') : `<div class="empty">${S.testMode ? '沒有測試局' : '還沒有任何一局'}</div>`;
  } catch (e) { toast(errText(e), { err: true }); }
}

function randomCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => A[x % A.length]).join('');
}

function openNewGame() {
  const d = new Date();
  const m = modal(`
    <h3>開新局${S.testMode ? ' <span class="test-flag">測試</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>名稱</label><input data-name maxlength="24" value="${d.getMonth() + 1}/${d.getDate()} 聚會${S.testMode ? '（測試）' : ''}"></div>
    <div class="row"><label>計分</label><div class="seg" data-mode>
      <button class="on" data-v="individual">個人</button><button data-v="team">隊伍</button></div></div>
    ${S.testMode ? '<p class="note">測試局只會抽測試題庫，不會留下正式題庫的出題紀錄。</p>' : ''}
    <div class="actions"><button data-close>取消</button><button class="btn-primary big" data-ok>開局</button></div>`);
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
      const sg = must(await sb.from('segments').insert({ session_id: s.id, kind: 'manual', name: '自由計分', sort: 1 }).select().single());
      must(await sb.from('sessions').update({ current_segment_id: sg.id }).eq('id', s.id));
      m.close();
      S.afterLoad = openAddPerson;
      openSession(s.id);
      switchTab('score');
    } catch (e) { toast(errText(e), { err: true }); ev.target.disabled = false; }
  };
}

async function openGameDetail(id) {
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
      <p class="note">刪掉之後雲端沒有備份、不能復原。${s.is_test ? '' : '先下載這局的備份檔，刪除鍵才會打開。'}</p>
      <div class="row">${s.is_test ? '' : '<button data-backup>⬇ 下載這局備份</button>'}<button class="btn-danger" data-del2 ${s.is_test ? '' : 'disabled'}>確定刪除</button></div>
    </div>
    <div class="actions">
      <button class="btn-danger" data-del>刪除這局</button><span style="flex:1"></span>
      ${isCur ? '<button data-close>這局正打開著</button>' : '<button class="btn-primary" data-open>打開這局</button>'}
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
      renderGames();
    } catch (e) { toast(errText(e), { err: true }); }
  };
}

async function clearTestGames() {
  if (!await confirmBox('清掉全部測試局？', '所有標記為測試的局（含它們的分數和作答）都會刪掉。正式的局和題庫不受影響。', { ok: '全部清掉', danger: true })) return;
  try {
    must(await sb.from('sessions').delete().eq('is_test', true));
    if (S.bundle?.session.is_test) openSession(null);
    toast('測試局已清空');
    renderGames();
  } catch (e) { toast(errText(e), { err: true }); }
}

// ============================================================
//  問答頁
// ============================================================

function bindQuizTab() {
  $('tab-quiz').addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    if (a === 'setup') openQuizSetup();
    else if (a === 'q-show') quizShow();
    else if (a === 'q-lock') quizLock();
    else if (a === 'q-reveal') quizReveal();
    else if (a === 'q-next') quizShow(1);
    else if (a === 'q-finish') quizFinish();
    else if (a === 'q-swap') quizSwap();
    else if (a === 'q-toggle') quizToggle(t.dataset.pid);
    else if (a === 'q-open') selectSegment(t.dataset.id).then(() => renderQuiz());
    else commonAct(a);
  });
}

const quizSeg = () => {
  const sg = cur();
  return sg?.kind === 'quiz' ? sg : null;
};

// 選項卡片。只要有一個選項是圖，整排都改成「整格是圖、字母壓左上角」
function optCards(options, stateOf) {
  const imgs = options.some((o) => o.img);
  return options.map((o, i) => {
    const st = stateOf(i);
    if (imgs) {
      return `<div class="qz-opt pic ${st}" data-o="${i}">${o.img ? `<img src="${esc(o.img)}" alt="">` : ''}
        <span class="opt-l opt-${i}">${LETTERS[i]}</span>${o.t ? `<span class="cap ${o.img ? '' : 'mid'}">${esc(o.t)}</span>` : ''}</div>`;
    }
    return `<div class="qz-opt ${st}" data-o="${i}"><span class="opt-l opt-${i}">${LETTERS[i]}</span><span>${esc(o.t || '')}</span></div>`;
  }).join('');
}

function renderQuiz() {
  const el = $('tab-quiz');
  clearInterval(S.timer);
  if (!S.sessionId) return noSession(el);
  if (!S.bundle) { el.innerHTML = '<div class="empty">讀取中…</div>'; return; }
  const sg = quizSeg();
  const live = sg && S.bundle.live[sg.id];
  if (!sg || !live) {
    const qs = S.bundle.segments.filter((g) => g.kind === 'quiz');
    el.innerHTML = `<div class="empty"><div>${qs.length ? '目前的段落不是問答' : '這一局還沒有問答'}</div>
      <button class="btn-primary big" data-act="setup" ${isEnded() ? 'disabled' : ''}>❓ 開始一段選擇題問答</button>
      ${qs.map((g) => `<button class="btn-dark" data-act="q-open" data-id="${g.id}">回到「${esc(g.name)}」${g.status === 'done' ? '（已結束）' : ''}</button>`).join('')}</div>`;
    return;
  }
  const { participants } = S.bundle;
  const ph = live.phase;
  const idx = live.idx;
  const isLast = idx >= live.total - 1;
  const quiz = S.quizMeta?.[sg.id];
  if (!quiz) loadQuizMeta(sg.id);
  const blind = quiz ? quiz.blind : true;

  // 主控台看得到答案嗎：公布後一定看得到；不是盲主持就先看得到
  let ans = live.answer;
  if (ans == null && !blind && idx >= 0 && ph !== 'ready') {
    const key = sg.id + ':' + idx;
    if (S.answerCache.has(key)) ans = S.answerCache.get(key);
    else loadAnswer(sg.id, idx);
  }

  let stage = '';
  if (ph === 'ready') {
    stage = `<div class="qz-hidden">共 ${live.total} 題，準備好就出第一題</div>`;
  } else if (ph === 'finished') {
    const segSt = S.st.segs.find((x) => x.seg.id === sg.id);
    stage = `<div class="qz-hidden">問答結束 🎉</div><div class="board">${segSt.rows.map((r) => `
      <div class="brow" style="--c:${r.p.color}"><span class="rk num">${r.rank}</span><span class="nm">${esc(r.p.name)}</span><span class="tt num">${r.raw}</span></div>`).join('')}</div>`;
  } else {
    const imgs = (live.options || []).some((o) => o.img);
    const opts = optCards(live.options || [], (i) => (ans != null ? (i === ans ? 'right' : 'dim') : ''));
    stage = `<div class="qz-prompt">${esc(live.prompt)}</div>
      ${live.image_url ? `<img class="qz-img" src="${esc(live.image_url)}" alt="">` : ''}
      <div class="qz-opts ${imgs ? 'imgs' : ''}">${opts}</div>`;
  }

  // 誰答了（公布後：誰對誰錯，點一下可以改判）
  const answered = new Set(live.answered || []);
  const res = live.results || {};
  const roundEvents = (pid) => S.bundle.events.filter((e) => e.segment_id === sg.id && e.round_no === idx + 1 && e.participant_id === pid && e.source === 'quiz');
  const chips = participants.map((p) => {
    let cls = answered.has(p.id) ? 'in' : '';
    let mark = '';
    if (ph === 'revealed') {
      const got = roundEvents(p.id).reduce((s, e) => s + e.points, 0) > 0;
      cls = got ? 'ok' : (res[p.id] != null ? 'no' : '');
      if (res[p.id] != null) mark = `<span class="opt-l opt-${res[p.id]}">${LETTERS[res[p.id]]}</span>`;
    }
    return `<button class="chip ${cls}" ${ph === 'revealed' ? `data-act="q-toggle" data-pid="${p.id}"` : ''}><span class="dot" style="background:${p.color}"></span>${esc(p.name)}${mark}</button>`;
  }).join('');

  let ctrl = '';
  if (ph === 'ready') ctrl = `<button class="btn-primary big main" data-act="q-show">▶ 出第 1 題</button>`;
  else if (ph === 'question') ctrl = `<span class="qz-timer num" data-timer></span><button class="btn-hot big main" data-act="q-lock">✋ 停止作答</button><button class="btn-primary big" data-act="q-reveal">公布答案</button>`;
  else if (ph === 'locked') ctrl = `<button class="btn-primary big main" data-act="q-reveal">🎉 公布答案</button>`;
  else if (ph === 'revealed') ctrl = isLast
    ? `<button class="btn-good big main" data-act="q-finish">🏁 結束問答</button>`
    : `<button class="btn-primary big main" data-act="q-next">▶ 下一題（第 ${idx + 2} 題）</button>`;

  el.innerHTML = `
    <div class="qz-head"><h2>❓ ${esc(sg.name)}</h2>
      ${idx >= 0 && ph !== 'finished' ? `<span class="qz-prog num">第 ${idx + 1} / ${live.total} 題</span>` : ''}
      ${live.type_name && ph !== 'ready' && ph !== 'finished' ? `<span class="pill">${esc(live.type_name)}</span>` : ''}
      ${live.is_double && ph !== 'ready' && ph !== 'finished' ? '<span class="pill hot">×2</span>' : ''}
      ${live.points && ph !== 'ready' && ph !== 'finished' ? `<span class="pill gold">${live.points} 分</span>` : ''}
      ${blind ? '<span class="pill dark">盲主持</span>' : ''}
      ${S.bundle.session.is_test ? '<span class="test-flag">測試題庫</span>' : ''}
    </div>
    <div class="card qz-stage">${stage}</div>
    ${ph !== 'finished' ? `<div class="qz-ctrl">${ctrl}</div>` : ''}
    ${ph !== 'ready' && ph !== 'finished' ? `<div class="sec-title">${ph === 'revealed' ? '答對的人（點名字可以改判）' : `作答 ${answered.size} / ${participants.length}`}</div><div class="chips">${chips}</div>` : ''}
    <div class="sec-title"></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      ${ph === 'question' || ph === 'locked' ? '<button class="btn-dark" data-act="q-swap">🔄 換一題</button>' : ''}
      ${ph !== 'finished' && ph !== 'ready' && !isLast ? '<button class="btn-dark" data-act="q-finish">提早結束問答</button>' : ''}
    </div>`;

  if (ph === 'question' && live.deadline) {
    const tEl = el.querySelector('[data-timer]');
    const tick = () => {
      const left = Math.max(0, Math.ceil((new Date(live.deadline).getTime() - db.serverNow()) / 1000));
      if (tEl) tEl.textContent = left;
      if (left <= 0) clearInterval(S.timer);
    };
    tick();
    S.timer = setInterval(tick, 250);
  }
}

S.quizMeta = {};
async function loadQuizMeta(segId) {
  if (S.quizMeta[segId] === null) return;
  S.quizMeta[segId] = null;
  try {
    S.quizMeta[segId] = must(await sb.from('quizzes').select('*').eq('segment_id', segId).single());
    if (S.tab === 'quiz') renderQuiz();
  } catch (e) { delete S.quizMeta[segId]; }
}
async function loadAnswer(segId, idx) {
  const key = segId + ':' + idx;
  S.answerCache.set(key, null);
  try {
    const r = must(await sb.from('quiz_items').select('question_id, questions(answer)').eq('segment_id', segId).eq('idx', idx).single());
    S.answerCache.set(key, r.questions?.answer ?? null);
    if (S.tab === 'quiz') renderQuiz();
  } catch { S.answerCache.delete(key); }
}

async function quizShow(step = 0) {
  const sg = quizSeg();
  const live = sg && S.bundle.live[sg.id];
  if (!live) return;
  const idx = live.phase === 'ready' ? 0 : live.idx + step;
  try {
    const r = must(await sb.rpc('quiz_show', { p_segment: sg.id, p_idx: idx }));
    if (r !== 'ok') toast('出題失敗：' + r, { err: true });
    if (S.bundle.session.screen_view !== 'auto') await sb.from('sessions').update({ screen_view: 'auto' }).eq('id', S.bundle.session.id);
    S.watcher?.refetch(0);
  } catch (e) { toast(errText(e), { err: true }); }
}
async function quizLock() {
  const sg = quizSeg();
  try { must(await sb.from('quiz_live').update({ phase: 'locked', updated_at: new Date().toISOString() }).eq('segment_id', sg.id).eq('phase', 'question')); S.watcher?.refetch(0); }
  catch (e) { toast(errText(e), { err: true }); }
}
async function quizReveal() {
  const sg = quizSeg();
  try { must(await sb.rpc('quiz_reveal', { p_segment: sg.id })); S.watcher?.refetch(0); }
  catch (e) { toast(errText(e), { err: true }); }
}
async function quizFinish() {
  const sg = quizSeg();
  const live = S.bundle.live[sg.id];
  if (live.phase !== 'revealed' || live.idx < live.total - 1) {
    if (!await confirmBox('提早結束問答？', '還沒出的題目不會出，這一段直接結算。', { ok: '結束' })) return;
  }
  try {
    must(await sb.from('quiz_live').update({ phase: 'finished', updated_at: new Date().toISOString() }).eq('segment_id', sg.id));
    must(await sb.from('segments').update({ status: 'done', ended_at: new Date().toISOString() }).eq('id', sg.id));
    S.watcher?.refetch(0);
  } catch (e) { toast(errText(e), { err: true }); }
}

/** 公布後點名字：沒加到分的補給他，加過的收回（給口頭作答、按錯的人用） */
async function quizToggle(pid) {
  const sg = quizSeg();
  const live = S.bundle.live[sg.id];
  const evs = S.bundle.events.filter((e) => e.segment_id === sg.id && e.round_no === live.idx + 1 && e.participant_id === pid && typeof e.id === 'number' && e.source === 'quiz');
  try {
    if (evs.length) must(await sb.from('score_events').delete().in('id', evs.map((e) => e.id)));
    else must(await sb.from('score_events').insert({
      session_id: S.bundle.session.id, segment_id: sg.id, participant_id: pid, points: live.points,
      round_no: live.idx + 1, reason: `第 ${live.idx + 1} 題（主持人判定）`, source: 'quiz',
    }));
    S.watcher?.refetch(0);
  } catch (e) { toast(errText(e), { err: true }); }
}

/** 換一題：同一格的題型重抽一題，重新出 */
async function quizSwap() {
  const sg = quizSeg();
  const live = S.bundle.live[sg.id];
  if (!await confirmBox('換一題？', '這一題作廢，從同一個題型再抽一題重新出。', { ok: '換' })) return;
  try {
    const quiz = must(await sb.from('quizzes').select('*').eq('segment_id', sg.id).single());
    const slot = quiz.slots[live.idx] || {};
    const pool = await drawPool(S.bundle.session);
    const pick = drawOne(pool, slot.type_id || null, new Set());
    if (!pick) { toast('這個題型沒有題目可以換了', { err: true }); return; }
    must(await sb.from('quiz_items').update({ question_id: pick.id }).eq('segment_id', sg.id).eq('idx', live.idx));
    S.answerCache.delete(sg.id + ':' + live.idx);
    must(await sb.rpc('quiz_show', { p_segment: sg.id, p_idx: live.idx }));
    S.watcher?.refetch(0);
  } catch (e) { toast(errText(e), { err: true }); }
}

// ---------- 抽題 ----------
//  規則（規劃文件 12/17 定的）：
//   1. 同一局不重複（這一局任何問答段落抽過的都不再抽）
//   2. 先抽「從來沒在任何活動出過」的題；都出過了才抽出過的，而且先抽出過次數最少的
//   3. 同樣少的裡面隨機
//   測試局只從測試題庫抽，也不看出題紀錄（測試不留紀錄）

async function drawPool(session) {
  const qs = must(await sb.from('questions').select('id, type_id').eq('is_test', session.is_test).eq('status', 'active'));
  const segIds = S.bundle.segments.filter((g) => g.kind === 'quiz').map((g) => g.id);
  const usedHere = new Set();
  if (segIds.length) {
    const items = must(await sb.from('quiz_items').select('question_id').in('segment_id', segIds));
    items.forEach((i) => usedHere.add(i.question_id));
  }
  const count = new Map();
  if (!session.is_test) {
    const uses = must(await sb.from('question_uses').select('question_id'));
    uses.forEach((u) => count.set(u.question_id, (count.get(u.question_id) || 0) + 1));
  }
  return qs.filter((q) => !usedHere.has(q.id)).map((q) => ({ ...q, n: count.get(q.id) || 0 }));
}

function drawOne(pool, typeId, taken) {
  const c = pool.filter((q) => !taken.has(q.id) && (!typeId || q.type_id === typeId));
  if (!c.length) return null;
  const min = Math.min(...c.map((q) => q.n));
  const best = c.filter((q) => q.n === min);
  return best[Math.floor(Math.random() * best.length)];
}

async function openQuizSetup() {
  if (!S.bundle || isEnded()) return;
  await loadTypes();
  let pool;
  try { pool = await drawPool(S.bundle.session); } catch (e) { toast(errText(e), { err: true }); return; }
  const types = S.types;
  const typeName = new Map(types.map((t) => [t.id, t.name]));
  const avail = (tid) => pool.filter((q) => q.type_id === tid);
  const hasQ = types.filter((t) => avail(t.id).length);

  let N = 12;
  let secs = 20;
  let blind = true;
  const defSlots = (n) => Array.from({ length: n }, (_, i) => ({
    type_id: hasQ.length ? hasQ[i % hasQ.length].id : null,
    double: i === n - 1 || (n >= 8 && i === Math.floor(n / 2) - 1),
  }));
  let slots = defSlots(N);

  const m = modal(`
    <h3>❓ 選擇題問答${S.bundle.session.is_test ? ' <span class="test-flag">測試題庫</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>名稱</label><input data-name maxlength="16" value="選擇題問答"></div>
    <div class="row"><label>題數</label><span class="stepper"><button data-n="-1">−</button><b class="num" data-nv>${N}</b><button data-n="1">＋</button></span><span class="note" data-mins></span></div>
    <div class="row"><label>作答</label><div class="seg" data-secs>${[0, 10, 15, 20, 30, 45, 60].map((s) => `<button class="${s === secs ? 'on' : ''}" data-v="${s}">${s ? s + ' 秒' : '不限時'}</button>`).join('')}</div></div>
    <div class="row"><label>主持</label><div class="seg" data-blind><button class="on" data-v="1">盲主持（答案公布才看得到）</button><button data-v="0">先看答案</button></div></div>
    ${scoringFields(null)}
    <hr>
    <div class="row"><b>每一格的題型</b><span class="note">×2 = 這題分數加倍</span></div>
    <div class="slots" data-slots></div>
    <div class="row"><b>題庫裡還能抽</b></div>
    <div class="avail" data-avail></div>
    <p class="note" data-warn></p>
    <div class="actions"><button data-close>取消</button><button class="btn-primary big" data-ok>抽題並開始</button></div>`, { wide: true });
  bindScoring(m.el);

  const drawSlots = () => {
    m.el.querySelector('[data-nv]').textContent = N;
    m.el.querySelector('[data-mins]').textContent = `約 ${Math.round(N * 1.9)} 分鐘`;
    m.el.querySelector('[data-slots]').innerHTML = slots.map((s, i) => `
      <div class="slot"><b>第 ${i + 1} 題</b>
        <select data-slot="${i}"><option value="">隨機（任何題型）</option>${types.map((t) => `<option value="${t.id}" ${t.id === s.type_id ? 'selected' : ''}>${esc(t.name)}（${avail(t.id).length}）</option>`).join('')}</select>
        <button class="dbl ${s.double ? 'on' : ''}" data-dbl="${i}">×2</button></div>`).join('');
    const need = new Map();
    slots.forEach((s) => need.set(s.type_id || '', (need.get(s.type_id || '') || 0) + 1));
    m.el.querySelector('[data-avail]').innerHTML = types.map((t) => {
      const a = avail(t.id);
      const fresh = a.filter((q) => q.n === 0).length;
      const short = (need.get(t.id) || 0) > a.length;
      return `<div class="${short ? 'short' : ''}">${esc(t.name)}：${a.length} 題${S.bundle.session.is_test ? '' : `<br><small>沒出過 ${fresh}</small>`}</div>`;
    }).join('');
    // 模擬抽一次，看夠不夠
    const taken = new Set();
    let ok = true;
    for (const s of slots) { const q = drawOne(pool, s.type_id, taken); if (!q) { ok = false; break; } taken.add(q.id); }
    m.el.querySelector('[data-warn]').textContent = ok ? '' : '⚠ 題目不夠抽：把紅框題型的格子改成別的題型，或減少題數。';
    m.el.querySelector('[data-warn]').style.color = 'var(--bad)';
    m.el.querySelector('[data-ok]').disabled = !ok || !S.bundle.participants.length;
    if (!S.bundle.participants.length) m.el.querySelector('[data-warn]').textContent = '先在「計分」頁加入玩家或隊伍。';
  };
  drawSlots();

  m.el.addEventListener('click', (e) => {
    const n = e.target.closest('[data-n]');
    if (n) {
      N = Math.max(1, Math.min(40, N + Number(n.dataset.n)));
      const keep = slots.slice(0, N);
      slots = defSlots(N).map((d, i) => (keep[i] ? { ...keep[i], double: d.double } : d));
      drawSlots();
    }
    const d = e.target.closest('[data-dbl]');
    if (d) { const s = slots[Number(d.dataset.dbl)]; s.double = !s.double; drawSlots(); }
    const sc = e.target.closest('[data-secs] button');
    if (sc) { secs = Number(sc.dataset.v); m.el.querySelectorAll('[data-secs] button').forEach((x) => x.classList.toggle('on', x === sc)); }
    const bl = e.target.closest('[data-blind] button');
    if (bl) { blind = bl.dataset.v === '1'; m.el.querySelectorAll('[data-blind] button').forEach((x) => x.classList.toggle('on', x === bl)); }
  });
  m.el.addEventListener('change', (e) => {
    const s = e.target.closest('[data-slot]');
    if (s) { slots[Number(s.dataset.slot)].type_id = s.value || null; drawSlots(); }
  });

  m.el.querySelector('[data-ok]').onclick = async (ev) => {
    ev.target.disabled = true;
    const taken = new Set();
    const picks = [];
    for (const s of slots) {
      const q = drawOne(pool, s.type_id, taken);
      if (!q) { toast('題目不夠抽', { err: true }); ev.target.disabled = false; return; }
      taken.add(q.id);
      picks.push(q);
    }
    const sid = S.bundle.session.id;
    let segId = null;
    try {
      const sg = must(await sb.from('segments').insert({
        session_id: sid, kind: 'quiz', sort: S.bundle.segments.length + 1,
        name: m.el.querySelector('[data-name]').value.trim() || '選擇題問答', ...readScoring(m.el),
      }).select().single());
      segId = sg.id;
      must(await sb.from('quizzes').insert({ segment_id: segId, session_id: sid, slots, seconds: secs, blind }));
      must(await sb.from('quiz_items').insert(picks.map((q, i) => ({ segment_id: segId, idx: i, question_id: q.id, is_double: slots[i].double }))));
      must(await sb.from('quiz_live').insert({ segment_id: segId, session_id: sid, total: picks.length }));
      must(await sb.from('sessions').update({ current_segment_id: segId, screen_view: 'auto' }).eq('id', sid));
      m.close();
      toast(`抽好 ${picks.length} 題：${[...new Set(picks.map((q) => typeName.get(q.type_id)))].join('、')}`);
      S.watcher?.refetch(0);
      switchTab('quiz');
    } catch (e) {
      toast(errText(e), { err: true });
      if (segId) await sb.from('segments').delete().eq('id', segId);
      ev.target.disabled = false;
    }
  };
}

// ============================================================
//  題庫頁
// ============================================================

function bindBankTab() {
  const el = $('tab-bank');
  el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    if (a === 'f-type') { S.bank.type = t.dataset.v; renderBankList(); }
    else if (a === 'f-status') { S.bank.status = t.dataset.v; renderBankList(); }
    else if (a === 'f-sort') { S.bank.sort = t.dataset.v; renderBankList(); }
    else if (a === 'q') openQuestion(t.dataset.id);
    else if (a === 'q-new') openEditor(null);
    else if (a === 'types') openTypes();
    else if (a === 'backup') backupBank();
  });
}

async function renderBank() {
  const el = $('tab-bank');
  el.innerHTML = `<div class="sec-title">${S.testMode ? '<span class="test-flag">測試題庫</span>' : '正式題庫'}<span class="spacer"></span>
      <button class="btn-dark" data-act="backup">⬇ 備份</button>
      <button class="btn-dark" data-act="types">題型</button>
      <button class="btn-primary" data-act="q-new">＋ 新增題目</button></div>
    <div data-tools></div><div data-list><div class="empty">讀取中…</div></div>`;
  try {
    await loadTypes();
    const [qs, uses] = await Promise.all([
      sb.from('questions').select('id, type_id, prompt, image_url, options, points, status, is_test, note, created_at').eq('is_test', S.testMode).order('created_at'),
      sb.from('question_uses').select('question_id, session_name, used_at').order('used_at'),
    ]);
    S.bank.list = must(qs);
    S.bank.uses = new Map();
    for (const u of must(uses)) {
      if (!S.bank.uses.has(u.question_id)) S.bank.uses.set(u.question_id, []);
      S.bank.uses.get(u.question_id).push(u);
    }
    renderBankList();
  } catch (e) { toast(errText(e), { err: true }); }
}

function renderBankList() {
  const el = $('tab-bank');
  const tools = el.querySelector('[data-tools]');
  const box = el.querySelector('[data-list]');
  if (!tools || !box) return;
  const f = S.bank;
  const all = f.list;
  const cnt = (tid) => all.filter((q) => q.type_id === tid && q.status === f.status).length;
  tools.innerHTML = `<div class="bank-tools">
      <div class="seg"><button class="${f.type === 'all' ? 'on' : ''}" data-act="f-type" data-v="all">全部 ${all.filter((q) => q.status === f.status).length}</button>
      ${S.types.map((t) => `<button class="${f.type === t.id ? 'on' : ''}" data-act="f-type" data-v="${t.id}">${esc(t.name)} ${cnt(t.id)}</button>`).join('')}</div></div>
    <div class="bank-tools">
      <div class="seg"><button class="${f.status === 'active' ? 'on' : ''}" data-act="f-status" data-v="active">可用</button><button class="${f.status === 'archived' ? 'on' : ''}" data-act="f-status" data-v="archived">封存</button></div>
      <div class="seg"><button class="${f.sort === 'used' ? 'on' : ''}" data-act="f-sort" data-v="used">出過最多</button><button class="${f.sort === 'new' ? 'on' : ''}" data-act="f-sort" data-v="new">最新</button></div>
    </div>`;
  const tn = new Map(S.types.map((t) => [t.id, t.name]));
  let list = all.filter((q) => q.status === f.status && (f.type === 'all' || q.type_id === f.type));
  const n = (q) => S.bank.uses.get(q.id)?.length || 0;
  list = f.sort === 'used' ? list.sort((a, b) => n(b) - n(a)) : list.reverse();
  if (!list.length) {
    box.innerHTML = `<div class="empty">${all.length ? '這裡沒有題目' : S.testMode ? '測試題庫是空的' : '正式題庫還是空的'}</div>`;
    return;
  }
  box.innerHTML = `<div class="qlist">${list.map((q) => `
    <button class="card qcard ${q.status === 'archived' ? 'arch' : ''}" data-act="q" data-id="${q.id}">
      <span class="qm"><span class="pill">${esc(tn.get(q.type_id) || '?')}</span>${n(q) ? `<span class="pill gold">出過 ${n(q)} 次</span>` : (S.testMode ? '' : '<span class="pill good">沒出過</span>')}<span class="pill dark">${q.points} 分</span></span>
      <span class="qp">${esc(q.prompt)}</span>
      ${q.image_url ? `<span class="qo"><img src="${esc(q.image_url)}" alt=""></span>` : ''}
      <span class="qo">${q.options.map((o, i) => o.img ? `<img src="${esc(o.img)}" alt="${LETTERS[i]}">` : `<span>${LETTERS[i]} ${esc(o.t)}</span>`).join('')}</span>
    </button>`).join('')}</div>`;
}

async function fetchAnswer(id) {
  return must(await sb.from('questions').select('answer').eq('id', id).single()).answer;
}

function openQuestion(id) {
  const q = S.bank.list.find((x) => x.id === id);
  const uses = S.bank.uses.get(id) || [];
  const tn = S.types.find((t) => t.id === q.type_id)?.name;
  const m = modal(`
    <h3><span class="pill">${esc(tn)}</span><span class="pill dark">${q.points} 分</span><button class="x" data-close>✕</button></h3>
    <p class="qz-prompt" style="font-size:20px">${esc(q.prompt)}</p>
    ${q.image_url ? `<img class="qz-img" src="${esc(q.image_url)}" alt="">` : ''}
    <div class="qz-opts ${q.options.some((o) => o.img) ? 'imgs' : ''}" data-opts>${optCards(q.options, () => '')}</div>
    <div class="row"><span class="ans-mask"><b>答案</b><span class="blk" data-blk>？？？</span><button data-show>顯示答案</button></span></div>
    ${q.note ? `<p class="note">備註：${esc(q.note)}</p>` : ''}
    <hr>
    <p class="note">${uses.length ? '出過：' + uses.map((u) => `${esc(u.session_name || '（已刪除的局）')} ${fmtDate(u.used_at)}`).join('、') : '還沒出過'}</p>
    <div data-delbox hidden>
      <p class="note">刪掉之後救不回來（封存可以再拿回來）。先下載題庫備份，刪除鍵才會打開。</p>
      <div class="row"><button data-backup>⬇ 下載題庫備份</button><button class="btn-danger" data-del2 ${S.bankBackedUp ? '' : 'disabled'}>確定刪除</button></div>
    </div>
    <div class="actions">
      <button class="btn-danger" data-del>刪除</button>
      <button data-arch>${q.status === 'active' ? '封存' : '取消封存'}</button><span style="flex:1"></span>
      <button class="btn-primary" data-edit>編輯</button>
    </div>`, { wide: true });
  m.el.querySelector('[data-show]').onclick = async (e) => {
    try {
      const a = await fetchAnswer(id);
      m.el.querySelector('[data-blk]').outerHTML = `<span class="opt-l opt-${a}">${LETTERS[a]}</span>`;
      m.el.querySelector(`[data-o="${a}"]`)?.classList.add('right');
      e.target.remove();
    } catch (err) { toast(errText(err), { err: true }); }
  };
  m.el.querySelector('[data-arch]').onclick = async () => {
    try { must(await sb.from('questions').update({ status: q.status === 'active' ? 'archived' : 'active' }).eq('id', id)); m.close(); renderBank(); }
    catch (e) { toast(errText(e), { err: true }); }
  };
  m.el.querySelector('[data-edit]').onclick = () => { m.close(); openEditor(q); };
  m.el.querySelector('[data-del]').onclick = () => { m.el.querySelector('[data-delbox]').hidden = false; m.el.querySelector('[data-del]').hidden = true; };
  m.el.querySelector('[data-backup]').onclick = async () => { if (await backupBank()) m.el.querySelector('[data-del2]').disabled = false; };
  m.el.querySelector('[data-del2]').onclick = async () => {
    try { must(await sb.from('questions').delete().eq('id', id)); m.close(); toast('已刪除'); renderBank(); }
    catch (e) { toast(errText(e), { err: true }); }
  };
}

async function backupBank() {
  try {
    const [t, q, u] = await Promise.all([
      sb.from('question_types').select('*'), sb.from('questions').select('*'), sb.from('question_uses').select('*'),
    ]);
    const d = new Date();
    download(`派對計分-題庫備份-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`,
      JSON.stringify({ question_types: must(t), questions: must(q), question_uses: must(u) }, null, 2));
    S.bankBackedUp = true;
    return true;
  } catch (e) { toast(errText(e), { err: true }); return false; }
}

/** 新增／編輯題目。編輯時答案先遮住，按「顯示答案」才看得到 */
async function openEditor(q) {
  const isNew = !q;
  let answer = null;
  let revealed = isNew;
  let opts = q ? q.options.map((o) => ({ ...o })) : [{ t: '' }, { t: '' }, { t: '' }, { t: '' }];
  let typeId = q?.type_id || (S.bank.type !== 'all' ? S.bank.type : S.types[0]?.id);
  let points = q?.points ?? 1;
  const m = modal(`
    <h3>${isNew ? '新增題目' : '編輯題目'}${S.testMode ? ' <span class="test-flag">測試題庫</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>題型</label><select data-type style="max-width:240px">${S.types.map((t) => `<option value="${t.id}" ${t.id === typeId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
      <label style="min-width:auto">分數</label><span class="stepper"><button data-p="-1">−</button><b class="num" data-pv>${points}</b><button data-p="1">＋</button></span></div>
    <div class="row"><textarea data-prompt rows="3" placeholder="題目">${esc(q?.prompt || '')}</textarea></div>
    <div class="row"><input data-img placeholder="題目圖片網址（可以不填）" value="${esc(q?.image_url || '')}"></div>
    <div class="row" style="justify-content:space-between"><b>選項</b>${isNew ? '<span class="note">按字母選正確答案</span>' : '<button data-reveal>顯示答案才能改</button>'}</div>
    <div data-opts></div>
    <div class="row"><button data-addopt>＋ 選項</button></div>
    <div class="row"><input data-note placeholder="備註（主持人看的，可以不填）" value="${esc(q?.note || '')}"></div>
    <div class="actions"><button data-close>取消</button><button class="btn-primary" data-ok>儲存</button></div>`, { wide: true });

  const drawOpts = () => {
    m.el.querySelector('[data-opts]').innerHTML = opts.map((o, i) => `
      <div class="opt-edit"><button class="pick ${revealed && answer === i ? 'on' : ''}" data-pick="${i}" ${revealed ? '' : 'disabled'}>${LETTERS[i]}</button>
        <input data-t="${i}" placeholder="文字" value="${esc(o.t || '')}"><input data-i="${i}" placeholder="圖片網址" value="${esc(o.img || '')}">
        <button data-rm="${i}" ${opts.length <= 2 ? 'disabled' : ''}>✕</button></div>`).join('');
    m.el.querySelector('[data-addopt]').disabled = opts.length >= 4;
  };
  const sync = () => {
    m.el.querySelectorAll('[data-t]').forEach((x) => { opts[x.dataset.t].t = x.value; });
    m.el.querySelectorAll('[data-i]').forEach((x) => { const v = x.value.trim(); if (v) opts[x.dataset.i].img = v; else delete opts[x.dataset.i].img; });
  };
  drawOpts();
  m.el.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-p]');
    if (p) { points = Math.max(1, Math.min(10, points + Number(p.dataset.p))); m.el.querySelector('[data-pv]').textContent = points; }
    const pk = e.target.closest('[data-pick]');
    if (pk) { sync(); answer = Number(pk.dataset.pick); drawOpts(); }
    const rm = e.target.closest('[data-rm]');
    if (rm) { sync(); const i = Number(rm.dataset.rm); opts.splice(i, 1); if (answer === i) answer = null; else if (answer > i) answer--; drawOpts(); }
    if (e.target.closest('[data-addopt]')) { sync(); if (opts.length < 4) opts.push({ t: '' }); drawOpts(); }
    if (e.target.closest('[data-reveal]')) {
      try { sync(); answer = await fetchAnswer(q.id); revealed = true; e.target.remove(); drawOpts(); }
      catch (err) { toast(errText(err), { err: true }); }
    }
  });
  m.el.querySelector('[data-ok]').onclick = async () => {
    sync();
    const prompt = m.el.querySelector('[data-prompt]').value.trim();
    const clean = opts.map((o) => { const x = { t: (o.t || '').trim() }; if (o.img) x.img = o.img; return x; });
    if (!prompt) { toast('題目還沒填'); return; }
    if (clean.some((o) => !o.t && !o.img)) { toast('每個選項要有文字或圖片'); return; }
    if (isNew && answer == null) { toast('按字母選正確答案'); return; }
    const row = {
      type_id: m.el.querySelector('[data-type]').value, prompt, points, options: clean,
      image_url: m.el.querySelector('[data-img]').value.trim() || null,
      note: m.el.querySelector('[data-note]').value.trim() || null,
    };
    try {
      if (isNew) must(await sb.from('questions').insert({ ...row, answer, is_test: S.testMode }));
      else {
        if (revealed) row.answer = answer;
        else if (clean.length !== q.options.length) { toast('改了選項數量，要先「顯示答案」確認正確答案'); return; }
        must(await sb.from('questions').update(row).eq('id', q.id));
      }
      m.close();
      toast(isNew ? '已新增' : '已儲存');
      renderBank();
    } catch (e) { toast(errText(e), { err: true }); }
  };
}

async function openTypes() {
  await loadTypes();
  let counts = new Map();
  try {
    const qs = must(await sb.from('questions').select('type_id, is_test'));
    for (const q of qs) counts.set(q.type_id, (counts.get(q.type_id) || 0) + 1);
  } catch { /* 算不出來就不顯示 */ }
  const m = modal(`
    <h3>題型<button class="x" data-close>✕</button></h3>
    <div data-list></div>
    <div class="row"><input data-new maxlength="10" placeholder="新題型名稱"><button class="btn-primary" data-add>新增</button></div>`);
  const draw = () => {
    m.el.querySelector('[data-list]').innerHTML = S.types.map((t) => `
      <div class="row"><input data-name="${t.id}" value="${esc(t.name)}" maxlength="10" style="flex:1">
        <span class="note">${counts.get(t.id) || 0} 題</span>
        <button data-save="${t.id}">改名</button>
        <button class="btn-danger" data-del="${t.id}" ${counts.get(t.id) ? 'disabled' : ''}>刪除</button></div>`).join('');
  };
  draw();
  m.el.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-save]');
    const d = e.target.closest('[data-del]');
    try {
      if (s) {
        const name = m.el.querySelector(`[data-name="${s.dataset.save}"]`).value.trim();
        if (name) { must(await sb.from('question_types').update({ name }).eq('id', s.dataset.save)); toast('已改名'); }
      } else if (d) {
        must(await sb.from('question_types').delete().eq('id', d.dataset.del));
      } else if (e.target.closest('[data-add]')) {
        const name = m.el.querySelector('[data-new]').value.trim();
        if (!name) return;
        must(await sb.from('question_types').insert({ name, sort: S.types.length + 1 }));
        m.el.querySelector('[data-new]').value = '';
      } else return;
      await loadTypes();
      draw();
      if (S.tab === 'bank') renderBank();
    } catch (err) { toast(errText(err), { err: true }); }
  });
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
      <button data-pass>🔑 改主控台通行碼</button>
      <button data-out>🚪 這台裝置登出主控台</button>
    </div>
    <p class="note" style="margin-top:12px">測試模式：開新局會變成測試局、題庫頁顯示測試題庫。測試局只抽測試題，不寫正式題庫的出題紀錄，在「局」頁可以一鍵清掉。</p>`);
  m.el.querySelector('[data-test]').onclick = () => {
    S.testMode = !S.testMode;
    localStorage.setItem(LS_TEST, S.testMode ? '1' : '0');
    m.close();
    toast(S.testMode ? '測試模式開啟' : '測試模式關閉');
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
    localStorage.removeItem('ps.hostToken');
    location.reload();
  };
}

boot();
