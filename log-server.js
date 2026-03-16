'use strict';
const http   = require('http');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const os     = require('os');

const PORT      = Number(process.env.LOG_PORT) || 3001;
const DATA_DIR  = path.resolve(process.env.DATA_DIR || __dirname);
const LOGS_FILE = path.join(DATA_DIR, 'logs.ndjson');
const USERS_FILE= path.join(DATA_DIR, 'users.json');
const DIST_DIR  = path.join(__dirname, 'client', 'dist');

// ── Auth ──────────────────────────────────────────────────────────────────────
const sessions     = new Map(); // token → {username, role, expires}
const loginFails   = new Map(); // ip    → {count, resetAt}

function loadUsers() {
  try { return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); }
  catch(_) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hmac('admin123', salt);
    const users = [{ username:'admin', hash, salt, role:'admin' }];
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
    return users;
  }
}
function hmac(pwd, salt) {
  return crypto.createHmac('sha256', salt).update(pwd).digest('hex');
}
function verifyPwd(pwd, hash, salt) {
  return crypto.timingSafeEqual(Buffer.from(hmac(pwd, salt)), Buffer.from(hash));
}
function createToken(username, role) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { username, role, expires: Date.now() + 24*60*60*1000 });
  return token;
}
function getSession(tokenStr) {
  const sess = sessions.get(tokenStr);
  if (!sess) return null;
  if (sess.expires < Date.now()) { sessions.delete(tokenStr); return null; }
  return sess;
}
function getSessionFromReq(req, params) {
  const auth   = req.headers.authorization || '';
  const bearer = auth.replace(/^Bearer\s+/i, '').trim();
  return getSession(bearer || params.get('token') || '');
}
function rateLimit(ip) {
  const now = Date.now();
  let r = loginFails.get(ip) || { count:0, resetAt: now + 15*60*1000 };
  if (r.resetAt < now) r = { count:0, resetAt: now + 15*60*1000 };
  r.count++;
  loginFails.set(ip, r);
  return r.count > 5;
}
function getIP(req) {
  return ((req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0]).trim();
}

// ── Logs ──────────────────────────────────────────────────────────────────────
const sseClients = new Set();
let logCache = [];

function loadLogs() {
  try {
    const lines = fs.readFileSync(LOGS_FILE, 'utf8').split('\n').filter(Boolean);
    logCache = lines.slice(-5000).map(l => JSON.parse(l));
  } catch(_) { logCache = []; }
}
function appendLog(entry) {
  entry.id = crypto.randomBytes(8).toString('hex');
  entry.ts = Date.now();
  logCache.push(entry);
  if (logCache.length > 5000) logCache.shift();
  try { fs.appendFileSync(LOGS_FILE, JSON.stringify(entry) + '\n'); } catch(_) {}
  for (const r of sseClients) try { r.write('data: ' + JSON.stringify(entry) + '\n\n'); } catch(_) {}
  return entry;
}
function srvLog(level, source, msg, meta) {
  return appendLog({ level, source, msg, ...(meta ? { meta } : {}) });
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function readJSON(req) {
  return new Promise((res, rej) => {
    let buf = '';
    req.setEncoding('utf8');
    req.on('data', c => { buf += c; if (buf.length > 1e6) rej(new Error('Body too large')); });
    req.on('end',  () => { try { res(JSON.parse(buf)); } catch(e) { rej(e); } });
    req.on('error', rej);
  });
}
function send(res, data, code) {
  const body = JSON.stringify(data);
  res.writeHead(code || 200, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}
function fail(res, msg, code) { send(res, { error: msg }, code || 400); }
function requireAuth(req, res, params) {
  const sess = getSessionFromReq(req, params);
  if (!sess) { fail(res, 'Unauthorized', 401); return null; }
  return sess;
}

// ── Static server (serves built React app) ───────────────────────────────────
const SMIME = {
  '.html':'text/html;charset=utf-8', '.js':'application/javascript',
  '.css':'text/css', '.json':'application/json',
  '.ico':'image/x-icon', '.png':'image/png',
  '.svg':'image/svg+xml', '.woff2':'font/woff2',
};
function serveStatic(req, res, urlPath) {
  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(503, { 'Content-Type':'text/html' });
    res.end('<pre>Build the client first:\n  cd client\n  npm install\n  npm run build</pre>');
    return;
  }
  let fp = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!fs.existsSync(fp)) fp = path.join(DIST_DIR, 'index.html'); // SPA fallback
  const ext  = path.extname(fp);
  const mime = SMIME[ext] || 'application/octet-stream';
  const cc   = ext === '.html' ? 'no-cache' : 'public,max-age=31536000,immutable';
  try {
    const stat = fs.statSync(fp);
    res.writeHead(200, { 'Content-Type':mime, 'Content-Length':stat.size, 'Cache-Control':cc });
    fs.createReadStream(fp).pipe(res);
  } catch(_) { res.writeHead(404); res.end('Not found'); }
}

