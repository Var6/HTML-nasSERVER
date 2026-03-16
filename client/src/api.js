const BASE = '';

function token() { return localStorage.getItem('log_token') || ''; }

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type':  'application/json',
      'Authorization': token() ? `Bearer ${token()}` : '',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export const login      = (username, password) => req('POST', '/api/auth/login', { username, password });
export const logout     = ()                   => req('DELETE', '/api/auth/logout');
export const me         = ()                   => req('GET',  '/api/auth/me');
export const getLogs    = (p = {})             => req('GET',  '/api/logs?' + new URLSearchParams(p));
export const addLog     = (entry)              => req('POST', '/api/logs', entry);
export const deleteLogs = (p = {})             => req('DELETE', '/api/logs?' + new URLSearchParams(p));
export const getStats   = ()                   => req('GET',  '/api/stats');
