// ============================================================
//  遊戲外掛：選擇題問答（主控台這一半）
// ============================================================
//  主控台不懂問答怎麼玩，只認得下面 export 的這幾樣東西：
//
//    create(ctx)              「＋新增段落」選了問答 → 設定、抽題、建一個 kind = 'quiz' 的段落
//    bar(ctx, sg)             段落上方那一條控制列（出題、公布、下一題…）的 HTML
//    act(ctx, sg, name, el)   控制列和主持面板裡的按鈕被按下時
//    refresh(ctx)             資料有變動時（主持面板開著的話跟著更新）
//    roundLabel(n)            表格欄位叫「第 n 題」
//
//  分數照共同規矩交回去：答對 → 在這個段落的「第 n 局」（＝第 n 題）記一筆。
//  題庫在另一頁（bank.html，選單 → 遊戲 → 選擇題問答）。
// ============================================================

import { must } from '../../db.js';
import * as db from '../../db.js';
import { esc, modal, confirmBox, toast, errText, LETTERS } from '../../ui.js';
import { optCards } from './shared.js';

export const id = 'quiz';
export const name = '選擇題問答';
export const icon = '❓';
export const manage = { href: 'bank.html', label: '題庫與題型' };
export const fixedRounds = true; // 局數＝題數，不能手動增減
export const roundLabel = (n) => `第 ${n} 題`;

const meta = {}; // segId → quizzes 那一列（null = 讀取中）
const answerCache = new Map(); // `${segId}:${idx}` → 答案
let panel = null; // { m, segId }
let timer = null;

// ---------- 讀資料 ----------

async function loadMeta(ctx, segId) {
  if (segId in meta) return;
  meta[segId] = null;
  try {
    meta[segId] = must(await ctx.sb.from('quizzes').select('*').eq('segment_id', segId).single());
    ctx.rerender();
  } catch { delete meta[segId]; }
}

async function loadAnswer(ctx, segId, idx) {
  const key = segId + ':' + idx;
  answerCache.set(key, null);
  try {
    const r = must(await ctx.sb.from('quiz_items').select('question_id, questions(answer)').eq('segment_id', segId).eq('idx', idx).single());
    answerCache.set(key, r.questions?.answer ?? null);
    ctx.rerender();
  } catch { answerCache.delete(key); }
}

/** 主控台現在看不看得到答案：公布後一定看得到；不是盲主持就先看得到 */
function knownAnswer(ctx, sg, live) {
  if (live.answer != null) return live.answer;
  const q = meta[sg.id];
  if (!q || q.blind || live.idx < 0 || live.phase === 'ready' || live.phase === 'finished') return null;
  const key = sg.id + ':' + live.idx;
  if (answerCache.has(key)) return answerCache.get(key);
  loadAnswer(ctx, sg.id, live.idx);
  return null;
}

// ---------- 段落上方的控制列 ----------

function mainButtons(live) {
  const ph = live.phase;
  const isLast = live.idx >= live.total - 1;
  if (ph === 'ready') return `<button class="btn-primary" data-act="q-show">▶ 出第 1 題</button>`;
  if (ph === 'question') return `<span class="qz-timer num" data-qtimer></span><button class="btn-hot" data-act="q-lock">✋ 停止作答</button><button class="btn-primary" data-act="q-reveal">公布答案</button>`;
  if (ph === 'locked') return `<button class="btn-primary" data-act="q-reveal">🎉 公布答案</button>`;
  if (ph === 'revealed') return isLast
    ? `<button class="btn-good" data-act="q-finish">🏁 結束問答</button>`
    : `<button class="btn-primary" data-act="q-next">▶ 下一題</button>`;
  return '';
}

