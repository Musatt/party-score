// ============================================================
//  主控台通行碼畫面（主控台和題庫頁共用）
// ============================================================
//  頁面上要有：#gate #gateMsg #gatePass #gateGo，以及內容 #app。
//  確認這台裝置是主控台之後才呼叫 onReady()。
// ============================================================

import * as db from './db.js';
import { must } from './db.js';
import { $, errText } from './ui.js';

export async function requireHost(sb, onReady) {
  let st;
  try {
    st = must(await sb.rpc('host_status'));
  } catch (e) {
    show(sb, true, onReady, '連不上資料庫，檢查網路後重新整理。', true);
    return;
  }
  if (!st.is_host) { show(sb, st.has_pass, onReady); return; }
  $('gate').hidden = true;
  $('app').hidden = false;
  onReady();
}

function show(sb, hasPass, onReady, msg, isErr) {
  $('gate').hidden = false;
  $('app').hidden = true;
  const m = $('gateMsg');
  m.textContent = msg || (hasPass
    ? '輸入主控台通行碼，這台裝置之後就會記住。'
    : '第一次使用：設定一組主控台通行碼（至少 4 個字）。之後每台要當主控台的裝置輸入一次就會記住。');
  m.classList.toggle('err', !!isErr);
  $('gateGo').textContent = hasPass ? '進入' : '設定通行碼並進入';
  $('gatePass').autocomplete = hasPass ? 'current-password' : 'new-password';
  const go = async () => {
    const pass = $('gatePass').value;
    $('gateGo').disabled = true;
    try {
      const label = (navigator.userAgentData?.platform || navigator.platform || '') + ' ' + new Date().toLocaleDateString();
      const r = must(await sb.rpc('host_login', { p_pass: pass, p_token: db.hostToken(), p_label: label }));
      if (r === 'ok' || r === 'created') { $('gate').hidden = true; $('app').hidden = false; onReady(); return; }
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
