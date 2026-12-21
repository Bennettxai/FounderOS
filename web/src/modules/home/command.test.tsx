import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { isChatDockOpen, setChatDockOpen } from '@/lib/chat-dock';
import { connectionKeys } from '@/modules/connections/api';
import { CommandInput } from './command';
import { HomeContext } from './section-card';

function mount(sample = false) {
  const client = new QueryClient();
  client.setQueryData(connectionKeys.list, { items: [{ slug: 'llm', state: 'live', usable: true }] });
  render(
    <QueryClientProvider client={client}>
      <HomeContext.Provider value={{ sample, onSelect() {} }}>
        <CommandInput brain={undefined} />
      </HomeContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  setChatDockOpen(false);
});

it('opens Conductor in the team dock without submitting or discarding the Home draft', () => {
  mount();
  const field = screen.getByRole('textbox', { name: 'Query the agent' }) as HTMLTextAreaElement;
  expect(field.placeholder).toBe('Ask it anything.');
  fireEvent.change(field, { target: { value: 'What needs my attention?' } });
  fireEvent.click(screen.getByRole('button', { name: /Open Conductor in team chat/ }));
  expect(isChatDockOpen()).toBe(true);
  expect(field.value).toBe('What needs my attention?');
});

it('keeps both Home entry points inactive in a sample workspace', () => {
  mount(true);
  fireEvent.click(screen.getByRole('button', { name: /Open Conductor in team chat/ }));
  expect(isChatDockOpen()).toBe(false);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(true);
});
