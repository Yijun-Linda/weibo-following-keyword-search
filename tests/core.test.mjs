import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  LEGACY_SOURCE_COUNT,
  LEGACY_VALID_COUNT,
  SLOT_JOB_KEY,
  SLOT_RESULT_KEY,
  buildExportRows,
  buildQueue,
  canonicalUrl,
  combineResults,
  getBatchLockKey,
  getBatchStateKey,
  getCollectStateKey,
  getSafeFilename,
  getSourceKey,
  getV32ResultKey,
  getV33ResultKey,
  getWeiboId,
  hasCompletedContent,
  isLockActive,
  legacySourceFrom,
  mergeSourceItems,
  normalizeUrl,
  progressOf
} from '../src/core.js';

describe('canonicalUrl', () => {
  test('标准微博链接原样收敛', () => {
    assert.equal(
      canonicalUrl('https://weibo.com/1234567890/AbCdEf'),
      'https://weibo.com/1234567890/AbCdEf'
    );
  });

  test('去掉查询串与末尾斜杠', () => {
    assert.equal(
      canonicalUrl('https://weibo.com/1234567890/AbCdEf?refer_flag=1001030103_&type=comment'),
      'https://weibo.com/1234567890/AbCdEf'
    );
    assert.equal(
      canonicalUrl('https://weibo.com/1234567890/AbCdEf/'),
      'https://weibo.com/1234567890/AbCdEf'
    );
  });

  test('www 主机也算微博', () => {
    assert.equal(
      canonicalUrl('https://www.weibo.com/1234567890/AbCdEf'),
      'https://weibo.com/1234567890/AbCdEf'
    );
  });

  test('相对链接按 base 解析', () => {
    assert.equal(
      canonicalUrl('/1234567890/AbCdEf', 'https://weibo.com/1234567890/XYZ'),
      'https://weibo.com/1234567890/AbCdEf'
    );
  });

  test('个人主页、搜索页、站外链接都不算单条微博', () => {
    assert.equal(canonicalUrl('https://weibo.com/u/1234567890'), '');
    assert.equal(canonicalUrl('https://s.weibo.com/weibo?q=%E9%9D%9E%E7%BA%BF%E6%80%A7'), '');
    assert.equal(canonicalUrl('https://m.weibo.cn/1234567890/AbCdEf'), '');
    assert.equal(canonicalUrl('https://example.com/1234567890/AbCdEf'), '');
  });

  test('空值与非链接文本返回空串', () => {
    assert.equal(canonicalUrl(''), '');
    assert.equal(canonicalUrl('不是链接'), '');
  });
});

describe('getWeiboId', () => {
  test('复合主键由 uid 与 mid 拼成', () => {
    assert.equal(
      getWeiboId('https://weibo.com/1234567890/AbCdEf'),
      '1234567890_AbCdEf'
    );
  });

  test('带查询串的链接拿不到主键，必须先规范化', () => {
    assert.equal(
      getWeiboId('https://weibo.com/1234567890/AbCdEf?x=1'),
      ''
    );
  });

  test('空值不抛错', () => {
    assert.equal(getWeiboId(''), '');
    assert.equal(getWeiboId(null), '');
  });
});

describe('getSafeFilename', () => {
  test('保留中文关键词', () => {
    assert.equal(getSafeFilename('非线性'), 'weibo_非线性');
  });

  test('替换文件系统非法字符', () => {
    assert.equal(getSafeFilename('a/b:c*d?e"f<g>h|i'), 'weibo_a_b_c_d_e_f_g_h_i');
  });

  test('空关键词退回 export', () => {
    assert.equal(getSafeFilename(''), 'weibo_export');
    assert.equal(getSafeFilename('   '), 'weibo_export');
    assert.equal(getSafeFilename(undefined), 'weibo_export');
  });
});

