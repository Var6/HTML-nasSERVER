'use strict';
const http = require('http');
const fs   = require('fs');
const path = require('path');
const os   = require('os');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = path.resolve(process.env.ROOT || process.cwd());
const HOST = '0.0.0.0';

// ── MIME ─────────────────────────────────────────────────────────────────────
const MIME = {
  '.html':'text/html;charset=utf-8','.htm':'text/html;charset=utf-8',
  '.css':'text/css;charset=utf-8','.js':'application/javascript;charset=utf-8',
  '.mjs':'application/javascript;charset=utf-8','.ts':'application/typescript',
  '.json':'application/json;charset=utf-8','.txt':'text/plain;charset=utf-8',
  '.md':'text/markdown;charset=utf-8','.csv':'text/csv;charset=utf-8',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif',
  '.svg':'image/svg+xml','.ico':'image/x-icon','.webp':'image/webp','.bmp':'image/bmp',
  '.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime',
  '.avi':'video/x-msvideo','.mkv':'video/x-matroska',
  '.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg',
  '.flac':'audio/flac','.aac':'audio/aac','.m4a':'audio/mp4',
  '.pdf':'application/pdf',
  '.zip':'application/zip','.tar':'application/x-tar','.gz':'application/gzip',
  '.rar':'application/x-rar-compressed','.7z':'application/x-7z-compressed',
  '.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf',
  '.xml':'application/xml',
  '.doc':'application/msword',
  '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls':'application/vnd.ms-excel',
  '.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

// ── SSE live-reload ───────────────────────────────────────────────────────────
const sseClients = new Set();
function broadcastReload() {
  for (const r of sseClients) try { r.write('data: reload\n\n'); } catch(_) {}
}
fs.watch(ROOT, {recursive:true}, (_,f) => {
  if (f && !f.includes('node_modules') && !f.startsWith('.')) broadcastReload();
});

// ── Helpers ───────────────────────────────────────────────────────────────────
function esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function safePath(p) {
  try {
    const decoded  = decodeURIComponent(p);
    const resolved = path.resolve(path.join(ROOT, decoded));
    if (resolved !== ROOT && !resolved.startsWith(ROOT + path.sep)) return null;
    return resolved;
  } catch(_) { return null; }
}
function readJSON(req) {
  return new Promise((res, rej) => {
    let buf = '';
    req.setEncoding('utf8');
    req.on('data', c => { buf += c; });
    req.on('end',  () => { try { res(JSON.parse(buf)); } catch(e) { rej(e); } });
    req.on('error', rej);
  });
}
function json(res, data, code) {
  const body = JSON.stringify(data);
  res.writeHead(code||200, {'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)});
  res.end(body);
}
function apiErr(res, msg, code) { json(res, {error:msg}, code||400); }

// ── Streaming multipart parser (no deps — writes files directly to disk) ──────
function streamMultipart(req, destDir) {
  return new Promise((resolve, reject) => {
    const ct = req.headers['content-type'] || '';
    const m  = ct.match(/boundary="?([^";,]+)"?/);
    if (!m) return reject(new Error('No multipart boundary'));

    const boundary = m[1].trim();
    const SEP   = Buffer.from('\r\n--' + boundary);
    const FIRST = Buffer.from('--' + boundary);
    const CRLF  = Buffer.from('\r\n');

    const saved   = [];
    const pending = [];
    let buf   = Buffer.alloc(0);
    let state = 'preamble';
    let hdrs  = {};
    let ws    = null;
    let cur   = null;

    function closePart() {
      if (ws && cur) {
        const w = ws, f = cur; ws = null; cur = null;
        pending.push(new Promise((rs, rj) => {
          w.on('finish', () => { saved.push(f); rs(); });
          w.on('error', rj);
          w.end();
        }));
      } else if (ws) { const w = ws; ws = null; w.end(); }
    }

    function process() {
      while (true) {
        if (state === 'preamble') {
          const i = buf.indexOf(FIRST);
          if (i === -1) return;
          buf = buf.subarray(i + FIRST.length);
          if (buf.length < 2) return;
          if (buf[0] === 0x2d && buf[1] === 0x2d) { state = 'done'; return; }
          if (buf[0] === 0x0d && buf[1] === 0x0a) buf = buf.subarray(2);
          state = 'headers'; hdrs = {};
          continue;
        }
        if (state === 'headers') {
          const end = buf.indexOf(CRLF);
          if (end === -1) return;
          if (end === 0) {
            buf = buf.subarray(2);
            const cd  = hdrs['content-disposition'] || '';
            const fn8 = cd.match(/filename\*\s*=\s*UTF-8''([^\s;]+)/i);
            const fn  = fn8
              ? decodeURIComponent(fn8[1])
              : (cd.match(/filename\s*=\s*"([^"]*)"/) || cd.match(/filename\s*=\s*([^\s;]+)/))?.[1];
            if (fn) {
              const safe = path.basename(String(fn).trim().replace(/[\\/:*?"<>|]/g,'_')) || 'upload';
              const dest = path.join(destDir, safe);
              ws  = fs.createWriteStream(dest);
              cur = { filename: safe, path: dest, size: 0 };
              ws.on('error', reject);
            }
            state = 'body'; continue;
          }
          const line = buf.subarray(0, end).toString('latin1');
          buf = buf.subarray(end + 2);
          const ci = line.indexOf(':');
          if (ci !== -1) hdrs[line.slice(0,ci).trim().toLowerCase()] = line.slice(ci+1).trim();
          continue;
        }
        if (state === 'body') {
          const si = buf.indexOf(SEP);
          if (si !== -1) {
            if (ws && si > 0) { ws.write(buf.subarray(0, si)); if (cur) cur.size += si; }
            buf = buf.subarray(si + SEP.length);
            closePart();
            if (buf.length < 2) return;
            if (buf[0] === 0x2d && buf[1] === 0x2d) { state = 'done'; return; }
            if (buf[0] === 0x0d && buf[1] === 0x0a) buf = buf.subarray(2);
            state = 'headers'; hdrs = {}; continue;
          }
          const safe = buf.length - SEP.length;
          if (safe > 0) {
            const chunk = buf.subarray(0, safe);
            if (ws) { ws.write(chunk); if (cur) cur.size += chunk.length; }
            buf = buf.subarray(safe);
          }
          return;
        }
        if (state === 'done') return;
      }
    }

    req.on('data', chunk => { buf = Buffer.concat([buf, chunk]); process(); });
    req.on('end',  () => { process(); closePart(); Promise.all(pending).then(() => resolve(saved)).catch(reject); });
    req.on('error', e => { if (ws) ws.destroy(); reject(e); });
  });
}

// ── Disk info ─────────────────────────────────────────────────────────────────
function getDiskInfo() {
  try {
    const s = fs.statfsSync(ROOT);
    const total = s.bsize * s.blocks;
    const free  = s.bsize * s.bavail;
    return { total, free, used: total - free };
  } catch(_) { return null; }
}

// ── Network IP ────────────────────────────────────────────────────────────────
function getLocalIP() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return '127.0.0.1';
}

// ── File server with range support ────────────────────────────────────────────
function serveFile(req, res, filePath, mimeType, forceDownload) {
  const stat = fs.statSync(filePath);
  const size = stat.size;
  const isMedia = mimeType.startsWith('video/') || mimeType.startsWith('audio/');
  const headers = {
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
    'ETag': '"' + stat.size + '-' + stat.mtimeMs + '"',
    'Last-Modified': stat.mtime.toUTCString(),
    'Cache-Control': 'no-store',
  };
  if (forceDownload) {
    headers['Content-Disposition'] = 'attachment; filename="' + path.basename(filePath).replace(/"/g,'') + '"';
  }
  const rangeHdr = req.headers['range'];
  if (rangeHdr && isMedia) {
    const [, s, e] = rangeHdr.match(/bytes=(\d*)-(\d*)/) || [];
    const start = s ? parseInt(s) : 0;
    const end   = e ? Math.min(parseInt(e), size - 1) : size - 1;
    if (start >= size || end >= size || start > end) {
      res.writeHead(416, {'Content-Range':'bytes */' + size}); res.end(); return;
    }
    headers['Content-Range']  = 'bytes ' + start + '-' + end + '/' + size;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    if (req.method !== 'HEAD') fs.createReadStream(filePath, {start, end}).pipe(res);
    else res.end();
    return;
  }
  headers['Content-Length'] = size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(filePath).pipe(res);
}

// ── Router ────────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const method = req.method.toUpperCase();
  const qIdx   = req.url.indexOf('?');
  const rawPath = qIdx === -1 ? req.url : req.url.slice(0, qIdx);
  const params  = new URLSearchParams(qIdx === -1 ? '' : req.url.slice(qIdx + 1));

  try {
    // SSE
    if (rawPath === '/__livereload') {
      res.writeHead(200, {'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
      res.write(': ok\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    // Status
    if (rawPath === '/__status') {
      return json(res, {ok:true, root:ROOT, ip:getLocalIP(), port:PORT, clients:sseClients.size});
    }
    // API — list directory
    if (rawPath === '/__api' && method === 'GET') {
      const p      = params.get('path') || '/';
      const fsPath = safePath(p);
      if (!fsPath) return apiErr(res, 'Forbidden', 403);
      try {
        const entries = fs.readdirSync(fsPath, {withFileTypes:true});
        const items = entries.map(e => {
          const isDir = e.isDirectory();
          let size = 0, mtime = 0;
          try { const s = fs.statSync(path.join(fsPath, e.name)); size = s.size; mtime = s.mtimeMs; } catch(_) {}
          return { name:e.name, type:isDir?'dir':'file', size:isDir?0:size, mtime, ext:isDir?'':path.extname(e.name).toLowerCase() };
        });
        items.sort((a,b) => a.type !== b.type ? (a.type==='dir'?-1:1) : a.name.localeCompare(b.name));
        return json(res, {path:p, items, disk:getDiskInfo()});
      } catch(e) { return apiErr(res, 'Cannot read directory: '+e.message, 500); }
    }
    // Upload
    if (rawPath === '/__upload' && method === 'POST') {
      const dir   = params.get('dir') || '/';
      const fsDir = safePath(dir);
      if (!fsDir) return apiErr(res, 'Forbidden', 403);
      try { fs.mkdirSync(fsDir, {recursive:true}); } catch(_) {}
      try {
        const saved = await streamMultipart(req, fsDir);
        broadcastReload();
        return json(res, {saved});
      } catch(e) { return apiErr(res, 'Upload failed: '+e.message); }
    }
    // Delete
    if (rawPath === '/__delete' && method === 'DELETE') {
      let body; try { body = await readJSON(req); } catch(_) { return apiErr(res,'Bad JSON'); }
      const paths   = Array.isArray(body.paths) ? body.paths : [];
      const deleted = [];
      for (const p of paths) {
        const fp = safePath(p);
        if (!fp) continue;
        try {
          const s = fs.statSync(fp);
          if (s.isDirectory()) fs.rmSync(fp, {recursive:true, force:true});
          else fs.unlinkSync(fp);
          deleted.push(p);
        } catch(_) {}
      }
      broadcastReload();
      return json(res, {deleted});
    }
    // Rename
    if (rawPath === '/__rename' && method === 'POST') {
      let body; try { body = await readJSON(req); } catch(_) { return apiErr(res,'Bad JSON'); }
      const from = safePath(body.from), to = safePath(body.to);
      if (!from || !to) return apiErr(res,'Forbidden',403);
      try { fs.renameSync(from, to); broadcastReload(); return json(res,{ok:true}); }
      catch(e) { return apiErr(res, e.message); }
    }
    // Mkdir
    if (rawPath === '/__mkdir' && method === 'POST') {
      let body; try { body = await readJSON(req); } catch(_) { return apiErr(res,'Bad JSON'); }
      const p = safePath(body.path);
      if (!p) return apiErr(res,'Forbidden',403);
      try { fs.mkdirSync(p, {recursive:true}); broadcastReload(); return json(res,{ok:true}); }
      catch(e) { return apiErr(res, e.message); }
    }

    // Static files
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405); res.end('Method Not Allowed'); return;
    }
    let urlPath;
    try { urlPath = decodeURIComponent(rawPath); } catch(_) { res.writeHead(400); res.end(); return; }

    const fsPath = path.normalize(path.join(ROOT, urlPath));
    if (fsPath !== ROOT && !fsPath.startsWith(ROOT + path.sep)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }

    let stat;
    try { stat = fs.statSync(fsPath); } catch(_) {
      res.writeHead(404, {'Content-Type':'text/html;charset=utf-8'});
      res.end('<!DOCTYPE html><html><body style="font-family:system-ui;background:#0d0f14;color:#e2e4f0;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center"><h1 style="font-size:5rem;color:#6366f1;margin:0">404</h1><p style="margin:.5rem 0">Not found: <code>' + esc(urlPath) + '</code></p><a href="/" style="color:#6366f1">Home</a></div></body></html>');
      return;
    }

    if (stat.isDirectory()) {
      if (!urlPath.endsWith('/')) { res.writeHead(301,{Location:urlPath+'/'}); res.end(); return; }
      res.writeHead(200, {'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'});
      if (method !== 'HEAD') res.end(UI);
      else res.end();
      return;
    }

    const ext         = path.extname(fsPath).toLowerCase();
    const mimeType    = MIME[ext] || 'application/octet-stream';
    const forceDl     = params.get('download') === '1';
    serveFile(req, res, fsPath, mimeType, forceDl);

  } catch(e) {
    console.error(e);
    if (!res.headersSent) { res.writeHead(500); res.end('Internal Server Error'); }
  }
});

// ── Embedded UI ───────────────────────────────────────────────────────────────
const UI = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>NAS Drive</title>
<style>
:root{--bg:#0d0f14;--sf:#161921;--sf2:#1e2130;--bd:#252a3d;--ac:#6366f1;--ach:#818cf8;--danger:#ef4444;--tx:#e2e4f0;--mu:#6b7280;--r:8px}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%}
body{background:var(--bg);color:var(--tx);font-family:'Segoe UI',system-ui,sans-serif;font-size:14px;overflow:hidden}
.app{display:flex;flex-direction:column;height:100vh}
/* Nav */
.nav{display:flex;align-items:center;gap:.75rem;padding:.6rem 1.25rem;background:var(--sf);border-bottom:1px solid var(--bd);flex-shrink:0;min-width:0}
.logo{font-weight:700;font-size:.95rem;color:var(--ac);white-space:nowrap;display:flex;align-items:center;gap:.4rem}
.breadcrumb{flex:1;display:flex;align-items:center;gap:0;overflow:hidden;min-width:0}
.crumb{color:var(--tx);text-decoration:none;white-space:nowrap;padding:.2rem .35rem;border-radius:4px;font-size:.85rem;max-width:160px;overflow:hidden;text-overflow:ellipsis}
.crumb:hover{background:var(--sf2);color:var(--ac)}
.sep{color:var(--mu);font-size:.8rem;padding:0 .1rem}
.ip-badge{font-size:.72rem;color:var(--mu);background:var(--sf2);padding:.2rem .6rem;border-radius:999px;white-space:nowrap;flex-shrink:0}
/* Toolbar */
.toolbar{display:flex;align-items:center;gap:.4rem;padding:.5rem 1.25rem;background:var(--sf);border-bottom:1px solid var(--bd);flex-shrink:0;flex-wrap:wrap}
.spacer{flex:1}
/* Buttons */
.btn{display:inline-flex;align-items:center;gap:.35rem;padding:.35rem .8rem;border:1px solid var(--bd);border-radius:var(--r);background:var(--sf2);color:var(--tx);cursor:pointer;font-size:.82rem;font-family:inherit;transition:all .12s;white-space:nowrap;line-height:1.4}
.btn:hover{background:var(--ac);border-color:var(--ac);color:#fff}
.btn-danger{border-color:rgba(239,68,68,.35);color:var(--danger)}
.btn-danger:hover{background:var(--danger);border-color:var(--danger);color:#fff}
.btn-ghost{background:transparent;border-color:transparent}
.btn-ghost:hover{background:var(--sf2);border-color:var(--bd);color:var(--tx)}
/* Main */
.main{flex:1;overflow-y:auto;padding:.75rem 1.25rem}
.empty{display:flex;flex-direction:column;align-items:center;justify-content:center;height:12rem;color:var(--mu);gap:.5rem}
/* List view */
.v-list table{width:100%;border-collapse:collapse}
.v-list th{text-align:left;padding:.45rem .6rem;font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;color:var(--mu);border-bottom:1px solid var(--bd);user-select:none}
.v-list th.sh{cursor:pointer}
.v-list th.sh:hover{color:var(--tx)}
.v-list td{padding:.38rem .6rem;border-bottom:1px solid var(--bd);vertical-align:middle}
.v-list tr:last-child td{border-bottom:none}
.v-list tr:hover td{background:rgba(99,102,241,.05)}
.v-list tr.sel td{background:rgba(99,102,241,.1)}
.td-ico{width:28px;font-size:1rem}
.td-nm a{color:var(--tx);text-decoration:none}
.td-nm a:hover{color:var(--ac)}
.td-sz,.td-dt{color:var(--mu);white-space:nowrap;text-align:right;font-size:.8rem}
.td-sz{width:80px}
.td-dt{width:150px}
.td-act{width:88px}
.bact{background:none;border:none;cursor:pointer;padding:.15rem .3rem;border-radius:4px;font-size:.8rem;color:var(--mu);transition:all .1s}
.bact:hover{background:var(--sf2);color:var(--tx)}
.bact.del:hover{background:rgba(239,68,68,.12);color:var(--danger)}
/* Grid view */
.v-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:.75rem}
.gi{position:relative;background:var(--sf);border:1px solid var(--bd);border-radius:10px;padding:.75rem .6rem .6rem;cursor:pointer;text-align:center;transition:border-color .12s}
.gi:hover{border-color:var(--ac)}
.gi.sel{border-color:var(--ac);background:rgba(99,102,241,.08)}
.gi-chk{position:absolute;top:.4rem;left:.4rem}
.gi-ico{font-size:2.2rem;margin:.3rem 0}
.gi-thumb{height:65px;display:flex;align-items:center;justify-content:center;overflow:hidden;border-radius:6px;margin-bottom:.4rem}
.gi-thumb img{max-width:100%;max-height:65px;object-fit:cover;border-radius:6px}
.gi-nm{font-size:.78rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gi-sz{font-size:.72rem;color:var(--mu);margin-top:.15rem}
.gi-act{display:flex;justify-content:center;gap:.2rem;margin-top:.4rem;opacity:0;transition:opacity .12s}
.gi:hover .gi-act{opacity:1}
/* Status bar */
.sbar{display:flex;align-items:center;gap:.75rem;padding:.35rem 1.25rem;background:var(--sf);border-top:1px solid var(--bd);font-size:.75rem;color:var(--mu);flex-shrink:0}
.diskwrap{display:flex;align-items:center;gap:.5rem;margin-left:auto}
.diskbar{width:90px;height:5px;background:var(--sf2);border-radius:999px;overflow:hidden}
.diskfill{height:100%;border-radius:999px;transition:width .3s}
/* Upload panel */
.upanel{position:fixed;bottom:2.5rem;right:1.5rem;width:300px;background:var(--sf);border:1px solid var(--bd);border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.5);overflow:hidden;z-index:100;flex-direction:column}
.uph{display:flex;justify-content:space-between;align-items:center;padding:.5rem .9rem;border-bottom:1px solid var(--bd);font-size:.82rem;font-weight:600}
.uph button{background:none;border:none;color:var(--mu);cursor:pointer;font-size:1rem;padding:.1rem .3rem}
.ui{display:flex;align-items:center;gap:.5rem;padding:.45rem .9rem;border-bottom:1px solid var(--bd);font-size:.8rem}
.ui:last-child{border-bottom:none}
.unm{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ubar{width:70px;height:4px;background:var(--sf2);border-radius:999px;overflow:hidden}
.ufill{height:100%;background:var(--ac);border-radius:999px;transition:width .2s}
.upct{width:28px;text-align:right;font-size:.72rem;color:var(--mu)}
.ui.done .upct{color:#22c55e}
.ui.err .upct{color:var(--danger)}
/* Modal */
.moverlay{position:fixed;inset:0;background:rgba(0,0,0,.75);z-index:200;display:flex;align-items:center;justify-content:center;padding:1rem;backdrop-filter:blur(4px)}
.modal{background:var(--sf);border:1px solid var(--bd);border-radius:14px;max-width:min(90vw,860px);max-height:90vh;width:auto;min-width:280px;overflow:hidden;display:flex;flex-direction:column}
.mhdr{display:flex;justify-content:space-between;align-items:center;padding:.65rem 1.1rem;border-bottom:1px solid var(--bd);gap:.75rem}
.mhdr span{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mhdr div{display:flex;gap:.4rem;flex-shrink:0}
.mbody{padding:1rem;overflow:auto}
/* Drop overlay */
.dropzone{position:fixed;inset:0;background:rgba(99,102,241,.12);border:3px dashed var(--ac);z-index:300;display:flex;align-items:center;justify-content:center;pointer-events:none}
.dropmsg{text-align:center;color:var(--ac)}
.dropmsg p{font-size:1.1rem;font-weight:600;margin-top:.4rem}
/* Toast */
.toast{position:fixed;bottom:1.5rem;left:50%;transform:translateX(-50%) translateY(60px);background:var(--sf);border:1px solid var(--bd);border-radius:8px;padding:.5rem 1.1rem;font-size:.82rem;z-index:400;opacity:0;transition:all .25s;pointer-events:none;white-space:nowrap}
.toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
.toast.err{border-color:rgba(239,68,68,.4);color:var(--danger)}
.toast.ok{border-color:rgba(34,197,94,.4);color:#22c55e}
/* Misc */
input[type=checkbox]{accent-color:var(--ac);width:14px;height:14px;cursor:pointer}
::-webkit-scrollbar{width:5px;height:5px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:var(--bd);border-radius:999px}
::-webkit-scrollbar-thumb:hover{background:var(--mu)}
@media(max-width:600px){.td-dt,.td-sz{display:none}.upanel{width:calc(100vw - 2rem);right:1rem}}
</style>
</head>
<body>
<div class="app">
  <nav class="nav">
    <div class="logo">&#9889; NAS Drive</div>
    <div id="bc" class="breadcrumb"></div>
    <span id="ipbadge" class="ip-badge"></span>
  </nav>
  <div class="toolbar">
    <button class="btn" onclick="triggerUpload()">&#8679; Upload</button>
    <button class="btn" onclick="mkdirPrompt()">&#128193; New Folder</button>
    <button id="btndel" class="btn btn-danger" style="display:none" onclick="deleteSelected()">&#128465; Delete</button>
    <div class="spacer"></div>
    <button id="btnview" class="btn btn-ghost" onclick="toggleView()">&#8853; Grid</button>
  </div>
  <div class="main"><div id="files"></div></div>
  <div class="sbar">
    <span id="icount"></span>
    <div id="diskinfo" class="diskwrap"></div>
  </div>
</div>

<div id="upanel" class="upanel" style="display:none">
  <div class="uph"><span>Uploads</span><button onclick="document.getElementById('upanel').style.display='none'">&#x2715;</button></div>
  <div id="ulist"></div>
</div>

<div id="moverlay" class="moverlay" style="display:none" onclick="if(event.target===this)closeModal()">
  <div class="modal">
    <div class="mhdr">
      <span id="mtitle"></span>
      <div>
        <button id="mbtn-dl" class="btn" style="display:none" onclick="modalDownload()">&#8659; Download</button>
        <button class="btn btn-ghost" onclick="closeModal()">&#x2715;</button>
      </div>
    </div>
    <div id="mbody" class="mbody"></div>
  </div>
</div>

<div id="dropzone" class="dropzone" style="display:none">
  <div class="dropmsg"><div style="font-size:3.5rem">&#128193;</div><p>Drop files to upload</p></div>
</div>

<div id="toast" class="toast"></div>
<input type="file" id="finput" multiple style="display:none" onchange="handleFileInput(event)">

<script>
var cwd = decodeURIComponent(location.pathname);
if(!cwd.endsWith('/')) cwd += '/';
var items = [], selected = new Set(), view = localStorage.getItem('nas_view')||'list';
var sortBy = 'name', sortDir = 1, uploading = [], modalItem = null;
var dragCount = 0;

async function init() {
  document.getElementById('btnview').textContent = view==='list' ? '\u229E Grid' : '\u2630 List';
  fetch('/__status').then(r=>r.json()).then(d=>{
    document.getElementById('ipbadge').textContent = d.ip+':'+d.port;
    document.title = 'NAS \u2014 ' + d.ip + ':' + d.port;
  });
  await navigate(cwd);
  window.addEventListener('popstate', ()=>{ cwd=location.pathname; if(!cwd.endsWith('/')) cwd+='/'; navigate(cwd); });
  window.addEventListener('dragenter', e=>{ e.preventDefault(); dragCount++; document.getElementById('dropzone').style.display='flex'; });
  window.addEventListener('dragleave', e=>{ dragCount--; if(dragCount<=0){ dragCount=0; document.getElementById('dropzone').style.display='none'; } });
  window.addEventListener('dragover', e=>e.preventDefault());
  window.addEventListener('drop', e=>{ e.preventDefault(); dragCount=0; document.getElementById('dropzone').style.display='none'; uploadFiles(Array.from(e.dataTransfer.files)); });
  window.addEventListener('keydown', e=>{ if(e.key==='Escape') closeModal(); });
  var es = new EventSource('/__livereload');
  es.onmessage = ()=>{ if(!document.getElementById('moverlay').style.display||document.getElementById('moverlay').style.display==='none') navigate(cwd); };
}

async function navigate(p) {
  if(!p.endsWith('/')) p+='/';
  try {
    var r = await fetch('/__api?path='+encodeURIComponent(p));
    if(!r.ok){ toast('Cannot open directory','err'); return; }
    var d = await r.json();
    cwd = d.path; if(!cwd.endsWith('/')) cwd+='/';
    items = d.items; selected.clear();
    history.pushState({},'',(cwd==='/'?'/':cwd));
    renderBC(); renderFiles(); renderDisk(d.disk); updateToolbar();
  } catch(e){ toast('Error: '+e.message,'err'); }
}

function renderBC() {
  var parts = cwd.split('/').filter(Boolean);
  var html = '<a class="crumb" href="/" onclick="navigate(\'/\');return false">Home</a>';
  var acc = '/';
  for(var i=0;i<parts.length;i++){
    acc += parts[i]+'/';
    var href = acc;
    html += '<span class="sep">/</span><a class="crumb" href="'+esc(href)+'" onclick="navigate(\''+esc(href)+'\');return false">'+esc(parts[i])+'</a>';
  }
  document.getElementById('bc').innerHTML = html;
}

function renderFiles() {
  var sorted = items.slice().sort(function(a,b){
    if(a.type!==b.type) return a.type==='dir'?-1:1;
    if(sortBy==='size') return sortDir*(a.size-b.size);
    if(sortBy==='date') return sortDir*(a.mtime-b.mtime);
    return sortDir*a.name.localeCompare(b.name);
  });
  var el = document.getElementById('files');
  document.getElementById('icount').textContent = items.length+' item'+(items.length!==1?'s':'');
  if(!items.length){
    el.className=''; el.innerHTML='<div class="empty"><div style="font-size:2.5rem">&#128193;</div><span>This folder is empty</span></div>'; return;
  }
  if(view==='grid'){
    el.className='v-grid';
    el.innerHTML = sorted.map(gridItem).join('');
  } else {
    el.className='v-list';
    var si = function(f){ return sortBy===f?'<span style="font-size:.7rem">'+(sortDir===1?'&#8595;':'&#8593;')+'</span>':'<span style="font-size:.7rem;opacity:.3">&#8645;</span>'; };
    el.innerHTML = '<table><thead><tr>'+
      '<th><input type="checkbox" id="chkall" onchange="selAll(this.checked)"></th>'+
      '<th></th>'+
      '<th class="sh" onclick="setSort(\'name\')">Name '+si('name')+'</th>'+
      '<th class="sh td-sz" onclick="setSort(\'size\')" style="text-align:right">Size '+si('size')+'</th>'+
      '<th class="sh td-dt" onclick="setSort(\'date\')" style="text-align:right">Modified '+si('date')+'</th>'+
      '<th style="width:88px"></th>'+
      '</tr></thead><tbody>'+sorted.map(listItem).join('')+'</tbody></table>';
  }
}

function fmtB(n){if(!n)return'\u2014';if(n<1024)return n+' B';if(n<1048576)return(n/1024).toFixed(1)+' KB';if(n<1073741824)return(n/1048576).toFixed(1)+' MB';return(n/1073741824).toFixed(2)+' GB';}
function fmtD(ms){if(!ms)return'\u2014';return new Date(ms).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'});}
function ficon(name,isDir){
  if(isDir)return'\uD83D\uDCC1';
  var ext=name.lastIndexOf('.')>=0?name.slice(name.lastIndexOf('.')).toLowerCase():'';
  var m={'\uD83C\uDF10':['.html','.htm'],'\uD83C\uDFA8':['.css','.scss'],'\u26A1':['.js','.ts','.jsx','.tsx','.mjs'],'\uD83D\uDCCB':['.json','.yaml','.yml','.toml'],'\uD83D\uDDBC\uFE0F':['.png','.jpg','.jpeg','.gif','.svg','.webp','.bmp'],'\uD83C\uDFAC':['.mp4','.webm','.mov','.avi','.mkv'],'\uD83C\uDFB5':['.mp3','.wav','.ogg','.flac','.aac'],'\uD83D\uDCC4':['.pdf'],'\uD83D\uDCDD':['.md','.txt','.log'],'\uD83D\uDCE6':['.zip','.tar','.gz','.rar','.7z'],'\uD83D\uDCCA':['.xls','.xlsx','.csv'],'\uD83D\uDCC3':['.doc','.docx']};
  for(var k in m) if(m[k].indexOf(ext)>=0) return k;
  return '\uD83D\uDCC4';
}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function jp(a,b){return a.replace(/\/$/,'')+'/'+b;}

function listItem(it){
  var isDir=it.type==='dir', chk=selected.has(it.name)?'checked':'';
  var href=esc(jp(cwd,it.name)+(isDir?'/':''));
  var oc=isDir?'navigate(\''+esc(jp(cwd,it.name))+'/\');return false':'openPreview('+JSON.stringify(it)+');return false';
  return '<tr class="'+(selected.has(it.name)?'sel':'')+'">'+
    '<td><input type="checkbox" '+chk+' onchange="toggleSel(\''+esc(it.name)+'\',this.checked)"></td>'+
    '<td class="td-ico">'+ficon(it.name,isDir)+'</td>'+
    '<td class="td-nm"><a href="'+href+'" onclick="'+oc+'">'+esc(it.name)+'</a></td>'+
    '<td class="td-sz">'+(isDir?'\u2014':fmtB(it.size))+'</td>'+
    '<td class="td-dt">'+fmtD(it.mtime)+'</td>'+
    '<td class="td-act">'+acts(it)+'</td></tr>';
}
function gridItem(it){
  var isDir=it.type==='dir';
  var isImg=['.jpg','.jpeg','.png','.gif','.webp','.svg','.bmp'].indexOf(it.ext)>=0;
  var oc=isDir?'navigate(\''+esc(jp(cwd,it.name))+'/\')':'openPreview('+JSON.stringify(it)+')';
  var thumb=isImg?'<div class="gi-thumb"><img src="'+esc(jp(cwd,it.name))+'" onerror="this.style.display=\'none\'"></div>':'<div class="gi-ico">'+ficon(it.name,isDir)+'</div>';
  return '<div class="gi '+(selected.has(it.name)?'sel':'')+'" ondblclick="'+oc+'">'+
    '<div class="gi-chk"><input type="checkbox" '+(selected.has(it.name)?'checked':'')+' onchange="toggleSel(\''+esc(it.name)+'\',this.checked)"></div>'+
    thumb+'<div class="gi-nm" title="'+esc(it.name)+'">'+esc(it.name)+'</div>'+
    '<div class="gi-sz">'+(isDir?'Folder':fmtB(it.size))+'</div>'+
    '<div class="gi-act">'+acts(it)+'</div></div>';
}
function acts(it){
  var h='';
  if(it.type==='file') h+='<button class="bact" title="Download" onclick="dlItem('+JSON.stringify(it)+')">&#8659;</button>';
  h+='<button class="bact" title="Rename" onclick="renameItem('+JSON.stringify(it)+')">&#9998;</button>';
  h+='<button class="bact del" title="Delete" onclick="delItem('+JSON.stringify(it)+')">&#128465;</button>';
  return h;
}

function setSort(f){ if(sortBy===f) sortDir=-sortDir; else{sortBy=f;sortDir=1;} renderFiles(); }
function toggleSel(n,v){ if(v)selected.add(n); else selected.delete(n); updateToolbar(); }
function selAll(v){ selected.clear(); if(v) items.forEach(function(i){selected.add(i.name);}); updateToolbar(); renderFiles(); }
function updateToolbar(){
  var b=document.getElementById('btndel');
  b.style.display=selected.size>0?'inline-flex':'none';
  if(selected.size>0) b.textContent='\uD83D\uDDD1 Delete ('+selected.size+')';
}
function toggleView(){ view=view==='list'?'grid':'list'; localStorage.setItem('nas_view',view); document.getElementById('btnview').textContent=view==='list'?'\u229E Grid':'\u2630 List'; renderFiles(); }

function renderDisk(d){
  if(!d){document.getElementById('diskinfo').innerHTML='';return;}
  var pct=Math.round(d.used/d.total*100);
  var col=pct>90?'#ef4444':pct>70?'#f59e0b':'#6366f1';
  document.getElementById('diskinfo').innerHTML=
    '<div class="diskbar"><div class="diskfill" style="width:'+pct+'%;background:'+col+'"></div></div>'+
    '<span>'+fmtB(d.used)+' / '+fmtB(d.total)+' ('+pct+'%)</span>';
}

/* Upload */
function triggerUpload(){ document.getElementById('finput').click(); }
function handleFileInput(e){ var f=Array.from(e.target.files); e.target.value=''; uploadFiles(f); }
function uploadFiles(files){ if(!files.length) return; document.getElementById('upanel').style.display='flex'; files.forEach(uploadOne); }
function uploadOne(file){
  var id=Math.random().toString(36).slice(2);
  var entry={id:id,name:file.name,progress:0,status:'uploading'};
  uploading.push(entry); renderUpPanel();
  var xhr=new XMLHttpRequest();
  var fd=new FormData(); fd.append('file',file);
  xhr.upload.onprogress=function(e){ entry.progress=e.lengthComputable?e.loaded/e.total:0.5; renderUpPanel(); };
  xhr.onload=function(){ entry.status=xhr.status===200?'done':'err'; entry.progress=1; renderUpPanel(); navigate(cwd); setTimeout(function(){ uploading=uploading.filter(function(u){return u.id!==id;}); renderUpPanel(); if(!uploading.length) document.getElementById('upanel').style.display='none'; },3000); };
  xhr.onerror=function(){ entry.status='err'; renderUpPanel(); };
  xhr.open('POST','/__upload?dir='+encodeURIComponent(cwd)); xhr.send(fd);
}
function renderUpPanel(){
  document.getElementById('ulist').innerHTML=uploading.map(function(u){
    var p=Math.round(u.progress*100);
    return '<div class="ui '+(u.status==='done'?'done':u.status==='err'?'err':'')+'">'+
      '<div class="unm">'+esc(u.name)+'</div>'+
      '<div class="ubar"><div class="ufill" style="width:'+p+'%"></div></div>'+
      '<div class="upct">'+(u.status==='done'?'&#10003;':u.status==='err'?'&#10007;':p+'%')+'</div></div>';
  }).join('');
}

/* File ops */
function dlItem(it){ var a=document.createElement('a'); a.href=jp(cwd,encodeURIComponent(it.name))+'?download=1'; a.download=it.name; document.body.appendChild(a); a.click(); document.body.removeChild(a); }
async function delItem(it){
  if(!confirm('Delete "'+it.name+'"?')) return;
  var r=await fetch('/__delete',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({paths:[jp(cwd,it.name)]})});
  if(r.ok){ navigate(cwd); toast('Deleted','ok'); } else toast('Delete failed','err');
}
async function deleteSelected(){
  if(!selected.size) return;
  if(!confirm('Delete '+selected.size+' item(s)?')) return;
  var paths=Array.from(selected).map(function(n){return jp(cwd,n);});
  var r=await fetch('/__delete',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({paths:paths})});
  if(r.ok){ navigate(cwd); toast('Deleted '+selected.size+' item(s)','ok'); } else toast('Delete failed','err');
}
async function renameItem(it){
  var n=prompt('Rename to:',it.name); if(!n||n===it.name) return;
  var r=await fetch('/__rename',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:jp(cwd,it.name),to:jp(cwd,n)})});
  if(r.ok) navigate(cwd); else toast('Rename failed','err');
}
async function mkdirPrompt(){
  var n=prompt('Folder name:'); if(!n||!n.trim()) return;
  var r=await fetch('/__mkdir',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:jp(cwd,n.trim())})});
  if(r.ok) navigate(cwd); else toast('Failed to create folder','err');
}

/* Preview */
function openPreview(it){
  modalItem=it;
  var url=jp(cwd,encodeURIComponent(it.name));
  var ext=it.ext.toLowerCase();
  var imgs=['.jpg','.jpeg','.png','.gif','.webp','.svg','.bmp','.ico'];
  var vids=['.mp4','.webm','.mov','.avi','.mkv'];
  var auds=['.mp3','.wav','.ogg','.flac','.aac','.m4a'];
  var body='';
  if(imgs.indexOf(ext)>=0){
    body='<img src="'+url+'" style="max-width:100%;max-height:75vh;object-fit:contain;border-radius:6px;display:block;margin:auto">';
  } else if(vids.indexOf(ext)>=0){
    body='<video src="'+url+'" controls style="max-width:100%;max-height:75vh;border-radius:6px;display:block;margin:auto"></video>';
  } else if(auds.indexOf(ext)>=0){
    body='<div style="padding:2rem;text-align:center"><div style="font-size:3.5rem;margin-bottom:.75rem">&#127925;</div><p style="color:var(--mu);margin-bottom:.75rem">'+esc(it.name)+'</p><audio src="'+url+'" controls style="width:100%"></audio></div>';
  } else if(ext==='.pdf'){
    body='<iframe src="'+url+'" style="width:100%;height:75vh;border:none;border-radius:6px"></iframe>';
  } else {
    body='<div id="ptxt" style="padding:1rem;color:var(--mu);text-align:center">Loading\u2026</div>';
    fetch(url).then(function(r){return r.text();}).then(function(t){
      var el=document.getElementById('ptxt');
      if(el) el.outerHTML='<pre style="white-space:pre-wrap;word-break:break-all;overflow-y:auto;max-height:75vh;font-size:.82rem;line-height:1.55;font-family:monospace">'+esc(t.slice(0,200000))+'</pre>';
    }).catch(function(){var el=document.getElementById('ptxt');if(el)el.textContent='Cannot preview this file type.';});
  }
  document.getElementById('mtitle').textContent=it.name;
  document.getElementById('mbody').innerHTML=body;
  document.getElementById('mbtn-dl').style.display='inline-flex';
  document.getElementById('moverlay').style.display='flex';
}
function modalDownload(){ if(modalItem) dlItem(modalItem); }
function closeModal(){ document.getElementById('moverlay').style.display='none'; document.querySelectorAll('video,audio').forEach(function(m){m.pause();}); modalItem=null; }

/* Toast */
function toast(msg,type){ var t=document.getElementById('toast'); t.textContent=msg; t.className='toast show '+(type||''); clearTimeout(t._t); t._t=setTimeout(function(){t.className='toast';},2800); }

init();
</script>
</body>
</html>`;

// ── Start ─────────────────────────────────────────────────────────────────────
server.listen(PORT, HOST, () => {
  const ip = getLocalIP();
  console.log('\n  \u26A1 NAS Drive');
  console.log('  \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  console.log('  Local:    http://localhost:' + PORT);
  console.log('  Network:  http://' + ip + ':' + PORT + '  \u2190 share this');
  console.log('  Root:     ' + ROOT);
  console.log('  \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  console.log('  Ctrl+C to stop\n');
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error('\n  Port ' + PORT + ' in use. Try: PORT=3001 node server.js\n');
  else console.error(e);
  process.exit(1);
});
