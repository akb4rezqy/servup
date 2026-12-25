import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { api, streamCopilot } from '../api';
import {
  ArrowDownIcon,
  SendIcon,
  SparkIcon,
  StopIcon,
  TrashIcon,
} from '../components/icons';
import { CopyButton, MarkdownText } from '../components/markdown';
import { PanelSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage } from '../format';
import type {
  AiSelection,
  ApprovalMode,
  CopilotMessage,
  CopilotProposal,
  CopilotSegment,
  CopilotState,
} from '../types';

// How many times the chat may continue itself after automatically run
// commands before handing back to the admin, so a model that keeps
// proposing checks cannot loop forever.
const MAX_AUTO_ROUNDS = 5;

const SUGGESTIONS = [
  'Why is memory usage high?',
  'Which services are failing, and why?',
  'Show the largest log files on this server',
];

interface DraftSegment {
  key: string;
  segment: CopilotSegment;
}

export function Copilot({ serverId }: { serverId: string }) {
  const [state, setState] = useState<CopilotState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [draft, setDraft] = useState<DraftSegment[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const [busyProposal, setBusyProposal] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<CopilotProposal | null>(null);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [switchTarget, setSwitchTarget] = useState<AiSelection | null>(null);
  const [switching, setSwitching] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const showJumpRef = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const initialScrollRef = useRef(false);
  const draftKeyRef = useRef(0);

  const load = useCallback(async () => {
    try {
      const result = await api.copilotState(serverId);
      setState(result);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  function handleScroll() {
    const area = scrollRef.current;
    if (!area) return;
    const jump = area.scrollHeight - area.scrollTop - area.clientHeight >= 240;
    nearBottomRef.current = !jump;
    if (jump !== showJumpRef.current) {
      showJumpRef.current = jump;
      setShowJump(jump);
    }
  }

  // Grow the composer with its content, up to a cap, then scroll inside.
  useEffect(() => {
    const area = composerRef.current;
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${Math.min(area.scrollHeight, 160)}px`;
  }, [input, state?.active]);

  useEffect(() => {
    const scrollToBottom = (behavior: ScrollBehavior) => {
      const area = scrollRef.current;
      area?.scrollTo({ top: area.scrollHeight, behavior });
    };
    // First load with history: jump straight to the newest message.
    if (state && !initialScrollRef.current) {
      initialScrollRef.current = true;
      if (state.messages.length > 0) {
        requestAnimationFrame(() => scrollToBottom('auto'));
        return;
      }
    }
    if (nearBottomRef.current) scrollToBottom('smooth');
  }, [state?.messages.length, draft, streaming]);

  const appendMessage = useCallback((message: CopilotMessage) => {
    setState((current) =>
      current ? { ...current, messages: [...current.messages, message] } : current,
    );
  }, []);

  const replaceProposal = useCallback((proposal: CopilotProposal) => {
    setState((current) => {
      if (!current) return current;
      return {
        ...current,
        messages: current.messages.map((message) => {
          if (message.role !== 'assistant') return message;
          if (!message.proposals.some((entry) => entry.id === proposal.id)) return message;
          const proposals = message.proposals.map((entry) =>
            entry.id === proposal.id ? proposal : entry,
          );
          return {
            ...message,
            proposals,
            segments: message.segments.map((segment) =>
              segment.type === 'proposal' && segment.proposal.id === proposal.id
                ? { type: 'proposal' as const, proposal }
                : segment,
            ),
          };
        }),
      };
    });
  }, []);

  async function runStream(
    body: { message: string } | { continue: true },
    autoRound = 0,
  ): Promise<void> {
      // Always the model shown in the menu, which is locked while this runs.
      const selection = state?.active;
      if (!selection) return;
      setStreaming(true);
      setNotice(null);
      setCanRetry(false);
      setDraft([]);
      const controller = new AbortController();
      abortRef.current = controller;
      let sawDone = false;
      let sawError = false;
      let autoExecuted = 0;
      try {
        await streamCopilot(serverId, { ...body, selection }, controller.signal, (event) => {
          if (event.type === 'delta') {
            setDraft((current) => {
              const last = current[current.length - 1];
              if (last && last.segment.type === 'text') {
                return [
                  ...current.slice(0, -1),
                  {
                    key: last.key,
                    segment: { type: 'text', text: last.segment.text + event.text },
                  },
                ];
              }
              draftKeyRef.current += 1;
              return [
                ...current,
                {
                  key: `draft-${draftKeyRef.current}`,
                  segment: { type: 'text', text: event.text },
                },
              ];
            });
          } else if (event.type === 'proposal') {
            draftKeyRef.current += 1;
            const key = `draft-${draftKeyRef.current}`;
            setDraft((current) => [
              ...current,
              { key, segment: { type: 'proposal', proposal: event.proposal } },
            ]);
          } else if (event.type === 'done') {
            sawDone = true;
            appendMessage(event.message);
            for (const record of event.commandMessages ?? []) appendMessage(record);
            autoExecuted = event.autoExecuted ?? 0;
          } else if (event.type === 'error') {
            sawDone = true;
            sawError = true;
            if (event.message) appendMessage(event.message);
            setNotice(event.error);
            // The user message is already stored server-side, so retrying
            // is a continue turn and never duplicates it.
            setCanRetry(true);
          }
        });
        if (!sawDone) await load();
      } catch (err) {
        sawError = true;
        if (controller.signal.aborted) {
          // The backend kept the partial answer; reload to show exactly it.
          await load();
        } else {
          setNotice(errorMessage(err));
          setCanRetry(true);
          await load();
        }
      } finally {
        abortRef.current = null;
        setDraft([]);
        setStreaming(false);
      }
      // Commands that ran automatically still need interpreting: continue
      // the turn without making the admin type "go on", a bounded number
      // of times.
      if (!sawError && autoExecuted > 0) {
        if (autoRound < MAX_AUTO_ROUNDS) {
          nearBottomRef.current = true;
          await runStream({ continue: true }, autoRound + 1);
        } else {
          setNotice(
            `Stopped after ${MAX_AUTO_ROUNDS} automatic rounds. Send a message to continue.`,
          );
        }
      }
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || streaming) return;
    setInput('');
    appendMessage({
      id: `local-${Date.now()}`,
      role: 'user',
      text,
      at: new Date().toISOString(),
    });
    nearBottomRef.current = true;
    await runStream({ message: text });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function handleApprove(proposal: CopilotProposal, confirm: boolean) {
    setBusyProposal(proposal.id);
    setNotice(null);
    try {
      const result = await api.approveCopilotCommand(serverId, proposal.id, confirm);
      replaceProposal(result.proposal);
      appendMessage(result.message);
      setConfirmTarget(null);
      nearBottomRef.current = true;
      await runStream({ continue: true });
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusyProposal(null);
    }
  }

  async function handleReject(proposal: CopilotProposal) {
    setBusyProposal(proposal.id);
    setNotice(null);
    try {
      const result = await api.rejectCopilotCommand(serverId, proposal.id);
      replaceProposal(result.proposal);
      appendMessage(result.message);
      nearBottomRef.current = true;
      await runStream({ continue: true });
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusyProposal(null);
    }
  }

  function handleRetry() {
    if (streaming) return;
    nearBottomRef.current = true;
    void runStream({ continue: true });
  }

  function jumpToBottom() {
    nearBottomRef.current = true;
    const area = scrollRef.current;
    area?.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
  }

  function handleModelChange(value: string) {
    if (!state) return;
    const split = value.indexOf('|');
    const next = { connectionId: value.slice(0, split), model: value.slice(split + 1) };
    // The next message carries the whole conversation to the new provider.
    if (
      state.active &&
      state.active.connectionId !== next.connectionId &&
      state.messages.length > 0
    ) {
      setSwitchTarget(next);
    } else {
      void switchModel(next);
    }
  }

  async function switchModel(next: AiSelection) {
    setSwitching(true);
    setNotice(null);
    try {
      const { active } = await api.saveAiSettings({ active: next });
      setState((current) => (current ? { ...current, active } : current));
    } catch (err) {
      setNotice(errorMessage(err));
      await load();
    } finally {
      setSwitching(false);
      setSwitchTarget(null);
    }
  }

  async function handleClear() {
    setClearConfirm(false);
    try {
      await api.clearCopilot(serverId);
      setState((current) => (current ? { ...current, messages: [] } : current));
      setNotice(null);
      setCanRetry(false);
    } catch (err) {
      setNotice(errorMessage(err));
    }
  }

  if (state === null && !loadError) {
    return <PanelSkeleton label="Loading copilot…" />;
  }
  if (loadError && state === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }
  if (!state) return null;

  const activeConnection = state.connections.find(
    (connection) => connection.id === state.active?.connectionId,
  );
  const providerHost = activeConnection?.host;

  return (
    <div className="copilot">
      <div className="toolbar">
        {state.connections.length > 0 ? (
          <select
            className="copilot-model"
            aria-label="AI model"
            value={state.active ? `${state.active.connectionId}|${state.active.model}` : ''}
            disabled={streaming || switching || busyProposal !== null}
            onChange={(event) => handleModelChange(event.target.value)}
          >
            {state.active ? null : (
              <option value="" disabled>
                Choose a model
              </option>
            )}
            {state.connections.map((connection) => (
              <optgroup key={connection.id} label={connection.name}>
                {connection.models.map((model) => (
                  <option key={model} value={`${connection.id}|${model}`}>
                    {model}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        ) : (
          <p className="toolbar-summary">No AI connection</p>
        )}
        <div className="toolbar-actions">
          {state.messages.length > 0 ? (
            <button
              type="button"
              className="btn btn-small"
              disabled={streaming}
              onClick={() => setClearConfirm(true)}
            >
              <TrashIcon />
              Clear conversation
            </button>
          ) : null}
        </div>
      </div>

      {!state.active ? (
        state.connections.length > 0 ? (
          <EmptyState title="Choose a model">
            <p>Pick the model that should answer from the menu above.</p>
          </EmptyState>
        ) : (
          <EmptyState title="Copilot is not set up yet">
            <p>
              Connect Claude, OpenAI, Gemini, or another provider under Settings, AI
              connections. Then ask about this server here; read-only checks run on their
              own, and anything that changes state waits for your approval unless you
              change that in Settings.
            </p>
          </EmptyState>
        )
      ) : (
        <>
          <div className="copilot-scroll" ref={scrollRef} onScroll={handleScroll}>
          <p className="copilot-privacy">
            Server context (metrics, failed services, top processes) is sent to{' '}
            {providerHost} with each message. Credentials never leave Servup.{' '}
            {state.approvalMode === 'always-ask'
              ? 'Every proposed command waits for your approval.'
              : state.approvalMode === 'auto-except-destructive'
                ? 'Read-only and state-changing commands run automatically; destructive commands still need your confirmation. Change this in Settings.'
                : 'Read-only commands run automatically; anything that changes state waits for your approval, and destructive commands need extra confirmation. Change this in Settings.'}
          </p>

          <div className="chat-list" aria-live="polite">
            {state.messages.length === 0 && draft.length === 0 ? (
              <div className="chat-empty">
                <SparkIcon size={22} />
                <p>Ask about this server, or start with one of these:</p>
                <div className="chat-suggestions">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="btn btn-small"
                      disabled={streaming}
                      onClick={() => {
                        appendMessage({
                          id: `local-${Date.now()}`,
                          role: 'user',
                          text: suggestion,
                          at: new Date().toISOString(),
                        });
                        nearBottomRef.current = true;
                        void runStream({ message: suggestion });
                      }}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {state.messages.map((message) => (
              <ChatMessage
                key={message.id}
                message={message}
                busyProposal={busyProposal}
                streaming={streaming}
                approvalMode={state.approvalMode}
                onApprove={(proposal) =>
                  proposal.destructive
                    ? setConfirmTarget(proposal)
                    : void handleApprove(proposal, false)
                }
                onReject={(proposal) => void handleReject(proposal)}
              />
            ))}

            {streaming ? (
              <div className="chat-message chat-assistant">
                <p className="chat-role">Copilot</p>
                {draft.length === 0 ? (
                  <p className="chat-thinking" role="status">
                    Thinking
                    <span className="chat-thinking-dots" aria-hidden="true">
                      <span>.</span>
                      <span>.</span>
                      <span>.</span>
                    </span>
                  </p>
                ) : (
                  <>
                    {draft.map((entry) => (
                      <SegmentView
                        key={entry.key}
                        segment={entry.segment}
                        busyProposal={busyProposal}
                        streaming={streaming}
                        approvalMode={state.approvalMode}
                        onApprove={(proposal) =>
                          proposal.destructive
                            ? setConfirmTarget(proposal)
                            : void handleApprove(proposal, false)
                        }
                        onReject={(proposal) => void handleReject(proposal)}
                      />
                    ))}
                    <span className="chat-cursor" aria-hidden="true" />
                  </>
                )}
              </div>
            ) : null}
          </div>

          {notice ? (
            <div className="notice notice-error chat-notice" role="alert">
              <span>{notice}</span>
              {canRetry && !streaming ? (
                <button
                  type="button"
                  className="btn btn-small chat-retry"
                  onClick={handleRetry}
                >
                  Retry
                </button>
              ) : null}
            </div>
          ) : null}
          </div>

          <div className="chat-composer-wrap">
            {showJump && (state.messages.length > 0 || streaming) ? (
              <button
                type="button"
                className="btn btn-small chat-jump"
                onClick={jumpToBottom}
              >
                <ArrowDownIcon size={14} />
                Latest
              </button>
            ) : null}
            <form className="chat-composer" onSubmit={handleSend}>
              <textarea
                ref={composerRef}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ask about this server…"
                rows={1}
                maxLength={4000}
                disabled={streaming}
                aria-label="Message to the copilot"
              />
              {streaming ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => abortRef.current?.abort()}
                >
                  <StopIcon />
                  Stop
                </button>
              ) : (
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!input.trim()}
                >
                  <SendIcon />
                  Send
                </button>
              )}
            </form>
            <p className="chat-composer-hint">
              Enter to send · Shift+Enter for a new line
            </p>
          </div>
        </>
      )}

      {confirmTarget ? (
        <ConfirmDialog
          title="Run this destructive command?"
          body={`The copilot proposed: ${confirmTarget.command}. This can delete data, stop services, or interrupt the server. It runs exactly as shown, over SSH, as the server's SSH user.`}
          confirmLabel="Run it"
          busy={busyProposal === confirmTarget.id}
          onConfirm={() => void handleApprove(confirmTarget, true)}
          onCancel={() => setConfirmTarget(null)}
        />
      ) : null}
      {switchTarget ? (
        <ConfirmDialog
          title="Switch to another provider?"
          body={`This conversation, including command output, is sent to ${
            state.connections.find((entry) => entry.id === switchTarget.connectionId)?.host
          } with your next message. Clear the conversation first if it should not see it.`}
          confirmLabel="Switch"
          busy={switching}
          onConfirm={() => void switchModel(switchTarget)}
          onCancel={() => setSwitchTarget(null)}
        />
      ) : null}
      {clearConfirm ? (
        <ConfirmDialog
          title="Clear this conversation?"
          body="The chat history for this server is deleted from Servup. The audit log keeps a record of commands that ran."
          confirmLabel="Clear"
          onConfirm={() => void handleClear()}
          onCancel={() => setClearConfirm(false)}
        />
      ) : null}
    </div>
  );
}

interface SegmentViewProps {
  segment: CopilotSegment;
  busyProposal: string | null;
  streaming: boolean;
  approvalMode: ApprovalMode;
  onApprove: (proposal: CopilotProposal) => void;
  onReject: (proposal: CopilotProposal) => void;
}

function SegmentView({
  segment,
  busyProposal,
  streaming,
  approvalMode,
  onApprove,
  onReject,
}: SegmentViewProps) {
  if (segment.type === 'text') return <MarkdownText text={segment.text} />;
  const { proposal } = segment;
  const busy = busyProposal === proposal.id;
  const commandClass =
    proposal.commandClass ?? (proposal.destructive ? 'destructive' : 'state-changing');
  const autoEligible =
    commandClass !== 'destructive' &&
    (approvalMode === 'auto-except-destructive' ||
      (approvalMode === 'auto-readonly' && commandClass === 'readonly'));
  const title = proposal.autoRan
    ? commandClass === 'readonly'
      ? 'Read-only, ran automatically'
      : 'Ran automatically'
    : 'Proposed command';
  return (
    <div
      className={`proposal-card${proposal.destructive ? ' proposal-destructive' : ''}${
        proposal.autoRan ? ' proposal-auto' : ''
      }`}
    >
      <div className="proposal-head">
        <span className="proposal-title">{title}</span>
        {proposal.destructive ? (
          <span className="badge badge-offline">
            <span className="badge-dot" aria-hidden="true" />
            Destructive
          </span>
        ) : commandClass === 'readonly' && !proposal.autoRan ? (
          <span className="badge">Read-only</span>
        ) : commandClass === 'state-changing' && proposal.state === 'pending' ? (
          <span className="badge">Changes state</span>
        ) : null}
        {proposal.state === 'executed' && !proposal.autoRan ? (
          <span className="badge badge-online">
            <span className="badge-dot" aria-hidden="true" />
            Ran
          </span>
        ) : null}
        {proposal.state === 'rejected' ? <span className="badge">Rejected</span> : null}
        <CopyButton
          text={proposal.command}
          label="Copy command"
          className="proposal-copy"
        />
      </div>
      {proposal.reason ? <p className="proposal-reason">{proposal.reason}</p> : null}
      <pre className="proposal-command">{proposal.command}</pre>
      {proposal.state === 'pending' && autoEligible && streaming ? (
        <p className="proposal-auto-note">Runs automatically when the answer finishes.</p>
      ) : proposal.state === 'pending' ? (
        <div className="proposal-actions">
          <button
            type="button"
            className={`btn btn-small${proposal.destructive ? ' btn-danger' : ' btn-primary'}`}
            disabled={busy || streaming}
            onClick={() => onApprove(proposal)}
          >
            {busy ? 'Running…' : 'Approve and run'}
          </button>
          <button
            type="button"
            className="btn btn-small"
            disabled={busy || streaming}
            onClick={() => onReject(proposal)}
          >
            Reject
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ChatMessage({
  message,
  busyProposal,
  streaming,
  approvalMode,
  onApprove,
  onReject,
}: {
  message: CopilotMessage;
  busyProposal: string | null;
  streaming: boolean;
  approvalMode: ApprovalMode;
  onApprove: (proposal: CopilotProposal) => void;
  onReject: (proposal: CopilotProposal) => void;
}) {
  if (message.role === 'user') {
    return (
      <div className="chat-message chat-user">
        <div className="chat-bubble">
          <ChatText text={message.text} />
        </div>
      </div>
    );
  }
  if (message.role === 'command') {
    if (message.rejected) return null;
    return (
      <div className="chat-message chat-command">
        <p className="chat-role">
          Command result · exit {message.exitCode ?? 'unknown'}
          {message.autoRan ? ' · ran automatically' : ''}
        </p>
        <pre className="chat-output">{message.output || '(no output)'}</pre>
      </div>
    );
  }
  return (
    <div className="chat-message chat-assistant">
      <p className="chat-role">
        Copilot
        {message.model ? <span className="chat-model"> · {message.model}</span> : null}
      </p>
      {message.segments.map((segment, index) => (
        <SegmentView
          key={segment.type === 'proposal' ? segment.proposal.id : `text-${index}`}
          segment={segment}
          busyProposal={busyProposal}
          streaming={streaming}
          approvalMode={approvalMode}
          onApprove={onApprove}
          onReject={onReject}
        />
      ))}
    </div>
  );
}

// User messages stay literal: paragraphs, code fences, and inline code,
// no markdown interpretation. Assistant answers go through MarkdownText.
function ChatText({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const fencePattern = /```[^\n]*\n([\s\S]*?)(?:\n```|$)/g;
  let lastIndex = 0;
  let key = 0;
  for (const match of text.matchAll(fencePattern)) {
    const before = text.slice(lastIndex, match.index);
    if (before.trim()) blocks.push(<Paragraphs key={key++} text={before} />);
    blocks.push(
      <pre key={key++} className="chat-code">
        {match[1].replace(/\n$/, '')}
      </pre>,
    );
    lastIndex = match.index + match[0].length;
  }
  const rest = text.slice(lastIndex);
  if (rest.trim()) blocks.push(<Paragraphs key={key++} text={rest} />);
  return <div className="chat-text">{blocks}</div>;
}

function Paragraphs({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/\n{2,}/)
        .map((paragraph) => paragraph.trim())
        .filter(Boolean)
        .map((paragraph, index) => (
          <p key={index}>{renderInline(paragraph)}</p>
        ))}
    </>
  );
}

function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(`[^`\n]+`)/g);
  return parts.map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={index} className="chat-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    // Preserve single line breaks inside a paragraph.
    const lines = part.split('\n');
    return lines.map((line, lineIndex) => (
      <span key={`${index}-${lineIndex}`}>
        {lineIndex > 0 ? <br /> : null}
        {line}
      </span>
    ));
  });
}
