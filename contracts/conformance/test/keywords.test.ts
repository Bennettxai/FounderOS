import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jsonBytes } from '../src/keywords.ts';
import { createAjv } from '../src/registry.ts';

const compile = (schema: object) => {
  const fn = createAjv() as unknown as { compile(s: object): ((d: unknown) => boolean) & { errors?: Array<{ keyword: string; instancePath: string }> } };
  return fn.compile(schema);
};

test('x-fos-maxBytes counts compact UTF-8 JSON', () => {
  assert.equal(jsonBytes({ a: 'é' }), 10); // {"a":"é"} with a 2-byte é
  const v = compile({ type: 'object', properties: { p: { type: 'object', 'x-fos-maxBytes': 12 } } });
  assert.equal(v({ p: { a: 'xxxx' } }), true); // {"a":"xxxx"} is 12 bytes
  assert.equal(v({ p: { a: 'xxxxx' } }), false);
  assert.equal(v.errors?.[0].keyword, 'x-fos-maxBytes');
  assert.equal(v.errors?.[0].instancePath, '/p');
});

test('x-fos-lte and x-fos-lt compare sibling numbers', () => {
  const lte = compile({ type: 'object', 'x-fos-lte': [['start', 'end']] });
  assert.equal(lte({ start: 3, end: 3 }), true);
  assert.equal(lte({ start: 4, end: 3 }), false);
  assert.equal(lte({ start: 4 }), true, 'a missing side is left to required');
  assert.equal(lte({ start: '4', end: 3 }), true, 'a non-number is left to type');
  const lt = compile({ type: 'object', 'x-fos-lt': [['from_ms', 'to_ms']] });
  assert.equal(lt({ from_ms: 1, to_ms: 2 }), true);
  assert.equal(lt({ from_ms: 2, to_ms: 2 }), false);
});

test('x-fos-maxTotal adds up nested arrays', () => {
  const v = compile({ type: 'object', 'x-fos-maxTotal': { array: 'tracks', field: 'items', max: 3 } });
  assert.equal(v({ tracks: [{ items: [1, 2] }, { items: [3] }] }), true);
  assert.equal(v({ tracks: [{ items: [1, 2] }, { items: [3, 4] }] }), false);
  assert.equal(v.errors?.[0].keyword, 'x-fos-maxTotal');
  assert.equal(v({ tracks: 'none' }), true);
});

test('the keywords reject a malformed use in a schema', () => {
  assert.throws(() => compile({ 'x-fos-lte': ['start'] }));
  assert.throws(() => compile({ 'x-fos-maxTotal': { array: 'tracks' } }));
});
