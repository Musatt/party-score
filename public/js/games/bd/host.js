// ============================================================
//  遊戲外掛：瞎掰字典（主控台這一半）
// ============================================================
//  規則在 規劃-瞎掰字典.md。主控台這邊只負責：
//    開段落（設定）→ 報到（決定題數、開始）→ 每題按「下一步」推進 → 結束
//  ★ 主控台在公布前看不到：知情者是誰、官方答案、哪個假答案是誰寫的。
//    畫面上用的全部是 bd_live（公開的那張表），跟電視一樣。
//  分數由資料庫在公布時自己算（bd__score），記在這個段落的「第 n 局」＝第 n 題。
//  題庫在另一頁（bd-bank.html，選單 → 遊戲 → 瞎掰字典）。
// ============================================================

import { must } from '../../db.js';
import { esc, modal, confirmBox, toast, errText, qrSVG, publicBase } from '../../ui.js';
import { CATS, CAT_ORDER, stageHTML, ticker, readiness, defaultRounds, roster, personOf } from './shared.js';

export const id = 'bd';
export const name = '瞎掰字典';
export const icon = '📖';
export const blurb = '有人偷偷知道答案，其他人亂掰，大家猜哪個是真的';
export const manage = { href: 'bd-bank.html', label: '題庫' };
export const fixedRounds = true;
export const roundLabel = (n) => `第 ${n} 題`;

const lobbyN = {};   // segId → 主持人在報到畫面調過的題數（沒調過＝跟著人數走）
let panel = null;    // { m, segId }
const lobbyMax = {};  // segId → 題庫裡抽得到幾題（題數不能超過）
let tickKey = '';
let stopTick = () => {};
let joinBase = '';
publicBase().then((x) => { joinBase = x; });

const live = (ctx, sg) => ctx.bundle.bd?.[sg.id];

// ---------- 題庫抽題 ----------
//  跟問答一樣：同一場不重複；先抽沒出過的，再抽出過最少次的；同樣少的隨機。
//  測試場只抽測試題庫。

async function drawPool(ctx, cats) {
  const s = ctx.bundle.session;
  const qs = must(await ctx.sb.from('bd_questions').select('id, category').eq('is_test', s.is_test).eq('status', 'active'));
  const segIds = ctx.bundle.segments.filter((g) => g.kind === id).map((g) => g.id);
  const usedHere = new Set();
  if (segIds.length) {
    must(await ctx.sb.from('bd_items').select('question_id').in('segment_id', segIds)).forEach((i) => usedHere.add(i.question_id));
  }
  const count = new Map();
  if (!s.is_test) {
    must(await ctx.sb.from('bd_question_uses').select('question_id')).forEach((u) => count.set(u.question_id, (count.get(u.question_id) || 0) + 1));
  }
  return qs.filter((q) => !usedHere.has(q.id) && (!cats || cats.includes(q.category))).map((q) => ({ ...q, n: count.get(q.id) || 0 }));
}

function drawMany(pool, n) {
  const left = [...pool];
  const out = [];
  while (out.length < n && left.length) {
    const min = Math.min(...left.map((q) => q.n));
    const best = left.filter((q) => q.n === min);
    const pick = best[Math.floor(Math.random() * best.length)];
    out.push(pick);
    left.splice(left.indexOf(pick), 1);
  }
  return out;
}

// ---------- 控制列 ----------

function mainButtons(ctx, sg, lv) {
  const ph = lv.phase;
  const last = lv.idx >= lv.total - 1;
  if (ph === 'lobby') {
    const rd = readiness(ctx.bundle);
    const max = lobbyMax[sg.id];
    const n = Math.min(lobbyN[sg.id] ?? defaultRounds(ctx.bundle), max || 60);
    return `<span class="stepper"><button data-act="bd-n" data-d="-1">−</button><b class="num">${n}</b><button data-act="bd-n" data-d="1" ${max != null && n >= max ? 'disabled' : ''}>＋</button></span><span class="note">題${max != null ? `（最多 ${max}）` : ''}</span>
      <button class="btn-primary" data-act="bd-begin" ${rd.ok ? '' : 'disabled'}>▶ 開始</button>`;
  }
  if (ph === 'write') return `<span class="qz-timer num" data-bdt></span><button class="btn-hot" data-act="bd-adv">⏭ 不等了，開始投票</button>`;
  if (ph === 'vote') return `<span class="qz-timer num" data-bdt></span><button class="btn-hot" data-act="bd-adv">⏭ 結束投票</button>`;
  if (ph === 'voted') return '<button class="btn-primary" data-act="bd-adv">▶ 公布假答案</button>';
  if (ph === 'reveal1') return '<button class="btn-primary" data-act="bd-adv">🎉 公布真答案</button>';
  if (ph === 'reveal2') {
    const voided = lv.results?.voided;
    return `<button class="${voided ? 'btn-dark' : 'btn-danger'}" data-act="bd-void">${voided ? '↩ 取消「知情者寫錯」' : '⚠ 知情者寫錯'}</button>
      ${last ? '<button class="btn-good" data-act="bd-finish">🏁 結束瞎掰字典</button>' : '<button class="btn-primary" data-act="bd-next">▶ 下一題</button>'}`;
  }
  return '';
}

