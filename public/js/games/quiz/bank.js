// ============================================================
//  遊戲外掛：選擇題問答（題庫頁，bank.html）
// ============================================================
//  題庫不屬於任何一場，所有場、所有問答段落共用，所以獨立一頁。
//  進來的路：主控台 ☰ 選單 → 遊戲 → 選擇題問答。
//  跟主控台同一組通行碼（同一台裝置輸入過就記得）。
//
//  翻閱時答案一律遮住，要按「顯示答案」才看得到。
//  刪除題目要先下載題庫備份才解鎖（雲端沒有版本紀錄）。
// ============================================================

import * as db from '../../db.js';
import { must } from '../../db.js';
import { requireHost } from '../../gate.js';
import { $, esc, fmtDate, modal, toast, errText, download, LETTERS } from '../../ui.js';
import { optCards } from './shared.js';

const sb = db.init(true);

const B = {
  test: localStorage.getItem('ps.testMode') === '1',
  types: [],
  type: 'all',
  status: 'active',
  sort: 'used',
  list: [],
  uses: new Map(),
  backedUp: false,
};

function start() {
  document.querySelectorAll('#bankKind button').forEach((b) => {
    b.onclick = () => { B.test = b.dataset.v === '1'; B.type = 'all'; renderKind(); render(); };
  });
  $('bankMain').addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    if (a === 'f-type') { B.type = t.dataset.v; renderList(); }
    else if (a === 'f-status') { B.status = t.dataset.v; renderList(); }
    else if (a === 'f-sort') { B.sort = t.dataset.v; renderList(); }
    else if (a === 'q') openQuestion(t.dataset.id);
    else if (a === 'q-new') openEditor(null);
    else if (a === 'types') openTypes();
    else if (a === 'backup') backupBank();
  });
  renderKind();
  render();
}

