// ============================================================
//  遊戲外掛：選擇題問答（題庫頁，bank.html）
// ============================================================
//  題庫不屬於任何一場，所有場、所有問答段落共用，所以獨立一頁。
//  進來的路：主控台 ☰ 選單 → 遊戲 → 選擇題問答。
//  跟主控台同一組通行碼（同一台裝置輸入過就記得）。
//
//  翻閱時答案一律遮住，要按「顯示答案」才看得到。
//  刪除題目要先下載題庫備份才解鎖（雲端沒有版本紀錄）。
//  圖片可以直接上傳（images.js），換掉或刪掉的圖會一起從空間清掉。
// ============================================================

import * as db from '../../db.js';
import { must } from '../../db.js';
import { requireHost } from '../../gate.js';
import { $, esc, fmtDate, modal, toast, errText, download, LETTERS } from '../../ui.js';
import { optCards } from './shared.js';
import { uploadImage, removeImages, imagesOf, fileFromPaste } from './images.js';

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
    <p class="note">點圖片可以看原圖、檢查畫質（不會顯示答案）</p>
    <div class="ans-box" data-ansbox>
      <button class="btn-dark big" data-show>🙈 答案藏起來了・點這裡顯示答案${q.note ? '和備註' : ''}</button>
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
      const a = await fetchAnswer(id);
      m.el.querySelector('[data-ansbox]').innerHTML = `<div class="ans-shown"><b>答案</b><span class="opt-l opt-${a}">${LETTERS[a]}</span>
        ${q.options[a]?.t ? `<span>${esc(q.options[a].t)}</span>` : ''}<span style="flex:1"></span><button data-hide>再藏起來</button></div>
        ${q.note ? `<p class="note">備註：${esc(q.note)}</p>` : ''}`;
      m.el.querySelector(`[data-o="${a}"]`)?.classList.add('right');
      m.el.querySelector('[data-hide]').onclick = () => { m.close(); openQuestion(id); };
    } catch (err) { toast(errText(err), { err: true }); }
  };
  // 點圖片 → 全螢幕看原圖
  const pics = [];
  if (q.image_url) pics.push({ url: q.image_url, label: '題目圖' });
  q.options.forEach((o, i) => { if (o.img) pics.push({ url: o.img, label: `選項 ${LETTERS[i]}` }); });
  m.el.querySelector('.qz-img')?.addEventListener('click', () => openViewer(pics, 0));
  m.el.querySelectorAll('[data-o]').forEach((el) => {
    const o = q.options[el.dataset.o];
    if (o?.img) el.addEventListener('click', () => openViewer(pics, pics.findIndex((p) => p.url === o.img)));
  });
  m.el.querySelector('[data-arch]').onclick = async () => {
    try { must(await sb.from('questions').update({ status: q.status === 'active' ? 'archived' : 'active' }).eq('id', id)); m.close(); render(); }
    catch (e) { toast(errText(e), { err: true }); }
  };
  m.el.querySelector('[data-edit]').onclick = () => { m.close(); openEditor(q); };
  m.el.querySelector('[data-del]').onclick = () => { m.el.querySelector('[data-delbox]').hidden = false; m.el.querySelector('[data-del]').hidden = true; };
  m.el.querySelector('[data-backup]').onclick = async () => { if (await backupBank()) m.el.querySelector('[data-del2]').disabled = false; };
  m.el.querySelector('[data-del2]').onclick = async () => {
    try { must(await sb.from('questions').delete().eq('id', id)); cleanImages(imagesOf(q), id); m.close(); toast('已刪除'); render(); }
    catch (e) { toast(errText(e), { err: true }); }
  };
}

/** 全螢幕看原圖：實際像素、檔案大小，左右切換同一題的其他圖。只看圖，不標答案 */
function openViewer(pics, start) {
  if (!pics.length) return;
  let i = Math.max(0, start);
  const box = document.createElement('div');
  box.className = 'viewer';
  box.innerHTML = `<img data-img alt=""><div class="viewer-bar"><button data-prev>‹</button><span data-info></span><span class="viewer-tip">點圖片切換實際大小</span><button data-next>›</button><button data-close>✕</button></div>`;
  document.body.appendChild(box);
  const img = box.querySelector('[data-img]');
  const info = box.querySelector('[data-info]');
  const show = async () => {
    const p = pics[i];
    box.classList.remove('actual');
    img.src = p.url;
    info.textContent = `${p.label}・讀取中…`;
    box.querySelector('[data-prev]').hidden = box.querySelector('[data-next]').hidden = pics.length < 2;
    await img.decode().catch(() => {});
    let size = '';
    try {
      const r = await fetch(p.url, { method: 'HEAD' });
      const n = Number(r.headers.get('content-length'));
      if (n) size = n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
    } catch { /* 外部網址可能不給問 */ }
    if (pics[i] === p) info.textContent = [p.label, img.naturalWidth ? `${img.naturalWidth}×${img.naturalHeight} 像素` : '讀不到這張圖', size].filter(Boolean).join('・');
  };
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey, true); };
  const step = (d) => { i = (i + d + pics.length) % pics.length; show(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
  };
  document.addEventListener('keydown', onKey, true);
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-prev]')) step(-1);
    else if (e.target.closest('[data-next]')) step(1);
    else if (e.target.closest('[data-close]') || e.target === box) close();
    else if (e.target === img) box.classList.toggle('actual'); // 點圖：縮到螢幕大小 ⇄ 實際大小（可以捲動看細節）
  });
  show();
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

