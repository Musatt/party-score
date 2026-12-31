// ============================================================
//  玩家手機
// ============================================================
//  網址：play.html?c=代碼（掃 QR code 就是開這個）
//  1. 選自己是誰（個人賽也可以自己打名字加入）
//  2. 平常看自己的分數和名次
//  3. 問答出題時，整個畫面變成作答按鈕
//  4. 瞎掰字典時：寫答案、投票（games/bd/play.js）
//
//  記住「我是誰」存在這支手機的瀏覽器裡，重新整理不用再選。
//  隊伍賽選了隊伍還要報自己的名字（變成隊員），瞎掰字典要知道誰是誰。
//  選好之後手機會向資料庫「認領」這個人（手機鑰匙，db.phoneKey()），寫答案、投票都靠它。
// ============================================================

import * as db from './db.js';
import { must } from './db.js';
import { standings } from './score.js';
import { $, esc, signed, LETTERS, confirmBox, limitChars } from './ui.js';
import * as bdPlay from './games/bd/play.js';

db.init(false);

const params = new URLSearchParams(location.search);
const code = (params.get('c') || '').trim().toUpperCase();

const P = { b: null, st: null, me: null, mem: null, sid: null, timer: null, sending: false, key: '', claimed: '', joining: null, force: false };
const meKey = () => 'ps.me.' + P.sid;
const memKey = () => 'ps.mem.' + P.sid;   // 隊伍賽：我是這一隊的哪個隊員
const choiceKey = (seg, idx) => `ps.ans.${seg}.${idx}`;

async function boot() {
  if (!code) { askCode(); return; }
  let s;
  try { s = await db.findSessionByCode(code); } catch { msgScreen('連不上網路', '確認手機有網路，再重新整理。'); return; }
  if (!s) { askCode(`找不到代碼 ${code}`); return; }
  P.sid = s.id;
  P.me = localStorage.getItem(meKey());
  P.mem = localStorage.getItem(memKey());
  db.syncClock();
  db.watchSession(s.id, onBundle, (st) => { $('net').className = 'net ' + (st === 'ok' ? 'ok' : 'bad'); });
}

/** 這支手機的身分被另一支手機選走了（寫答案、投票、作答時資料庫回「認不出你」） */
function forgetMe() {
  localStorage.removeItem(meKey()); localStorage.removeItem(memKey());
  if (P.me) P.lastMe = P.me; // 這支手機剛剛用的名字，名單上不算「別人在用」
  P.me = null; P.mem = null; P.claimed = ''; P.force = false;
  if (P.b) render();
}
document.addEventListener('ps:lost-me', () => {
  alert('你的名字被另一支手機選走了。請重新選自己的名字；如果那是你，選了之後按確定拿回來。');
  forgetMe();
});

function askCode(err) {
  $('pMain').innerHTML = `<div class="center"><div class="stack">
    <div class="title">加入派對計分</div>
    <div class="sub">${err ? `<b style="color:var(--bad)">${esc(err)}</b><br>` : ''}輸入電視或主持人給的 4 位代碼</div>
    <input class="code-in num" id="codeIn" maxlength="4" autocomplete="off" autocapitalize="characters" inputmode="text">
    <button class="btn-primary big" id="codeGo">加入</button></div></div>`;
  const go = () => { const v = $('codeIn').value.trim().toUpperCase(); if (v) location.search = '?c=' + v; };
  $('codeGo').onclick = go;
  $('codeIn').onkeydown = (e) => { if (e.key === 'Enter') go(); };
}

function msgScreen(title, sub) {
  $('pMain').innerHTML = `<div class="center"><div class="stack"><div class="title">${esc(title)}</div><div class="sub">${esc(sub || '')}</div></div></div>`;
}

function onBundle(b) {
  if (!b.session) { msgScreen('這一場已經被刪除了'); return; }
  P.b = b;
  P.st = standings(b);
  render();
}

const curSeg = () => P.b.segments.find((g) => g.id === P.b.session.current_segment_id) || null;

