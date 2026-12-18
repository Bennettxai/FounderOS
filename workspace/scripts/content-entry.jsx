// Compiled as the calendar's src/main.jsx. Never fall back to its development-only local owner.
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { loadFounderOsFonts } from '../../../remotion/src/brands/founderos/fonts';
import './app.css';
import './glass.css';

loadFounderOsFonts();

// Applies to the embedded calendar's own relative requests only.
const transport = window.fetch.bind(window);
window.fetch = (input, init) => {
  if (init?.method !== 'POST' || typeof input !== 'string' || !/^\/(api\/(state|social)|__auth|__logout)$/.test(input)) return transport(input, init);
  const headers = new Headers(init.headers);
  headers.set('x-calendar-client', 'desktop');
  return transport(input, { ...init, headers });
};

function DesktopCalendar() {
  const [view, setView] = useState({ busy: true });
  const [offline, setOffline] = useState(!navigator.onLine);
  async function load() {
    setView({ busy: true });
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (res.status === 401) return setView({ login: true });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!data?.me?.id || !data.state || !Array.isArray(data.state.added)) throw new Error();
      const { App } = await import('./App.jsx');
      setView({ App, data });
    } catch {
      setView({ error: 'Can’t reach your team calendar. Reconnect and retry to edit shared content.' });
    }
  }
  async function signIn(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = new URLSearchParams(new FormData(form));
    form.reset();
    setView({ busy: true });
    try {
      const res = await fetch('/__auth', { method: 'POST', body });
      if (res.ok) return load();
      if (res.status === 401) return setView({ login: true, error: 'Check your calendar password.' });
      if (res.status === 429) return setView({ error: 'Too many tries. Wait 15 minutes before signing in again.' });
    } catch { /* Offer a manual retry without retaining the password. */ }
    setView({ error: 'Sign-in unavailable. Check your connection and retry.' });
  }
  useEffect(() => {
    void load();
    const connectivity = () => setOffline(!navigator.onLine);
    async function signOut(event) {
      if (!event.target.closest('a[href="/__logout"]')) return;
      event.preventDefault();
      setView({ busy: true });
      try {
        if ((await fetch('/__logout', { method: 'POST' })).ok) return setView({ login: true });
      } catch { /* Keep the editor hidden until the session is checked. */ }
      setView({ error: 'Could not confirm sign-out. Reconnect and retry.' });
    }
    window.addEventListener('online', connectivity);
    window.addEventListener('offline', connectivity);
    document.addEventListener('click', signOut);
    return () => {
      window.removeEventListener('online', connectivity);
      window.removeEventListener('offline', connectivity);
      document.removeEventListener('click', signOut);
    };
  }, []);

  if (view.App) return <>
    {offline && <div role="alert" style={{ padding: 12, background: 'Canvas', color: 'CanvasText' }}>Offline. Editing is paused until the team calendar reconnects.</div>}
    <div inert={offline ? '' : undefined}><view.App initial={{ data: view.data }} /></div>
  </>;

  return (
    <main className="content-access">
      <section>
        <img src="/assets/founderos-logo.png" alt="FounderOS" width="132" />
        <h1>Content OS</h1>
        <p role="status">{view.error || (view.busy ? 'Connecting to the team calendar…' : 'Sign in once on this Mac. Your edits sync to the calendar your team uses online.')}</p>
        {view.login && <form data-content-login onSubmit={signIn}>
          <label htmlFor="content-password">Calendar password</label>
          <input id="content-password" name="password" type="password" autoComplete="current-password" required />
          <button>Sign in</button>
        </form>}
        {!view.login && !view.busy && <button onClick={load}>Retry</button>}
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<DesktopCalendar />);
