// ============================================================
//  遊戲外掛：瞎掰字典（玩家手機這一半）
// ============================================================
//  一題的流程：寫答案 → 投票 → 公布假答案 → 公布真答案
//  ★ 每個寫答案的人畫面都一模一樣，包括「按住看官方答案」這顆鈕：
//    知情者按住會看到答案，其他人按住只會看到「這題你不是知情者」。
//    這樣坐旁邊的人看不出誰是知情者。
//  我寫了什麼、投了哪個、哪個選項是我寫的，都向資料庫問（bd_me），要帶手機鑰匙。
// ============================================================

import * as db from '../../db.js';
import { must } from '../../db.js';
import { esc, signed } from '../../ui.js';
import { CATS, letter, personOf, ticker } from './shared.js';

const Q = { root: null, c: null, me: null, meFor: '', peek: null, peekFor: '', key: '', draft: '', stop: () => {}, busy: false };

export function leave() {
  Q.stop();
  Q.stop = () => {};
  Q.key = '';
  Q.root = null;
  document.getElementById('bdPeek')?.remove();
}

/** play.js 每次資料有變動都會呼叫 */
export function render(root, c) {
  Q.root = root;
  Q.c = c;
  const { lv, seg } = c;
  // 換人或剛認領好（手機鑰匙生效）時也要重新問「我」的資料，不然會顯示上一個人的
  const stamp = `${seg.id}:${lv.idx}:${lv.phase}:${lv.updated_at}:${c.person}:${c.ready ? 1 : 0}`;
  if (Q.meFor !== stamp) {
    if (Q.mePerson !== c.person) { Q.me = null; Q.mePerson = c.person; Q.key = ''; }
    Q.meFor = stamp;
    if (c.ready !== false) loadMe();
  }
  if (['write', 'vote'].includes(lv.phase) && Q.peekFor !== `${seg.id}:${lv.idx}`) loadPeek();
  draw();
}

async function loadMe() {
  const { seg, person } = Q.c;
  const stamp = Q.meFor;
  try {
    const r = must(await db.sb.rpc('bd_me', { p_segment: seg.id, p_person: person, p_key: db.phoneKey() }));
    if (stamp !== Q.meFor) return;
    Q.me = r;
    draw();
  } catch { /* 下次資料變動再問 */ }
}

async function loadPeek() {
  const { seg, person, lv } = Q.c;
  const k = `${seg.id}:${lv.idx}`;
  Q.peekFor = k;
  Q.peek = null;
  try {
    const r = must(await db.sb.rpc('bd_peek', { p_segment: seg.id, p_person: person, p_key: db.phoneKey() }));
    if (Q.peekFor === k && r.ok && r.idx === lv.idx) Q.peek = r;
    else if (Q.peekFor === k) Q.peekFor = '';
  } catch { Q.peekFor = ''; }
}

// ---------- 畫面 ----------

function draw() {
  if (!Q.root || !Q.c) return;
  const { b, seg, lv, person } = Q.c;
  // 換題就把上一題沒送出的草稿丟掉，不要帶到下一題
  const dk = `${seg.id}:${lv.idx}`;
  if (Q.draftFor !== dk) { Q.draftFor = dk; Q.draft = ''; }
  const me = Q.me?.ok && Q.me.idx === lv.idx ? Q.me : null;
  const writer = (lv.writers || []).includes(person);
  const voter = (lv.voters || []).includes(person);
  const key = [seg.id, lv.idx, lv.phase, writer, voter, me ? JSON.stringify([me.text, me.vote, me.own, me.team_votes]) : '-',
    lv.phase.startsWith('reveal') ? JSON.stringify(lv.results) + b.events.length : ''].join('|');

  // 寫答案時：結構沒變就只更新「寫好幾個人」，不重畫（不然打到一半的字會不見）
  if (key === Q.key) { updateCounts(); return; }
  Q.key = key;
  Q.stop();
  document.getElementById('bdPeek')?.remove();

  const ph = lv.phase;
  let html;
  if (ph === 'lobby') html = lobby();
  else if (ph === 'write') html = writer ? writeBox(me) : waitWrite(writer, voter);
  else html = head() + optionList(me, voter) + afterList(me, voter);
  Q.root.innerHTML = html;
  bind(me);
  updateCounts();
  Q.stop = ticker(lv, () => db.sb.rpc('bd_tick', { p_segment: seg.id }).then(() => {}));
}