const isTeam = () => P.b.session.mode === 'team';

function render() {
  const b = P.b;
  const me = b.participants.find((p) => p.id === P.me);
  document.title = b.session.name;
  if (!me) {
    // 剛加入：資料庫的名單還沒傳過來，先顯示「加入中」，不要閃回名單
    if (P.me && P.joining === P.me && Date.now() - P.joinAt < 6000) {
      renderHeader(null); bdPlay.leave(); clearInterval(P.timer);
      if (!$('joinWait')) $('pMain').innerHTML = '<div class="center"><div class="sub" id="joinWait">加入中…</div></div>';
      setTimeout(() => { if (P.b && P.joining === P.me) render(); }, 1500);
      return;
    }
    renderHeader(null); bdPlay.leave(); renderPick(); return;
  }
  if (P.joining === me.id) P.joining = null;
  const mem = isTeam() ? (b.members || []).find((m) => m.id === P.mem && m.participant_id === me.id) : null;
  if (isTeam() && !mem) { renderHeader(me); bdPlay.leave(); renderMemberName(me); return; }
  renderHeader(me, mem);
  claim(isTeam() ? mem.id : me.id);
  const cs = curSeg();
  const lv = cs && b.live[cs.id];
  const bl = cs && b.bd?.[cs.id];
  if (cs?.kind === 'quiz' && lv && ['question', 'locked', 'revealed'].includes(lv.phase)) { bdPlay.leave(); renderQuestion(me, cs, lv); }
  else if (cs?.kind === 'bd' && bl && bl.phase !== 'finished' && b.session.status === 'live') {
    P.key = ''; clearInterval(P.timer);
    bdPlay.render($('pMain'), { b, seg: cs, lv: bl, team: me, person: isTeam() ? mem.id : me.id, ready: P.claimed === (isTeam() ? mem.id : me.id) });
  }
  else { bdPlay.leave(); P.key = ''; clearInterval(P.timer); renderHome(me); }
}

/** 向資料庫認領「這支手機就是這個人」（每次打開網頁、每次換人做一次） */
async function claim(pid) {
  if (P.claimed === pid || P.claiming) return;
  P.claiming = true;
  try {
    let r = must(await db.sb.rpc('claim_person', { p_session: P.sid, p_person: pid, p_key: db.phoneKey(), p_force: P.force }));
    if (r === 'taken') {
      // 別支手機在用這個名字：問清楚是不是本人，是才搶過來
      const who = isTeam() ? (P.b.members || []).find((m) => m.id === pid)?.name : P.b.participants.find((p) => p.id === pid)?.name;
      if (await confirmBox(`「${who || ''}」已經有手機在用`, '是你嗎？按確定會把另一支手機登出。不是你的話按取消，重新選。', { ok: '是我' })) {
        r = must(await db.sb.rpc('claim_person', { p_session: P.sid, p_person: pid, p_key: db.phoneKey(), p_force: true }));
      } else { P.claiming = false; forgetMe(); return; }
    }
    if (r === 'ok') { P.claimed = pid; P.force = false; P.claiming = false; if (P.b) render(); return; }
  } catch { /* 下次重畫再試 */ }
  P.claiming = false;
}

function renderHeader(me, mem) {
  $('me').innerHTML = me
    ? `<span class="dot" style="background:${me.color}"></span>${esc(me.name)}${mem ? `・${esc(mem.name)}` : ''}<button id="switchMe">換人</button>`
    : `<span>${esc(P.b.session.name)}</span>`;
  $('switchMe')?.addEventListener('click', async () => {
    if (!await confirmBox('要換成別人嗎？', `這支手機會離開「${esc(me?.name || '')}」，要重新選名字。`, { ok: '換人' })) return;
    forgetMe();
  });
}

// ---------- 隊伍賽：報自己的名字 ----------