export function bar(ctx, sg) {
  const live = ctx.bundle.live[sg.id];
  if (!live) return '';
  loadMeta(ctx, sg.id);
  const q = meta[sg.id];
  const ph = live.phase;
  const n = ctx.bundle.participants.length;
  let state = '';
  if (ph === 'ready') state = `共 ${live.total} 題，還沒開始`;
  else if (ph === 'finished') state = '問答結束';
  else {
    state = `<b class="num">第 ${live.idx + 1} / ${live.total} 題</b>`;
    if (ph === 'question' || ph === 'locked') state += `・作答 <b class="num">${(live.answered || []).length} / ${n}</b>`;
    if (ph === 'revealed') state += '・已公布';
  }
  startTimer(live);
  return `<div class="game-bar">
    <span class="gb-state">${state}</span>
    ${q?.blind ? '<span class="pill dark">盲主持</span>' : ''}
    ${ctx.bundle.session.is_test ? '<span class="test-flag">測試題庫</span>' : ''}
    <span class="spacer"></span>
    ${ctx.isEnded() ? '' : mainButtons(live)}
    ${ph !== 'ready' && ph !== 'finished' ? '<button class="btn-dark" data-act="q-panel">主持畫面</button>' : ''}
  </div>`;
}

// 倒數：控制列和主持面板裡所有 [data-qtimer] 一起跳
function startTimer(live) {
  clearInterval(timer);
  if (live.phase !== 'question' || !live.deadline) return;
  const end = new Date(live.deadline).getTime();
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - db.serverNow()) / 1000));
    document.querySelectorAll('[data-qtimer]').forEach((x) => { x.textContent = left; });
    if (left <= 0) clearInterval(timer);
  };
  setTimeout(tick, 0);
  timer = setInterval(tick, 250);
}

// ---------- 主持面板（彈出、全螢幕） ----------

function openPanel(ctx, sg) {
  panel?.m.close();
  const m = modal('<div data-qp></div>', { wide: true, onClose: () => { panel = null; } });
  m.el.classList.add('qp-modal');
  panel = { m, segId: sg.id };
  m.el.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t || !panel) return;
    const cur = ctx.bundle.segments.find((g) => g.id === panel.segId);
    if (cur) act(ctx, cur, t.dataset.act, t);
  });
  drawPanel(ctx);
}

function drawPanel(ctx) {
  if (!panel) return;
  const sg = ctx.bundle?.segments.find((g) => g.id === panel.segId);
  const live = sg && ctx.bundle.live[sg.id];
  if (!live) { panel.m.close(); return; }
  const box = panel.m.el.querySelector('[data-qp]');
  const { participants, events } = ctx.bundle;
  const ph = live.phase;
  const idx = live.idx;
  const isLast = idx >= live.total - 1;
  const ans = knownAnswer(ctx, sg, live);

  let stage;
  if (ph === 'ready') stage = `<div class="qz-hidden">共 ${live.total} 題，準備好就出第一題</div>`;
  else if (ph === 'finished') stage = '<div class="qz-hidden">問答結束 🎉</div>';
  else {
    const imgs = (live.options || []).some((o) => o.img);
    stage = `<div class="qz-prompt">${esc(live.prompt)}</div>
      ${live.image_url ? `<img class="qz-img" src="${esc(live.image_url)}" alt="">` : ''}
      <div class="qz-opts ${imgs ? 'imgs' : ''}">${optCards(live.options || [], (i) => (ans != null ? (i === ans ? 'right' : 'dim') : ''))}</div>`;
  }

  const answered = new Set(live.answered || []);
  const res = live.results || {};
  const got = (pid) => events.some((e) => e.segment_id === sg.id && e.round_no === idx + 1 && e.participant_id === pid && e.source === 'quiz' && e.points > 0);
  const chips = participants.map((p) => {
    let cls = answered.has(p.id) ? 'in' : '';
    let mark = '';
    if (ph === 'revealed') {
      cls = got(p.id) ? 'ok' : (res[p.id] != null ? 'no' : '');
      if (res[p.id] != null) mark = `<span class="opt-l opt-${res[p.id]}">${LETTERS[res[p.id]]}</span>`;
    }
    return `<button class="chip ${cls}" ${ph === 'revealed' ? `data-act="q-toggle" data-pid="${p.id}"` : ''}><span class="dot" style="background:${p.color}"></span>${esc(p.name)}${mark}</button>`;
  }).join('');

  box.innerHTML = `
    <h3>❓ ${esc(sg.name)}
      ${idx >= 0 && ph !== 'finished' ? `<span class="pill">第 ${idx + 1} / ${live.total} 題</span>` : ''}
      ${live.type_name && idx >= 0 && ph !== 'finished' ? `<span class="pill">${esc(live.type_name)}</span>` : ''}
      ${live.is_double && ph !== 'finished' ? '<span class="pill hot">×2</span>' : ''}
      ${live.points && idx >= 0 && ph !== 'finished' ? `<span class="pill gold">${live.points} 分</span>` : ''}
      <button class="x" data-close>✕</button></h3>
    <div class="card qz-stage">${stage}</div>
    ${ph !== 'finished' ? `<div class="qz-ctrl">${ctx.isEnded() ? '' : mainButtons(live).replace(/class="btn-(\w+)"/g, 'class="btn-$1 big main"')}</div>` : ''}
    ${ph !== 'ready' && ph !== 'finished' ? `<div class="sec-title dark">${ph === 'revealed' ? '答對的人（點名字可以改判）' : `作答 ${answered.size} / ${participants.length}`}</div><div class="chips">${chips}</div>` : ''}
    <div class="qz-more">
      ${ph === 'question' || ph === 'locked' ? '<button data-act="q-swap">🔄 換一題</button>' : ''}
      ${ph !== 'finished' && ph !== 'ready' && !isLast ? '<button data-act="q-finish">提早結束問答</button>' : ''}
    </div>`;
  startTimer(live);
}