function head() {
  const { b, lv } = Q.c;
  const setter = b.session.mode === 'team' ? b.participants.find((p) => p.id === lv.setter) : null;
  return `<div class="q-head num"><span>第 ${lv.idx + 1}/${lv.total} 題</span>
      ${lv.category ? `<span class="tag">${CATS[lv.category] || ''}</span>` : ''}
      ${setter ? `<span class="tag" style="background:${setter.color}">${esc(setter.name)} 出題</span>` : ''}
      <span class="t" data-bdt></span></div>
    <div class="q-text">${esc(lv.prompt || '')}</div>`;
}

function lobby() {
  const team = Q.c.b.session.mode === 'team';
  return `<div class="center"><div class="stack">
    <div class="title">📖 瞎掰字典</div>
    <div class="card result ok">✔ 報到了</div>
    <div class="sub">等主持人開始。<br><br>每題開始時，先<b>按住「看官方答案」</b>：
      只有這題的知情者看得到答案，其他人會看到「你不是知情者」。<br>
      知情者把答案改寫成自己的話；其他人亂掰一個${team ? '（輪到你們隊出題的時候）' : ''}。</div>
  </div></div>`;
}

const peekBtn = () => '<button class="bd-peek" data-peek>👁 按住看官方答案</button>';

function writeBox(me) {
  const done = me?.text != null;
  const val = Q.draft || me?.text || '';
  return `${head()}
    ${peekBtn()}
    <div class="sub bd-hint">知情者：把答案改寫成你的話，寫得像大家會寫的樣子。其他人：亂掰一個聽起來像真的。</div>
    <textarea class="bd-ta" data-ta maxlength="30" rows="3" placeholder="寫一個答案（30 字內）">${esc(val)}</textarea>
    <div class="bd-row"><span class="note num" data-len>${[...val].length}/30</span><span style="flex:1"></span>
      <button class="btn-primary big" data-send>${done ? '更新' : '送出'}</button></div>
    ${done ? '<div class="card result ok bd-done">✔ 已送出<small>還有人沒交之前都可以改</small></div>' : ''}
    <div class="wait num" data-cnt></div>`;
}

function waitWrite() {
  const { b, lv, person } = Q.c;
  const late = !(lv.voters || []).includes(person);
  const setter = b.participants.find((p) => p.id === lv.setter);
  return `${head()}
    <div class="card result">${late
      ? '你是中途加入的<small>下一題開始一起玩</small>'
      : `${esc(setter?.name || '出題隊')}在寫答案<small>等一下你們整隊一起選一個</small>`}</div>
    <div class="wait num" data-cnt></div>`;
}