function renderMemberName(team) {
  clearInterval(P.timer);
  if ($('memIn')) return; // 正在打字，不要重畫
  const last = localStorage.getItem('ps.myname') || '';
  $('pMain').innerHTML = `<div class="center"><div class="stack">
    <div class="title"><span class="dot" style="background:${team.color};width:22px;height:22px"></span> ${esc(team.name)}</div>
    <div class="sub">你叫什麼名字？（隊友會看到）</div>
    <input id="memIn" placeholder="你的名字（12 字內）" value="${esc(last)}" enterkeyhint="go">
    <button class="btn-primary big" id="memGo">好了</button>
    <button id="memBack">‹ 選錯隊了</button></div></div>`;
  limitChars($('memIn'), 12);
  const go = async (force = false) => {
    const name = $('memIn').value.trim();
    if (!name) return;
    $('memGo').disabled = true;
    try {
      const id = must(await db.sb.rpc('member_join', { p_session: P.sid, p_team: team.id, p_name: name, p_key: db.phoneKey(), p_force: force }));
      localStorage.setItem('ps.myname', name);
      localStorage.setItem(memKey(), id);
      P.mem = id;
      P.claimed = id;
      $('pMain').innerHTML = '<div class="center"><div class="sub">加入中…</div></div>';
      setTimeout(() => { if (!(P.b.members || []).some((m) => m.id === id)) location.reload(); }, 4000);
    } catch (e) {
      if ($('memGo')) $('memGo').disabled = false;
      if (/taken/.test(e.message)) {
        if (await confirmBox(`${team.name}已經有人叫「${name}」，而且有手機在用`, '是你嗎？按確定會把另一支手機登出。不是你的話按取消，換個名字（例如加上姓氏）。', { ok: '是我' })) go(true);
        return;
      }
      alert(/full/.test(e.message) ? '人數滿了' : /closed/.test(e.message) ? '這一場已經結束了' : '加入失敗，再試一次');
    }
  };
  $('memGo').onclick = () => go();
  $('memIn').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('memBack').onclick = () => { localStorage.removeItem(meKey()); P.me = null; render(); };
}

// ---------- 選自己是誰 ----------

function renderPick() {
  clearInterval(P.timer);
  const b = P.b;
  const team = b.session.mode === 'team';
  const canJoin = !team && b.session.status === 'live';
  // 名單沒變就不要重畫（不然正在打的名字會被清掉）；名單變了也把打到一半的字留著
  const key = JSON.stringify([team, canJoin, P.lastMe, b.participants.map((p) => [p.id, p.name, p.color, !!p.phone_at])]);
  const typing = $('nameIn');
  if (P.pickKey === key && $('pMain').querySelector('.pick-list')) return;
  P.pickKey = key;
  const keepVal = typing?.value || '';
  const keepFocus = typing && document.activeElement === typing;
  $('pMain').innerHTML = `<div class="stack" style="margin:0 auto">
    <div class="title">${team ? '你是哪一隊？' : '你是誰？'}</div>
    <div class="pick-list">${b.participants.map((p) => { const tk = !team && p.phone_at && p.id !== P.lastMe; return `<button data-pid="${p.id}" class="${tk ? 'taken' : ''}"><span class="sw" style="background:${p.color}"></span>${esc(p.name)}${tk ? '<small class="taken-tag">已有人用</small>' : ''}</button>`; }).join('')}</div>
    ${canJoin ? `<div class="sub">${b.participants.length ? '名單上沒有你？' : ''}</div>
      <input id="nameIn" placeholder="輸入你的名字（12 字內）" enterkeyhint="go">
      <button class="btn-primary big" id="joinGo">加入</button>` : ''}
    ${team && !b.participants.length ? '<div class="sub">等主持人建立隊伍…</div>' : ''}
  </div>`;
  $('pMain').querySelectorAll('[data-pid]').forEach((btn) => {
    btn.onclick = async () => {
      const p = b.participants.find((x) => x.id === btn.dataset.pid);
      if (!team && p?.phone_at && p.id !== P.lastMe) {
        if (!await confirmBox(`「${p.name}」已經有手機在用`, '是你嗎？按確定會把另一支手機登出。', { ok: '是我' })) return;
        P.force = true;
      }
      setMe(btn.dataset.pid);
    };
  });
  if ($('nameIn')) {
    limitChars($('nameIn'), 12);
    if (keepVal) $('nameIn').value = keepVal;
    if (keepFocus) $('nameIn').focus();
  }
  const go = async (existing = false) => {
    const name = $('nameIn').value.trim();
    if (!name) return;
    $('joinGo').disabled = true;
    try {
      const id = must(await db.sb.rpc('player_join', { p_session: P.sid, p_name: name, p_existing: existing }));
      P.joining = id; P.joinAt = Date.now(); P.force = existing; // 說了「是我」就直接拿回來，不再問一次
      setMe(id);
    } catch (e) {
      if ($('joinGo')) $('joinGo').disabled = false;
      if (/exists/.test(e.message)) {
        if (await confirmBox(`名單上已經有「${name}」`, '是你嗎？是的話按確定；不是的話按取消，換一個名字（例如加上姓氏）。', { ok: '是我' })) go(true);
        return;
      }
      alert(/full/.test(e.message) ? '人數滿了' : /closed/.test(e.message) ? '這一場不能自己加入' : '加入失敗，再試一次');
    }
  };
  if (canJoin) { $('joinGo').onclick = () => go(); $('nameIn').onkeydown = (e) => { if (e.key === 'Enter') go(); }; }
}