// ── Router ────────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Frame-Options',           'DENY');
  res.setHeader('X-Content-Type-Options',    'nosniff');
  res.setHeader('X-XSS-Protection',          '1; mode=block');
  res.setHeader('Referrer-Policy',           'strict-origin-when-cross-origin');
  res.setHeader('Access-Control-Allow-Origin',      req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods',     'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers',     'Content-Type,Authorization');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const qi      = req.url.indexOf('?');
  const rawPath = qi === -1 ? req.url : req.url.slice(0, qi);
  const params  = new URLSearchParams(qi === -1 ? '' : req.url.slice(qi + 1));
  const method  = req.method.toUpperCase();
  const ip      = getIP(req);

  try {
    // ── Auth endpoints ──────────────────────────────────────────────────────
    if (rawPath === '/api/auth/login' && method === 'POST') {
      if (rateLimit(ip)) return fail(res, 'Too many attempts — wait 15 minutes', 429);
      let body; try { body = await readJSON(req); } catch(_) { return fail(res, 'Bad request'); }
      const { username, password } = body || {};
      if (!username || !password) return fail(res, 'Missing credentials');
      const users = loadUsers();
      const user  = users.find(u => u.username === username);
      if (!user || !verifyPwd(password, user.hash, user.salt)) {
        srvLog('warn', 'auth', `Failed login: "${username}"`, { ip });
        return fail(res, 'Invalid credentials', 401);
      }
      const token = createToken(user.username, user.role);
      srvLog('info', 'auth', `Login: ${username}`, { ip });
      return send(res, { token, user: { username: user.username, role: user.role } });
    }

    if (rawPath === '/api/auth/logout' && method === 'DELETE') {
      const auth  = req.headers.authorization || '';
      const token = auth.replace(/^Bearer\s+/i, '').trim();
      sessions.delete(token);
      return send(res, { ok: true });
    }

    if (rawPath === '/api/auth/me' && method === 'GET') {
      const sess = requireAuth(req, res, params); if (!sess) return;
      return send(res, { username: sess.username, role: sess.role });
    }

    // ── Log SSE stream ──────────────────────────────────────────────────────
    if (rawPath === '/api/logs/stream') {
      const sess = requireAuth(req, res, params); if (!sess) return;
      res.writeHead(200, {
        'Content-Type':  'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection':    'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // ── Logs CRUD ───────────────────────────────────────────────────────────
    if (rawPath === '/api/logs' && method === 'GET') {
      const sess = requireAuth(req, res, params); if (!sess) return;
      let logs    = logCache;
      const level  = params.get('level');
      const source = params.get('source');
      const search = params.get('search');
      const from   = params.get('from');
      const to     = params.get('to');
      const limit  = Math.min(parseInt(params.get('limit') || '200'), 1000);
      const offset = parseInt(params.get('offset') || '0');
      if (level  && level  !== 'all') logs = logs.filter(l => l.level  === level);
      if (source && source !== 'all') logs = logs.filter(l => l.source === source);
      if (search) {
        const q = search.toLowerCase();
        logs = logs.filter(l => l.msg.toLowerCase().includes(q) || (l.source||'').toLowerCase().includes(q));
      }
      if (from) logs = logs.filter(l => l.ts >= parseInt(from));
      if (to)   logs = logs.filter(l => l.ts <= parseInt(to));
      const total = logs.length;
      const page  = logs.slice().reverse().slice(offset, offset + limit);
      return send(res, { logs: page, total, offset, limit });
    }

    if (rawPath === '/api/logs' && method === 'POST') {
      const sess = requireAuth(req, res, params); if (!sess) return;
      let body; try { body = await readJSON(req); } catch(_) { return fail(res, 'Bad JSON'); }
      const { level, source, msg, meta } = body || {};
      if (!msg) return fail(res, 'msg is required');
      const entry = appendLog({ level: level||'info', source: source||'manual', msg: String(msg), meta, user: sess.username });
      return send(res, { id: entry.id }, 201);
    }

    if (rawPath === '/api/logs' && method === 'DELETE') {
      const sess = requireAuth(req, res, params); if (!sess) return;
      if (sess.role !== 'admin') return fail(res, 'Forbidden — admin only', 403);
      const ids = params.get('ids')?.split(',').filter(Boolean);
      if (ids && ids.length) {
        logCache = logCache.filter(l => !ids.includes(l.id));
      } else {
        logCache = [];
        fs.writeFileSync(LOGS_FILE, '');
      }
      fs.writeFileSync(LOGS_FILE, logCache.map(l => JSON.stringify(l)).join('\n') + (logCache.length ? '\n' : ''));
      srvLog('warn', 'admin', `Logs cleared by ${sess.username}`, { ip, count: ids?.length || 'all' });
      return send(res, { ok: true });
    }

    // ── Stats ───────────────────────────────────────────────────────────────
    if (rawPath === '/api/stats' && method === 'GET') {
      const sess = requireAuth(req, res, params); if (!sess) return;
      const h24 = Date.now() - 24*60*60*1000;
      const byLevel = {}, bySource = {};
      let recent24h = 0;
      for (const l of logCache) {
        byLevel[l.level]   = (byLevel[l.level]   || 0) + 1;
        bySource[l.source] = (bySource[l.source] || 0) + 1;
        if (l.ts >= h24) recent24h++;
      }
      return send(res, { total: logCache.length, byLevel, bySource, recent24h });
    }

    // ── Serve React build ───────────────────────────────────────────────────
    if (!rawPath.startsWith('/api')) {
      serveStatic(req, res, rawPath);
      return;
    }

    res.writeHead(404); res.end('Not Found');

  } catch(e) {
    console.error(e);
    if (!res.headersSent) { res.writeHead(500); res.end('Internal Server Error'); }
  }
});

// ── Boot ──────────────────────────────────────────────────────────────────────
loadLogs();
loadUsers();

// Seed some demo logs on first run (check before the server-start entry)
if (logCache.length === 0) {
  const demos = [
    { level:'info',  source:'server',  msg:'NAS Drive started on port 3000' },
    { level:'info',  source:'auth',    msg:'Login: admin', meta:{ip:'127.0.0.1'} },
    { level:'info',  source:'upload',  msg:'File uploaded: report.pdf', meta:{size:204800} },
    { level:'warn',  source:'server',  msg:'High memory usage detected', meta:{used:'82%'} },
    { level:'error', source:'upload',  msg:'Upload failed: disk full' },
    { level:'info',  source:'download',msg:'File downloaded: photo.jpg', meta:{size:4567890} },
    { level:'debug', source:'server',  msg:'File watcher triggered for report.pdf' },
    { level:'info',  source:'delete',  msg:'Deleted: old-backup.zip' },
  ];
  demos.forEach(d => appendLog(d));
}

srvLog('info', 'server', 'Log server started', { port: PORT });

server.listen(PORT, '0.0.0.0', () => {
  const ifaces = os.networkInterfaces();
  let ip = '127.0.0.1';
  for (const list of Object.values(ifaces))
    for (const i of list) if (i.family==='IPv4' && !i.internal) { ip=i.address; break; }

  console.log('\n  \uD83D\uDCCB Log Manager — API Server');
  console.log('  \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  console.log('  API:      http://localhost:' + PORT + '/api');
  console.log('  Network:  http://' + ip + ':' + PORT);
  console.log('  Creds:    admin / admin123  (users.json)');
  console.log('  \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');
  console.log('  Dev UI:   cd client && npm run dev');
  console.log('  Prod UI:  cd client && npm run build\n');
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} in use. Try: LOG_PORT=3002 node log-server.js\n`);
  else console.error(e);
  process.exit(1);
});
