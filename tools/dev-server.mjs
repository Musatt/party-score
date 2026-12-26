// ============================================================
//  本機測試用的小網頁伺服器
// ============================================================
//  為什麼需要它？瀏覽器不讓「雙擊 html 檔」載入 JS 模組，
//  一定要透過 http:// 才行。這支程式把 public 資料夾變成一個網站。
//
//  執行：  node tools/dev-server.mjs
//  然後打開： http://localhost:5173
//
//  手機要用同一個 Wi-Fi 才連得到（主控台的 QR code 會自動換成區域網路位址）。
//  Windows 第一次跑可能會跳「允許 Node.js 通過防火牆」，要按允許（私人網路）。
//
//  /__lan 這個網址只有本機伺服器有：告訴主控台這台電腦在區域網路上的位址，
//  QR code 才不會是手機開不了的 localhost。
// ============================================================

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', 'public');
const PORT = 5173;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function lanIPs() {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.')) ips.push(n.address);
    }
  }
  // 192.168.x.x 通常才是家裡的 Wi-Fi，排前面
  return ips.sort((a, b) => (b.startsWith('192.168.') ? 1 : 0) - (a.startsWith('192.168.') ? 1 : 0));
}

http.createServer((req, res) => {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel === '/__lan') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ips: lanIPs(), port: PORT }));
    return;
  }
  if (rel === '/') rel = '/index.html';
  const filePath = path.join(ROOT, rel);
  if (!filePath.startsWith(ROOT)) { res.writeHead(403).end('Forbidden'); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h1>404</h1><p>找不到 ' + rel + '</p>');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}).listen(PORT, () => {
  console.log('\n  🎉 派對計分 — 本機測試伺服器已啟動\n');
  console.log(`  這台電腦：     http://localhost:${PORT}`);
  for (const ip of lanIPs()) console.log(`  同 Wi-Fi 手機： http://${ip}:${PORT}/play.html`);
  console.log('\n  按 Ctrl+C 可以關掉伺服器\n');
});