function setMe(id) {
  P.me = id;
  P.claimed = '';
  localStorage.setItem(meKey(), id);
  db.sb && P.b && render();
}

// ---------- 平常：我的分數 ----------

function renderHome(me) {
  const b = P.b;
  const mine = P.st.by.get(me.id);
  const ended = b.session.status === 'ended';
  $('pMain').innerHTML = `
    ${ended ? '<div class="card result">🏁 這一場結束了</div>' : ''}
    <div class="card mine num" style="--c:${me.color}">
      <div><div class="lbl">我的分數</div><div class="score">${mine?.total ?? 0}</div></div>
      <div class="rank"><span class="lbl">名次</span><b>${mine ? '第 ' + mine.rank : '-'}</b><span class="lbl">／${b.participants.length}</span></div>
    </div>
    <div class="mini-board num">${P.st.rows.map((r) => `
      <div class="${r.p.id === me.id ? 'self' : ''}" style="--c:${r.p.color}"><span class="r">${r.rank}</span><span>${esc(r.p.name)}</span><span>${r.total}</span></div>`).join('')}</div>`;
}

// ---------- 作答 ----------

function renderQuestion(me, cs, lv) {
  const b = P.b;
  const key = `${cs.id}:${lv.idx}:${lv.phase}:${(lv.answered || []).includes(me.id)}`;
  const stored = localStorage.getItem(choiceKey(cs.id, lv.idx));
  const myChoice = stored == null ? null : Number(stored);
  const answered = (lv.answered || []).includes(me.id);
  const team = b.session.mode === 'team';
  const opts = lv.options || [];
  const imgs = opts.some((o) => o.img);
  const revealed = lv.phase === 'revealed';
  const open = lv.phase === 'question' && !answered;

  let status = '';
  if (revealed) {
    const got = b.events.filter((e) => e.segment_id === cs.id && e.round_no === lv.idx + 1 && e.participant_id === me.id && e.source === 'quiz').reduce((s, e) => s + e.points, 0);
    const mine = lv.results?.[me.id];
    status = got > 0
      ? `<div class="card result ok">⭕ 答對了 ${signed(got)}</div>`
      : `<div class="card result no">${mine == null ? '沒有作答' : '❌ 答錯了'}<small>答案是 ${LETTERS[lv.answer]}</small></div>`;
  } else if (answered) {
    status = `<div class="wait">${myChoice == null && team ? '隊友已經作答' : '已送出'}・等公布答案</div>`;
  } else if (lv.phase === 'locked') {
    status = '<div class="wait">停止作答了</div>';
  }

  if (key === P.key && !revealed) {
    // 同一個狀態只更新倒數，不重畫（避免手指按到一半按鈕被換掉）
    return;
  }
  P.key = key;

  const mineSel = lv.results?.[me.id] ?? myChoice;
  $('pMain').innerHTML = `
    <div class="q-head num"><span>第 ${lv.idx + 1}/${lv.total} 題</span>
      ${lv.type_name ? `<span class="tag">${esc(lv.type_name)}</span>` : ''}
      ${lv.is_double ? '<span class="tag dbl">×2</span>' : ''}
      <span class="tag">${lv.points} 分</span>
      <span class="t" data-t></span></div>
    <div class="q-text">${esc(lv.prompt)}</div>
    ${lv.image_url ? `<img class="q-img ${imgs ? 'small' : ''}" src="${esc(lv.image_url)}" alt="">` : ''}
    ${status}
    <div class="answers ${imgs ? 'imgs' : ''} ${open ? '' : 'locked'}">${opts.map((o, i) => {
      let cls = '';
      if (revealed) cls = i === lv.answer ? 'right' : (i === mineSel ? 'chosen wrong' : 'wrong');
      else if (i === mineSel) cls = 'chosen';
      if (imgs) {
        return `<button class="ans pic ${cls}" data-c="${i}" ${open ? '' : 'disabled'}>${o.img ? `<img src="${esc(o.img)}" alt="">` : ''}
          <span class="opt-l opt-${i}">${LETTERS[i]}</span>${o.t ? `<span class="cap ${o.img ? '' : 'mid'}">${esc(o.t)}</span>` : ''}</button>`;
      }
      return `<button class="ans ${cls}" data-c="${i}" ${open ? '' : 'disabled'}>
        <span class="opt-l opt-${i}">${LETTERS[i]}</span>${o.t ? `<span>${esc(o.t)}</span>` : ''}</button>`;
    }).join('')}</div>`;

  $('pMain').querySelectorAll('[data-c]').forEach((btn) => {
    btn.onclick = () => answer(cs.id, lv.idx, me.id, Number(btn.dataset.c));
  });
  startTimer(lv);
}

