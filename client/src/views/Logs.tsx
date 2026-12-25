import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { LogSkeleton } from '../components/skeleton';
import { EmptyState } from '../components/ui';
import { errorMessage } from '../format';

type LogSource = 'journal' | 'file';
type LiveState = 'idle' | 'connecting' | 'live' | 'closed' | 'error';

const MAX_LIVE_LINES = 1000;

const LIVE_LABEL: Record<LiveState, string> = {
  idle: 'Live tail off',
  connecting: 'Connecting live tail…',
  live: 'Live tail running',
  closed: 'Live tail stopped',
  error: 'Live tail error',
};

export function Logs({ serverId }: { serverId: string }) {
  const [source, setSource] = useState<LogSource>('journal');
  const [unit, setUnit] = useState('');
  const [path, setPath] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [liveState, setLiveState] = useState<LiveState>('idle');
  const [liveLines, setLiveLines] = useState<string[]>([]);
  const socketRef = useRef<WebSocket | null>(null);
  const partialLineRef = useRef('');
  const outputRef = useRef<HTMLPreElement | null>(null);
  const live = liveState === 'connecting' || liveState === 'live';

  function stopLive(sendStop = true) {
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (sendStop && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'stop' }));
      }
      socket.close();
    }
    setLiveState((current) => (current === 'idle' ? current : 'closed'));
  }

  // Leaving the tab unmounts this view; the SSH tail must not outlive it.
  useEffect(() => {
    return () => {
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'stop' }));
        }
        socket.close();
      }
    };
  }, []);

  useEffect(() => {
    const output = outputRef.current;
    if (output) output.scrollTop = output.scrollHeight;
  }, [liveLines]);

  function validateSource(): boolean {
    if (source === 'journal' && !unit.trim()) {
      setError('Enter a systemd unit, for example nginx.service.');
      return false;
    }
    if (source === 'file' && !path.trim().startsWith('/')) {
      setError('Enter an absolute file path, for example /var/log/syslog.');
      return false;
    }
    return true;
  }

  async function handleLoad(event: FormEvent) {
    event.preventDefault();
    if (!validateSource()) return;
    stopLive();
    setLoading(true);
    setError(null);
    try {
      const result =
        source === 'journal'
          ? await api.journalLog(serverId, unit.trim())
          : await api.fileLog(serverId, path.trim());
      setText(result.text);
      setLiveLines([]);
      setLiveState('idle');
    } catch (err) {
      setError(errorMessage(err));
      setText(null);
    } finally {
      setLoading(false);
    }
  }

  function appendLiveChunk(chunk: string) {
    partialLineRef.current += chunk;
    const parts = partialLineRef.current.split('\n');
    partialLineRef.current = parts.pop() ?? '';
    if (parts.length === 0) return;
    setLiveLines((current) => [...current, ...parts].slice(-MAX_LIVE_LINES));
  }

  function flushPartialLine() {
    if (!partialLineRef.current) return;
    const line = partialLineRef.current;
    partialLineRef.current = '';
    setLiveLines((current) => [...current, line].slice(-MAX_LIVE_LINES));
  }

  function handleStartLive() {
    if (!validateSource()) return;
    stopLive();
    setError(null);
    setText(null);
    setLiveLines([]);
    partialLineRef.current = '';
    setLiveState('connecting');

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams(
      source === 'journal'
        ? { source, unit: unit.trim() }
        : { source, path: path.trim() },
    );
    const socket = new WebSocket(
      `${protocol}//${window.location.host}/ws/logs/${encodeURIComponent(serverId)}?${params}`,
    );
    socketRef.current = socket;

    socket.onopen = () => {
      if (socketRef.current === socket) setLiveState('live');
    };
    socket.onmessage = (event) => {
      if (socketRef.current !== socket || typeof event.data !== 'string') return;
      try {
        const message = JSON.parse(event.data) as { type?: string; data?: string; message?: string };
        if (message.type === 'data' && typeof message.data === 'string') {
          appendLiveChunk(message.data);
        } else if (message.type === 'error') {
          flushPartialLine();
          setError(message.message || 'Live log stream failed.');
          setLiveState('error');
        } else if (message.type === 'end') {
          flushPartialLine();
          setLiveState('closed');
        }
      } catch {
        appendLiveChunk(event.data);
      }
    };
    socket.onerror = () => {
      if (socketRef.current === socket) {
        setError('Live log connection failed.');
        setLiveState('error');
      }
    };
    socket.onclose = () => {
      if (socketRef.current !== socket) return;
      socketRef.current = null;
      flushPartialLine();
      setLiveState((current) => (current === 'error' ? current : 'closed'));
    };
  }

  function handleSourceChange(next: LogSource) {
    stopLive();
    setSource(next);
  }

  return (
    <div>
      <form className="log-controls" onSubmit={handleLoad} noValidate>
        <fieldset className="field log-source">
          <legend>Source</legend>
          <div className="radio-row">
            <label className="radio-option">
              <input
                type="radio"
                name="logSource"
                checked={source === 'journal'}
                disabled={live}
                onChange={() => handleSourceChange('journal')}
              />
              Journal
            </label>
            <label className="radio-option">
              <input
                type="radio"
                name="logSource"
                checked={source === 'file'}
                disabled={live}
                onChange={() => handleSourceChange('file')}
              />
              File
            </label>
          </div>
        </fieldset>
        {source === 'journal' ? (
          <label className="field field-grow">
            <span>Unit</span>
            <input
              value={unit}
              onChange={(event) => setUnit(event.target.value)}
              placeholder="nginx.service"
              autoComplete="off"
              spellCheck={false}
              disabled={live}
            />
          </label>
        ) : (
          <label className="field field-grow">
            <span>File path</span>
            <input
              value={path}
              onChange={(event) => setPath(event.target.value)}
              placeholder="/var/log/syslog"
              autoComplete="off"
              spellCheck={false}
              disabled={live}
            />
          </label>
        )}
        <button type="submit" className="btn btn-primary" disabled={loading || live}>
          {loading ? 'Loading…' : 'Load log'}
        </button>
        {live ? (
          <button type="button" className="btn" onClick={() => stopLive()}>
            Stop live
          </button>
        ) : (
          <button type="button" className="btn" onClick={handleStartLive} disabled={loading}>
            Start live
          </button>
        )}
      </form>

      <p className="toolbar-summary log-live-state" role="status">
        <span
          className={`badge-dot${liveState === 'live' ? ' badge-dot-live' : ''}`}
          aria-hidden="true"
        />
        {LIVE_LABEL[liveState]}
        {liveLines.length > 0 ? ` · showing last ${liveLines.length} lines` : ''}
      </p>

      {error ? (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      ) : null}

      {live || liveLines.length > 0 ? (
        liveLines.length === 0 && !error ? (
          <EmptyState title="Waiting for log lines">
            <p>The live tail is connected and will show new lines as they arrive.</p>
          </EmptyState>
        ) : (
          <pre className="log-output" ref={outputRef}>
            {liveLines.join('\n')}
          </pre>
        )
      ) : loading && text === null && !error ? (
        <LogSkeleton label="Loading log…" />
      ) : text === null && !error ? (
        <EmptyState title="No log loaded">
          <p>Pick a journal unit or a file path, then load the log or start a live tail.</p>
        </EmptyState>
      ) : text !== null ? (
        text.trim() === '' ? (
          <EmptyState title="Log is empty">
            <p>The server returned no lines for this source.</p>
          </EmptyState>
        ) : (
          <pre className="log-output">{text}</pre>
        )
      ) : null}
    </div>
  );
}
