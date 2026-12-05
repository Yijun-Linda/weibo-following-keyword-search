import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { readJSON, writeJSON } from '../src/storage.js';

function fakeBackend(initial = {}) {
  const data = new Map(Object.entries(initial));

  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    snapshot: () => Object.fromEntries(data)
  };
}

describe('readJSON', () => {
  test('键存在时解析出原对象', () => {
    const backend = fakeBackend({ k: JSON.stringify({ a: 1 }) });

    assert.deepEqual(readJSON('k', null, backend), { a: 1 });
  });

  test('键不存在时退回 fallback', () => {
    assert.deepEqual(readJSON('missing', { fallback: true }, fakeBackend()), { fallback: true });
  });

  test('内容损坏时退回 fallback 并上报错误', () => {
    const backend = fakeBackend({ k: '{不是 JSON' });
    const seen = [];

    const value = readJSON('k', 'fallback', backend, (key, error) => {
      seen.push([key, error instanceof Error]);
    });

    assert.equal(value, 'fallback');
    assert.deepEqual(seen, [['k', true]]);
  });

  test('后端不可用时不抛错', () => {
    const broken = {
      getItem() {
        throw new Error('storage disabled');
      }
    };

    assert.equal(readJSON('k', 'fallback', broken, () => {}), 'fallback');
  });
});

describe('writeJSON', () => {
  test('写入后能原样读回', () => {
    const backend = fakeBackend();

    writeJSON('k', { list: [1, 2, 3] }, backend);

    assert.deepEqual(readJSON('k', null, backend), { list: [1, 2, 3] });
  });

  test('配额超限时向上抛错，不静默吞掉', () => {
    const full = {
      getItem: () => null,
      setItem() {
        throw new Error('QuotaExceededError');
      }
    };

    assert.throws(() => writeJSON('k', { big: 'x'.repeat(10) }, full), /QuotaExceededError/);
  });
});