function optionList(me, voter) {
  const { b, lv } = Q.c;
  const team = b.session.mode === 'team';
  const ph = lv.phase;
  const res = lv.results || {};
  const byOpt = new Map((res.opts || []).map((o) => [o.i, o]));
  const truth = res.stage === 2 ? res.truth : null;
  const canVote = ph === 'vote' && voter;
  const tv = me?.team_votes || [];
  return `<div class="bd-list ${canVote ? '' : 'locked'}">${(lv.options || []).map((t, i) => {
    const o = byOpt.get(i);
    const own = me?.own === i;
    const cls = [
      me?.vote === i ? 'chosen' : '',
      own ? 'own' : '',
      o && o.by != null ? 'fake' : '',
      truth === i ? 'truth' : '',
    ].join(' ');
    let sub = '';
    if (own) sub += '<span class="bd-mine">你寫的</span>';
    if (team && ph !== 'reveal1' && ph !== 'reveal2') {
      const mates = tv.filter((x) => x.c === i).map((x) => personOf(b, x.p)).filter(Boolean);
      if (mates.length) sub += `<span class="bd-mates">${mates.map((p) => esc(p.name)).join('、')}</span>`;
    }
    if (o && o.by != null) {
      const names = (o.bys?.length ? o.bys : [o.by]).map((id) => esc(personOf(b, id)?.name || '?')).join('、');
      sub += `<span class="bd-by">✍ ${names}${!team && o.votes?.length ? `・騙到 ${o.votes.length} 票` : ''}</span>`;
    }
    if (truth === i) {
      const dups = (o?.dups || []).map((id) => esc(personOf(b, id)?.name || '?'));
      sub += `<span class="bd-by">✔ 真答案${dups.length ? `・${dups.join('、')} 剛好也寫了這個` : ''}</span>`;
    }
    return `<button class="bd-o ${cls}" data-o="${i}" ${canVote && !own ? '' : 'disabled'}><span class="opt-l">${letter(i)}</span>
      <span class="bd-ot"><span>${esc(t)}</span>${sub ? `<span class="bd-sub">${sub}</span>` : ''}</span></button>`;
  }).join('')}</div>`;
}

function afterList(me, voter) {
  const { b, lv, seg, team: myTeam } = Q.c;
  const team = b.session.mode === 'team';
  const ph = lv.phase;
  if (ph === 'vote') {
    if (!voter) {
      const setterMe = team && lv.setter === myTeam.id;
      return `<div class="card result">${setterMe ? '你們是出題隊，這題不猜<small>看大家被騙 😏</small>' : '你是中途加入的<small>下一題開始一起玩</small>'}</div>`;
    }
    return `<div class="wait">${team ? '隊內多數決：時間到時，你們隊票最多的就是答案。可以隨時改，再按一次取消' : '選你覺得是真的那個。可以隨時改，再按一次取消'}</div>
      ${peekBtn()}<div class="wait num" data-cnt></div>`;
  }
  if (ph === 'voted') return '<div class="wait">投票結束，等公布</div>';
  // 公布：這題我（我們隊）拿幾分
  const pts = b.events.filter((e) => e.segment_id === seg.id && e.round_no === lv.idx + 1 && e.participant_id === myTeam.id).reduce((s, e) => s + e.points, 0);
  const res = lv.results || {};
  let msg = '';
  if (ph === 'reveal2') {
    const kn = personOf(b, res.knower);
    msg = `${res.voided ? '<div class="card result no">⚠ 知情者寫錯了，這題不算</div>' : ''}
      <div class="card bd-off"><b>官方答案</b>${esc(res.official || '')}<small>知情者：${esc(kn?.name || '?')}${res.used_backup ? '（沒交，用了備用答案）' : ''}</small></div>`;
  }
  // 這題自己沒交、沒投的話講清楚，免得以為系統吃掉
  const person = Q.c.person;
  const miss = [];
  if (!team && me && (lv.writers || []).includes(person) && !me.text && person !== res.knower) miss.push('你這題沒交答案');
  if (!team && me && voter && me.vote == null) miss.push('你這題沒投票');
  if (miss.length) msg += `<div class="wait">${miss.join('，')}</div>`;
  return `${msg}<div class="card result ${pts > 0 ? 'ok' : ''}">${team ? '這題你們隊' : '這題你'} ${pts ? signed(pts) : '0'} 分${ph === 'reveal1' ? '<small>（還沒算猜中真答案的分）</small>' : ''}</div>`;
}

function updateCounts() {
  const el = Q.root?.querySelector('[data-cnt]');
  if (!el) return;
  const { lv } = Q.c;
  if (lv.phase === 'write') el.textContent = `寫好 ${(lv.submitted || []).length}/${(lv.writers || []).length}`;
  else if (lv.phase === 'vote') el.textContent = `已投 ${(lv.voted || []).length}/${(lv.voters || []).length}`;
}

// ---------- 按鈕 ----------

