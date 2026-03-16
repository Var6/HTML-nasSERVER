import { createContext, useContext, useState, useCallback } from 'react';
import * as api from './api.js';

const Ctx = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => localStorage.getItem('log_token'));
  const [user,  setUser]  = useState(() => {
    try { return JSON.parse(localStorage.getItem('log_user')); } catch { return null; }
  });

  const login = useCallback(async (username, password) => {
    const data = await api.login(username, password);
    localStorage.setItem('log_token', data.token);
    localStorage.setItem('log_user',  JSON.stringify(data.user));
    setToken(data.token);
    setUser(data.user);
  }, []);

  const logout = useCallback(async () => {
    try { await api.logout(); } catch(_) {}
    localStorage.removeItem('log_token');
    localStorage.removeItem('log_user');
    setToken(null);
    setUser(null);
  }, []);

  return (
    <Ctx.Provider value={{ token, user, login, logout }}>
      {children}
    </Ctx.Provider>
  );
}

export const useAuth = () => useContext(Ctx);
