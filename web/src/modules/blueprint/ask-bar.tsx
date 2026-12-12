import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { Ask } from '@/components/ui/ask';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { ErrorLine } from '@/components/ui/error-line';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Message, MessageContent, MessageMeta } from '@/components/ui/message';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { Suggestion, Suggestions } from '@/components/ui/suggestion';
import { Muted } from '@/components/ui/typography';
import { SetupLink, useConnection } from '@/modules/connections/public';
import { BlueprintError, LLM_SLUG, ask, asksQuery, blueprintKeys, type AskResult } from './api';
import { suggestions } from './model';
import { noteRender } from './render-count';

/**
 * The Ask bar (W08-14, M09 §3.3 U04), floating at the bottom centre: the
 * scope chip ("Whole system" or the focused item), the input and Send, the
 * scope kind's three suggestions under it, the answer in a message face
 * above it (at most 320 px, scrolling) and recent asks in a popover. One
 * question, answered by one Go model call grounded in that scope. With no
 * model provider it says Not set up, with a Set up link to the llm
 * connection, in the suggestions' place so the bar keeps its layout.
 */
export function AskBar({ scopeId, scopeKind, scopeName }: { scopeId: string | null; scopeKind: string; scopeName: string }) {
  noteRender('ask');
  const qc = useQueryClient();
  const llm = useConnection(LLM_SLUG);
  const recent = useQuery(asksQuery);
  const [value, setValue] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [answer, setAnswer] = React.useState<(AskResult & { question: string }) | null>(null);
  const [error, setError] = React.useState<{
    message: string;
    setup?: string;
  } | null>(null);
  const notSetUp = (!llm.isLoading && llm.state === 'not_set_up') || error?.setup?.endsWith(`#${LLM_SLUG}`) === true;
  const sugg = suggestions(scopeKind, scopeName);
  const scopeLabel = scopeId ? scopeName : 'Whole system';

  const submit = async (q: string) => {
    const question = q.trim();
    if (question.length < 3 || busy || notSetUp) return;
    setBusy(true);
    setError(null);
    try {
      const r = await ask(question, scopeId);
      setAnswer({ ...r, question });
      setValue('');
      void qc.invalidateQueries({ queryKey: blueprintKeys.asks });
    } catch (e) {
      const be = e instanceof BlueprintError ? e : null;
      setError({
        message: e instanceof Error ? e.message : String(e),
        setup: be?.setup,
      });
    } finally {
      setBusy(false);
    }
  };

  const above = busy || answer || (error && !notSetUp);
  return (
    <div data-testid="bp-ask" data-depends="llm" data-fos-write className="relative">
      {above ? (
        <div className="absolute inset-x-0 bottom-[calc(100%+8px)] flex flex-col gap-2">
          {busy ? (
            <div className="flex items-center gap-2 self-center" data-testid="bp-asking">
              <Spinner />
              <Muted>Asking about {scopeName}.</Muted>
            </div>
          ) : null}
          {error && !notSetUp ? <ErrorLine data-testid="bp-ask-error">{error.message}</ErrorLine> : null}
          {answer && !busy ? (
            <ScrollArea className="max-h-80">
              <Message from="assistant" data-testid="bp-answer">
                <MessageContent>{answer.text}</MessageContent>
                <MessageMeta>
                  <span data-testid="bp-answer-scope">About {answer.scope}</span>
                  <span aria-hidden>·</span>
                  <span data-testid="bp-answer-model">{answer.model}</span>
                </MessageMeta>
              </Message>
            </ScrollArea>
          ) : null}
        </div>
      ) : null}
      <Card padding="none" className="rounded-[22px] px-2 py-0.5">
        <Ask
          value={value}
          onValueChange={setValue}
          onSubmit={(v) => void submit(v)}
          label={`Ask about ${scopeName}`}
          placeholder={`Ask about ${scopeId ? scopeName : 'the system'}`}
          busy={busy}
          minChars={3}
          disabled={notSetUp}
          disabledReason={notSetUp ? 'Ask needs a model key.' : undefined}
          maxRows={3}
          actions={
            <>
              <Chip size="compact" pressed={!!scopeId} disabled={!scopeId} data-testid="bp-ask-scope" aria-label={`Asking about ${scopeLabel}`} className="max-w-28">
                <span className="truncate">{scopeLabel}</span>
              </Chip>
              <Popover>
                <PopoverTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Recent asks" data-testid="bp-recent" />}>
                  <History aria-hidden />
                </PopoverTrigger>
                <PopoverContent className="w-80" side="top">
                  <PopoverTitle>Recent asks</PopoverTitle>
                  {recent.isPending ? (
                    <Spinner />
                  ) : recent.isError ? (
                    <ErrorLine>{recent.error.message}</ErrorLine>
                  ) : recent.data.length === 0 ? (
                    <Muted>Nothing asked yet.</Muted>
                  ) : (
                    <ItemGroup>
                      {recent.data.map((a) => (
                        <Item
                          key={a.id}
                          size="sm"
                          onClick={() =>
                            setAnswer({
                              text: a.answer,
                              scope: a.scope_label,
                              model: a.model,
                              ask_id: a.id,
                              question: a.question,
                            })
                          }
                        >
                          <ItemContent>
                            <ItemTitle>{a.question}</ItemTitle>
                            <ItemDescription>About {a.scope_label}</ItemDescription>
                          </ItemContent>
                        </Item>
                      ))}
                    </ItemGroup>
                  )}
                </PopoverContent>
              </Popover>
            </>
          }
          suggestions={
            notSetUp ? (
              <div className="flex h-7 flex-nowrap items-center gap-3 overflow-hidden px-1" data-testid="bp-ask-not-configured">
                <Muted className="min-w-0 truncate">Not set up: Ask needs a model key.</Muted>
                <SetupLink slug={LLM_SLUG} hint="Ask answers through one model call." />
              </div>
            ) : (
              <Suggestions
                onSelect={(t) => void submit(t)}
                label={`Suggested questions about ${scopeName}`}
                data-testid="bp-suggestions"
                data-scope-kind={scopeKind}
                className="h-7 flex-nowrap overflow-hidden"
              >
                {sugg.slice(0, 3).map((s) => (
                  <Suggestion key={s}>{s}</Suggestion>
                ))}
              </Suggestions>
            )
          }
        />
      </Card>
    </div>
  );
}