async function answer(seg, idx, pid, c) {
  if (P.sending) return;
  P.sending = true;
  document.querySelectorAll('.ans').forEach((b) => { b.disabled = true; b.classList.toggle('chosen', Number(b.dataset.c) === c); });
  localStorage.setItem(choiceKey(seg, idx), c);
  try {
    const person = isTeam() ? P.mem : pid;
    const r = must(await db.sb.rpc('submit_answer', { p_segment: seg, p_idx: idx, p_participant: pid, p_choice: c, p_person: person, p_key: db.phoneKey() }));
    if (r === 'already') { localStorage.removeItem(choiceKey(seg, idx)); }
    else if (r === 'who') { localStorage.removeItem(choiceKey(seg, idx)); P.sending = false; P.claimed = ''; document.dispatchEvent(new Event('ps:lost-me')); return; }
    else if (r === 'late' || r === 'closed') { localStorage.removeItem(choiceKey(seg, idx)); alert('來不及了，已經停止作答'); }
    else if (r !== 'ok') { localStorage.removeItem(choiceKey(seg, idx)); alert('送不出去，再按一次'); }
  } catch {
    localStorage.removeItem(choiceKey(seg, idx));
    alert('送不出去，檢查網路再按一次');
  }
  P.sending = false;
  P.key = '';
  render();
}

function startTimer(lv) {
  clearInterval(P.timer);
  const el = document.querySelector('[data-t]');
  if (!el || lv.phase !== 'question' || !lv.deadline) return;
  const end = new Date(lv.deadline).getTime();
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - db.serverNow()) / 1000));
    el.textContent = left;
    el.classList.toggle('low', left <= 5);
    if (left <= 0) clearInterval(P.timer);
  };
  tick();
  P.timer = setInterval(tick, 250);
}

boot();
