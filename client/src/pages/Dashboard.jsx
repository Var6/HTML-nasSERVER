import { useState, useEffect, useRef, useCallback, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext.jsx';
import * as api from '../api.js';

// ── Constants ─────────────────────────────────────────────────────────────────
const LEVELS = {
  error:   { color: '#ef4444', dim: 'rgba(239,68,68,.13)',   label: 'ERROR'   },
  warn:    { color: '#f59e0b', dim: 'rgba(245,158,11,.13)',  label: 'WARN'    },
  info:    { color: '#3b82f6', dim: 'rgba(59,130,246,.13)',  label: 'INFO'    },
  debug:   { color: '#6b7280', dim: 'rgba(107,114,128,.13)', label: 'DEBUG'   },
  success: { color: '#22c55e', dim: 'rgba(34,197,94,.13)',   label: 'SUCCESS' },
};
const LEVEL_ORDER = ['error', 'warn', 'info', 'debug', 'success'];

// ── Small components ──────────────────────────────────────────────────────────
function Badge({ level }) {
  const c = LEVELS[level] || LEVELS.info;
  return (
    <span style={{
      background: c.dim, color: c.color,
      padding: '2px 7px', borderRadius: '999px',
      fontSize: '.7rem', fontWeight: 700, letterSpacing: '.04em',
      border: `1px solid ${c.color}44`, whiteSpace: 'nowrap',
    }}>
      {c.label}
    </span>
  );
}

function fmt(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function fmtFull(ts) { return new Date(ts).toLocaleString(); }
function ago(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60)    return s + 's ago';
  if (s < 3600)  return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

// ── Add-log modal ─────────────────────────────────────────────────────────────
function AddModal({ onClose, onAdded }) {
  const [form, set]  = useState({ level: 'info', source: 'manual', msg: '', meta: '' });
  const [err, setErr]= useState('');

  async function submit(e) {
    e.preventDefault(); setErr('');
    try {
      let meta;
      if (form.meta.trim()) { try { meta = JSON.parse(form.meta); } catch { setErr('Meta must be valid JSON'); return; } }
      await api.addLog({ level: form.level, source: form.source, msg: form.msg, meta });
      onAdded();
      onClose();
    } catch(ex) { setErr(ex.message); }
  }

  return (
    <div className="overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="modal-hdr">
          <h2>Add Log Entry</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        {err && <div className="err-banner" style={{ margin: '.5rem 1rem 0' }}>{err}</div>}
        <form className="modal-body" onSubmit={submit}>
          <div className="row2">
            <div className="field">
              <label>Level</label>
              <select className="sel" value={form.level} onChange={e => set(p => ({ ...p, level: e.target.value }))}>
                {LEVEL_ORDER.map(l => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Source</label>
              <input className="inp" value={form.source} onChange={e => set(p => ({ ...p, source: e.target.value }))} placeholder="server, api, client…" />
            </div>
          </div>
          <div className="field">
            <label>Message *</label>
            <textarea className="inp ta" rows={3} required value={form.msg} onChange={e => set(p => ({ ...p, msg: e.target.value }))} placeholder="Log message…" />
          </div>
          <div className="field">
            <label>Meta <span style={{ color: 'var(--mu)', fontWeight: 400 }}>(JSON, optional)</span></label>
            <textarea className="inp ta mono" rows={2} value={form.meta} onChange={e => set(p => ({ ...p, meta: e.target.value }))} placeholder='{"key": "value"}' />
          </div>
          <div className="modal-foot">
            <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn primary">Add Entry</button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Main dashboard ────────────────────────────────────────────────────────────
export default function Dashboard() {
  const { token, user, logout } = useAuth();
  const navigate = useNavigate();

  const [logs,    setLogs]    = useState([]);
  const [stats,   setStats]   = useState(null);
  const [total,   setTotal]   = useState(0);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState('');
  const [live,    setLive]    = useState(true);
  const [expanded,setExp]     = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [newCount,setNew]     = useState(0); // flash count for live entries

  const [filters, setFilters] = useState({
    level: 'all', source: 'all', search: '', limit: 150, offset: 0,
  });

  // refs so SSE handler always sees current values without re-subscribing
  const filtersRef = useRef(filters);
  const liveRef    = useRef(live);
  useEffect(() => { filtersRef.current = filters; }, [filters]);
  useEffect(() => { liveRef.current    = live;    }, [live]);

  // ── Data loading ────────────────────────────────────────────────────────────
  const loadLogs = useCallback(async (f, append = false) => {
    setLoading(true); setError('');
    try {
      const p = {};
      if (f.level  !== 'all') p.level  = f.level;
      if (f.source !== 'all') p.source = f.source;
      if (f.search)           p.search = f.search;
      p.limit  = f.limit  || 150;
      p.offset = f.offset || 0;
      const d = await api.getLogs(p);
      setTotal(d.total);
      setLogs(prev => append ? [...prev, ...d.logs] : d.logs);
    } catch(e) { setError(e.message); }
    finally    { setLoading(false); }
  }, []);

  const loadStats = useCallback(async () => {
    try { setStats(await api.getStats()); } catch(_) {}
  }, []);

  useEffect(() => {
    loadLogs(filters);
    loadStats();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Filters ─────────────────────────────────────────────────────────────────
  const searchTimer = useRef(null);

  function setFilter(key, val) {
    const f = { ...filters, [key]: val, offset: 0 };
    setFilters(f);
    if (key === 'search') {
      clearTimeout(searchTimer.current);
      searchTimer.current = setTimeout(() => loadLogs(f), 350);
    } else {
      loadLogs(f);
    }
  }

  // ── SSE live feed ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (!live || !token) return;
    const es = new EventSource(`/api/logs/stream?token=${encodeURIComponent(token)}`);
    es.onmessage = e => {
      try {
        const entry = JSON.parse(e.data);
        const f     = filtersRef.current;
        const match =
          (f.level  === 'all' || f.level  === entry.level) &&
          (f.source === 'all' || f.source === entry.source) &&
          (!f.search || entry.msg.toLowerCase().includes(f.search.toLowerCase()));
        if (match) {
          entry._new = true;
          setLogs(prev => [entry, ...prev.slice(0, 499)]);
          setNew(n => n + 1);
          setTimeout(() => setNew(n => Math.max(0, n - 1)), 800);
        }
        setStats(prev => prev ? {
          ...prev,
          total:     prev.total + 1,
          byLevel:   { ...prev.byLevel,  [entry.level]:  (prev.byLevel[entry.level]  || 0) + 1 },
          bySource:  { ...prev.bySource, [entry.source]: (prev.bySource[entry.source]|| 0) + 1 },
          recent24h: prev.recent24h + 1,
        } : prev);
      } catch(_) {}
    };
    return () => es.close();
  }, [live, token]);

  // ── Actions ─────────────────────────────────────────────────────────────────
  async function handleLogout() { await logout(); navigate('/login'); }

  async function deleteOne(id, e) {
    e.stopPropagation();
    try {
      await api.deleteLogs({ ids: id });
      setLogs(prev => prev.filter(l => l.id !== id));
      setTotal(t => t - 1);
      loadStats();
    } catch(ex) { alert(ex.message); }
  }

  async function clearAll() {
    if (!confirm('Delete ALL logs permanently?')) return;
    try {
      await api.deleteLogs({});
      setLogs([]); setTotal(0); loadStats();
    } catch(ex) { alert(ex.message); }
  }

  function exportJSON() {
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' });
    const a    = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob),
      download: `logs-${Date.now()}.json`,
    });
    a.click(); URL.revokeObjectURL(a.href);
  }

  function exportCSV() {
    const cols  = ['id','ts','level','source','msg'];
    const rows  = logs.map(l => cols.map(c => JSON.stringify(l[c] ?? '')).join(','));
    const blob  = new Blob([cols.join(',') + '\n' + rows.join('\n')], { type: 'text/csv' });
    const a     = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob),
      download: `logs-${Date.now()}.csv`,
    });
    a.click(); URL.revokeObjectURL(a.href);
  }

  function loadMore() {
    const f = { ...filters, offset: logs.length };
    setFilters(f);
    loadLogs(f, true);
  }

  // ── Active filters ───────────────────────────────────────────────────────────
  const hasFilters = filters.level !== 'all' || filters.source !== 'all' || filters.search;
  const allSources = [...new Set([
    ...logs.map(l => l.source),
    ...Object.keys(stats?.bySource || {}),
  ])].filter(Boolean).sort();

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div className="dash">

      {/* ── Navbar ─────────────────────────────────────────────────────────── */}
      <nav className="navbar">
        <div className="nav-brand">
          <span>📋</span> Log Manager
        </div>

        <div className="nav-mid">
          {newCount > 0 && (
            <span className="new-pill">+{newCount} new</span>
          )}
        </div>

        <div className="nav-right">
          <button
            className={`live-toggle ${live ? 'on' : 'off'}`}
            onClick={() => setLive(v => !v)}
            title={live ? 'Pause live feed' : 'Resume live feed'}
          >
            <span className={`dot ${live ? 'pulse' : ''}`} />
            {live ? 'Live' : 'Paused'}
          </button>
          <span className="nav-user">👤 {user?.username}</span>
          <button className="btn ghost sm" onClick={handleLogout}>Sign out</button>
        </div>
      </nav>

      {/* ── Stats row ───────────────────────────────────────────────────────── */}
      {stats && (
        <div className="stats-row">
          <div className="stat-card" onClick={() => setFilter('level', 'all')}>
            <div className="stat-n">{stats.total.toLocaleString()}</div>
            <div className="stat-l">Total</div>
          </div>
          {LEVEL_ORDER.map(lv => {
            const cfg   = LEVELS[lv];
            const count = stats.byLevel[lv] || 0;
            const sel   = filters.level === lv;
            return (
              <div
                key={lv}
                className={`stat-card clickable ${sel ? 'sel' : ''}`}
                style={{ '--lc': cfg.color }}
                onClick={() => setFilter('level', sel ? 'all' : lv)}
                title={`Filter by ${lv}`}
              >
                <div className="stat-n" style={{ color: cfg.color }}>{count.toLocaleString()}</div>
                <div className="stat-l">{cfg.label}</div>
              </div>
            );
          })}
          <div className="stat-card">
            <div className="stat-n" style={{ color: '#a78bfa' }}>{stats.recent24h.toLocaleString()}</div>
            <div className="stat-l">Last 24h</div>
          </div>
          {/* Source mini-bars */}
          {Object.keys(stats.bySource).length > 0 && (
            <div className="source-bars">
              <div className="sb-title">By source</div>
              {Object.entries(stats.bySource)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 6)
                .map(([src, n]) => (
                  <div key={src} className="sb-row" onClick={() => setFilter('source', filters.source === src ? 'all' : src)} style={{ cursor: 'pointer' }}>
                    <span className="sb-name">{src}</span>
                    <div className="sb-bar">
                      <div className="sb-fill" style={{ width: (n / stats.total * 100).toFixed(1) + '%' }} />
                    </div>
                    <span className="sb-count">{n}</span>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {/* ── Toolbar ──────────────────────────────────────────────────────────── */}
      <div className="toolbar">
        <div className="search-box">
          <span className="search-ic">🔍</span>
          <input
            className="search-inp"
            placeholder="Search messages or sources…"
            value={filters.search}
            onChange={e => setFilter('search', e.target.value)}
          />
          {filters.search && (
            <button className="search-clr" onClick={() => setFilter('search', '')}>✕</button>
          )}
        </div>

        <select className="sel" value={filters.source} onChange={e => setFilter('source', e.target.value)}>
          <option value="all">All sources</option>
          {allSources.map(s => <option key={s} value={s}>{s}</option>)}
        </select>

        <div className="spacer" />

        <button className="btn" onClick={() => { setShowAdd(true); }}>＋ Add</button>

        <div className="dropdown-wrap">
          <button className="btn">⬇ Export ▾</button>
          <div className="dropdown">
            <button onClick={exportJSON}>JSON</button>
            <button onClick={exportCSV}>CSV</button>
          </div>
        </div>

        <button className="btn" onClick={() => { loadLogs(filters); loadStats(); }} title="Refresh">↺</button>

        {user?.role === 'admin' && (
          <button className="btn danger" onClick={clearAll}>🗑 Clear all</button>
        )}
      </div>

      {/* ── Active-filter chips ──────────────────────────────────────────────── */}
      {hasFilters && (
        <div className="chip-bar">
          {filters.level !== 'all' && (
            <span className="chip" style={{ '--cc': LEVELS[filters.level]?.color || '#6366f1' }}>
              Level: {filters.level}
              <button onClick={() => setFilter('level', 'all')}>✕</button>
            </span>
          )}
          {filters.source !== 'all' && (
            <span className="chip">
              Source: {filters.source}
              <button onClick={() => setFilter('source', 'all')}>✕</button>
            </span>
          )}
          {filters.search && (
            <span className="chip">
              "{filters.search}"
              <button onClick={() => setFilter('search', '')}>✕</button>
            </span>
          )}
          <button className="chip-clr" onClick={() => {
            const f = { ...filters, level:'all', source:'all', search:'', offset:0 };
            setFilters(f); loadLogs(f);
          }}>
            Clear all
          </button>
        </div>
      )}

      {/* ── Log table ────────────────────────────────────────────────────────── */}
      <div className="log-wrap">
        {error && <div className="err-banner">{error}</div>}

        {loading && !logs.length && (
          <div className="placeholder">
            <span className="spin lg" /> Loading logs…
          </div>
        )}
        {!loading && !logs.length && (
          <div className="placeholder">No logs match your filters.</div>
        )}

        {logs.length > 0 && (
          <table className="log-tbl">
            <thead>
              <tr>
                <th className="c-time">Time</th>
                <th className="c-lvl">Level</th>
                <th className="c-src">Source</th>
                <th className="c-msg">Message</th>
                <th className="c-act" />
              </tr>
            </thead>
            <tbody>
              {logs.map(log => (
                <Fragment key={log.id}>
                  <tr
                    className={`log-row lv-${log.level}${expanded === log.id ? ' open' : ''}${log._new ? ' flash' : ''}`}
                    onClick={() => setExp(id => id === log.id ? null : log.id)}
                  >
                    <td className="c-time" title={fmtFull(log.ts)}>
                      {fmt(log.ts)}
                      <small>{ago(log.ts)}</small>
                    </td>
                    <td className="c-lvl"><Badge level={log.level} /></td>
                    <td className="c-src"><span className="src-tag">{log.source}</span></td>
                    <td className="c-msg">{log.msg}</td>
                    <td className="c-act">
                      {user?.role === 'admin' && (
                        <button
                          className="row-del"
                          title="Delete"
                          onClick={e => deleteOne(log.id, e)}
                        >🗑</button>
                      )}
                    </td>
                  </tr>

                  {expanded === log.id && (
                    <tr className="detail-tr">
                      <td colSpan={5}>
                        <div className="detail">
                          <div className="detail-grid">
                            <div><span className="dk">ID</span><code>{log.id}</code></div>
                            <div><span className="dk">Timestamp</span><code>{fmtFull(log.ts)}</code></div>
                            <div><span className="dk">Level</span><code>{log.level}</code></div>
                            <div><span className="dk">Source</span><code>{log.source}</code></div>
                            {log.user && <div><span className="dk">User</span><code>{log.user}</code></div>}
                            {log.meta?.ip && <div><span className="dk">IP</span><code>{log.meta.ip}</code></div>}
                          </div>
                          <p className="detail-msg">{log.msg}</p>
                          {log.meta && (
                            <pre className="detail-meta">{JSON.stringify(log.meta, null, 2)}</pre>
                          )}
                          <button
                            className="copy-btn"
                            onClick={() => navigator.clipboard?.writeText(JSON.stringify(log, null, 2))}
                          >
                            Copy JSON
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}

        {logs.length < total && !loading && (
          <div className="load-more">
            <button className="btn" onClick={loadMore}>
              Load more ({(total - logs.length).toLocaleString()} remaining)
            </button>
          </div>
        )}
        {loading && logs.length > 0 && (
          <div className="placeholder sm"><span className="spin" /> Loading…</div>
        )}
      </div>

      {/* ── Status bar ───────────────────────────────────────────────────────── */}
      <div className="status-bar">
        <span>{total.toLocaleString()} total · showing {logs.length}</span>
        <span className="sb-sep" />
        <span style={{ color: live ? '#22c55e' : 'var(--mu)' }}>
          {live ? '● Live' : '○ Paused'}
        </span>
      </div>

      {/* ── Add modal ────────────────────────────────────────────────────────── */}
      {showAdd && (
        <AddModal
          onClose={() => setShowAdd(false)}
          onAdded={() => { loadLogs(filters); loadStats(); }}
        />
      )}
    </div>
  );
}