describe('存储键', () => {
  test('按关键词隔离，编码后不冲突', () => {
    assert.equal(getSourceKey('非线性'), 'WB_V32_SOURCE_%E9%9D%9E%E7%BA%BF%E6%80%A7');
    assert.notEqual(getSourceKey('非线性'), getSourceKey('非线性 '));
    assert.equal(getSourceKey(''), 'WB_V32_SOURCE_unknown');
  });

  test('六个键各自独立', () => {
    const keys = [
      getSourceKey('k'),
      getV32ResultKey('k'),
      getCollectStateKey('k'),
      getV33ResultKey('k'),
      getBatchStateKey('k'),
      getBatchLockKey('k')
    ];

    assert.equal(new Set(keys).size, keys.length);
  });

  test('任务槽与结果槽按 slot 命名', () => {
    assert.equal(SLOT_JOB_KEY('A'), 'WB_V33_SLOT_A_JOB');
    assert.equal(SLOT_RESULT_KEY('C'), 'WB_V33_SLOT_C_RESULT');
  });
});

describe('hasCompletedContent', () => {
  test('有正文且未标失败才算完成', () => {
    assert.equal(hasCompletedContent({ content: '正文' }), true);
    assert.equal(hasCompletedContent({ content: '正文', status: 'extracted_unverified' }), true);
  });

  test('空正文、失败标记、非字符串都不算完成', () => {
    assert.equal(hasCompletedContent({ content: '' }), false);
    assert.equal(hasCompletedContent({ content: '   ' }), false);
    assert.equal(hasCompletedContent({ content: '正文', status: 'failed' }), false);
    assert.equal(hasCompletedContent({ content: 123 }), false);
    assert.equal(hasCompletedContent(null), false);
  });
});

describe('normalizeUrl', () => {
  test('优先 link，其次 url', () => {
    assert.equal(
      normalizeUrl({ link: 'https://weibo.com/1/Abc', url: 'https://weibo.com/2/Def' }),
      'https://weibo.com/1/Abc'
    );
    assert.equal(
      normalizeUrl({ link: '', url: 'https://weibo.com/2/Def' }),
      'https://weibo.com/2/Def'
    );
  });

  test('两个字段都不可用时返回空串', () => {
    assert.equal(normalizeUrl({ link: 'https://s.weibo.com/x' }), '');
    assert.equal(normalizeUrl(null), '');
  });
});

describe('mergeSourceItems', () => {
  test('同 ID 覆盖字段并只统计新增', () => {
    const existing = [
      { id: '1_aaa', author: '甲', content: '旧' },
      { id: '2_bbb', author: '乙' }
    ];
    const incoming = [
      { id: '1_aaa', author: '甲', content: '新' },
      { id: '3_ccc', author: '丙' }
    ];

    const { items, added } = mergeSourceItems(existing, incoming);

    assert.equal(added, 1);
    assert.equal(items.length, 3);
    assert.equal(items.find(item => item.id === '1_aaa').content, '新');
    assert.equal(items.find(item => item.id === '2_bbb').author, '乙');
  });

  test('来源为空或损坏时不抛错', () => {
    const { items, added } = mergeSourceItems(null, [{ id: '1_aaa' }]);

    assert.equal(added, 1);
    assert.equal(items.length, 1);

    const broken = mergeSourceItems({ not: 'array' }, []);
    assert.equal(broken.items.length, 0);
    assert.equal(broken.added, 0);
  });

  test('没有 ID 的条目被跳过', () => {
    const { items, added } = mergeSourceItems([], [{ author: '无 ID' }]);

    assert.equal(added, 0);
    assert.equal(items.length, 0);
  });
});

describe('combineResults', () => {
  test('后面的列表覆盖前面的同 ID 结果', () => {
    const legacy = [{ id: '1_aaa', content: '旧版' }];
    const v32 = [{ id: '1_aaa', content: 'v32' }];
    const v33 = [{ id: '2_bbb', content: 'v33' }];

    const merged = combineResults(legacy, v32, v33);

    assert.equal(merged.length, 2);
    assert.equal(merged.find(item => item.id === '1_aaa').content, 'v32');
    assert.equal(merged.find(item => item.id === '2_bbb').content, 'v33');
  });

  test('非数组与无 ID 条目被忽略', () => {
    const merged = combineResults(null, [{ id: '1_aaa' }], undefined, [{ content: '无 ID' }]);

    assert.equal(merged.length, 1);
  });
});

