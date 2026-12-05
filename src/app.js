
/**
 * 浏览器侧应用层。
 *
 * 这个文件承担三件事：读页面 DOM、维护 localStorage 与 GM 存储里的任务状态、
 * 调度后台标签页提取正文。可以复用的判断逻辑都在 core.js，读写封装在 storage.js。
 *
 * 打包产物是仓库根目录的 weibo-following-search.user.js，不要手改产物。
 */

import {
  LEGACY_KEYWORD,
  LEGACY_RESULT_KEY,
  LEGACY_SOURCE_KEY,
  SLOTS,
  SLOT_JOB_KEY,
  SLOT_RESULT_KEY,
  WORKER_COUNT,
  buildExportRows,
  buildQueue,
  canonicalUrl as canonicalUrlWithBase,
  combineResults,
  getBatchLockKey,
  getBatchStateKey,
  getCollectStateKey,
  getSafeFilename,
  getSourceKey,
  getV32ResultKey,
  getV33ResultKey,
  getWeiboId,
  isLockActive,
  legacySourceFrom,
  mergeSourceItems,
  normalizeUrl,
  progressOf
} from './core.js';

import { readJSON, writeJSON } from './storage.js';

(() => {
  'use strict';

  // 版本号由 scripts/build.mjs 从 package.json 注入
  const VERSION = __VERSION__;

  // 单条微博最长等待时间
  const ITEM_TIMEOUT = 60000;

  // 详情页正文最长等待时间
  const DETAIL_WAIT_MS = 45000;

  // 正文检测间隔
  const TEXT_POLL_MS = 500;

  // 连续稳定次数
  const STABLE_COUNT_REQUIRED = 3;

  const sleep = ms =>
    new Promise(resolve => setTimeout(resolve, ms));

  const log = (...args) =>
    console.log('[微博v' + VERSION + ']', ...args);

  // 页面里的链接可能是相对路径，解析基准必须是当前页面而不是写死的域名，
  // 否则在 s.weibo.com 上相对链接会被当成站外链接丢掉。
  const canonicalUrl = url => canonicalUrlWithBase(url, location.href);

  // =========================================================
  // 一、页面环境读取
  // =========================================================

  function getSearchKeyword() {
    const params = new URLSearchParams(location.search);

    let keyword =
      params.get('q') ||
      params.get('keyword') ||
      '';

    if (!keyword) {
      const input = document.querySelector(
        'input[name="q"], input[name="keyword"]'
      );

      keyword = input?.value || '';
    }

    return keyword.trim();
  }

  // =========================================================
  // 二、关键词数据读取与合并
  // =========================================================

  function getSource() {
    const keyword = getSearchKeyword();

    if (!keyword) {
      alert(
        '无法识别当前搜索关键词。\n\n' +
        '请在微博搜索结果页面运行脚本。'
      );

      return null;
    }

    const key = getSourceKey(keyword);
    let source = readJSON(key, null);

    // 兼容 v3.1「非线性」数据，只复制前 184 条到 v3.2 来源区，旧数据不动
    if (!Array.isArray(source) && keyword === LEGACY_KEYWORD) {
      const migrated = legacySourceFrom(
        readJSON(LEGACY_SOURCE_KEY, null)
      );

      if (migrated) {
        source = migrated;

        writeJSON(key, source);

        log('已兼容读取旧版数据：', source.length, '条；旧数据未被修改。');
      }
    }

    if (!Array.isArray(source)) {
      alert(
        `关键词「${keyword}」还没有采集数据。\n\n` +
        '请先运行「采集当前关键词搜索结果」。'
      );

      return null;
    }

    return source;
  }

  function getCombinedResults() {
    const keyword = getSearchKeyword();

    // 顺序即优先级：v3.1 旧结果只读，v3.2 次之，v3.3 覆盖前两者
    const legacy = keyword === LEGACY_KEYWORD
      ? readJSON(LEGACY_RESULT_KEY, [])
      : [];

    return combineResults(
      legacy,
      readJSON(getV32ResultKey(keyword), []),
      readJSON(getV33ResultKey(keyword), [])
    );
  }

  function saveV33Result(item) {
    const key = getV33ResultKey(
      getSearchKeyword()
    );

    const results = readJSON(key, []);

    const index = results.findIndex(
      x => x.id === item.id
    );

    if (index >= 0) {
      results[index] = item;
    } else {
      results.push(item);
    }

    writeJSON(key, results);
  }

  // =========================================================
  // 三、搜索结果页采集
  // =========================================================

  function getItemUrl(card) {
    const candidates = [
      ...card.querySelectorAll('a[href]')
    ]
      .map(a => {
        const href = (
          a.getAttribute('href') || ''
        ).trim();

        const url = canonicalUrl(href);

        if (!url) return null;

        return {
          url,
          text: (
            a.innerText ||
            a.textContent ||
            ''
          ).trim()
        };
      })
      .filter(Boolean);

    if (!candidates.length) return '';

    const timeLink = candidates.find(item =>
      /^\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}/.test(item.text) ||
      /^\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}/.test(item.text) ||
      /^\d{4}-\d{1,2}-\d{1,2}/.test(item.text)
    );

    return (timeLink || candidates[0]).url;
  }

  function extractSearchCards() {
    const contentNodes = [
      ...document.querySelectorAll(
        'p[node-type="feed_list_content"]'
      )
    ];

    const found = new Map();

    for (const contentNode of contentNodes) {
      const card = contentNode.closest('.card-wrap');

      if (!card) continue;

      const authorNode = card.querySelector(
        'p[nick-name]'
      );

      const author =
        authorNode?.getAttribute('nick-name') ||
        authorNode?.innerText?.trim() ||
        '';

      const url = getItemUrl(card);

      if (!url) continue;

      const id = getWeiboId(url);

      if (!id) continue;

      const content = (contentNode.innerText || '')
        .replace(/\u00a0/g, ' ')
        .trim();

      const timeLink = [
        ...card.querySelectorAll('a[href]')
      ].find(a => {
        return canonicalUrl(
          a.getAttribute('href') || ''
        ) === url;
      });

      const time = (
        timeLink?.innerText ||
        timeLink?.textContent ||
        ''
      ).trim();

      if (!found.has(id)) {
        found.set(id, {
          id,
          author,
          time,
          link: url,
          content,
          collectedAt: new Date().toISOString()
        });
      }
    }

    return [...found.values()];
  }

  function getNextPageUrl() {
    const next = document.querySelector(
      'a.next[href]'
    );

    if (!next) return '';

    const href = (
      next.getAttribute('href') || ''
    ).trim();

    if (
      !href ||
      href === '#' ||
      href.startsWith('javascript:')
    ) {
      return '';
    }

    try {
      const url = new URL(href, location.href);

      if (url.hostname !== 's.weibo.com') {
        return '';
      }

      return url.href;

    } catch (error) {
      return '';
    }
  }

  function getCollectState() {
    const keyword = getSearchKeyword();

    return readJSON(
      getCollectStateKey(keyword),
      {
        running: false,
        keyword,
        visited: [],
        pageCount: 0,
        collected: 0,
        startedAt: null,
        updatedAt: null
      }
    );
  }

  function saveCollectState(state) {
    state.updatedAt = new Date().toISOString();

    writeJSON(
      getCollectStateKey(getSearchKeyword()),
      state
    );
  }

  function stopCollect(message) {
    const state = getCollectState();

    state.running = false;
    saveCollectState(state);

    log('采集结束：', message);

    alert(
      '搜索结果采集结束。\n\n' +
      message +
      '\n\n' +
      `累计采集：${state.collected} 条\n` +
      `访问页面：${state.pageCount} 页`
    );
  }

  async function collectCurrentPage() {
    const keyword = getSearchKeyword();

    if (!keyword) {
      stopCollect('无法识别搜索关键词。');
      return;
    }

    const state = getCollectState();

    if (!state.running) return;

    if (state.keyword !== keyword) {
      state.running = false;
      saveCollectState(state);

      alert(
        '检测到搜索关键词发生变化。\n' +
        '为避免混合不同关键词的数据，已停止采集。'
      );

      return;
    }

    const currentPage = location.href;

    if (state.visited.includes(currentPage)) {
      stopCollect(
        '当前页面已经访问过，已停止以避免重复翻页。'
      );

      return;
    }

    state.visited.push(currentPage);
    state.pageCount++;

    const pageItems = extractSearchCards();

    if (!pageItems.length) {
      state.running = false;
      saveCollectState(state);

      log('当前页没有识别到有效搜索结果卡片。');

      alert(
        '当前页面没有识别到有效的搜索结果卡片。\n\n' +
        '为了避免误采集，脚本已停止。'
      );

      return;
    }

    const sourceKey = getSourceKey(keyword);

    const { items: newSource, added } = mergeSourceItems(
      readJSON(sourceKey, []),
      pageItems
    );

    writeJSON(sourceKey, newSource);

    state.collected = newSource.length;
    saveCollectState(state);

    log(
      `第 ${state.pageCount} 页采集完成`,
      '本页识别：', pageItems.length,
      '新增：', added,
      '累计：', newSource.length
    );

    const nextUrl = getNextPageUrl();

    if (!nextUrl) {
      stopCollect(
        '没有找到下一页链接，已到达搜索结果末页。'
      );

      return;
    }

    if (state.visited.includes(nextUrl)) {
      stopCollect(
        '下一页已经访问过，为避免循环翻页，已停止。'
      );

      return;
    }

    log('准备进入下一页：', nextUrl);

    saveCollectState(state);

    await sleep(1200);

    if (getCollectState().running) {
      location.href = nextUrl;
    }
  }

  function startCollect() {
    const keyword = getSearchKeyword();

    if (!keyword) {
      alert('无法识别当前搜索关键词。');
      return;
    }

    if (!confirm(
      `即将采集当前搜索关键词：\n\n「${keyword}」\n\n` +
      '脚本会自动翻页，并按微博ID去重。\n' +
      '已有数据会保留，不会清空。\n\n' +
      '确认开始吗？'
    )) {
      return;
    }

    const state = {
      running: true,
      keyword,
      visited: [],
      pageCount: 0,
      collected: 0,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    saveCollectState(state);

    log('开始采集关键词：', keyword);

    collectCurrentPage();
  }

  function pauseCollect() {
    const state = getCollectState();

    state.running = false;
    saveCollectState(state);

    alert(
      '已暂停自动采集。\n\n' +
      '已经采集的数据会保留。'
    );
  }

  function resumeCollect() {
    const state = getCollectState();

    if (
      !state.keyword ||
      state.keyword !== getSearchKeyword()
    ) {
      alert('采集任务关键词与当前页面不一致，无法恢复。');
      return;
    }

    if (state.running) {
      alert('采集任务已经在运行。');
      return;
    }

    state.running = true;
    saveCollectState(state);

    collectCurrentPage();
  }

  function autoCollectIfNeeded() {
    const state = getCollectState();

    if (!state.running) return;

    if (state.keyword !== getSearchKeyword()) {
      state.running = false;
      saveCollectState(state);

      log('关键词发生变化，自动采集已停止。');
      return;
    }

    log('检测到未完成的采集任务，准备继续。');

    setTimeout(() => {
      if (getCollectState().running) {
        collectCurrentPage();
      }
    }, 1800);
  }

  function showCollectProgress() {
    const state = getCollectState();

    const source = readJSON(
      getSourceKey(getSearchKeyword()),
      []
    );

    alert(
      `当前关键词：${getSearchKeyword()}\n` +
      `已采集微博：${Array.isArray(source) ? source.length : 0} 条\n` +
      `已访问页面：${state.pageCount || 0} 页\n` +
      `采集运行中：${state.running ? '是' : '否'}`
    );
  }

  // =========================================================
  // 四、批量任务状态
  // =========================================================

  function getBatchState() {
    return readJSON(
      getBatchStateKey(getSearchKeyword()),
      {
        running: false,
        paused: false,
        completed: 0,
        failed: 0,
        current: 0,
        total: 0,
        startedAt: null,
        updatedAt: null
      }
    );
  }

  function saveBatchState(state) {
    state.updatedAt = new Date().toISOString();

    writeJSON(
      getBatchStateKey(getSearchKeyword()),
      state
    );
  }

  // =========================================================
  // 五、详情页正文提取
  // =========================================================

  function getTextFromDetail() {
    const selectors = [
      '.wbpro-feed-ogText [class*="_wbtext_"]',
      '.wbpro-feed-ogText',
      'p[node-type="feed_list_content"]'
    ];

    let element = null;

    for (const selector of selectors) {
      const candidates = [
        ...document.querySelectorAll(selector)
      ];

      element = candidates.find(node =>
        (node.innerText || '').trim().length > 0
      );

      if (element) break;
    }

    if (!element) return '';

    const clone = element.cloneNode(true);

    clone.querySelectorAll('img').forEach(img => {
      img.replaceWith(
        document.createTextNode(img.alt || '')
      );
    });

    clone.querySelectorAll(
      'a[action-type="podcast_audio"]'
    ).forEach(a => {
      a.replaceWith(
        document.createTextNode(a.innerText || '')
      );
    });

    clone.querySelectorAll(
      'script, style, button'
    ).forEach(node => node.remove());

    return (clone.innerText || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r\n/g, '\n')
      .trim();
  }

  function tryExpandFullText() {
    const roots = [
      ...document.querySelectorAll(
        '.wbpro-feed-ogText, .detail, .card-wrap'
      )
    ];

    const candidates = [];

    for (const root of roots) {
      candidates.push(
        ...root.querySelectorAll('a, button, span')
      );
    }

    for (const node of candidates) {
      const text = (
        node.innerText ||
        node.textContent ||
        ''
      ).trim();

      if (
        text === '展开全文' ||
        text === '展开更多' ||
        text === '显示更多'
      ) {
        try {
          node.click();
        } catch (error) {
          // 忽略单个展开按钮的点击错误
        }
      }
    }
  }

  // =========================================================
  // 六、详情页 Worker
  // =========================================================

  async function detailWorker() {
    log('详情页工作器已启动：', location.href);

    const startedAt = Date.now();
    const handled = new Set();

    while (Date.now() - startedAt < 180000) {
      const currentUrl = canonicalUrl(location.href);

      if (!currentUrl) {
        await sleep(500);
        continue;
      }

      for (const slot of SLOTS) {
        const job = globalThis.GM_getValue(
          SLOT_JOB_KEY(slot),
          null
        );

        if (
          !job ||
          !job.jobId ||
          handled.has(job.jobId)
        ) {
          continue;
        }

        const targetUrl = canonicalUrl(job.url || '');

        if (
          !targetUrl ||
          targetUrl !== currentUrl
        ) {
          continue;
        }

        handled.add(job.jobId);

        log(
          `详情页命中 Worker ${slot} 任务：`,
          job.id
        );

        const started = Date.now();

        let lastText = '';
        let stableCount = 0;
        let finalText = '';

        while (Date.now() - started < DETAIL_WAIT_MS) {
          tryExpandFullText();

          const currentText = getTextFromDetail();

          if (
            currentText &&
            currentText === lastText
          ) {
            stableCount++;
          } else {
            stableCount = 0;
          }

          lastText = currentText;
          finalText = currentText;

          if (
            currentText &&
            stableCount >= STABLE_COUNT_REQUIRED
          ) {
            break;
          }

          await sleep(TEXT_POLL_MS);
        }

        const result = {
          jobId: job.jobId,
          id: job.id,
          content: finalText,
          length: finalText.length,
          stable: stableCount >= STABLE_COUNT_REQUIRED,
          status: finalText
            ? 'extracted_unverified'
            : 'failed',
          error: finalText
            ? ''
            : '未能提取到详情页正文',
          extractedAt: new Date().toISOString()
        };

        globalThis.GM_setValue(
          SLOT_RESULT_KEY(slot),
          result
        );

        log(
          `Worker ${slot} 提取结束，字符数：`,
          result.length,
          '稳定：',
          result.stable
        );

        return;
      }

      await sleep(400);
    }

    log('详情页等待任务超时：', location.href);
  }

  // =========================================================
  // 七、单个 Worker 的任务执行
  // =========================================================

  async function processOneWithSlot(
    item,
    index,
    total,
    slot,
    runId
  ) {
    const keyword = getSearchKeyword();
    const url = normalizeUrl(item);

    if (!url) {
      saveV33Result({
        id: item.id,
        author: item.author || '',
        time: item.time || '',
        url: '',
        content: '',
        status: 'failed',
        error: '无有效详情页链接',
        originalIndex: index,
        runId,
        worker: slot
      });

      return false;
    }

    const jobId =
      `v33_${runId}_${slot}_${Date.now()}_` +
      Math.random().toString(36).slice(2, 7);

    globalThis.GM_setValue(
      SLOT_RESULT_KEY(slot),
      null
    );

    globalThis.GM_setValue(
      SLOT_JOB_KEY(slot),
      {
        jobId,
        id: item.id,
        url,
        originalIndex: index,
        keyword,
        createdAt: new Date().toISOString()
      }
    );

    log(
      `Worker ${slot} 处理 ${index + 1}/${total}：`,
      item.author || '未知作者',
      url
    );

    let tab = null;

    try {
      tab = globalThis.GM_openInTab(url, {
        active: false,
        insert: true,
        setParent: true
      });
    } catch (error) {
      log(`Worker ${slot} 打开详情页失败：`, error);
    }

    if (!tab) {
      globalThis.GM_setValue(SLOT_JOB_KEY(slot), null);

      saveV33Result({
        id: item.id,
        author: item.author || '',
        time: item.time || '',
        url,
        content: '',
        status: 'failed',
        error: '无法打开详情页',
        originalIndex: index,
        runId,
        worker: slot
      });

      return false;
    }

    const started = Date.now();
    let result = null;

    while (Date.now() - started < ITEM_TIMEOUT) {
      const candidate = globalThis.GM_getValue(
        SLOT_RESULT_KEY(slot),
        null
      );

      if (
        candidate &&
        candidate.jobId === jobId
      ) {
        result = candidate;
        break;
      }

      const state = getBatchState();

      if (!state.running || state.paused) {
        break;
      }

      await sleep(400);
    }

    try {
      tab.close();
    } catch (error) {
      log(`Worker ${slot} 关闭详情页时出现提示：`, error);
    }

    // 清理任务槽，避免旧任务误匹配
    const currentJob = globalThis.GM_getValue(
      SLOT_JOB_KEY(slot),
      null
    );

    if (currentJob?.jobId === jobId) {
      globalThis.GM_setValue(SLOT_JOB_KEY(slot), null);
    }

    if (!result) {
      saveV33Result({
        id: item.id,
        author: item.author || '',
        time: item.time || '',
        url,
        content: '',
        status: 'failed',
        error: '等待提取结果超时或任务已暂停',
        originalIndex: index,
        runId,
        worker: slot
      });

      return false;
    }

    const saved = {
      ...result,
      id: item.id,
      author: item.author || '',
      time: item.time || '',
      url,
      oldContent: item.content || '',
      oldLength: (item.content || '').length,
      originalIndex: index,
      runId,
      worker: slot,
      status: result.content
        ? 'extracted_unverified'
        : 'failed'
    };

    saveV33Result(saved);

    log(
      `Worker ${slot} 保存完成：`,
      saved.author,
      '正文长度：',
      saved.length,
      '状态：',
      saved.status
    );

    return saved.status !== 'failed';
  }

  // =========================================================
  // 八、多页面并发调度
  // =========================================================

  async function runBatch() {
    const keyword = getSearchKeyword();
    const source = getSource();

    if (!source || !source.length) {
      alert('当前关键词没有可处理的微博数据。');
      return;
    }

    const lockKey = getBatchLockKey(keyword);
    const existingLock = readJSON(lockKey, null);

    if (isLockActive(existingLock, Date.now())) {
      alert(
        '检测到该关键词已有补全任务运行中。\n\n' +
        '如果之前页面刷新或浏览器崩溃导致任务残留，' +
        '请使用「恢复/重建补全任务」。'
      );

      return;
    }

    const runId =
      `run_${Date.now()}_` +
      Math.random().toString(36).slice(2, 8);

    writeJSON(lockKey, {
      running: true,
      runId,
      heartbeat: Date.now()
    });

    // 已有有效正文的记录全部跳过，包括历史版本留下的结果
    const queue = buildQueue(source, getCombinedResults());

    const state = getBatchState();

    state.running = true;
    state.paused = false;
    state.total = source.length;
    state.current = 0;
    state.runId = runId;
    state.startedAt = new Date().toISOString();
    state.completed = 0;
    state.failed = 0;

    saveBatchState(state);

    log(
      '多页面批量任务启动。',
      '总记录：', source.length,
      '本轮待处理：', queue.length,
      'Worker：', WORKER_COUNT
    );

    if (!queue.length) {
      state.running = false;
      state.paused = false;

      saveBatchState(state);

      writeJSON(lockKey, {
        running: false,
        runId,
        heartbeat: Date.now()
      });

      alert(
        '当前关键词的记录已经全部有有效正文。\n\n' +
        '原有结果未重新处理，可以导出 JSON。'
      );

      return;
    }

    let nextIndex = 0;
    let finished = 0;
    let successCount = 0;
    let failedCount = 0;

    async function workerLoop(slot) {
      while (true) {
        const currentState = getBatchState();

        if (
          !currentState.running ||
          currentState.paused
        ) {
          return;
        }

        const taskIndex = nextIndex++;

        if (taskIndex >= queue.length) {
          return;
        }

        const { item, index } = queue[taskIndex];

        const success = await processOneWithSlot(
          item,
          index,
          source.length,
          slot,
          runId
        );

        finished++;

        if (success) {
          successCount++;
        } else {
          failedCount++;
        }

        const latest = getBatchState();

        latest.completed = successCount;
        latest.failed = failedCount;
        latest.current = finished;

        saveBatchState(latest);

        writeJSON(lockKey, {
          running: true,
          runId,
          heartbeat: Date.now()
        });

        log(
          `整体进度 ${finished}/${queue.length}`,
          '成功：', successCount,
          '失败：', failedCount,
          '当前 Worker：', slot
        );
      }
    }

    await Promise.all(
      SLOTS.slice(0, WORKER_COUNT).map(workerLoop)
    );

    const finalState = getBatchState();
    const stillPaused = finalState.paused;

    finalState.running = false;
    finalState.paused = stillPaused;
    finalState.completed = successCount;
    finalState.failed = failedCount;

    saveBatchState(finalState);

    writeJSON(lockKey, {
      running: false,
      runId,
      heartbeat: Date.now()
    });

    // 只清理本轮任务槽
    for (const slot of SLOTS) {
      const job = globalThis.GM_getValue(
        SLOT_JOB_KEY(slot),
        null
      );

      if (job?.keyword === keyword) {
        globalThis.GM_setValue(SLOT_JOB_KEY(slot), null);
      }
    }

    if (stillPaused) {
      log('任务已暂停。已完成部分已保存。');

      alert(
        `正文补全已暂停。\n\n` +
        `本轮已处理：${finished}/${queue.length}\n` +
        `成功：${successCount}\n` +
        `失败：${failedCount}\n\n` +
        '可使用「继续/恢复正文补全」接着处理。'
      );

      return;
    }

    log('本轮多页面处理完成：', finalState);

    alert(
      `本轮正文补全完成。\n\n` +
      `本轮待处理：${queue.length}\n` +
      `成功：${successCount}\n` +
      `失败：${failedCount}\n\n` +
      '请抽查正文完整性后再导出。'
    );
  }

  function startBatch() {
    const source = getSource();

    if (!source) return;

    const state = getBatchState();

    if (state.running && !state.paused) {
      alert('任务正在运行，请勿重复启动。');
      return;
    }

    if (state.paused) {
      alert('任务处于暂停状态，请使用「继续/恢复正文补全」。');
      return;
    }

    runBatch();
  }

  function pauseBatch() {
    const state = getBatchState();

    if (!state.running) {
      alert('当前没有正在运行的补全任务。');
      return;
    }

    state.paused = true;
    saveBatchState(state);

    log(
      '已请求暂停：当前正在等待的详情页可能会在超时前结束，随后停止领取新任务。'
    );
  }

  function resumeBatch() {
    const keyword = getSearchKeyword();
    const state = getBatchState();

    if (state.running && !state.paused) {
      alert('任务当前正在运行。');
      return;
    }

    // 解除旧锁，重新根据已保存结果构建待处理队列
    writeJSON(
      getBatchLockKey(keyword),
      {
        running: false,
        heartbeat: Date.now(),
        recoveredAt: new Date().toISOString()
      }
    );

    state.running = false;
    state.paused = false;

    saveBatchState(state);

    log(
      '正在根据已有结果重建待处理队列；已成功提取的微博会自动跳过。'
    );

    runBatch();
  }

  function retryFailed() {
    const failed = getCombinedResults().filter(
      item => item.status === 'failed' || !item.content
    );

    if (!failed.length) {
      alert('没有需要重试的失败或空正文记录。');
      return;
    }

    if (!confirm(
      `检测到 ${failed.length} 条失败或空正文记录。\n\n` +
      '将从当前来源中重新筛选所有未成功条目，' +
      '已有有效正文会跳过。继续吗？'
    )) {
      return;
    }

    const state = getBatchState();

    if (state.running && !state.paused) {
      alert('任务正在运行，请勿重复启动。');
      return;
    }

    state.running = false;
    state.paused = false;

    saveBatchState(state);

    runBatch();
  }

  // =========================================================
  // 九、进度查看
  // =========================================================

  function showProgress() {
    const source = getSource();

    if (!source) return;

    const state = getBatchState();

    const { success, failed, remaining } = progressOf(
      source,
      getCombinedResults()
    );

    alert(
      `关键词：${getSearchKeyword()}\n` +
      `有效搜索结果：${source.length} 条\n` +
      `已提取正文：${success} 条\n` +
      `失败记录：${failed} 条\n` +
      `尚未成功提取：${remaining} 条\n\n` +
      `任务运行中：${state.running ? '是' : '否'}\n` +
      `暂停状态：${state.paused ? '是' : '否'}\n` +
      `最近运行ID：${state.runId || '无'}`
    );
  }

  // =========================================================
  // 十、JSON 导出：仅四字段
  // =========================================================

  function exportFile(filename, content) {
    const blob = new Blob(
      [content],
      {
        type: 'application/json;charset=utf-8'
      }
    );

    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');

    anchor.href = url;
    anchor.download = filename;

    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    setTimeout(
      () => URL.revokeObjectURL(url),
      5000
    );
  }

  function exportJSON() {
    const source = getSource();

    if (!source) return;

    const output = buildExportRows(
      source,
      getCombinedResults()
    );

    const missingCount = source.length - output.length;

    if (missingCount > 0) {
      const proceed = confirm(
        `当前可导出的微博正文：${output.length}/${source.length} 条。\n` +
        `还有 ${missingCount} 条没有成功提取。\n\n` +
        '是否仍然导出当前已成功提取的数据？'
      );

      if (!proceed) return;
    }

    if (!output.length) {
      alert('没有可导出的微博正文。');
      return;
    }

    const filename = `${getSafeFilename(getSearchKeyword())}.json`;

    exportFile(
      filename,
      JSON.stringify(output, null, 2)
    );

    log(
      'JSON 导出完成：',
      filename,
      '条数：',
      output.length
    );
  }

  // =========================================================
  // 十一、菜单注册与页面入口
  // =========================================================

  if (
    location.hostname === 'weibo.com' ||
    location.hostname === 'www.weibo.com'
  ) {
    if (
      /^\/\d+\/[A-Za-z0-9]+\/?$/.test(location.pathname)
    ) {
      detailWorker();
    }

    return;
  }

  if (location.hostname === 's.weibo.com') {
    log('v' + VERSION + ' 搜索页控制器已就绪。');
    log('当前关键词：', getSearchKeyword());

    // 搜索采集
    globalThis.GM_registerMenuCommand(
      '第一步：采集当前关键词搜索结果（自动翻页）',
      startCollect
    );

    globalThis.GM_registerMenuCommand(
      '暂停搜索结果采集',
      pauseCollect
    );

    globalThis.GM_registerMenuCommand(
      '恢复搜索结果采集',
      resumeCollect
    );

    globalThis.GM_registerMenuCommand(
      '查看采集进度',
      showCollectProgress
    );

    // 正文补全
    globalThis.GM_registerMenuCommand(
      '第二步：开始批量补全正文（三并发）',
      startBatch
    );

    globalThis.GM_registerMenuCommand(
      '暂停正文补全',
      pauseBatch
    );

    globalThis.GM_registerMenuCommand(
      '继续/恢复正文补全',
      resumeBatch
    );

    globalThis.GM_registerMenuCommand(
      '重试失败记录',
      retryFailed
    );

    globalThis.GM_registerMenuCommand(
      '查看正文补全进度',
      showProgress
    );

    // 导出
    globalThis.GM_registerMenuCommand(
      '最后：导出JSON文件',
      exportJSON
    );

    autoCollectIfNeeded();
  }

})();
