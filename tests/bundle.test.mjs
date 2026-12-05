/**
 * 产物冒烟测试。
 *
 * 单元测试证明判断逻辑对，这个文件证明打出来的单文件在页面环境里能加载、
 * 能把菜单注册上、在详情页不会一进来就崩。用的是最小化的假页面，
 * 不覆盖 DOM 选择器能否抓到东西，那部分靠手工验证。
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ARTIFACT = join(ROOT, 'weibo-following-search.user.js');

function makeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));

  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
    clear: () => data.clear(),
    key: index => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    }
  };
}

function runBundle({ href, storage = makeStorage() }) {
  const menus = [];
  const alerts = [];
  const openedTabs = [];

  const document = {
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ click() {}, remove() {} }),
    body: { appendChild() {} }
  };

  const context = {
    location: new URL(href),
    document,
    localStorage: storage,
    console: { log() {}, warn() {} },
    alert: message => alerts.push(message),
    confirm: () => true,
    setTimeout: () => 0,
    clearTimeout: () => {},
    URL,
    URLSearchParams,
    Blob: class {
      constructor(parts) {
        this.parts = parts;
      }
    },
    GM_getValue: (key, fallback) => fallback,
    GM_setValue: () => {},
    GM_openInTab: url => {
      openedTabs.push(url);
      return { close() {} };
    },
    GM_registerMenuCommand: (name, handler) => {
      menus.push({ name, handler });
    }
  };

  vm.runInNewContext(readFileSync(ARTIFACT, 'utf8'), context, { timeout: 5000 });

  return { menus, alerts, openedTabs, storage };
}

describe('产物在搜索页', { skip: !existsSync(ARTIFACT) && '先跑 npm run build' }, () => {
  test('菜单项全部注册，文案是中文', () => {
    const { menus } = runBundle({ href: 'https://s.weibo.com/weibo?q=%E6%B5%8B%E8%AF%95' });

    assert.ok(menus.length >= 10, `只注册了 ${menus.length} 个菜单项`);
    assert.ok(menus.some(menu => menu.name.startsWith('第一步：采集')));
    assert.ok(menus.some(menu => menu.name.startsWith('第二步：开始批量补全正文')));
    assert.ok(menus.some(menu => menu.name.startsWith('最后：导出JSON文件')));
    assert.ok(menus.every(menu => typeof menu.handler === 'function'));
  });

  test('菜单文案里不残留英文动词', () => {
    const { menus } = runBundle({ href: 'https://s.weibo.com/weibo?q=test' });

    for (const menu of menus) {
      assert.ok(!/collect/i.test(menu.name), `菜单项仍含 collect：${menu.name}`);
    }
  });
});

describe('产物在详情页', { skip: !existsSync(ARTIFACT) && '先跑 npm run build' }, () => {
  test('加载不抛错，也不注册搜索页菜单', () => {
    const { menus } = runBundle({ href: 'https://weibo.com/1234567890/AbCdEf' });

    assert.equal(menus.length, 0);
  });

  test('不是单条微博路径时不启动正文提取', () => {
    const { menus, openedTabs } = runBundle({ href: 'https://weibo.com/u/1234567890' });

    assert.equal(menus.length, 0);
    assert.equal(openedTabs.length, 0);
  });
});