describe('buildQueue', () => {
  const source = [
    { id: '1_aaa' },
    { id: '2_bbb' },
    { id: '3_ccc' }
  ];

  test('已有正文的条目跳过，失败条目重新入队', () => {
    const queue = buildQueue(source, [
      { id: '1_aaa', content: '正文' },
      { id: '2_bbb', content: '', status: 'failed' }
    ]);

    assert.deepEqual(queue.map(entry => entry.index), [1, 2]);
    assert.deepEqual(queue.map(entry => entry.item.id), ['2_bbb', '3_ccc']);
  });

  test('结果为空时全部入队', () => {
    assert.equal(buildQueue(source, []).length, 3);
  });

  test('来源里的重复 ID 各自保留位置', () => {
    const queue = buildQueue([{ id: '1_aaa' }, { id: '1_aaa' }], []);
    assert.equal(queue.length, 2);
  });
});

describe('buildExportRows', () => {
  const source = [
    { id: '1_aaa', author: '甲', time: '1月1日 10:00', link: 'https://weibo.com/1/aaa' },
    { id: '2_bbb', author: '乙', time: '1月2日 11:00' },
    { id: '3_ccc', author: '丙' }
  ];

  test('只导出有正文的条目，顺序跟来源一致，字段只有四个', () => {
    const rows = buildExportRows(source, [
      { id: '3_ccc', author: '丙', time: '1月3日', url: 'https://weibo.com/3/ccc', content: '第三条' },
      { id: '1_aaa', author: '甲', time: '1月1日 10:00', url: 'https://weibo.com/1/aaa', content: '第一条' }
    ]);

    assert.equal(rows.length, 2);
    assert.deepEqual(Object.keys(rows[0]), ['author', 'time', 'url', 'content']);
    assert.equal(rows[0].content, '第一条');
    assert.equal(rows[1].content, '第三条');
  });

  test('结果缺 author 或 url 时回退到来源字段', () => {
    const rows = buildExportRows([source[0]], [
      { id: '1_aaa', content: '正文' }
    ]);

    assert.equal(rows[0].author, '甲');
    assert.equal(rows[0].time, '1月1日 10:00');
    assert.equal(rows[0].url, 'https://weibo.com/1/aaa');
  });

  test('不在来源里的结果、失败结果都不导出', () => {
    const rows = buildExportRows(source, [
      { id: '9_zzz', content: '不在来源' },
      { id: '2_bbb', content: '', status: 'failed' }
    ]);

    assert.equal(rows.length, 0);
  });
});

describe('progressOf', () => {
  test('按来源范围统计成功、失败与剩余', () => {
    const source = [{ id: '1_aaa' }, { id: '2_bbb' }, { id: '3_ccc' }];
    const results = [
      { id: '1_aaa', content: '正文' },
      { id: '2_bbb', content: '', status: 'failed' },
      { id: '9_zzz', content: '不在来源' }
    ];

    assert.deepEqual(progressOf(source, results), {
      sourceCount: 3,
      success: 1,
      failed: 1,
      remaining: 2
    });
  });

  test('空输入返回全零', () => {
    assert.deepEqual(progressOf(null, null), {
      sourceCount: 0,
      success: 0,
      failed: 0,
      remaining: 0
    });
  });
});

describe('isLockActive', () => {
  const now = 1_800_000_000_000;

  test('心跳新鲜且运行中视为有效', () => {
    assert.equal(isLockActive({ running: true, heartbeat: now - 1000 }, now), true);
  });

  test('心跳超过十分钟视为任务已死', () => {
    assert.equal(isLockActive({ running: true, heartbeat: now - 11 * 60 * 1000 }, now), false);
  });

  test('未运行或没有锁时视为无效', () => {
    assert.equal(isLockActive({ running: false, heartbeat: now }, now), false);
    assert.equal(isLockActive(null, now), false);
  });
});

describe('legacySourceFrom', () => {
  test('条数与预期一致时截取前 184 条', () => {
    const raw = Array.from({ length: LEGACY_SOURCE_COUNT }, (_, index) => ({ id: `${index}_x` }));
    const migrated = legacySourceFrom(raw);

    assert.equal(migrated.length, LEGACY_VALID_COUNT);
    assert.equal(migrated[0].id, '0_x');
    assert.equal(migrated.at(-1).id, `${LEGACY_VALID_COUNT - 1}_x`);
  });

  test('条数不符、非数组时不迁移', () => {
    assert.equal(legacySourceFrom([]), null);
    assert.equal(legacySourceFrom(new Array(191).fill({ id: '1_x' })), null);
    assert.equal(legacySourceFrom(null), null);
  });
});
