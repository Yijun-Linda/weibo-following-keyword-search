/**
 * 纯逻辑层。
 *
 * 这个文件不读 DOM、不碰 localStorage、不调 GM_* API、不读时钟。
 * 所有输入都由参数传入，因此可以被 node:test 直接覆盖。
 * 浏览器侧的胶水代码在 app.js，存储封装在 storage.js。
 */

export const WORKER_COUNT = 3;

export const SLOTS = ['A', 'B', 'C'];

/** v3.1 旧数据的位置。只读，不覆盖，不删除。 */
export const LEGACY_SOURCE_KEY = 'WB_BULK_DATA_V2';
export const LEGACY_RESULT_KEY = 'WB_DETAIL_DATA_V2';

/** 旧数据只对作者本人的一个关键词有效，其他关键词不会命中这段迁移。 */
export const LEGACY_KEYWORD = '非线性';
export const LEGACY_SOURCE_COUNT = 192;
export const LEGACY_VALID_COUNT = 184;

/** 并发锁的存活时间：超过这个时长没心跳就认为任务已死，可以重建队列。 */
export const LOCK_TTL_MS = 10 * 60 * 1000;

export function getStorageSuffix(keyword) {
  return encodeURIComponent(keyword || 'unknown');
}

export function getSourceKey(keyword) {
  return 'WB_V32_SOURCE_' + getStorageSuffix(keyword);
}

export function getV32ResultKey(keyword) {
  return 'WB_V32_RESULTS_' + getStorageSuffix(keyword);
}

export function getCollectStateKey(keyword) {
  return 'WB_V32_COLLECT_STATE_' + getStorageSuffix(keyword);
}

export function getV33ResultKey(keyword) {
  return 'WB_V33_RESULTS_' + getStorageSuffix(keyword);
}

export function getBatchStateKey(keyword) {
  return 'WB_V33_BATCH_STATE_' + getStorageSuffix(keyword);
}

export function getBatchLockKey(keyword) {
  return 'WB_V33_BATCH_LOCK_' + getStorageSuffix(keyword);
}

export function SLOT_JOB_KEY(slot) {
  return `WB_V33_SLOT_${slot}_JOB`;
}

export function SLOT_RESULT_KEY(slot) {
  return `WB_V33_SLOT_${slot}_RESULT`;
}

const WEIBO_HOSTS = new Set(['weibo.com', 'www.weibo.com']);
const STATUS_PATH = /^\/(\d+)\/([A-Za-z0-9]+)\/?$/;
const STATUS_URL = /^https:\/\/weibo\.com\/(\d+)\/([A-Za-z0-9]+)$/;

/**
 * 把任意形式的微博链接收敛成 https://weibo.com/<uid>/<mid>。
 * 不是微博域名、或者不是单条微博的路径，返回空串。
 */
export function canonicalUrl(url, base = 'https://weibo.com/') {
  try {
    const parsed = new URL(url, base);

    if (!WEIBO_HOSTS.has(parsed.hostname)) {
      return '';
    }

    const match = parsed.pathname.match(STATUS_PATH);

    if (!match) {
      return '';
    }

    return `https://weibo.com/${match[1]}/${match[2]}`;
  } catch (error) {
    return '';
  }
}

/** 把规范链接转成去重用的复合主键，形如 1234567890_AbCdEf。 */
export function getWeiboId(url) {
  const match = (url || '').match(STATUS_URL);

  if (!match) {
    return '';
  }

  return match[1] + '_' + match[2];
}

