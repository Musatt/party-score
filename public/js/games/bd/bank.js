// ============================================================
//  遊戲外掛：瞎掰字典（題庫頁，bd-bank.html）
// ============================================================
//  進來的路：主控台 ☰ 選單 → 遊戲 → 瞎掰字典。跟主控台同一組通行碼。
//  題目看得到（要篩題），答案一律藏著：
//    清單根本不讀答案；打開一題要按「顯示答案」才看得到官方答案、備用答案、備註。
//  只用文字，不放圖。
//  刪除題目要先下載題庫備份才解鎖（雲端沒有版本紀錄）。
// ============================================================

import * as db from '../../db.js';
import { must } from '../../db.js';
import { requireHost } from '../../gate.js';
import { $, esc, fmtDate, modal, toast, errText, download } from '../../ui.js';
import { CATS, CAT_ORDER } from './shared.js';

const sb = db.init(true);

const B = {
  test: localStorage.getItem('ps.testMode') === '1',
  cat: 'all',
  status: 'active',
  sort: 'used',
  list: [],
  uses: new Map(),
  backedUp: false,
};

function start() {
  document.querySelectorAll('#bankKind button').forEach((b) => {
    b.onclick = () => { B.test = b.dataset.v === '1'; B.cat = 'all'; renderKind(); render(); };
  });
  $('bankMain').addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const a = t.dataset.act;
    if (a === 'f-cat') { B.cat = t.dataset.v; renderList(); }
    else if (a === 'f-status') { B.status = t.dataset.v; renderList(); }
    else if (a === 'f-sort') { B.sort = t.dataset.v; renderList(); }
    else if (a === 'q') openQuestion(t.dataset.id);
    else if (a === 'q-new') openEditor(null);
    else if (a === 'backup') backupBank();
  });
  renderKind();
  render();
}

function renderKind() {
  document.querySelectorAll('#bankKind button').forEach((b) => b.classList.toggle('on', (b.dataset.v === '1') === B.test));
}

