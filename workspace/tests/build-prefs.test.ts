import { expect, test } from 'vitest';
import { createBuildPrefs } from '../src/renderer/build/build-prefs';

test('canvas preferences start enabled and remember independent changes across launches', () => {
  const data = new Map<string, string>();
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) };
  const prefs = createBuildPrefs(storage);
  expect(prefs.getState()).toEqual({ dots: true, snap: true, orbit: true });
  prefs.setState({ snap: false });
  prefs.setState({ orbit: false });
  expect(createBuildPrefs(storage).getState()).toEqual({ dots: true, snap: false, orbit: false });
});

test('invalid or inaccessible storage leaves the canvas usable', () => {
  const blocked = () => { throw Error('blocked'); };
  const prefs = createBuildPrefs({ getItem: blocked, setItem: blocked });
  prefs.setState({ dots: false });
  expect(prefs.getState()).toEqual({ dots: false, snap: true, orbit: true });
  const saved = createBuildPrefs({ getItem: () => '{"dots":"false","snap":null,"orbit":false}', setItem: blocked });
  expect(saved.getState()).toEqual({ dots: true, snap: true, orbit: false });
});
