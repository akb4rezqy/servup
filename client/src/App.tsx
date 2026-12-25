import { useCallback, useEffect, useRef, useState } from 'react';
import { api, setUnauthorizedHandler } from './api';
import { CopilotPanel } from './components/CopilotPanel';
import { requestLeave } from './components/formpage';
import {
  ActivityIcon,
  ArrowLeftIcon,
  GearIcon,
  ListIcon,
  LogoMark,
  LogoutIcon,
  MenuIcon,
  MoonIcon,
  ServerIcon,
  SparkIcon,
  SunIcon,
} from './components/icons';
import { AuthSkeleton } from './components/skeleton';
import { ErrorState } from './components/ui';
import { errorMessage } from './format';
import { SERVER_TAB_GROUPS } from './serverTabs';
import type { ServerTab } from './serverTabs';
import { Audit } from './views/Audit';
import { Auth } from './views/Auth';
import { Fleet } from './views/Fleet';
import { ServerDetail } from './views/ServerDetail';
import { Settings } from './views/Settings';
import { Uptime } from './views/Uptime';

type Theme = 'dark' | 'light';
type View = 'fleet' | 'uptime' | 'audit' | 'settings' | 'detail';

const VIEW_TITLES: Record<View, string> = {
  fleet: 'Servers',
  uptime: 'Website uptime',
  audit: 'Audit log',
  settings: 'Settings',
  detail: 'Server',
};