/** 別的題目還在用的圖片網址（同一張圖可能被複製到兩題，刪之前要確認） */
async function imagesInUse(exceptId) {
  const qs = must(await sb.from('questions').select('id, image_url, options'));
  return new Set(qs.filter((x) => x.id !== exceptId).flatMap(imagesOf));
}
async function cleanImages(urls, exceptId) {
  if (!urls.length) return;
  try {
    const used = await imagesInUse(exceptId);
    await removeImages(sb, urls.filter((u) => !used.has(u)));
  } catch { /* 清不掉只是多佔一點空間 */ }
}

/**
 * 新增／編輯題目。編輯時答案先遮住，按「顯示答案」才看得到。
 * 圖片：點縮圖選檔上傳；複製圖片後 Ctrl+V 貼上（貼到最後點過的那一格）；🔗 填網址。
 */
function openEditor(q) {
  const isNew = !q;
  let answer = null;
  let revealed = isNew;
  const opts = q ? q.options.map((o) => ({ ...o })) : [{ t: '' }, { t: '' }, { t: '' }, { t: '' }];
  const typeId = q?.type_id || (B.type !== 'all' ? B.type : B.types[0]?.id);
  let points = q?.points ?? 1;
  let qImg = q?.image_url || '';
  const oldImgs = imagesOf(q);
  const fresh = new Set(); // 這次編輯上傳的圖
  let busy = 0; // 上傳中的張數
  let target = 'q'; // Ctrl+V 貼上的圖要放哪一格：'q' 或選項編號
  let saved = false;

  const m = modal(`
    <h3>${isNew ? '新增題目' : '編輯題目'}${B.test ? ' <span class="test-flag">測試題庫</span>' : ''}<button class="x" data-close>✕</button></h3>
    <div class="row"><label>題型</label><select data-type style="max-width:240px">${B.types.map((t) => `<option value="${t.id}" ${t.id === typeId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
      <label style="min-width:auto">分數</label><span class="stepper"><button data-p="-1">−</button><b class="num" data-pv>${points}</b><button data-p="1">＋</button></span></div>
    <div class="q-edit-main">
      <textarea data-prompt rows="3" placeholder="題目">${esc(q?.prompt || '')}</textarea>
      <div data-qslot></div>
    </div>
    <div class="row" style="justify-content:space-between"><b>選項</b>${isNew ? '<span class="note">按字母選正確答案</span>' : '<button data-reveal>顯示答案和備註（才能改）</button>'}</div>
    <div data-opts></div>
    <div class="row"><button data-addopt>＋ 選項</button><span class="note">圖片：點方框選檔，或複製圖片後按 Ctrl+V</span></div>
    <div class="row" data-noterow ${revealed ? '' : 'hidden'}><input data-note placeholder="備註（主持人看的，可以不填）" value="${esc(q?.note || '')}"></div>
    <input type="file" accept="image/*" data-file hidden>
    <div class="actions"><button data-close>取消</button><button class="btn-primary" data-ok>儲存</button></div>`,
  {
    wide: true,
    onClose: () => { if (!saved) removeImages(sb, [...fresh]); }, // 取消的話，剛上傳的圖不留
  });

  const slot = (key, url, label) => `
    <div class="img-slot ${url ? 'has' : ''}" data-slot="${key}">
      <button class="thumb" data-up="${key}" title="選圖片上傳">${url ? `<img src="${esc(url)}" alt="">` : `<span>📷<small>${label}</small></span>`}</button>
      <div class="slot-btns"><button data-url="${key}" title="改用網址">🔗</button>${url ? `<button data-clr="${key}" title="拿掉圖片">✕</button>` : ''}</div>
    </div>`;
  const drawQ = () => { m.el.querySelector('[data-qslot]').innerHTML = slot('q', qImg, '題目圖'); };
  const drawOpts = () => {
    m.el.querySelector('[data-opts]').innerHTML = opts.map((o, i) => `
      <div class="opt-edit"><button class="pick ${revealed && answer === i ? 'on' : ''}" data-pick="${i}" ${revealed ? '' : 'disabled'}>${LETTERS[i]}</button>
        <input data-t="${i}" placeholder="${o.img ? '文字（可以留空）' : '文字'}" value="${esc(o.t || '')}">
        ${slot(i, o.img, '')}
        <button data-rm="${i}" ${opts.length <= 2 ? 'disabled' : ''}>✕</button></div>`).join('');
    m.el.querySelector('[data-addopt]').disabled = opts.length >= 4;
  };
  const sync = () => m.el.querySelectorAll('[data-t]').forEach((x) => { opts[x.dataset.t].t = x.value; });
  const setImg = (key, url) => {
    sync();
    if (key === 'q') { qImg = url; drawQ(); } else { if (url) opts[key].img = url; else delete opts[key].img; drawOpts(); }
  };
  const getImg = (key) => (key === 'q' ? qImg : opts[key]?.img);
  const upload = async (key, file) => {
    if (!file) return;
    target = key;
    busy++;
    const box = m.el.querySelector(`[data-slot="${key}"]`);
    box?.classList.add('busy');
    m.el.querySelector('[data-ok]').disabled = true;
    try {
      const url = await uploadImage(sb, file);
      fresh.add(url);
      if (getImg(key) !== undefined || key === 'q' || opts[key]) setImg(key, url);
    } catch (e) {
      toast('圖片上傳失敗：' + errText(e), { err: true });
      box?.classList.remove('busy');
    } finally {
      busy--;
      if (!busy) m.el.querySelector('[data-ok]').disabled = false;
    }
  };
  drawQ();
  drawOpts();

  // 點縮圖 → 選檔
  const fileIn = m.el.querySelector('[data-file]');
  let pickFor = null;
  fileIn.onchange = () => { const f = fileIn.files[0]; fileIn.value = ''; if (pickFor != null) upload(pickFor, f); };
  // 貼上圖片 → 放進最後點過的那一格
  m.el.addEventListener('paste', (e) => {
    const f = fileFromPaste(e);
    if (!f) return;
    e.preventDefault();
    upload(target, f);
  });
  m.el.addEventListener('focusin', (e) => {
    if (e.target.matches('[data-prompt]')) target = 'q';
    else if (e.target.dataset.t != null) target = Number(e.target.dataset.t);
  });
  // 把圖片檔拖到方框上
  m.el.addEventListener('dragover', (e) => { if (e.target.closest('[data-slot]')) e.preventDefault(); });
  m.el.addEventListener('drop', (e) => {
    const s = e.target.closest('[data-slot]');
    const f = e.dataTransfer?.files?.[0];
    if (!s || !f) return;
    e.preventDefault();
    upload(s.dataset.slot === 'q' ? 'q' : Number(s.dataset.slot), f);
  });

  m.el.addEventListener('click', async (e) => {
    const key = (v) => (v === 'q' ? 'q' : Number(v));
    const up = e.target.closest('[data-up]');
    if (up) { pickFor = key(up.dataset.up); target = pickFor; fileIn.click(); return; }
    const ur = e.target.closest('[data-url]');
    if (ur) {
      const k = key(ur.dataset.url);
      const v = window.prompt('圖片網址', getImg(k) || '');
      if (v != null) setImg(k, v.trim());
      return;
    }
    const cl = e.target.closest('[data-clr]');
    if (cl) { setImg(key(cl.dataset.clr), ''); return; }
    const p = e.target.closest('[data-p]');
    if (p) { points = Math.max(1, Math.min(10, points + Number(p.dataset.p))); m.el.querySelector('[data-pv]').textContent = points; }
    const pk = e.target.closest('[data-pick]');
    if (pk) { sync(); answer = Number(pk.dataset.pick); target = answer; drawOpts(); }
    const rm = e.target.closest('[data-rm]');
    if (rm) { sync(); const i = Number(rm.dataset.rm); opts.splice(i, 1); if (answer === i) answer = null; else if (answer > i) answer--; drawOpts(); }
    if (e.target.closest('[data-addopt]')) { sync(); if (opts.length < 4) opts.push({ t: '' }); drawOpts(); }
    if (e.target.closest('[data-reveal]')) {
      try { sync(); answer = await fetchAnswer(q.id); revealed = true; e.target.remove(); m.el.querySelector('[data-noterow]').hidden = false; drawOpts(); }
      catch (err) { toast(errText(err), { err: true }); }
    }
  });

  m.el.querySelector('[data-ok]').onclick = async () => {
    if (busy) return;
    sync();
    const prompt = m.el.querySelector('[data-prompt]').value.trim();
    const clean = opts.map((o) => { const x = { t: (o.t || '').trim() }; if (o.img) x.img = o.img; return x; });
    if (!prompt) { toast('題目還沒填'); return; }
    if (clean.some((o) => !o.t && !o.img)) { toast('每個選項要有文字或圖片'); return; }
    if (isNew && answer == null) { toast('按字母選正確答案'); return; }
    const row = {
      type_id: m.el.querySelector('[data-type]').value, prompt, points, options: clean,
      image_url: qImg || null,
    };
    if (revealed) row.note = m.el.querySelector('[data-note]').value.trim() || null; // 沒顯示答案就不動備註
    try {
      let id = q?.id;
      if (isNew) id = must(await sb.from('questions').insert({ ...row, answer, is_test: B.test }).select('id').single()).id;
      else {
        if (revealed) row.answer = answer;
        else if (clean.length !== q.options.length) { toast('改了選項數量，要先「顯示答案」確認正確答案'); return; }
        must(await sb.from('questions').update(row).eq('id', q.id));
      }
      saved = true;
      // 換掉或拿掉的圖、上傳了又沒用到的圖，從空間裡清掉
      const now = new Set(imagesOf(row));
      cleanImages([...oldImgs, ...fresh].filter((u) => !now.has(u)), id);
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