/** 報到時先查題庫還能抽幾題，題數的「＋」到上限就停 */
async function loadMax(ctx, sg) {
  if (sg.id in lobbyMax) return;
  lobbyMax[sg.id] = null;
  try {
    const g = must(await ctx.sb.from('bd_games').select('categories').eq('segment_id', sg.id).single());
    lobbyMax[sg.id] = (await drawPool(ctx, g.categories)).length;
    ctx.rerender();
    drawPanel(ctx);
  } catch { delete lobbyMax[sg.id]; }
}

export function bar(ctx, sg) {
  const lv = live(ctx, sg);
  if (!lv) return '';
  const ph = lv.phase;
  if (ph === 'lobby') loadMax(ctx, sg);
  let state;
  if (ph === 'lobby') state = `報到中・${esc(readiness(ctx.bundle).msg)}`;
  else if (ph === 'finished') state = '瞎掰字典結束';
  else {
    state = `<b class="num">第 ${lv.idx + 1} / ${lv.total} 題</b>`;
    if (ph === 'write') state += `・寫好 <b class="num">${(lv.submitted || []).length} / ${(lv.writers || []).length}</b>`;
    if (ph === 'vote' || ph === 'voted') state += `・投票 <b class="num">${(lv.voted || []).length} / ${(lv.voters || []).length}</b>`;
    if (ph === 'reveal1') state += '・假答案公布了';
    if (ph === 'reveal2') state += '・真答案公布了';
  }
  setTimeout(() => startTick(ctx, sg), 0);
  return `<div class="game-bar">
    <span class="gb-state">${state}</span>
    ${ctx.bundle.session.is_test ? '<span class="test-flag">測試題庫</span>' : ''}
    <span class="spacer"></span>
    ${ctx.isEnded() ? '' : mainButtons(ctx, sg, lv)}
    ${ph === 'lobby' ? '<button class="btn-dark" data-act="bd-roster">名單</button>' : ''}
    ${ph !== 'finished' ? '<button class="btn-dark" data-act="bd-panel">主持畫面</button>' : ''}
  </div>`;
}

function startTick(ctx, sg) {
  const lv = live(ctx, sg);
  const key = lv ? `${sg.id}:${lv.idx}:${lv.phase}:${lv.deadline}` : '';
  if (key === tickKey) return; // 同一個階段的倒數已經在跑
  tickKey = key;
  stopTick();
  stopTick = () => {};
  if (!lv) return;
  // 時間到：敲一下資料庫，讓它往下一個階段走（電視和手機也會敲，誰先都行）
  stopTick = ticker(lv, () => ctx.sb.rpc('bd_tick', { p_segment: sg.id }).then(() => ctx.refetch()));
}

// ---------- 主持畫面（彈出、全螢幕；沒有電視時這就是大螢幕） ----------