function initialTheme(): Theme {
  try {
    return localStorage.getItem('fleetdeck-theme') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [auth, setAuth] = useState<{ setupRequired: boolean; authenticated: boolean } | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [view, setView] = useState<View>('fleet');
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [serverName, setServerName] = useState<string | null>(null);
  const [serverTab, setServerTab] = useState<ServerTab>('Overview');
  const [navOpen, setNavOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const copilotToggleRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!navOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navOpen]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('fleetdeck-theme', theme);
    } catch {
      // Private browsing can block storage; the theme still applies for this session.
    }
  }, [theme]);

  const checkAuth = useCallback(async () => {
    try {
      const status = await api.authStatus();
      setAuth(status);
      setAuthError(null);
    } catch (err) {
      setAuthError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuth({ setupRequired: false, authenticated: false });
      setView('fleet');
      setSelectedServerId(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  async function handleLogout() {
    // An open form page with unsaved changes confirms before we leave.
    requestLeave(() => void doLogout());
  }

  async function doLogout() {
    try {
      await api.logout();
    } catch {
      // Drop to the login screen even if the request fails.
    }
    setAuth({ setupRequired: false, authenticated: false });
    setView('fleet');
    setSelectedServerId(null);
  }

  if (auth === null) {
    return (
      <main className="auth-page">
        {authError ? (
          <ErrorState message={authError} onRetry={() => void checkAuth()} />
        ) : (
          <AuthSkeleton />
        )}
      </main>
    );
  }

  if (!auth.authenticated) {
    return (
      <Auth
        setupRequired={auth.setupRequired}
        onAuthenticated={() => {
          setAuth({ setupRequired: false, authenticated: true });
          setView('fleet');
        }}
      />
    );
  }

  const navItems = [
    { view: 'fleet' as View, label: 'Servers', icon: <ServerIcon /> },
    { view: 'uptime' as View, label: 'Uptime', icon: <ActivityIcon /> },
    { view: 'audit' as View, label: 'Audit', icon: <ListIcon /> },
    { view: 'settings' as View, label: 'Settings', icon: <GearIcon /> },
  ];

  const inServer = view === 'detail' && selectedServerId !== null;

  function openTab(next: ServerTab) {
    setNavOpen(false);
    requestLeave(() => {
      setServerTab(next);
      window.scrollTo(0, 0);
    });
  }

  function closeCopilot() {
    setCopilotOpen(false);
    copilotToggleRef.current?.focus({ preventScroll: true });
  }

  function goTo(next: View) {
    setNavOpen(false);
    // An open form page with unsaved changes confirms before we leave.
    requestLeave(() => {
      setView(next);
      if (next !== 'detail') setSelectedServerId(null);
    });
  }

  return (
    <div className={`app-shell${inServer && copilotOpen ? ' app-shell-copilot' : ''}`}>
      {navOpen ? (
        <div
          className="drawer-backdrop nav-backdrop"
          role="presentation"
          onClick={() => setNavOpen(false)}
        />
      ) : null}
      <aside id="sidebar" className={`sidebar${navOpen ? ' sidebar-open' : ''}`}>
        <div className="brand">
          <LogoMark size={22} />
          <span>Servup</span>
        </div>
        {inServer ? (
          <nav className="server-nav" aria-label="Server sections">
            <button type="button" className="nav-item nav-back" onClick={() => goTo('fleet')}>
              <ArrowLeftIcon />
              All servers
            </button>
            <p className="server-nav-name" title={serverName ?? undefined}>
              {serverName ?? 'Loading…'}
            </p>
            {SERVER_TAB_GROUPS.map((group) => (
              <div key={group.label} className="nav-group" role="group" aria-label={group.label}>
                <p className="nav-group-label">{group.label}</p>
                {group.tabs.map((item) => (
                  <button
                    key={item.name}
                    type="button"
                    className={`nav-item${serverTab === item.name ? ' nav-item-active' : ''}`}
                    aria-current={serverTab === item.name ? 'page' : undefined}
                    onClick={() => openTab(item.name)}
                  >
                    {item.icon}
                    {item.name}
                  </button>
                ))}
              </div>
            ))}
          </nav>
        ) : null}
        <nav className={`sidebar-nav${inServer ? ' sidebar-nav-foot' : ''}`} aria-label="Main">
          {navItems.filter((item) => !inServer || !['fleet', 'uptime'].includes(item.view)).map((item) => (
            <button
              key={item.view}
              type="button"
              className={`nav-item${view === item.view ? ' nav-item-active' : ''}`}
              onClick={() => goTo(item.view)}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-title">
            {inServer ? (
              <button
                type="button"
                className="btn btn-icon nav-toggle"
                aria-label="Open server menu"
                aria-expanded={navOpen}
                aria-controls="sidebar"
                onClick={() => setNavOpen(true)}
              >
                <MenuIcon />
              </button>
            ) : null}
            <h1>{inServer ? serverTab : VIEW_TITLES[view]}</h1>
          </div>
          <div className="topbar-actions">
            {inServer ? (
              <button
                ref={copilotToggleRef}
                type="button"
                className="btn copilot-toggle"
                aria-label="Copilot"
                aria-expanded={copilotOpen}
                aria-controls="copilot-panel"
                onClick={() => (copilotOpen ? closeCopilot() : setCopilotOpen(true))}
              >
                <SparkIcon size={16} />
                <span className="copilot-toggle-label">Copilot</span>
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-icon"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>
            <button type="button" className="btn" onClick={() => void handleLogout()}>
              <LogoutIcon />
              <span className="logout-label">Log out</span>
            </button>
          </div>
        </header>

        <main className="content">
          {/* Keyed by view so the enter animation runs on navigation only,
              never on data refresh inside a view. */}
          <div
            key={view === 'detail' ? `detail-${selectedServerId}` : view}
            className="view-enter"
          >
            {view === 'fleet' ? (
              <Fleet
                onOpenServer={(serverId) => {
                  setSelectedServerId(serverId);
                  setServerName(null);
                  setServerTab('Overview');
                  setView('detail');
                }}
              />
            ) : null}
            {view === 'detail' && selectedServerId ? (
              <ServerDetail
                serverId={selectedServerId}
                theme={theme}
                tab={serverTab}
                onServerName={setServerName}
              />
            ) : null}
            {view === 'uptime' ? <Uptime /> : null}
            {view === 'audit' ? <Audit /> : null}
            {view === 'settings' ? (
              <Settings
                theme={theme}
                onThemeChange={setTheme}
                onLogout={() => {
                  setAuth({ setupRequired: false, authenticated: false });
                  setView('fleet');
                  setSelectedServerId(null);
                }}
              />
            ) : null}
          </div>
        </main>
      </div>

      {inServer && selectedServerId ? (
        <CopilotPanel
          key={selectedServerId}
          serverId={selectedServerId}
          serverName={serverName}
          open={copilotOpen}
          onClose={closeCopilot}
        />
      ) : null}

      <nav className="bottom-nav" aria-label="Main">
        {navItems.map((item) => (
          <button
            key={item.view}
            type="button"
            className={`bottom-nav-item${view === item.view || (view === 'detail' && item.view === 'fleet') ? ' bottom-nav-item-active' : ''}`}
            onClick={() => goTo(item.view)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