function renderKind() {
  document.querySelectorAll('#bankKind button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === B.test));
}

async function loadTypes() {
  B.types = must(await sb.from('question_types').select('*').order('sort').order('created_at'));
}

async function render() {
  const el = $('bankMain');
  el.innerHTML = `<div class="sec-title">${B.test ? '<span class="test-flag">測試題庫</span><span class="note" style="font-weight:700">測試場的問答只抽這裡的題目</span>' : '正式題庫'}<span class="spacer"></span>
      <button class="btn-dark" data-act="backup">⬇ 備份</button>
      <button class="btn-dark" data-act="types">題型</button>
      <button class="btn-primary" data-act="q-new">＋ 新增題目</button></div>
    <div data-tools></div><div data-list><div class="empty">讀取中…</div></div>`;
  try {
    await loadTypes();
    const [qs, uses] = await Promise.all([
      sb.from('questions').select('id, type_id, prompt, image_url, options, points, status, is_test, note, created_at').eq('is_test', B.test).order('created_at'),
      sb.from('question_uses').select('question_id, session_name, used_at').order('used_at'),
    ]);
    B.list = must(qs);
    B.uses = new Map();
    for (const u of must(uses)) {
      if (!B.uses.has(u.question_id)) B.uses.set(u.question_id, []);
      B.uses.get(u.question_id).push(u);
    }
    renderList();
  } catch (e) { toast(errText(e), { err: true }); }
}

function renderList() {
  const el = $('bankMain');
  const tools = el.querySelector('[data-tools]');
  const box = el.querySelector('[data-list]');
  if (!tools || !box) return;
  const all = B.list;
  const cnt = (tid) => all.filter((q) => q.type_id === tid && q.status === B.status).length;
  tools.innerHTML = `<div class="bank-tools">
      <div class="seg"><button class="${B.type === 'all' ? 'on' : ''}" data-act="f-type" data-v="all">全部 ${all.filter((q) => q.status === B.status).length}</button>
      ${B.types.map((t) => `<button class="${B.type === t.id ? 'on' : ''}" data-act="f-type" data-v="${t.id}">${esc(t.name)} ${cnt(t.id)}</button>`).join('')}</div></div>
    <div class="bank-tools">
      <div class="seg"><button class="${B.status === 'active' ? 'on' : ''}" data-act="f-status" data-v="active">可用</button><button class="${B.status === 'archived' ? 'on' : ''}" data-act="f-status" data-v="archived">封存</button></div>
      <div class="seg"><button class="${B.sort === 'used' ? 'on' : ''}" data-act="f-sort" data-v="used">出過最多</button><button class="${B.sort === 'new' ? 'on' : ''}" data-act="f-sort" data-v="new">最新</button></div>
    </div>`;
  const tn = new Map(B.types.map((t) => [t.id, t.name]));
  let list = all.filter((q) => q.status === B.status && (B.type === 'all' || q.type_id === B.type));
  const n = (q) => B.uses.get(q.id)?.length || 0;
  list = B.sort === 'used' ? list.sort((a, b) => n(b) - n(a)) : list.reverse();
  if (!list.length) {
    box.innerHTML = `<div class="empty">${all.length ? '這裡沒有題目' : B.test ? '測試題庫是空的' : '正式題庫還是空的'}</div>`;
    return;
  }
  box.innerHTML = `<div class="qlist">${list.map((q) => `
    <button class="card qcard ${q.status === 'archived' ? 'arch' : ''}" data-act="q" data-id="${q.id}">
      <span class="qm"><span class="pill">${esc(tn.get(q.type_id) || '?')}</span>${n(q) ? `<span class="pill gold">出過 ${n(q)} 次</span>` : (B.test ? '' : '<span class="pill good">沒出過</span>')}<span class="pill dark">${q.points} 分</span></span>
      <span class="qp">${esc(q.prompt)}</span>
      ${q.image_url ? `<span class="qo"><img src="${esc(q.image_url)}" alt=""></span>` : ''}
      <span class="qo">${q.options.map((o, i) => o.img ? `<img src="${esc(o.img)}" alt="${LETTERS[i]}">` : `<span>${LETTERS[i]} ${esc(o.t)}</span>`).join('')}</span>
    </button>`).join('')}</div>`;
}

async function fetchAnswer(id) {
  return must(await sb.from('questions').select('answer').eq('id', id).single()).answer;
}

function openQuestion(id) {
  const q = B.list.find((x) => x.id === id);
  const uses = B.uses.get(id) || [];
  const tn = B.types.find((t) => t.id === q.type_id)?.name;
  const m = modal(`
    <h3><span class="pill">${esc(tn)}</span><span class="pill dark">${q.points} 分</span><button class="x" data-close>✕</button></h3>
    <p class="qz-prompt" style="font-size:20px">${esc(q.prompt)}</p>
    ${q.image_url ? `<img class="qz-img" src="${esc(q.image_url)}" alt="">` : ''}
    <div class="qz-opts ${q.options.some((o) => o.img) ? 'imgs' : ''}" data-opts>${optCards(q.options, () => '')}</div>
    <div class="row"><span class="ans-mask"><b>答案</b><span class="blk" data-blk>？？？</span><button data-show>顯示答案</button></span></div>
    ${q.note ? `<p class="note">備註：${esc(q.note)}</p>` : ''}
    <hr>
    <p class="note">${uses.length ? '出過：' + uses.map((u) => `${esc(u.session_name || '（已刪除的場）')} ${fmtDate(u.used_at)}`).join('、') : '還沒出過'}</p>
    <div data-delbox hidden>
      <p class="note">刪掉之後救不回來（封存可以再拿回來）。先下載題庫備份，刪除鍵才會打開。</p>
      <div class="row"><button data-backup>⬇ 下載題庫備份</button><button class="btn-danger" data-del2 ${B.backedUp ? '' : 'disabled'}>確定刪除</button></div>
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
    try { must(await sb.from('questions').update({ status: q.status === 'active' ? 'archived' : 'active' }).eq('id', id)); m.close(); render(); }
    catch (e) { toast(errText(e), { err: true }); }
  };
  m.el.querySelector('[data-edit]').onclick = () => { m.close(); openEditor(q); };
  m.el.querySelector('[data-del]').onclick = () => { m.el.querySelector('[data-delbox]').hidden = false; m.el.querySelector('[data-del]').hidden = true; };
  m.el.querySelector('[data-backup]').onclick = async () => { if (await backupBank()) m.el.querySelector('[data-del2]').disabled = false; };
  m.el.querySelector('[data-del2]').onclick = async () => {
    try { must(await sb.from('questions').delete().eq('id', id)); m.close(); toast('已刪除'); render(); }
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
    B.backedUp = true;
    return true;
  } catch (e) { toast(errText(e), { err: true }); return false; }
}

/** 新增／編輯題目。編輯時答案先遮住，按「顯示答案」才看得到 */
function openEditor(q) {
  const isNew = !q;
  let answer = null;
  let revealed = isNew;
  const opts = q ? q.options.map((o) => ({ ...o })) : [{ t: '' }, { t: '' }, { t: '' }, { t: '' }];
  const typeId = q?.type_id || (B.type !== 'all' ? B.type : B.types[0]?.id);
  let points = q?.points ?? 1;
  const m = modal(`
    <h3>${isNew ? '新增題目' : '編輯題目'}${B.test ? ' <span class="test-flag">測試題庫</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>題型</label><select data-type style="max-width:240px">${B.types.map((t) => `<option value="${t.id}" ${t.id === typeId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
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
      if (isNew) must(await sb.from('questions').insert({ ...row, answer, is_test: B.test }));
      else {
        if (revealed) row.answer = answer;
        else if (clean.length !== q.options.length) { toast('改了選項數量，要先「顯示答案」確認正確答案'); return; }
        must(await sb.from('questions').update(row).eq('id', q.id));
      }
      m.close();
      toast(isNew ? '已新增' : '已儲存');
      render();
    } catch (e) { toast(errText(e), { err: true }); }
  };
}

async function openTypes() {
  await loadTypes();
  const counts = new Map();
  try {
    const qs = must(await sb.from('questions').select('type_id'));
    for (const q of qs) counts.set(q.type_id, (counts.get(q.type_id) || 0) + 1);
  } catch { /* 算不出來就不顯示 */ }
  const m = modal(`
    <h3>題型<button class="x" data-close>✕</button></h3>
    <div data-list></div>
    <div class="row"><input data-new maxlength="10" placeholder="新題型名稱"><button class="btn-primary" data-add>新增</button></div>`);
  const draw = () => {
    m.el.querySelector('[data-list]').innerHTML = B.types.map((t) => `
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
        must(await sb.from('question_types').insert({ name, sort: B.types.length + 1 }));
        m.el.querySelector('[data-new]').value = '';
      } else return;
      await loadTypes();
      draw();
      render();
    } catch (err) { toast(errText(err), { err: true }); }
  });
}

requireHost(sb, start);