/** 导出文件名。关键词里的非法字符替换成下划线，空关键词退回 export。 */
export function getSafeFilename(keyword) {
  const cleaned = (keyword || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim();

  return `weibo_${cleaned || 'export'}`;
}

/** 判定一条记录是否已经拿到可用的正文。失败标记优先于正文长度。 */
export function hasCompletedContent(item) {
  return Boolean(
    item &&
    typeof item.content === 'string' &&
    item.content.trim() &&
    item.status !== 'failed'
  );
}

/** 取条目可用的详情页链接，兼容 link 与 url 两种字段。 */
export function normalizeUrl(item) {
  if (!item) {
    return '';
  }

  for (const candidate of [item.link, item.url]) {
    const url = canonicalUrl(candidate || '');

    if (url) {
      return url;
    }
  }

  return '';
}

/**
 * 合并采集阶段的来源列表。
 * 同一 ID 以后到的为准做字段覆盖，返回新增条数供进度提示使用。
 */
export function mergeSourceItems(existing, incoming) {
  const merged = new Map();

  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (item?.id) {
        merged.set(item.id, item);
      }
    }
  }

  let added = 0;

  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (!item?.id) {
      continue;
    }

    if (!merged.has(item.id)) {
      added++;
    }

    merged.set(item.id, { ...merged.get(item.id), ...item });
  }

  return { items: [...merged.values()], added };
}

/**
 * 按顺序合并多份结果列表，后者整体替换前者。
 * 顺序即优先级：v3.1 旧结果 → v3.2 结果 → v3.3 结果。
 */
export function combineResults(...lists) {
  const merged = new Map();

  for (const list of lists) {
    if (!Array.isArray(list)) {
      continue;
    }

    for (const item of list) {
      if (item?.id) {
        merged.set(item.id, item);
      }
    }
  }

  return [...merged.values()];
}

/** 从来源里筛出还没有可用正文的条目，保留原始下标以便日志对齐。 */
export function buildQueue(source, results) {
  const resultMap = new Map(
    (Array.isArray(results) ? results : []).map(item => [item.id, item])
  );

  return (Array.isArray(source) ? source : [])
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !hasCompletedContent(resultMap.get(item.id)));
}

/** 导出用的四字段行，顺序跟来源一致，缺正文的条目跳过。 */
export function buildExportRows(source, results) {
  const sourceIds = new Set(
    (Array.isArray(source) ? source : []).map(item => item.id)
  );

  const resultMap = new Map();

  for (const item of Array.isArray(results) ? results : []) {
    if (!sourceIds.has(item.id)) {
      continue;
    }

    if (!hasCompletedContent(item)) {
      continue;
    }

    resultMap.set(item.id, item);
  }

  const rows = [];

  for (const item of Array.isArray(source) ? source : []) {
    const result = resultMap.get(item.id);

    if (!result) {
      continue;
    }

    rows.push({
      author: result.author || item.author || '',
      time: result.time || item.time || '',
      url: result.url || normalizeUrl(item) || '',
      content: result.content || ''
    });
  }

  return rows;
}

/** 进度面板要的五个数字。 */
export function progressOf(source, results) {
  const sourceList = Array.isArray(source) ? source : [];
  const sourceIds = new Set(sourceList.map(item => item.id));

  const validResults = (Array.isArray(results) ? results : []).filter(
    item => sourceIds.has(item.id)
  );

  const success = validResults.filter(hasCompletedContent).length;
  const failed = validResults.filter(item => item.status === 'failed').length;

  return {
    sourceCount: sourceList.length,
    success,
    failed,
    remaining: Math.max(0, sourceList.length - success)
  };
}

/** 并发锁是否仍然有效。心跳超时视为任务已死。 */
export function isLockActive(lock, now, ttlMs = LOCK_TTL_MS) {
  return Boolean(
    lock &&
    lock.running &&
    now - (lock.heartbeat || 0) < ttlMs
  );
}

/**
 * v3.1 旧来源数据的迁移取值。
 * 只有条数与预期完全一致时才截取前 184 条，其余情况返回 null 表示不迁移。
 */
export function legacySourceFrom(raw) {
  if (Array.isArray(raw) && raw.length === LEGACY_SOURCE_COUNT) {
    return raw.slice(0, LEGACY_VALID_COUNT);
  }

  return null;
}