export function refresh(ctx) {
  drawPanel(ctx);
}

// ---------- 按鈕 ----------

export async function act(ctx, sg, a, el) {
  if (a === 'q-panel') return openPanel(ctx, sg);
  if (a === 'q-show') return show(ctx, sg, 0);
  if (a === 'q-next') return show(ctx, sg, 1);
  if (a === 'q-lock') return lock(ctx, sg);
  if (a === 'q-reveal') return reveal(ctx, sg);
  if (a === 'q-finish') return finish(ctx, sg);
  if (a === 'q-swap') return swap(ctx, sg);
  if (a === 'q-toggle') return toggle(ctx, sg, el.dataset.pid);
}

async function show(ctx, sg, step) {
  const live = ctx.bundle.live[sg.id];
  const idx = live.phase === 'ready' ? 0 : live.idx + step;
  try {
    const r = must(await ctx.sb.rpc('quiz_show', { p_segment: sg.id, p_idx: idx }));
    if (r !== 'ok') toast('出題失敗：' + r, { err: true });
    const s = ctx.bundle.session;
    const patch = {};
    if (s.screen_view !== 'auto') patch.screen_view = 'auto';
    if (s.current_segment_id !== sg.id) patch.current_segment_id = sg.id;
    if (Object.keys(patch).length) await ctx.sb.from('sessions').update(patch).eq('id', s.id);
    // 第一次出題就把主持畫面打開，主持人才看得到題目
    if (live.phase === 'ready' && !panel) openPanel(ctx, sg);
    ctx.refetch();
  } catch (e) { toast(errText(e), { err: true }); }
}

async function lock(ctx, sg) {
  try {
    must(await ctx.sb.from('quiz_live').update({ phase: 'locked', updated_at: new Date().toISOString() }).eq('segment_id', sg.id).eq('phase', 'question'));
    ctx.refetch();
  } catch (e) { toast(errText(e), { err: true }); }
}

async function reveal(ctx, sg) {
  try { must(await ctx.sb.rpc('quiz_reveal', { p_segment: sg.id })); ctx.refetch(); }
  catch (e) { toast(errText(e), { err: true }); }
}

async function finish(ctx, sg) {
  const live = ctx.bundle.live[sg.id];
  if (live.phase !== 'revealed' || live.idx < live.total - 1) {
    if (!await confirmBox('提早結束問答？', '還沒出的題目不會出，這一段直接結算。', { ok: '結束' })) return;
  }
  try {
    must(await ctx.sb.from('quiz_live').update({ phase: 'finished', updated_at: new Date().toISOString() }).eq('segment_id', sg.id));
    must(await ctx.sb.from('segments').update({ status: 'done', ended_at: new Date().toISOString() }).eq('id', sg.id));
    panel?.m.close();
    ctx.refetch();
  } catch (e) { toast(errText(e), { err: true }); }
}

