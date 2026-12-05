/**
 * 存储封装。
 *
 * 生产环境用浏览器的 localStorage，测试里传入一个实现了 getItem / setItem 的假后端。
 * 键名规则不在这里，在 core.js，避免同一个约定散落两处。
 */

function defaultBackend() {
  return globalThis.localStorage;
}

function defaultOnError(...args) {
  console.warn('[weibo] 读取数据失败：', ...args);
}

/**
 * 读 JSON。键不存在、内容损坏、后端不可用时都退回 fallback，不抛错。
 */
export function readJSON(key, fallback, backend = defaultBackend(), onError = defaultOnError) {
  try {
    const value = backend.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch (error) {
    onError(key, error);
    return fallback;
  }
}

/**
 * 写 JSON。写入失败（典型是配额超限）直接抛出，由调用方决定是否中断，
 * 不静默吞掉，否则会出现「界面上说保存了、实际没写进去」。
 */
export function writeJSON(key, value, backend = defaultBackend()) {
  backend.setItem(key, JSON.stringify(value));
}
