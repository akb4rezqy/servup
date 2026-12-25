import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { RefreshIcon } from './icons';

type ConnectionState = 'connecting' | 'connected' | 'closed' | 'error';

const STATE_LABEL: Record<ConnectionState, string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  closed: 'Disconnected',
  error: 'Connection error',
};

function terminalTheme(theme: 'dark' | 'light') {
  return theme === 'dark'
    ? { background: '#0a0a0a', foreground: '#ededed', cursor: '#ededed' }
    : { background: '#ffffff', foreground: '#171717', cursor: '#171717' };
}

interface TerminalProps {
  serverId: string;
  theme: 'dark' | 'light';
}

export function Terminal({ serverId, theme }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const [state, setState] = useState<ConnectionState>('connecting');
  const [sessionNonce, setSessionNonce] = useState(0);
  // Read the theme at connect time without reconnecting on every toggle.
  const themeRef = useRef(theme);
  themeRef.current = theme;

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = terminalTheme(theme);
    }
  }, [theme]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new XTerm({
      cursorBlink: true,
      fontFamily: "'Geist Mono Variable', ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: 13,
      theme: terminalTheme(themeRef.current),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    fit.fit();
    termRef.current = term;

    setState('connecting');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws/terminal/${encodeURIComponent(serverId)}?cols=${term.cols}&rows=${term.rows}`;
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';

    socket.onopen = () => {
      setState('connected');
      term.focus();
    };
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') {
        term.write(event.data);
      } else if (event.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(event.data));
      }
    };
    socket.onerror = () => setState('error');
    socket.onclose = () => {
      setState((current) => (current === 'error' ? current : 'closed'));
    };

    const inputSubscription = term.onData((data) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'input', data }));
      }
    });

    // The remote PTY must follow the local grid, or full-screen programs
    // draw at the wrong size after a window or orientation change.
    const resizeObserver = new ResizeObserver(() => {
      fit.fit();
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      inputSubscription.dispose();
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      socket.close();
      term.dispose();
      termRef.current = null;
    };
  }, [serverId, sessionNonce]);

  return (
    <div className="terminal-panel">
      <div className="terminal-bar">
        <span className={`terminal-state terminal-state-${state}`}>
          <span className="badge-dot" aria-hidden="true" />
          {STATE_LABEL[state]}
        </span>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => setSessionNonce((nonce) => nonce + 1)}
        >
          <RefreshIcon />
          Reconnect
        </button>
      </div>
      <div className="terminal-container" ref={containerRef} />
    </div>
  );
}