async function render() {
  const el = $('bankMain');
  el.innerHTML = `<div class="sec-title">${B.test ? '<span class="test-flag">測試題庫</span><span class="note" style="font-weight:700">測試場只抽這裡的題目</span>' : '正式題庫'}<span class="spacer"></span>
      <button class="btn-dark" data-act="backup">⬇ 備份</button>
      <button class="btn-primary" data-act="q-new">＋ 新增題目</button></div>
    <p class="note">答案一律藏著，打開一題按「顯示答案」才看得到。</p>
    <div data-tools></div><div data-list><div class="empty">讀取中…</div></div>`;
  try {
    // 清單只讀題目，不讀答案
    const [qs, uses] = await Promise.all([
      sb.from('bd_questions').select('id, category, prompt, status, is_test, created_at').eq('is_test', B.test).order('created_at'),
      sb.from('bd_question_uses').select('question_id, session_name, used_at').order('used_at'),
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
  const cnt = (c) => all.filter((q) => q.category === c && q.status === B.status).length;
  tools.innerHTML = `<div class="bank-tools">
      <div class="seg"><button class="${B.cat === 'all' ? 'on' : ''}" data-act="f-cat" data-v="all">全部 ${all.filter((q) => q.status === B.status).length}</button>
      ${CAT_ORDER.map((c) => `<button class="${B.cat === c ? 'on' : ''}" data-act="f-cat" data-v="${c}">${CATS[c]} ${cnt(c)}</button>`).join('')}</div></div>
    <div class="bank-tools">
      <div class="seg"><button class="${B.status === 'active' ? 'on' : ''}" data-act="f-status" data-v="active">可用</button><button class="${B.status === 'archived' ? 'on' : ''}" data-act="f-status" data-v="archived">封存</button></div>
      <div class="seg"><button class="${B.sort === 'used' ? 'on' : ''}" data-act="f-sort" data-v="used">出過最多</button><button class="${B.sort === 'new' ? 'on' : ''}" data-act="f-sort" data-v="new">最新</button></div>
    </div>`;
  let list = all.filter((q) => q.status === B.status && (B.cat === 'all' || q.category === B.cat));
  const n = (q) => B.uses.get(q.id)?.length || 0;
  list = B.sort === 'used' ? list.sort((a, b) => n(b) - n(a)) : list.reverse();
  if (!list.length) {
    box.innerHTML = `<div class="empty">${all.length ? '這裡沒有題目' : B.test ? '測試題庫是空的' : '正式題庫還是空的'}</div>`;
    return;
  }
  box.innerHTML = `<div class="qlist">${list.map((q) => `
    <button class="card qcard ${q.status === 'archived' ? 'arch' : ''}" data-act="q" data-id="${q.id}">
      <span class="qm"><span class="pill">${CATS[q.category]}</span>${n(q) ? `<span class="pill gold">出過 ${n(q)} 次</span>` : (B.test ? '' : '<span class="pill good">沒出過</span>')}</span>
      <span class="qp">${esc(q.prompt)}</span>
    </button>`).join('')}</div>`;
}

async function fetchSecret(id) {
  return must(await sb.from('bd_questions').select('answer, short_answer, note').eq('id', id).single());
}

function openQuestion(id) {
  const q = B.list.find((x) => x.id === id);
  const uses = B.uses.get(id) || [];
  const m = modal(`
    <h3><span class="pill">${CATS[q.category]}</span><button class="x" data-close>✕</button></h3>
    <p class="qz-prompt" style="font-size:20px">${esc(q.prompt)}</p>
    <div class="ans-box" data-ansbox>
      <button class="btn-dark big" data-show>🙈 答案藏起來了・點這裡顯示答案</button>
    </div>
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
  m.el.querySelector('[data-show]').onclick = async () => {
    try {
      const s = await fetchSecret(id);
      m.el.querySelector('[data-ansbox]').innerHTML = `<div class="bd-secret">
        <div><b>官方答案</b>${esc(s.answer)}</div>
        <div><b>備用答案（知情者沒交時用）</b>${esc(s.short_answer)} <span class="note">${[...s.short_answer].length} 字</span></div>
        ${s.note ? `<div><b>備註</b>${esc(s.note)}</div>` : ''}
        <button data-hide>再藏起來</button></div>`;
      m.el.querySelector('[data-hide]').onclick = () => { m.close(); openQuestion(id); };
    } catch (err) { toast(errText(err), { err: true }); }
  };
  m.el.querySelector('[data-arch]').onclick = async () => {
    try { must(await sb.from('bd_questions').update({ status: q.status === 'active' ? 'archived' : 'active' }).eq('id', id)); m.close(); render(); }
    catch (e) { toast(errText(e), { err: true }); }
  };
  m.el.querySelector('[data-edit]').onclick = () => { m.close(); openEditor(q); };
  m.el.querySelector('[data-del]').onclick = () => { m.el.querySelector('[data-delbox]').hidden = false; m.el.querySelector('[data-del]').hidden = true; };
  m.el.querySelector('[data-backup]').onclick = async () => { if (await backupBank()) m.el.querySelector('[data-del2]').disabled = false; };
  m.el.querySelector('[data-del2]').onclick = async () => {
    try { must(await sb.from('bd_questions').delete().eq('id', id)); m.close(); toast('已刪除'); render(); }
    catch (e) { toast(errText(e), { err: true }); }
  };
}

async function backupBank() {
  try {
    const [q, u] = await Promise.all([sb.from('bd_questions').select('*'), sb.from('bd_question_uses').select('*')]);
    const d = new Date();
    download(`派對計分-瞎掰字典題庫備份-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`,
      JSON.stringify({ bd_questions: must(q), bd_question_uses: must(u) }, null, 2));
    toast('備份下載好了。檔案裡有答案，自己也要玩的話不要打開看', { ms: 5000 });
    B.backedUp = true;
    return true;
  } catch (e) { toast(errText(e), { err: true }); return false; }
}

/** 新增／編輯。編輯舊題時答案先藏著，按「顯示答案（才能改）」才出現 */
function openEditor(q) {
  const isNew = !q;
  let revealed = isNew;
  let cat = q?.category || (B.cat !== 'all' ? B.cat : CAT_ORDER[0]);
  const m = modal(`
    <h3>${isNew ? '新增題目' : '編輯題目'}${B.test ? ' <span class="test-flag">測試題庫</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>種類</label><div class="seg" data-cat>${CAT_ORDER.map((c) => `<button class="${c === cat ? 'on' : ''}" data-v="${c}">${CATS[c]}</button>`).join('')}</div></div>
    <div class="row"><label>題目</label><textarea data-prompt rows="2" maxlength="200" style="flex:1" placeholder="例如：「OOO」是什麼？">${esc(q?.prompt || '')}</textarea></div>
    <div data-secret ${revealed ? '' : 'hidden'}>
      <div class="row"><label>官方答案</label><textarea data-answer rows="4" maxlength="600" style="flex:1" placeholder="公布時秀出來的原文說明（翻成中文）"></textarea></div>
      <div class="row"><label>備用答案</label><input data-short maxlength="30" style="flex:1" placeholder="知情者沒交時頂上，15 字內"><span class="note num" data-slen></span></div>
      <div class="row"><label>備註</label><input data-note maxlength="300" style="flex:1" placeholder="出處、補充（公布後主持人參考）"></div>
    </div>
    ${revealed ? '' : '<div class="row" data-revrow><button class="btn-dark" data-reveal>🙈 顯示答案（才能改）</button><span class="note">只改題目的話不用打開</span></div>'}
    <div class="actions"><button data-close>取消</button><span style="flex:1"></span><button class="btn-primary" data-ok>儲存</button></div>`, { wide: true });
  const el = (s) => m.el.querySelector(s);
  const slen = () => {
    const n = [...el('[data-short]').value].length;
    el('[data-slen]').textContent = `${n} 字`;
    el('[data-slen]').style.color = n > 15 ? 'var(--bad)' : '';
  };
  el('[data-short]').oninput = slen;
  slen();
  m.el.querySelectorAll('[data-cat] button').forEach((b) => {
    b.onclick = () => { cat = b.dataset.v; m.el.querySelectorAll('[data-cat] button').forEach((x) => x.classList.toggle('on', x === b)); };
  });
  el('[data-reveal]')?.addEventListener('click', async () => {
    try {
      const s = await fetchSecret(q.id);
      el('[data-answer]').value = s.answer;
      el('[data-short]').value = s.short_answer;
      el('[data-note]').value = s.note || '';
      slen();
      revealed = true;
      el('[data-secret]').hidden = false;
      el('[data-revrow]').remove();
    } catch (e) { toast(errText(e), { err: true }); }
  });
  el('[data-ok]').onclick = async (ev) => {
    const row = { category: cat, prompt: el('[data-prompt]').value.trim() };
    if (!row.prompt) { toast('題目還沒寫', { err: true }); return; }
    if (revealed) {
      row.answer = el('[data-answer]').value.trim();
      row.short_answer = el('[data-short]').value.trim();
      row.note = el('[data-note]').value.trim() || null;
      if (!row.answer || !row.short_answer) { toast('官方答案和備用答案都要寫', { err: true }); return; }
    }
    ev.target.disabled = true;
    try {
      if (isNew) must(await sb.from('bd_questions').insert({ ...row, is_test: B.test }));
      else must(await sb.from('bd_questions').update(row).eq('id', q.id));
      m.close();
      toast('已儲存');
      render();
    } catch (e) { toast(errText(e), { err: true }); ev.target.disabled = false; }
  };
}

requireHost(sb, start);
