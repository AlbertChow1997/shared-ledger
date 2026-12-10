import { useEffect, useState } from 'react';
import { api, auth } from './api';
import { AuthScreen } from './components/AuthScreen';
import { HomeScreen } from './components/HomeScreen';
import type { Me } from './types';

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    auth.onExpired(() => {
      auth.clear();
      setMe(null);
      setNotice('Your session ended. Sign in again.');
    });
  }, []);

  async function signOut() {
    try {
      await api.logout();
    } finally {
      auth.clear();
      setMe(null);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>
            €
          </span>
          Shared Ledger
        </div>
        {me && (
          <div className="who">
            <span>{me.displayName}</span>
            <button className="link" onClick={signOut}>
              Sign out
            </button>
          </div>
        )}
      </header>
      <main>
        {me ? (
          <HomeScreen me={me} onMeChange={setMe} />
        ) : (
          <AuthScreen
            notice={notice}
            onSignedIn={(user) => {
              setNotice(null);
              setMe(user);
            }}
          />
        )}
      </main>
    </div>
  );
}
