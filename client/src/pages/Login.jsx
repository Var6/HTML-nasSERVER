import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext.jsx';

export default function Login() {
  const { login }           = useAuth();
  const navigate            = useNavigate();
  const [username, setUser] = useState('');
  const [password, setPwd]  = useState('');
  const [showPwd,  setShow] = useState(false);
  const [loading,  setLoad] = useState(false);
  const [error,    setErr]  = useState('');

  async function submit(e) {
    e.preventDefault();
    setErr(''); setLoad(true);
    try {
      await login(username, password);
      navigate('/');
    } catch(err) {
      setErr(err.message);
    } finally {
      setLoad(false);
    }
  }

  return (
    <div className="login-bg">
      <div className="login-card">
        <div className="login-logo">
          <span className="login-icon">📋</span>
          <h1>Log Manager</h1>
          <p>Sign in to your account</p>
        </div>

        {error && <div className="err-banner" role="alert">{error}</div>}

        <form onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="u">Username</label>
            <input
              id="u"
              className="inp"
              type="text"
              value={username}
              onChange={e => setUser(e.target.value)}
              autoFocus
              autoComplete="username"
              required
              placeholder="admin"
            />
          </div>

          <div className="field">
            <label htmlFor="p">Password</label>
            <div className="pwd-wrap">
              <input
                id="p"
                className="inp"
                type={showPwd ? 'text' : 'password'}
                value={password}
                onChange={e => setPwd(e.target.value)}
                autoComplete="current-password"
                required
                placeholder="••••••••"
              />
              <button
                type="button"
                className="pwd-eye"
                onClick={() => setShow(v => !v)}
                aria-label={showPwd ? 'Hide password' : 'Show password'}
              >
                {showPwd ? '🙈' : '👁'}
              </button>
            </div>
          </div>

          <button className="btn-login" type="submit" disabled={loading}>
            {loading
              ? <><span className="spin" /> Signing in…</>
              : 'Sign In'}
          </button>
        </form>

        <p className="login-hint">Default credentials: <code>admin</code> / <code>admin123</code></p>
      </div>
    </div>
  );
}