function openPanel(ctx, sg) {
  panel?.m.close();
  const m = modal('<div data-bdp></div>', { wide: true, onClose: () => { panel = null; } });
  m.el.classList.add('qp-modal', 'bd-modal');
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
  const lv = sg && live(ctx, sg);
  if (!lv) { panel.m.close(); return; }
  const box = panel.m.el.querySelector('[data-bdp]');
  const qr = lv.phase === 'lobby' && joinBase ? qrSVG(joinBase + 'play.html?c=' + ctx.bundle.session.code) : '';
  const html = `
    <h3>📖 ${esc(sg.name)}<button class="x" data-close>✕</button></h3>
    <div class="card bd-stage">${stageHTML(ctx.bundle, sg, lv, { qr })}</div>
    ${lv.phase !== 'finished' && !ctx.isEnded() ? `<div class="qz-ctrl">${mainButtons(ctx, sg, lv).replace(/class="btn-(\w+)"/g, 'class="btn-$1 big main"')}</div>` : ''}
    <div class="qz-more">
      ${lv.phase === 'write' ? '<button data-act="bd-swap">🔄 換一題</button>' : ''}
      ${lv.phase === 'lobby' ? '<button data-act="bd-roster">名單（移除報錯的人）</button>' : ''}
      ${!['lobby', 'finished'].includes(lv.phase) && lv.idx < lv.total - 1 ? '<button data-act="bd-finish">提早結束</button>' : ''}
    </div>`;
  if (panel.last !== html) { box.innerHTML = html; panel.last = html; }
  startTick(ctx, sg);
}

export function refresh(ctx) {
  drawPanel(ctx);
  // 主控台不管正在看哪一段，大家正在玩的瞎掰字典都要有人顧倒數
  const s = ctx.bundle?.session;
  const sg = s && ctx.bundle.segments.find((g) => g.id === s.current_segment_id && g.kind === id);
  if (sg) startTick(ctx, sg);
}

// ---------- 按鈕 ----------

export async function act(ctx, sg, a, el) {
  if (a === 'bd-panel') return openPanel(ctx, sg);
  if (a === 'bd-n') {
    const cur = lobbyN[sg.id] ?? defaultRounds(ctx.bundle);
    lobbyN[sg.id] = Math.max(1, Math.min(lobbyMax[sg.id] || 60, cur + Number(el.dataset.d)));
    ctx.rerender();
    drawPanel(ctx);
    return;
  }
  if (a === 'bd-begin') return begin(ctx, sg);
  if (a === 'bd-adv') return rpc(ctx, 'bd_advance', { p_segment: sg.id });
  if (a === 'bd-next') return startQ(ctx, sg, live(ctx, sg).idx + 1);
  if (a === 'bd-void') return voidRound(ctx, sg);
  if (a === 'bd-finish') return finish(ctx, sg);
  if (a === 'bd-swap') return swap(ctx, sg);
  if (a === 'bd-roster') return openRoster(ctx, sg);
}

async function rpc(ctx, fn, args) {
  try {
    const r = must(await ctx.sb.rpc(fn, args));
    ctx.refetch();
    return r;
  } catch (e) { toast(errText(e), { err: true }); return null; }
}

const START_ERR = {
  need_players: '人數不夠（要有手機報到的人）',
  need_teams: '至少要兩隊有人報到',
  no_question: '題目不見了（可能被刪了），按「換一題」',
  no_item: '找不到這一題',
};

async function startQ(ctx, sg, idx) {
  const r = await rpc(ctx, 'bd_start', { p_segment: sg.id, p_idx: idx });
  if (r && r !== 'ok') toast(START_ERR[r] || r, { err: true });
  return r;
}

async function begin(ctx, sg) {
  const rd = readiness(ctx.bundle);
  if (!rd.ok) { toast(rd.msg, { err: true }); return; }
  const n = Math.min(lobbyN[sg.id] ?? defaultRounds(ctx.bundle), lobbyMax[sg.id] || 60);
  try {
    const g = must(await ctx.sb.from('bd_games').select('*').eq('segment_id', sg.id).single());
    const pool = await drawPool(ctx, g.categories);
    if (pool.length < n) {
      toast(`題目不夠：還能抽 ${pool.length} 題，要 ${n} 題。減少題數，或到題庫加題`, { err: true, ms: 5000 });
      return;
    }
    const picks = drawMany(pool, n);
    must(await ctx.sb.from('bd_items').delete().eq('segment_id', sg.id));
    must(await ctx.sb.from('bd_items').insert(picks.map((q, i) => ({ segment_id: sg.id, idx: i, question_id: q.id }))));
    must(await ctx.sb.from('segments').update({ rounds: n, current_round: 1 }).eq('id', sg.id));
    must(await ctx.sb.from('bd_live').update({ total: n, updated_at: new Date().toISOString() }).eq('segment_id', sg.id));
    const s = ctx.bundle.session;
    const patch = {};
    if (s.screen_view !== 'auto') patch.screen_view = 'auto';
    if (s.current_segment_id !== sg.id) patch.current_segment_id = sg.id;
    if (Object.keys(patch).length) must(await ctx.sb.from('sessions').update(patch).eq('id', s.id));
    const r = await startQ(ctx, sg, 0);
    if (r === 'ok' && !panel) openPanel(ctx, sg);
  } catch (e) { toast(errText(e), { err: true }); }
}