/** 公布後點名字：沒加到分的補給他，加過的收回（給口頭作答、按錯的人用） */
async function toggle(ctx, sg, pid) {
  const live = ctx.bundle.live[sg.id];
  const evs = ctx.bundle.events.filter((e) => e.segment_id === sg.id && e.round_no === live.idx + 1 && e.participant_id === pid && typeof e.id === 'number' && e.source === 'quiz');
  try {
    if (evs.length) must(await ctx.sb.from('score_events').delete().in('id', evs.map((e) => e.id)));
    else must(await ctx.sb.from('score_events').insert({
      session_id: ctx.bundle.session.id, segment_id: sg.id, participant_id: pid, points: live.points,
      round_no: live.idx + 1, reason: `第 ${live.idx + 1} 題（主持人判定）`, source: 'quiz',
    }));
    ctx.refetch();
  } catch (e) { toast(errText(e), { err: true }); }
}

/** 換一題：同一格的題型重抽一題，重新出 */
async function swap(ctx, sg) {
  const live = ctx.bundle.live[sg.id];
  if (!await confirmBox('換一題？', '這一題作廢，從同一個題型再抽一題重新出。', { ok: '換' })) return;
  try {
    const quiz = must(await ctx.sb.from('quizzes').select('*').eq('segment_id', sg.id).single());
    const slot = quiz.slots[live.idx] || {};
    const pool = await drawPool(ctx);
    const pick = drawOne(pool, slot.type_id || null, new Set());
    if (!pick) { toast('這個題型沒有題目可以換了', { err: true }); return; }
    must(await ctx.sb.from('quiz_items').update({ question_id: pick.id }).eq('segment_id', sg.id).eq('idx', live.idx));
    answerCache.delete(sg.id + ':' + live.idx);
    must(await ctx.sb.rpc('quiz_show', { p_segment: sg.id, p_idx: live.idx }));
    ctx.refetch();
  } catch (e) { toast(errText(e), { err: true }); }
}

// ---------- 抽題 ----------
//  規則（規劃文件 12/17 定的）：
//   1. 同一場不重複（這一場任何問答段落抽過的都不再抽）
//   2. 先抽「從來沒在任何一場出過」的題；都出過了才抽出過的，而且先抽出過次數最少的
//   3. 同樣少的裡面隨機
//   測試場只從測試題庫抽，也不看出題紀錄（測試不留紀錄）