function bind(me) {
  const root = Q.root;
  const { seg, lv, person } = Q.c;
  const ta = root.querySelector('[data-ta]');
  if (ta) {
    ta.oninput = () => {
      // 30 個「字」（中文、emoji 都算一個）
      const chars = [...ta.value];
      if (chars.length > 30) ta.value = chars.slice(0, 30).join('');
      Q.draft = ta.value;
      root.querySelector('[data-len]').textContent = `${[...ta.value].length}/30`;
    };
    root.querySelector('[data-send]').onclick = async (ev) => {
      const text = ta.value.trim();
      if (!text || Q.busy) return;
      if (lv.deadline && db.serverNow() > new Date(lv.deadline).getTime()) { alert('來不及了，時間到了'); return; }
      Q.busy = true;
      ev.target.disabled = true;
      try {
        const r = must(await db.sb.rpc('bd_write', { p_segment: seg.id, p_idx: lv.idx, p_person: person, p_key: db.phoneKey(), p_text: text }));
        if (r === 'ok') { Q.draft = ''; Q.me = { ...(Q.me || {}), ok: true, idx: lv.idx, text }; Q.key = ''; draw(); }
        else if (r === 'who') document.dispatchEvent(new Event('ps:lost-me'));
        else alert({ late: '來不及了，時間到了', closed: '已經不能寫了', empty: '還沒寫字', long: '超過 30 個字', who: '認不出你是誰，重新整理再試', not_writer: '這題你不用寫' }[r] || '送不出去，再試一次');
      } catch { alert('送不出去，檢查網路再試一次'); }
      Q.busy = false;
      if (ev.target.isConnected) ev.target.disabled = false;
    };
  }

  root.querySelectorAll('[data-o]').forEach((btn) => {
    btn.onclick = async () => {
      if (Q.busy) return;
      const i = Number(btn.dataset.o);
      const choice = me?.vote === i ? null : i;
      Q.busy = true;
      // 先在畫面上換掉，網路慢也不會覺得沒按到
      root.querySelectorAll('[data-o]').forEach((x) => x.classList.toggle('chosen', Number(x.dataset.o) === choice));
      try {
        const r = must(await db.sb.rpc('bd_vote', { p_segment: seg.id, p_idx: lv.idx, p_person: person, p_key: db.phoneKey(), p_choice: choice }));
        if (r === 'ok') { Q.me = { ...me, vote: choice }; }
        else if (r === 'who') { Q.busy = false; document.dispatchEvent(new Event('ps:lost-me')); return; }
        else if (r === 'late' || r === 'closed') alert('投票時間結束了');
        else if (r !== 'own') alert('沒投進去，再按一次');
      } catch { alert('沒投進去，檢查網路再按一次'); }
      Q.busy = false;
      Q.key = '';
      draw();
      loadMe();
    };
  });

  const pk = root.querySelector('[data-peek]');
  if (pk) bindPeek(pk);
}

/** 按住看官方答案：按著才出現，放開就蓋起來 */
function bindPeek(btn) {
  const show = (e) => {
    e.preventDefault();
    try { btn.setPointerCapture(e.pointerId); } catch { /* 舊瀏覽器 */ }
    let ov = document.getElementById('bdPeek');
    if (!ov) { ov = document.createElement('div'); ov.id = 'bdPeek'; ov.className = 'bd-peek-ov'; document.body.appendChild(ov); }
    const p = Q.peek;
    if (!p) { ov.innerHTML = '<div>讀取中…</div>'; if (!Q.peekFor) loadPeek(); }
    else if (p.knower) ov.innerHTML = `<div class="k">🤫 你是這題的知情者</div><div class="a">${esc(p.answer)}</div><div class="h">改寫成你自己的話（30 字內），寫得像大家會寫的樣子</div>`;
    else ov.innerHTML = '<div class="k">這題你不是知情者</div><div class="h">亂掰一個聽起來像真的答案吧</div>';
    ov.hidden = false;
  };
  const hide = () => { const ov = document.getElementById('bdPeek'); if (ov) ov.hidden = true; };
  btn.addEventListener('pointerdown', show);
  btn.addEventListener('pointerup', hide);
  btn.addEventListener('pointercancel', hide);
  btn.addEventListener('pointerleave', hide);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}
