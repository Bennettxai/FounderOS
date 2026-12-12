import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Square } from 'lucide-react';
import { sse, type SseHandle } from '@/api/stream';
import { Ask } from '@/components/ui/ask';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ChainOfThought } from '@/components/ui/chain-of-thought';
import { ErrorLine } from '@/components/ui/error-line';
import { CitedText } from '@/components/ui/inline-citation';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Message, MessageContent, MessageMeta } from '@/components/ui/message';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sources, type Source as LibSource } from '@/components/ui/sources';
import { Spinner } from '@/components/ui/spinner';
import { Muted, Small } from '@/components/ui/typography';
import { SetupLink, useConnection } from '@/modules/connections/public';
import {
  ASK_EVENTS,
  BrainError,
  LLM_SLUG,
  askQuery,
  askStreamPath,
  asksQuery,
  brainKeys,
  cancelAsk,
  createAsk,
  searchBrain,
  type Ask as AskRow,
  type Citation,
} from './api';
import {
  IDLE,
  TYPEAHEAD_LIMIT,
  createTypeahead,
  isTerminal,
  libSources,
  reduceAsk,
  startAsk,
  traceSteps,
  type AskView,
} from './ask-model';
import { BrainPreviewSheet } from './preview';
import { BrainStateNotice, useBrainState } from './state';

type Preview = { uri: string; title?: string } | null;

/** A stored ask as the view draws it (history, replays). */
function viewOf(a: AskRow): AskView {
  const status: AskView['status'] = a.status === 'streaming' ? 'streaming' : a.status === 'failed' ? 'error' : a.status;
  return {
    ...IDLE,
    askId: a.id,
    question: a.question,
    status,
    sources: a.sources,
    text: a.answer,
    used: a.used.used,
    dropped: a.used.dropped,
    message: a.status === 'empty' ? 'Nothing in the brain matches that yet.' : a.error_message,
    errorCode: a.error_code,
  };
}

/** What the Ask section tells the page (its screen context, W06-37). */
export type AskSummary = { askId: string | null; question: string; status: AskView['status']; sources: { n: number; title: string; uri: string }[]; text: string };

/**
 * Ask (M07 §3.4), the first section of the Brain page (W06-32): type-ahead
 * over the brain while you type (150 ms debounce, 2 characters, 8 hits, the
 * last request cancelled on each keystroke), then Enter asks: OE retrieval
 * shows as a trace, the answer streams with numbered citation chips, and the
 * sources open in the preview sheet. `request` asks a question from outside
 * (the stage's ask pill, `/brain/ask?q=`, a file's "Ask about this"): each
 * new `n` asks once, when the brain is live.
 */
