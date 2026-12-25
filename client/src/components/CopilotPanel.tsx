import { useEffect, useRef, useState } from 'react';
import { Copilot } from '../views/Copilot';
import { CloseIcon, SparkIcon } from './icons';

interface CopilotPanelProps {
  serverId: string;
  serverName: string | null;
  open: boolean;
  onClose: () => void;
}

// Slides in from the right on any server page. The chat mounts on first open
// and then stays mounted, so an answer keeps streaming while it is closed.
export function CopilotPanel({ serverId, serverName, open, onClose }: CopilotPanelProps) {
  const [opened, setOpened] = useState(open);
  const panelRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setOpened(true);
    closeRef.current?.focus({ preventScroll: true });
  }, [open]);

  return (
    <>
      {open ? (
        <div className="drawer-backdrop copilot-backdrop" role="presentation" onClick={onClose} />
      ) : null}
      <aside
        ref={panelRef}
        id="copilot-panel"
        className={`copilot-panel${open ? ' copilot-panel-open' : ''}`}
        aria-label="AI Copilot"
        aria-hidden={!open}
        onKeyDown={(event) => {
          // A confirmation inside the panel must be answered, not skipped past.
          if (event.key !== 'Escape' || panelRef.current?.querySelector('.modal-backdrop')) return;
          onClose();
        }}
      >
        <header className="copilot-panel-head">
          <SparkIcon size={16} />
          <div className="copilot-panel-title">
            <h2>Copilot</h2>
            {serverName ? <p>{serverName}</p> : null}
          </div>
          <button
            ref={closeRef}
            type="button"
            className="btn btn-icon btn-ghost copilot-panel-close"
            aria-label="Close copilot"
            title="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        {opened ? <Copilot serverId={serverId} /> : null}
      </aside>
    </>
  );
}
