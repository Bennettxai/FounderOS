/**
 * The one conversation with Claude that BUILD has. Each message is one
 * headless `claude -p` run in the chosen folder; follow-ups resume the same
 * conversation. The bar at the bottom of the Space and the Agent chat card
 * both show and drive this same conversation, so the state lives here, above
 * both.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { AppConfig, ChatStatus } from '../../shared/channels';
import type { CwdChoice } from '../../shared/ipc-schemas';
import { promptWithScreens, type Screen } from '../space/terminal-screen';
import { founderos } from '../api';
import { chatReducer, initialChat, runIndicator } from './chat-log';

export type ChatController = {
  state: ReturnType<typeof chatReducer>;
  status: ChatStatus | null;
  screens: Screen[];
  setScreens(screens: Screen[]): void;
  /** 'working' until the first text or tool line of a run, then 'caret'. */
  indicator: ReturnType<typeof runIndicator>;
  cwd: CwdChoice;
  cwdPath: string;
  /** Why no message can be sent (claude was not found), or null. */
  blocked: string | null;
  send(text: string, screens?: Screen[]): void;
  cancel(): void;
  /** A new conversation; a run in progress is cancelled. */
  reset(): void;
  /** A conversation lives in the folder it started in, so moving starts a new one. */
  choose(next: CwdChoice): void;
};

export function useChat(config: AppConfig): ChatController {
  const [screens, setScreens] = useState<Screen[]>([]);
  const [state, dispatch] = useReducer(chatReducer, initialChat);
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [cwd, setCwd] = useState<CwdChoice>('repo');
  // Bumped by every reset, so a send that resolves afterwards knows it is orphaned.
  const generation = useRef(0);
  const latest = useRef({ state, cwd });
  latest.current = { state, cwd };

  useEffect(() => founderos.chat.onEvent((runId, event) => dispatch({ type: 'event', runId, event })), []);

  useEffect(() => {
    founderos.chat.status().then(setStatus, (err: unknown) => setStatusError(String(err)));
  }, []);

  const blocked = statusError
    ? `Could not look for claude: ${statusError}`
    : status && !status.claudePath
      ? 'The claude CLI was not found, so the chat cannot run.'
      : null;

  const send = useCallback(
    (raw: string, screens: Screen[] = []) => {
      const text = raw.trim();
      const now = latest.current;
      if (!text || now.state.running || blocked) return;
      const gen = generation.current;
      setScreens([]);
      dispatch({ type: 'send', text, screens });
      founderos.chat.send({ message: promptWithScreens(text, screens), cwd: now.cwd, sessionId: now.state.sessionId }).then(
        (r) => {
          if (gen !== generation.current) {
            if (r.ok) void founderos.chat.cancel(r.runId);
            return;
          }
          dispatch(r.ok ? { type: 'started', runId: r.runId } : { type: 'rejected', error: r.error });
        },
        (err: unknown) => {
          if (gen === generation.current) dispatch({ type: 'rejected', error: String(err) });
        },
      );
    },
    [blocked],
  );

  const cancel = useCallback(() => {
    const runId = latest.current.state.runId;
    if (runId) void founderos.chat.cancel(runId);
  }, []);

  const reset = useCallback(() => {
    cancel();
    setScreens([]);
    generation.current += 1;
    dispatch({ type: 'reset' });
  }, [cancel]);

  const choose = useCallback(
    (next: CwdChoice) => {
      const now = latest.current;
      if (next === now.cwd || now.state.running) return;
      setCwd(next);
      reset();
    },
    [reset],
  );

  return {
    state,
    screens, setScreens,
    status,
    indicator: runIndicator(state),
    cwd,
    cwdPath: status?.cwds[cwd] ?? (cwd === 'repo' ? config.chatCwd : config.home),
    blocked,
    send,
    cancel,
    reset,
    choose,
  };
}