async function voidRound(ctx, sg) {
  const lv = live(ctx, sg);
  const on = !lv.results?.voided;
  if (on) {
    const team = ctx.bundle.session.mode === 'team';
    if (!await confirmBox('知情者寫錯了？', `這題的分數全部取消，${team ? '知情者那隊扣 1 分' : '知情者扣 2 分'}。按錯了可以再按一次取消。`, { ok: '確定', danger: true })) return;
  }
  await rpc(ctx, 'bd_void', { p_segment: sg.id, p_on: on });
}

async function finish(ctx, sg) {
  const lv = live(ctx, sg);
  if (lv.phase !== 'reveal2' || lv.idx < lv.total - 1) {
    if (!await confirmBox('提早結束瞎掰字典？', '還沒出的題目不會出，這一段直接結算。', { ok: '結束' })) return;
  }
  try {
    must(await ctx.sb.from('bd_live').update({ phase: 'finished', deadline: null, updated_at: new Date().toISOString() }).eq('segment_id', sg.id));
    must(await ctx.sb.from('segments').update({ status: 'done', ended_at: new Date().toISOString() }).eq('id', sg.id));
    panel?.m.close();
    ctx.refetch();
  } catch (e) { toast(errText(e), { err: true }); }
}

/** 換一題（寫答案的時候）：同一個知情者，換一題重新開始寫 */
async function swap(ctx, sg) {
  const lv = live(ctx, sg);
  if (!await confirmBox('換一題？', '這題作廢，抽一題新的重新開始寫答案（知情者不變）。', { ok: '換' })) return;
  try {
    const g = must(await ctx.sb.from('bd_games').select('*').eq('segment_id', sg.id).single());
    const pool = await drawPool(ctx, g.categories);
    const pick = drawMany(pool, 1)[0];
    if (!pick) { toast('沒有題目可以換了', { err: true }); return; }
    must(await ctx.sb.from('bd_items').update({ question_id: pick.id }).eq('segment_id', sg.id).eq('idx', lv.idx));
    const r = await rpc(ctx, 'bd_start', { p_segment: sg.id, p_idx: lv.idx, p_keep_knower: true });
    if (r && r !== 'ok') toast(START_ERR[r] || r, { err: true });
    ctx.refetch();
  } catch (e) { toast(errText(e), { err: true }); }
}

/** 報到名單：把報錯隊、重複的人移掉 */
function openRoster(ctx, sg) {
  const team = ctx.bundle.session.mode === 'team';
  const m = modal('<div data-r></div>');
  const draw = () => {
    const r = roster(ctx.bundle);
    m.el.querySelector('[data-r]').innerHTML = `
      <h3>報到名單<button class="x" data-close>✕</button></h3>
      <p class="note">有手機報到的人才會參加。${team ? '報錯隊的人：在這裡移掉，請他重新掃 QR 選隊。' : '移掉的人要重新掃 QR 選名字才會回來。'}</p>
      ${r.map((g) => `${g.team ? `<div class="sec-title">${esc(g.team.name)}・${g.people.length} 人</div>` : ''}
        <div class="chips">${g.people.map((p) => `<button class="chip in" data-rm="${p.id}"><span class="dot" style="background:${p.color}"></span>${esc(p.name)} ✕</button>`).join('') || '<span class="note">沒有人</span>'}</div>`).join('')}`;
  };
  draw();
  m.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    const p = personOf(ctx.bundle, b.dataset.rm);
    if (!await confirmBox(`移除 ${p?.name || ''}？`, '')) return;
    try {
      if (team) must(await ctx.sb.from('members').delete().eq('id', b.dataset.rm));
      else must(await ctx.sb.from('participants').update({ phone_at: null }).eq('id', b.dataset.rm));
      await ctx.refetch();
      setTimeout(draw, 400);
    } catch (err) { toast(errText(err), { err: true }); }
  });
}

// ---------- 新增段落：設定 ----------