async function drawPool(ctx) {
  const session = ctx.bundle.session;
  const qs = must(await ctx.sb.from('questions').select('id, type_id').eq('is_test', session.is_test).eq('status', 'active'));
  const segIds = ctx.bundle.segments.filter((g) => g.kind === id).map((g) => g.id);
  const usedHere = new Set();
  if (segIds.length) {
    const items = must(await ctx.sb.from('quiz_items').select('question_id').in('segment_id', segIds));
    items.forEach((i) => usedHere.add(i.question_id));
  }
  const count = new Map();
  if (!session.is_test) {
    const uses = must(await ctx.sb.from('question_uses').select('question_id'));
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

// ---------- 新增問答段落：設定 → 抽題 → 建段落 ----------

export async function create(ctx) {
  if (!ctx.bundle || ctx.isEnded()) return;
  let types;
  let pool;
  try {
    types = must(await ctx.sb.from('question_types').select('*').order('sort').order('created_at'));
    pool = await drawPool(ctx);
  } catch (e) { toast(errText(e), { err: true }); return; }
  const typeName = new Map(types.map((t) => [t.id, t.name]));
  const avail = (tid) => pool.filter((q) => q.type_id === tid);
  const hasQ = types.filter((t) => avail(t.id).length);
  const nth = ctx.bundle.segments.filter((g) => g.kind === id).length + 1;

  let N = 12;
  let secs = 20;
  let blind = true;
  const defSlots = (n) => Array.from({ length: n }, (_, i) => ({
    type_id: hasQ.length ? hasQ[i % hasQ.length].id : null,
    double: i === n - 1 || (n >= 8 && i === Math.floor(n / 2) - 1),
  }));
  let slots = defSlots(N);

  const m = modal(`
    <h3>❓ 新增問答段落${ctx.bundle.session.is_test ? ' <span class="test-flag">測試題庫</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>名稱</label><input data-name maxlength="16" value="${nth > 1 ? `問答 ${nth}` : '問答'}"></div>
    <div class="row"><label>題數</label><span class="stepper"><button data-n="-1">−</button><b class="num" data-nv>${N}</b><button data-n="1">＋</button></span><span class="note" data-mins></span></div>
    <div class="row"><label>作答</label><div class="seg" data-secs>${[0, 10, 15, 20, 30, 45, 60].map((s) => `<button class="${s === secs ? 'on' : ''}" data-v="${s}">${s ? s + ' 秒' : '不限時'}</button>`).join('')}</div></div>
    <div class="row"><label>主持</label><div class="seg" data-blind><button class="on" data-v="1">盲主持（答案公布才看得到）</button><button data-v="0">先看答案</button></div></div>
    ${ctx.scoring.fields(null)}
    <hr>
    <div class="row"><b>每一格的題型</b><span class="note">×2 = 這題分數加倍</span></div>
    <div class="slots" data-slots></div>
    <div class="row"><b>題庫裡還能抽</b></div>
    <div class="avail" data-avail></div>
    <p class="note" data-warn></p>
    <div class="actions"><button data-close>取消</button><button class="btn-primary big" data-ok>抽題並建立</button></div>`, { wide: true });
  ctx.scoring.bind(m.el);

  const draw = () => {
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
      return `<div class="${short ? 'short' : ''}">${esc(t.name)}：${a.length} 題${ctx.bundle.session.is_test ? '' : `<br><small>沒出過 ${fresh}</small>`}</div>`;
    }).join('');
    // 模擬抽一次，看夠不夠
    const taken = new Set();
    let ok = true;
    for (const s of slots) { const q = drawOne(pool, s.type_id, taken); if (!q) { ok = false; break; } taken.add(q.id); }
    const warn = m.el.querySelector('[data-warn]');
    warn.style.color = 'var(--bad)';
    warn.textContent = ok ? '' : '⚠ 題目不夠抽：把紅框題型的格子改成別的題型，或減少題數。';
    if (!ctx.bundle.participants.length) warn.textContent = '先在計分表加入玩家或隊伍。';
    m.el.querySelector('[data-ok]').disabled = !ok || !ctx.bundle.participants.length;
  };
  draw();

  m.el.addEventListener('click', (e) => {
    const n = e.target.closest('[data-n]');
    if (n) {
      N = Math.max(1, Math.min(40, N + Number(n.dataset.n)));
      const keep = slots.slice(0, N);
      slots = defSlots(N).map((d, i) => (keep[i] ? { ...keep[i], double: d.double } : d));
      draw();
    }
    const d = e.target.closest('[data-dbl]');
    if (d) { const s = slots[Number(d.dataset.dbl)]; s.double = !s.double; draw(); }
    const sc = e.target.closest('[data-secs] button');
    if (sc) { secs = Number(sc.dataset.v); m.el.querySelectorAll('[data-secs] button').forEach((x) => x.classList.toggle('on', x === sc)); }
    const bl = e.target.closest('[data-blind] button');
    if (bl) { blind = bl.dataset.v === '1'; m.el.querySelectorAll('[data-blind] button').forEach((x) => x.classList.toggle('on', x === bl)); }
  });
  m.el.addEventListener('change', (e) => {
    const s = e.target.closest('[data-slot]');
    if (s) { slots[Number(s.dataset.slot)].type_id = s.value || null; draw(); }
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
    const sid = ctx.bundle.session.id;
    let segId = null;
    try {
      const sg = must(await ctx.sb.from('segments').insert({
        session_id: sid, kind: id, sort: ctx.nextSort(), rounds: picks.length, current_round: 1,
        name: m.el.querySelector('[data-name]').value.trim() || '問答', ...ctx.scoring.read(m.el),
      }).select().single());
      segId = sg.id;
      must(await ctx.sb.from('quizzes').insert({ segment_id: segId, session_id: sid, slots, seconds: secs, blind }));
      must(await ctx.sb.from('quiz_items').insert(picks.map((q, i) => ({ segment_id: segId, idx: i, question_id: q.id, is_double: slots[i].double }))));
      must(await ctx.sb.from('quiz_live').insert({ segment_id: segId, session_id: sid, total: picks.length }));
      must(await ctx.sb.from('sessions').update({ current_segment_id: segId, screen_view: 'auto' }).eq('id', sid));
      m.close();
      toast(`抽好 ${picks.length} 題：${[...new Set(picks.map((q) => typeName.get(q.type_id)))].join('、')}`);
      ctx.refetch();
    } catch (e) {
      toast(errText(e), { err: true });
      if (segId) await ctx.sb.from('segments').delete().eq('id', segId);
      ev.target.disabled = false;
    }
  };
}
