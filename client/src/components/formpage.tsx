import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { ArrowLeftIcon } from './icons';
import { ConfirmDialog } from './ui';

// Long forms (add/edit server, database connection, app, file editor) are
// full pages that replace the main content instead of floating modals, so
// they scroll naturally on a phone. Short confirmations stay dialogs.
//
// A form page pushes one history entry when it opens, so the browser back
// button returns to the list it came from. Leaving with unsaved changes —
// back button, Cancel, or the sidebar/bottom nav — asks first. The nav
// guard below is how App asks the open form before switching views.

type LeaveHandler = (proceed: () => void) => boolean;

let activeLeaveHandler: LeaveHandler | null = null;

function registerLeaveGuard(handler: LeaveHandler): () => void {
  activeLeaveHandler = handler;
  return () => {
    if (activeLeaveHandler === handler) activeLeaveHandler = null;
  };
}

// Runs proceed immediately unless an open form page intercepts the leave
// (dirty form shows its discard dialog and runs proceed after confirming).
export function requestLeave(proceed: () => void): void {
  if (!activeLeaveHandler || activeLeaveHandler(proceed)) proceed();
}

// ServerDetail provides this so a form page can hide the detail header
// while it replaces the tab content. Sidebar/bottom nav stay.
export const FormPageChromeContext = createContext<((open: boolean) => void) | null>(null);

let nextFormPageId = 1;

interface FormPageGuardOptions {
  dirty: boolean;
  busy?: boolean;
  onClose: () => void;
}

export function useFormPageGuard({ dirty, busy = false, onClose }: FormPageGuardOptions) {
  const [discardOpen, setDiscardOpen] = useState(false);
  const stateRef = useRef({ dirty, busy, onClose });
  stateRef.current = { dirty, busy, onClose };
  const pendingProceedRef = useRef<(() => void) | null>(null);
  const setChromeOpen = useContext(FormPageChromeContext);

  useEffect(() => {
    const id = nextFormPageId++;
    if (window.history.state?.fleetdeckForm !== id) {
      window.history.pushState({ fleetdeckForm: id }, '');
    }
    window.scrollTo(0, 0);
    setChromeOpen?.(true);

    function onPopState(event: PopStateEvent) {
      if (event.state?.fleetdeckForm === id) return;
      // Browser back: the entry is already popped. Stay on the form unless
      // it is clean; re-push so a later discard still has an entry to clear.
      const current = stateRef.current;
      if (!current.dirty && !current.busy) {
        current.onClose();
        return;
      }
      window.history.pushState({ fleetdeckForm: id }, '');
      if (current.dirty && !current.busy) setDiscardOpen(true);
    }
    window.addEventListener('popstate', onPopState);

    const unregister = registerLeaveGuard((proceed) => {
      const current = stateRef.current;
      if (current.busy) return false;
      if (!current.dirty) return true;
      pendingProceedRef.current = proceed;
      setDiscardOpen(true);
      return false;
    });

    return () => {
      window.removeEventListener('popstate', onPopState);
      unregister();
      setChromeOpen?.(false);
      // Clear our marker instead of history.back(): popping here would fire
      // popstate asynchronously and could be mistaken for a user back press
      // (and double-fires under StrictMode remounts in dev). The leftover
      // entry points at the same URL and does nothing when reached.
      if (window.history.state?.fleetdeckForm === id) {
        window.history.replaceState(null, '');
      }
    };
    // Mount-only: dirty/busy/onClose are read through stateRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function requestClose() {
    if (busy) return;
    if (dirty) {
      pendingProceedRef.current = null;
      setDiscardOpen(true);
      return;
    }
    onClose();
  }

  const discardDialog = discardOpen ? (
    <ConfirmDialog
      title="Discard changes?"
      body="This form has unsaved changes. Leaving now discards them."
      confirmLabel="Discard"
      onConfirm={() => {
        setDiscardOpen(false);
        const proceed = pendingProceedRef.current;
        pendingProceedRef.current = null;
        onClose();
        proceed?.();
      }}
      onCancel={() => {
        setDiscardOpen(false);
        pendingProceedRef.current = null;
      }}
    />
  ) : null;

  return { requestClose, discardDialog };
}

// Dirty check against the values the form opened with. Pass a JSON snapshot
// of the current field values on every render.
export function useDirtySnapshot(snapshot: string): boolean {
  const initialRef = useRef<string | null>(null);
  if (initialRef.current === null) initialRef.current = snapshot;
  return snapshot !== initialRef.current;
}

interface FormPageProps {
  title: ReactNode;
  backLabel: string;
  onBack: () => void;
  wide?: boolean;
  children: ReactNode;
}

export function FormPage({ title, backLabel, onBack, wide, children }: FormPageProps) {
  return (
    <section className={`form-page${wide ? ' form-page-wide' : ''}`}>
      <button type="button" className="btn btn-ghost back-button" onClick={onBack}>
        <ArrowLeftIcon />
        {backLabel}
      </button>
      <h2 className="form-page-title">{title}</h2>
      {children}
    </section>
  );
}