export async function create(ctx) {
  if (!ctx.bundle || ctx.isEnded()) return;
  let pool;
  try { pool = await drawPool(ctx, null); } catch (e) { toast(errText(e), { err: true }); return; }
  const nth = ctx.bundle.segments.filter((g) => g.kind === id).length + 1;
  let wsec = 180;
  let vsec = 30;
  const cats = new Set(CAT_ORDER);
  const cnt = (c) => pool.filter((q) => q.category === c).length;

  const m = modal(`
    <h3>📖 瞎掰字典${ctx.bundle.session.is_test ? ' <span class="test-flag">測試題庫</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>名稱</label><input data-name maxlength="16" value="${nth > 1 ? `瞎掰字典 ${nth}` : '瞎掰字典'}"></div>
    <div class="row"><label>寫答案</label><div class="seg" data-w>${[60, 120, 180, 240, 300].map((s) => `<button class="${s === wsec ? 'on' : ''}" data-v="${s}">${s / 60} 分鐘</button>`).join('')}</div></div>
    <div class="row"><label>投票</label><div class="seg" data-vs>${[20, 30, 45, 60].map((s) => `<button class="${s === vsec ? 'on' : ''}" data-v="${s}">${s} 秒</button>`).join('')}</div></div>
    <div class="row"><label>題目</label><div class="seg" data-c>${CAT_ORDER.map((c) => `<button class="on" data-v="${c}">${CATS[c]}（${cnt(c)}）</button>`).join('')}</div></div>
    ${ctx.scoring.fields(null)}
    <p class="note">建立後先進「報到」：大家用手機掃 QR 報到，人到齊再決定題數、按開始。${ctx.bundle.session.mode === 'team' ? '隊伍賽每個人要用自己的手機報名字。' : ''}</p>
    <p class="note" data-warn style="color:var(--bad)"></p>
    <div class="actions"><button data-back>‹ 換一種</button><span style="flex:1"></span><button class="btn-primary big" data-ok>建立</button></div>`, { wide: true });
  m.el.querySelector('[data-back]').onclick = () => { m.close(); ctx.addSegment(); };
  ctx.scoring.bind(m.el);
  const check = () => {
    const n = pool.filter((q) => cats.has(q.category)).length;
    m.el.querySelector('[data-warn]').textContent = !cats.size ? '至少選一種題目' : n ? '' : '選的題目種類裡沒有可以抽的題目';
    m.el.querySelector('[data-ok]').disabled = !cats.size || !n;
  };
  check();
  m.el.addEventListener('click', (e) => {
    const w = e.target.closest('[data-w] button');
    if (w) { wsec = Number(w.dataset.v); m.el.querySelectorAll('[data-w] button').forEach((x) => x.classList.toggle('on', x === w)); }
    const v = e.target.closest('[data-vs] button');
    if (v) { vsec = Number(v.dataset.v); m.el.querySelectorAll('[data-vs] button').forEach((x) => x.classList.toggle('on', x === v)); }
    const c = e.target.closest('[data-c] button');
    if (c) { cats.has(c.dataset.v) ? cats.delete(c.dataset.v) : cats.add(c.dataset.v); c.classList.toggle('on', cats.has(c.dataset.v)); check(); }
  });
  m.el.querySelector('[data-ok]').onclick = async (ev) => {
    ev.target.disabled = true;
    const sid = ctx.bundle.session.id;
    let segId = null;
    try {
      const sg = must(await ctx.sb.from('segments').insert({
        session_id: sid, kind: id, sort: ctx.nextSort(), rounds: 1, current_round: 1,
        name: m.el.querySelector('[data-name]').value.trim() || '瞎掰字典', ...ctx.scoring.read(m.el),
      }).select().single());
      segId = sg.id;
      must(await ctx.sb.from('bd_games').insert({ segment_id: segId, session_id: sid, write_secs: wsec, vote_secs: vsec, categories: CAT_ORDER.filter((c) => cats.has(c)) }));
      must(await ctx.sb.from('bd_live').insert({ segment_id: segId, session_id: sid, phase: 'lobby' }));
      must(await ctx.sb.from('sessions').update({ current_segment_id: segId, screen_view: 'auto' }).eq('id', sid));
      m.close();
      ctx.leaveOverview();
      ctx.refetch();
      setTimeout(() => { const g = ctx.bundle.segments.find((x) => x.id === segId); if (g) openPanel(ctx, g); }, 700);
    } catch (e) {
      toast(errText(e), { err: true });
      if (segId) await ctx.sb.from('segments').delete().eq('id', segId);
      ev.target.disabled = false;
    }
  };
}