export const BrainAskSection = React.memo(function BrainAskSection({ request, onSummary }: { request?: { q: string; n: number } | null; onSummary?: (s: AskSummary) => void }) {
  const qc = useQueryClient();
  const state = useBrainState();
  const st = state.data;
  const live = st?.state === 'live';
  const llm = useConnection(LLM_SLUG);
  const [value, setValue] = React.useState(request?.q ?? '');
  const [hits, setHits] = React.useState<Citation[] | null>(null);
  const [hitsFor, setHitsFor] = React.useState('');
  const [hitsBusy, setHitsBusy] = React.useState(false);
  const [hitsError, setHitsError] = React.useState<string | null>(null);
  const [active, setActive] = React.useState(-1);
  const [view, setView] = React.useState<AskView>(IDLE);
  const [askError, setAskError] = React.useState<{ message: string; setup?: string; confirm?: boolean } | null>(null);
  const [preview, setPreview] = React.useState<Preview>(null);
  const stream = React.useRef<SseHandle | null>(null);
  const history = useQuery(asksQuery);
  const row = useQuery({ ...askQuery(view.askId ?? ''), enabled: !!view.askId && (view.status === 'done' || view.status === 'empty') });
  const noModel = (!llm.isLoading && llm.state === 'not_set_up') || askError?.setup?.endsWith(`#${LLM_SLUG}`) === true;

  const typeahead = React.useMemo(
    () =>
      createTypeahead<Citation[]>({
        run: async (q, signal) => (await searchBrain(q, TYPEAHEAD_LIMIT, signal)).results,
        onPending: () => setHitsBusy(true),
        onResult: (q, r) => {
          setHits(r);
          setHitsFor(q);
          setHitsBusy(false);
          setHitsError(null);
          setActive(-1);
        },
        onError: (_q, err) => {
          setHitsBusy(false);
          setHitsError(err instanceof Error ? err.message : 'Search failed.');
        },
        onClear: () => {
          setHits(null);
          setHitsBusy(false);
          setHitsError(null);
          setActive(-1);
        },
      }),
    [],
  );
  React.useEffect(() => () => typeahead.cancel(), [typeahead]);
  React.useEffect(() => () => stream.current?.close(), []);

  const onChange = (v: string) => {
    setValue(v);
    if (live) typeahead.input(v);
  };

  const open = React.useCallback((c: { uri: string; title?: string }) => setPreview({ uri: c.uri, title: c.title }), []);

  const ask = React.useCallback(
    async (raw: string, confirmed = false) => {
      const q = raw.trim();
      if (!q || !live) return;
      typeahead.cancel();
      setHits(null);
      setAskError(null);
      if (noModel && !confirmed) {
        setAskError({ message: 'Ask needs a model provider. Search still works.', setup: `#${LLM_SLUG}` });
        return;
      }
      stream.current?.close();
      setView(startAsk(q));
      try {
        const created = await createAsk(q, confirmed);
        setView((v) => ({ ...v, askId: created.ask_id }));
        stream.current = sse(
          askStreamPath(created.ask_id),
          (msg) => {
            let data: unknown = null;
            try {
              data = JSON.parse(msg.data);
            } catch {
              return;
            }
            setView((v) => reduceAsk(v, { event: msg.event, data }));
            if (isTerminal(msg.event)) {
              stream.current?.close();
              stream.current = null;
              void qc.invalidateQueries({ queryKey: brainKeys.asks });
            }
          },
          { events: ASK_EVENTS },
        );
      } catch (err) {
        setView(IDLE);
        if (err instanceof BrainError) {
          setAskError({ message: err.message, setup: err.setup, confirm: err.status === 412 });
        } else {
          setAskError({ message: err instanceof Error ? err.message : 'Asking failed.' });
        }
      }
    },
    [live, noModel, qc, typeahead],
  );

  // A question from outside: prefill and ask once per request, when live.
  const asked = React.useRef(0);
  React.useEffect(() => {
    // The model connection must be known first: a request never slips past "Not set up" while it loads.
    if (request && request.q.trim() && request.n !== asked.current && live && !llm.isLoading) {
      asked.current = request.n;
      setValue(request.q);
      void ask(request.q);
    }
  }, [request, live, ask, llm.isLoading]);

  const cancel = async () => {
    const id = view.askId;
    stream.current?.close();
    stream.current = null;
    setView((v) => ({ ...v, status: 'cancelled', message: 'Cancelled.' }));
    if (id) {
      try {
        await cancelAsk(id);
      } catch {
        // Already finished: the stored ask says how.
      }
      void qc.invalidateQueries({ queryKey: brainKeys.asks });
    }
  };

  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    if (!hits?.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (i + 1) % hits.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (i <= 0 ? hits.length - 1 : i - 1));
    } else if (e.key === 'Escape') {
      setActive(-1);
    } else if (e.key === 'Enter' && !e.shiftKey && active >= 0 && hits[active]) {
      // Enter on a hit opens it; Enter in the box (no hit highlighted) asks.
      e.preventDefault();
      e.stopPropagation();
      open(hits[active]);
    }
  };

  const sources: LibSource[] = libSources(view.sources);
  const busy = view.status === 'starting' || view.status === 'streaming';
  const disabledReason = !st ? 'Checking the brain' : st.state === 'none' ? 'The brain is not set up' : st.state === 'snapshot' ? 'The brain is unreachable; search and Ask need a live brain' : st.state === 'down' ? 'The brain is down' : undefined;

  const summaryKey = `${view.askId}|${view.status}|${view.sources.length}|${view.text.length}`;
  React.useEffect(() => {
    onSummary?.({ askId: view.askId ?? null, question: view.question, status: view.status, sources: view.sources.map((x) => ({ n: x.n, title: x.title, uri: x.uri })), text: view.text.slice(0, 1000) });
    // The key holds what the summary reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryKey]);

  return (
    <>
      <div className="flex flex-col gap-4" data-testid="brain-ask">
        <BrainStateNotice state={st} what="Ask" />
        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="flex min-w-0 flex-col gap-4">
            <div onKeyDownCapture={onKeyDownCapture} data-depends="optimalengine">
              <Ask
                label="Ask the brain"
                placeholder="Ask anything the brain knows"
                value={value}
                onValueChange={onChange}
                onSubmit={(v) => void ask(v)}
                busy={busy}
                disabled={!live}
                disabledReason={disabledReason}
                sendLabel="Ask"
                actions={
                  busy ? (
                    <Button size="icon" variant="ghost" aria-label="Cancel" onClick={() => void cancel()} data-testid="brain-ask-cancel">
                      <Square />
                    </Button>
                  ) : undefined
                }
              />
              {live && (hits || hitsBusy || hitsError) ? (
                <Card className="mt-2 p-1" data-testid="brain-typeahead">
                  {hitsError ? (
                    <ErrorLine align="start">{hitsError}</ErrorLine>
                  ) : hitsBusy && !hits ? (
                    <div role="status" className="flex items-center gap-2 px-3 py-2">
                      <Spinner size="xs" label="Searching" /> <Small>Searching the brain</Small>
                    </div>
                  ) : hits && hits.length === 0 ? (
                    <Muted className="px-3 py-2">Nothing in the brain matches “{hitsFor}” yet.</Muted>
                  ) : (
                    <ItemGroup aria-label="Brain matches">
                      {hits?.map((h, i) => (
                        <Item
                          key={h.uri}
                          size="sm"
                          interactive
                          selected={i === active}
                          data-active={i === active ? '' : undefined}
                          data-testid="brain-hit"
                          onMouseEnter={() => setActive(i)}
                          onClick={() => open(h)}
                        >
                          <ItemContent>
                            <ItemTitle>{h.title}</ItemTitle>
                            {h.l0_abstract ? <ItemDescription>{h.l0_abstract}</ItemDescription> : null}
                          </ItemContent>
                          {h.score !== null ? <Small>{h.score.toFixed(2)}</Small> : null}
                        </Item>
                      ))}
                    </ItemGroup>
                  )}
                </Card>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {st?.state === 'live' && st.keyword_only ? <Badge variant="outline">Keyword search</Badge> : null}
              {noModel ? (
                <span className="flex flex-wrap items-center gap-2" data-depends={LLM_SLUG} data-testid="brain-ask-no-model">
                  <Badge variant="outline">Not set up</Badge>
                  <Small>Ask needs a model provider. Search still works.</Small>
                  <SetupLink slug={LLM_SLUG} hint="Answers are written by the model from the brain's context." />
                </span>
              ) : null}
              {row.data?.model && view.status === 'done' ? (
                <Badge variant="outline" data-testid="brain-ask-model">
                  {row.data.model}
                </Badge>
              ) : null}
            </div>
            {askError && !askError.setup?.endsWith(`#${LLM_SLUG}`) ? (
              <ErrorLine
                align="start"
                action={
                  askError.confirm ? (
                    <Button size="sm" variant="outline" onClick={() => void ask(value || view.question, true)}>
                      Confirm and ask
                    </Button>
                  ) : undefined
                }
              >
                {askError.message}
              </ErrorLine>
            ) : null}
            {view.status !== 'idle' ? <Answer view={view} sources={sources} onOpen={(s) => open(s)} /> : null}
          </div>
          <aside className="flex min-w-0 flex-col gap-2" aria-label="Your asks">
            <Small>Your asks</Small>
            <ScrollArea className="max-h-[60vh]">
              {history.data?.items.length ? (
                <ItemGroup>
                  {history.data.items.map((a) => (
                    <Item key={a.id} size="sm" interactive selected={a.id === view.askId} onClick={() => setView(viewOf(a))}>
                      <ItemContent>
                        <ItemTitle className="truncate">{a.question}</ItemTitle>
                        <ItemDescription>{a.status === 'done' ? 'Answered' : a.status === 'empty' ? 'Nothing matched' : a.status === 'streaming' ? 'Answering' : a.status === 'cancelled' ? 'Cancelled' : 'Failed'}</ItemDescription>
                      </ItemContent>
                    </Item>
                  ))}
                </ItemGroup>
              ) : (
                <Muted>{history.isPending ? 'Loading' : 'No asks yet.'}</Muted>
              )}
            </ScrollArea>
          </aside>
        </div>
      </div>
      <BrainPreviewSheet uri={preview?.uri ?? null} title={preview?.title} onClose={() => setPreview(null)} />
    </>
  );
});

function Answer({ view, sources, onOpen }: { view: AskView; sources: LibSource[]; onOpen: (s: { uri: string; title?: string }) => void }) {
  const steps = traceSteps(view);
  const streaming = view.status === 'starting' || view.status === 'streaming';
  return (
    <div className="flex flex-col gap-3" data-testid="brain-answer" data-status={view.status}>
      <Message from="user">
        <MessageContent>{view.question}</MessageContent>
      </Message>
      <ChainOfThought steps={steps} title={streaming ? 'Looking in the brain' : 'How the brain answered'} defaultOpen data-testid="brain-trace" />
      {view.status === 'empty' ? (
        <Message from="system" data-testid="brain-ask-empty">
          {view.message ?? 'Nothing in the brain matches that yet.'}
        </Message>
      ) : view.text || streaming ? (
        <Message from="assistant" name="Brain">
          <MessageContent streaming={streaming} data-testid="brain-answer-text">
            <CitedText text={view.text} sources={sources} onOpen={(s) => ('uri' in s ? onOpen({ uri: s.uri, title: s.title }) : undefined)} />
          </MessageContent>
          {view.status === 'cancelled' ? <MessageMeta>Cancelled</MessageMeta> : null}
        </Message>
      ) : null}
      {view.status === 'error' ? <ErrorLine align="start">{view.message ?? 'The answer failed.'}</ErrorLine> : null}
      {view.status === 'cancelled' && !view.text ? <Muted>Cancelled.</Muted> : null}
      {sources.length ? <Sources sources={sources} onOpen={(s) => onOpen({ uri: s.uri, title: s.title })} data-testid="brain-sources" /> : null}
    </div>
  );
}
