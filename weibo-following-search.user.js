// ==UserScript==
// @name              Weibo Following Keyword Search
// @name:zh-CN        微博关注列表关键词搜索与导出
// @namespace         https://github.com/Yijun-Linda/weibo-following-keyword-search
// @version           1.4.0
// @author            @tuzizhang99
// @description       Search Weibo posts by keyword from accounts you follow, then export matched posts as JSON.
// @description:zh-CN 按关键词搜索你关注的人发布的微博，自动翻页采集，三并发补全正文，断点续跑，导出 JSON
// @match             https://s.weibo.com/weibo*
// @match             https://weibo.com/*
// @match             https://www.weibo.com/*
// @grant             GM_openInTab
// @grant             GM_setValue
// @grant             GM_getValue
// @grant             GM_registerMenuCommand
// @run-at            document-idle
// @license           MIT
// @supportURL        https://github.com/Yijun-Linda/weibo-following-keyword-search/issues
// ==/UserScript==

(() => {
  // src/core.js
  var WORKER_COUNT = 3;
  var SLOTS = ["A", "B", "C"];
  var LEGACY_SOURCE_KEY = "WB_BULK_DATA_V2";
  var LEGACY_RESULT_KEY = "WB_DETAIL_DATA_V2";
  var LEGACY_KEYWORD = "非线性";
  var LEGACY_SOURCE_COUNT = 192;
  var LEGACY_VALID_COUNT = 184;
  var LOCK_TTL_MS = 10 * 60 * 1e3;
  function getStorageSuffix(keyword) {
    return encodeURIComponent(keyword || "unknown");
  }
  function getSourceKey(keyword) {
    return "WB_V32_SOURCE_" + getStorageSuffix(keyword);
  }
  function getV32ResultKey(keyword) {
    return "WB_V32_RESULTS_" + getStorageSuffix(keyword);
  }
  function getCollectStateKey(keyword) {
    return "WB_V32_COLLECT_STATE_" + getStorageSuffix(keyword);
  }
  function getV33ResultKey(keyword) {
    return "WB_V33_RESULTS_" + getStorageSuffix(keyword);
  }
  function getBatchStateKey(keyword) {
    return "WB_V33_BATCH_STATE_" + getStorageSuffix(keyword);
  }
  function getBatchLockKey(keyword) {
    return "WB_V33_BATCH_LOCK_" + getStorageSuffix(keyword);
  }
  function SLOT_JOB_KEY(slot) {
    return `WB_V33_SLOT_${slot}_JOB`;
  }
  function SLOT_RESULT_KEY(slot) {
    return `WB_V33_SLOT_${slot}_RESULT`;
  }
  var WEIBO_HOSTS = /* @__PURE__ */ new Set(["weibo.com", "www.weibo.com"]);
  var STATUS_PATH = /^\/(\d+)\/([A-Za-z0-9]+)\/?$/;
  var STATUS_URL = /^https:\/\/weibo\.com\/(\d+)\/([A-Za-z0-9]+)$/;
  function canonicalUrl(url, base = "https://weibo.com/") {
    try {
      const parsed = new URL(url, base);
      if (!WEIBO_HOSTS.has(parsed.hostname)) {
        return "";
      }
      const match = parsed.pathname.match(STATUS_PATH);
      if (!match) {
        return "";
      }
      return `https://weibo.com/${match[1]}/${match[2]}`;
    } catch (error) {
      return "";
    }
  }
  function getWeiboId(url) {
    const match = (url || "").match(STATUS_URL);
    if (!match) {
      return "";
    }
    return match[1] + "_" + match[2];
  }
  function getSafeFilename(keyword) {
    const cleaned = (keyword || "").replace(/[\\/:*?"<>|]/g, "_").trim();
    return `weibo_${cleaned || "export"}`;
  }
  function hasCompletedContent(item) {
    return Boolean(
      item && typeof item.content === "string" && item.content.trim() && item.status !== "failed"
    );
  }
  function normalizeUrl(item) {
    if (!item) {
      return "";
    }
    for (const candidate of [item.link, item.url]) {
      const url = canonicalUrl(candidate || "");
      if (url) {
        return url;
      }
    }
    return "";
  }
  function mergeSourceItems(existing, incoming) {
    const merged = /* @__PURE__ */ new Map();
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
  function combineResults(...lists) {
    const merged = /* @__PURE__ */ new Map();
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
  function buildQueue(source, results) {
    const resultMap = new Map(
      (Array.isArray(results) ? results : []).map((item) => [item.id, item])
    );
    return (Array.isArray(source) ? source : []).map((item, index) => ({ item, index })).filter(({ item }) => !hasCompletedContent(resultMap.get(item.id)));
  }
  function buildExportRows(source, results) {
    const sourceIds = new Set(
      (Array.isArray(source) ? source : []).map((item) => item.id)
    );
    const resultMap = /* @__PURE__ */ new Map();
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
        author: result.author || item.author || "",
        time: result.time || item.time || "",
        url: result.url || normalizeUrl(item) || "",
        content: result.content || ""
      });
    }
    return rows;
  }
  function progressOf(source, results) {
    const sourceList = Array.isArray(source) ? source : [];
    const sourceIds = new Set(sourceList.map((item) => item.id));
    const validResults = (Array.isArray(results) ? results : []).filter(
      (item) => sourceIds.has(item.id)
    );
    const success = validResults.filter(hasCompletedContent).length;
    const failed = validResults.filter((item) => item.status === "failed").length;
    return {
      sourceCount: sourceList.length,
      success,
      failed,
      remaining: Math.max(0, sourceList.length - success)
    };
  }
  function isLockActive(lock, now, ttlMs = LOCK_TTL_MS) {
    return Boolean(
      lock && lock.running && now - (lock.heartbeat || 0) < ttlMs
    );
  }
  function legacySourceFrom(raw) {
    if (Array.isArray(raw) && raw.length === LEGACY_SOURCE_COUNT) {
      return raw.slice(0, LEGACY_VALID_COUNT);
    }
    return null;
  }

  // src/storage.js
  function defaultBackend() {
    return globalThis.localStorage;
  }
  function defaultOnError(...args) {
    console.warn("[weibo] 读取数据失败：", ...args);
  }
  function readJSON(key, fallback, backend = defaultBackend(), onError = defaultOnError) {
    try {
      const value = backend.getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch (error) {
      onError(key, error);
      return fallback;
    }
  }
  function writeJSON(key, value, backend = defaultBackend()) {
    backend.setItem(key, JSON.stringify(value));
  }

  // src/app.js
  (() => {
    "use strict";
    const VERSION = "1.4.0";
    const ITEM_TIMEOUT = 6e4;
    const DETAIL_WAIT_MS = 45e3;
    const TEXT_POLL_MS = 500;
    const STABLE_COUNT_REQUIRED = 3;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const log = (...args) => console.log("[微博v" + VERSION + "]", ...args);
    const canonicalUrl2 = (url) => canonicalUrl(url, location.href);
    function getSearchKeyword() {
      const params = new URLSearchParams(location.search);
      let keyword = params.get("q") || params.get("keyword") || "";
      if (!keyword) {
        const input = document.querySelector(
          'input[name="q"], input[name="keyword"]'
        );
        keyword = input?.value || "";
      }
      return keyword.trim();
    }
    function getSource() {
      const keyword = getSearchKeyword();
      if (!keyword) {
        alert(
          "无法识别当前搜索关键词。\n\n请在微博搜索结果页面运行脚本。"
        );
        return null;
      }
      const key = getSourceKey(keyword);
      let source = readJSON(key, null);
      if (!Array.isArray(source) && keyword === LEGACY_KEYWORD) {
        const migrated = legacySourceFrom(
          readJSON(LEGACY_SOURCE_KEY, null)
        );
        if (migrated) {
          source = migrated;
          writeJSON(key, source);
          log("已兼容读取旧版数据：", source.length, "条；旧数据未被修改。");
        }
      }
      if (!Array.isArray(source)) {
        alert(
          `关键词「${keyword}」还没有采集数据。

请先运行「采集当前关键词搜索结果」。`
        );
        return null;
      }
      return source;
    }
    function getCombinedResults() {
      const keyword = getSearchKeyword();
      const legacy = keyword === LEGACY_KEYWORD ? readJSON(LEGACY_RESULT_KEY, []) : [];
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
        (x) => x.id === item.id
      );
      if (index >= 0) {
        results[index] = item;
      } else {
        results.push(item);
      }
      writeJSON(key, results);
    }
    function getItemUrl(card) {
      const candidates = [
        ...card.querySelectorAll("a[href]")
      ].map((a) => {
        const href = (a.getAttribute("href") || "").trim();
        const url = canonicalUrl2(href);
        if (!url) return null;
        return {
          url,
          text: (a.innerText || a.textContent || "").trim()
        };
      }).filter(Boolean);
      if (!candidates.length) return "";
      const timeLink = candidates.find(
        (item) => /^\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}/.test(item.text) || /^\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}/.test(item.text) || /^\d{4}-\d{1,2}-\d{1,2}/.test(item.text)
      );
      return (timeLink || candidates[0]).url;
    }
    function extractSearchCards() {
      const contentNodes = [
        ...document.querySelectorAll(
          'p[node-type="feed_list_content"]'
        )
      ];
      const found = /* @__PURE__ */ new Map();
      for (const contentNode of contentNodes) {
        const card = contentNode.closest(".card-wrap");
        if (!card) continue;
        const authorNode = card.querySelector(
          "p[nick-name]"
        );
        const author = authorNode?.getAttribute("nick-name") || authorNode?.innerText?.trim() || "";
        const url = getItemUrl(card);
        if (!url) continue;
        const id = getWeiboId(url);
        if (!id) continue;
        const content = (contentNode.innerText || "").replace(/\u00a0/g, " ").trim();
        const timeLink = [
          ...card.querySelectorAll("a[href]")
        ].find((a) => {
          return canonicalUrl2(
            a.getAttribute("href") || ""
          ) === url;
        });
        const time = (timeLink?.innerText || timeLink?.textContent || "").trim();
        if (!found.has(id)) {
          found.set(id, {
            id,
            author,
            time,
            link: url,
            content,
            collectedAt: (/* @__PURE__ */ new Date()).toISOString()
          });
        }
      }
      return [...found.values()];
    }
    function getNextPageUrl() {
      const next = document.querySelector(
        "a.next[href]"
      );
      if (!next) return "";
      const href = (next.getAttribute("href") || "").trim();
      if (!href || href === "#" || href.startsWith("javascript:")) {
        return "";
      }
      try {
        const url = new URL(href, location.href);
        if (url.hostname !== "s.weibo.com") {
          return "";
        }
        return url.href;
      } catch (error) {
        return "";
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
      state.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      writeJSON(
        getCollectStateKey(getSearchKeyword()),
        state
      );
    }
    function stopCollect(message) {
      const state = getCollectState();
      state.running = false;
      saveCollectState(state);
      log("采集结束：", message);
      alert(
        "搜索结果采集结束。\n\n" + message + `

累计采集：${state.collected} 条
访问页面：${state.pageCount} 页`
      );
    }
    async function collectCurrentPage() {
      const keyword = getSearchKeyword();
      if (!keyword) {
        stopCollect("无法识别搜索关键词。");
        return;
      }
      const state = getCollectState();
      if (!state.running) return;
      if (state.keyword !== keyword) {
        state.running = false;
        saveCollectState(state);
        alert(
          "检测到搜索关键词发生变化。\n为避免混合不同关键词的数据，已停止采集。"
        );
        return;
      }
      const currentPage = location.href;
      if (state.visited.includes(currentPage)) {
        stopCollect(
          "当前页面已经访问过，已停止以避免重复翻页。"
        );
        return;
      }
      state.visited.push(currentPage);
      state.pageCount++;
      const pageItems = extractSearchCards();
      if (!pageItems.length) {
        state.running = false;
        saveCollectState(state);
        log("当前页没有识别到有效搜索结果卡片。");
        alert(
          "当前页面没有识别到有效的搜索结果卡片。\n\n为了避免误采集，脚本已停止。"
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
        "本页识别：",
        pageItems.length,
        "新增：",
        added,
        "累计：",
        newSource.length
      );
      const nextUrl = getNextPageUrl();
      if (!nextUrl) {
        stopCollect(
          "没有找到下一页链接，已到达搜索结果末页。"
        );
        return;
      }
      if (state.visited.includes(nextUrl)) {
        stopCollect(
          "下一页已经访问过，为避免循环翻页，已停止。"
        );
        return;
      }
      log("准备进入下一页：", nextUrl);
      saveCollectState(state);
      await sleep(1200);
      if (getCollectState().running) {
        location.href = nextUrl;
      }
    }
    function startCollect() {
      const keyword = getSearchKeyword();
      if (!keyword) {
        alert("无法识别当前搜索关键词。");
        return;
      }
      if (!confirm(
        `即将采集当前搜索关键词：

「${keyword}」

脚本会自动翻页，并按微博ID去重。
已有数据会保留，不会清空。

确认开始吗？`
      )) {
        return;
      }
      const state = {
        running: true,
        keyword,
        visited: [],
        pageCount: 0,
        collected: 0,
        startedAt: (/* @__PURE__ */ new Date()).toISOString(),
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      saveCollectState(state);
      log("开始采集关键词：", keyword);
      collectCurrentPage();
    }
    function pauseCollect() {
      const state = getCollectState();
      state.running = false;
      saveCollectState(state);
      alert(
        "已暂停自动采集。\n\n已经采集的数据会保留。"
      );
    }
    function resumeCollect() {
      const state = getCollectState();
      if (!state.keyword || state.keyword !== getSearchKeyword()) {
        alert("采集任务关键词与当前页面不一致，无法恢复。");
        return;
      }
      if (state.running) {
        alert("采集任务已经在运行。");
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
        log("关键词发生变化，自动采集已停止。");
        return;
      }
      log("检测到未完成的采集任务，准备继续。");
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
        `当前关键词：${getSearchKeyword()}
已采集微博：${Array.isArray(source) ? source.length : 0} 条
已访问页面：${state.pageCount || 0} 页
采集运行中：${state.running ? "是" : "否"}`
      );
    }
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
      state.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      writeJSON(
        getBatchStateKey(getSearchKeyword()),
        state
      );
    }
    function getTextFromDetail() {
      const selectors = [
        '.wbpro-feed-ogText [class*="_wbtext_"]',
        ".wbpro-feed-ogText",
        'p[node-type="feed_list_content"]'
      ];
      let element = null;
      for (const selector of selectors) {
        const candidates = [
          ...document.querySelectorAll(selector)
        ];
        element = candidates.find(
          (node) => (node.innerText || "").trim().length > 0
        );
        if (element) break;
      }
      if (!element) return "";
      const clone = element.cloneNode(true);
      clone.querySelectorAll("img").forEach((img) => {
        img.replaceWith(
          document.createTextNode(img.alt || "")
        );
      });
      clone.querySelectorAll(
        'a[action-type="podcast_audio"]'
      ).forEach((a) => {
        a.replaceWith(
          document.createTextNode(a.innerText || "")
        );
      });
      clone.querySelectorAll(
        "script, style, button"
      ).forEach((node) => node.remove());
      return (clone.innerText || "").replace(/\u00a0/g, " ").replace(/\r\n/g, "\n").trim();
    }
    function tryExpandFullText() {
      const roots = [
        ...document.querySelectorAll(
          ".wbpro-feed-ogText, .detail, .card-wrap"
        )
      ];
      const candidates = [];
      for (const root of roots) {
        candidates.push(
          ...root.querySelectorAll("a, button, span")
        );
      }
      for (const node of candidates) {
        const text = (node.innerText || node.textContent || "").trim();
        if (text === "展开全文" || text === "展开更多" || text === "显示更多") {
          try {
            node.click();
          } catch (error) {
          }
        }
      }
    }
    async function detailWorker() {
      log("详情页工作器已启动：", location.href);
      const startedAt = Date.now();
      const handled = /* @__PURE__ */ new Set();
      while (Date.now() - startedAt < 18e4) {
        const currentUrl = canonicalUrl2(location.href);
        if (!currentUrl) {
          await sleep(500);
          continue;
        }
        for (const slot of SLOTS) {
          const job = globalThis.GM_getValue(
            SLOT_JOB_KEY(slot),
            null
          );
          if (!job || !job.jobId || handled.has(job.jobId)) {
            continue;
          }
          const targetUrl = canonicalUrl2(job.url || "");
          if (!targetUrl || targetUrl !== currentUrl) {
            continue;
          }
          handled.add(job.jobId);
          log(
            `详情页命中 Worker ${slot} 任务：`,
            job.id
          );
          const started = Date.now();
          let lastText = "";
          let stableCount = 0;
          let finalText = "";
          while (Date.now() - started < DETAIL_WAIT_MS) {
            tryExpandFullText();
            const currentText = getTextFromDetail();
            if (currentText && currentText === lastText) {
              stableCount++;
            } else {
              stableCount = 0;
            }
            lastText = currentText;
            finalText = currentText;
            if (currentText && stableCount >= STABLE_COUNT_REQUIRED) {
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
            status: finalText ? "extracted_unverified" : "failed",
            error: finalText ? "" : "未能提取到详情页正文",
            extractedAt: (/* @__PURE__ */ new Date()).toISOString()
          };
          globalThis.GM_setValue(
            SLOT_RESULT_KEY(slot),
            result
          );
          log(
            `Worker ${slot} 提取结束，字符数：`,
            result.length,
            "稳定：",
            result.stable
          );
          return;
        }
        await sleep(400);
      }
      log("详情页等待任务超时：", location.href);
    }
    async function processOneWithSlot(item, index, total, slot, runId) {
      const keyword = getSearchKeyword();
      const url = normalizeUrl(item);
      if (!url) {
        saveV33Result({
          id: item.id,
          author: item.author || "",
          time: item.time || "",
          url: "",
          content: "",
          status: "failed",
          error: "无有效详情页链接",
          originalIndex: index,
          runId,
          worker: slot
        });
        return false;
      }
      const jobId = `v33_${runId}_${slot}_${Date.now()}_` + Math.random().toString(36).slice(2, 7);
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
          createdAt: (/* @__PURE__ */ new Date()).toISOString()
        }
      );
      log(
        `Worker ${slot} 处理 ${index + 1}/${total}：`,
        item.author || "未知作者",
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
          author: item.author || "",
          time: item.time || "",
          url,
          content: "",
          status: "failed",
          error: "无法打开详情页",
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
        if (candidate && candidate.jobId === jobId) {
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
          author: item.author || "",
          time: item.time || "",
          url,
          content: "",
          status: "failed",
          error: "等待提取结果超时或任务已暂停",
          originalIndex: index,
          runId,
          worker: slot
        });
        return false;
      }
      const saved = {
        ...result,
        id: item.id,
        author: item.author || "",
        time: item.time || "",
        url,
        oldContent: item.content || "",
        oldLength: (item.content || "").length,
        originalIndex: index,
        runId,
        worker: slot,
        status: result.content ? "extracted_unverified" : "failed"
      };
      saveV33Result(saved);
      log(
        `Worker ${slot} 保存完成：`,
        saved.author,
        "正文长度：",
        saved.length,
        "状态：",
        saved.status
      );
      return saved.status !== "failed";
    }
    async function runBatch() {
      const keyword = getSearchKeyword();
      const source = getSource();
      if (!source || !source.length) {
        alert("当前关键词没有可处理的微博数据。");
        return;
      }
      const lockKey = getBatchLockKey(keyword);
      const existingLock = readJSON(lockKey, null);
      if (isLockActive(existingLock, Date.now())) {
        alert(
          "检测到该关键词已有补全任务运行中。\n\n如果之前页面刷新或浏览器崩溃导致任务残留，请使用「恢复/重建补全任务」。"
        );
        return;
      }
      const runId = `run_${Date.now()}_` + Math.random().toString(36).slice(2, 8);
      writeJSON(lockKey, {
        running: true,
        runId,
        heartbeat: Date.now()
      });
      const queue = buildQueue(source, getCombinedResults());
      const state = getBatchState();
      state.running = true;
      state.paused = false;
      state.total = source.length;
      state.current = 0;
      state.runId = runId;
      state.startedAt = (/* @__PURE__ */ new Date()).toISOString();
      state.completed = 0;
      state.failed = 0;
      saveBatchState(state);
      log(
        "多页面批量任务启动。",
        "总记录：",
        source.length,
        "本轮待处理：",
        queue.length,
        "Worker：",
        WORKER_COUNT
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
          "当前关键词的记录已经全部有有效正文。\n\n原有结果未重新处理，可以导出 JSON。"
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
          if (!currentState.running || currentState.paused) {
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
            "成功：",
            successCount,
            "失败：",
            failedCount,
            "当前 Worker：",
            slot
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
        log("任务已暂停。已完成部分已保存。");
        alert(
          `正文补全已暂停。

本轮已处理：${finished}/${queue.length}
成功：${successCount}
失败：${failedCount}

可使用「继续/恢复正文补全」接着处理。`
        );
        return;
      }
      log("本轮多页面处理完成：", finalState);
      alert(
        `本轮正文补全完成。

本轮待处理：${queue.length}
成功：${successCount}
失败：${failedCount}

请抽查正文完整性后再导出。`
      );
    }
    function startBatch() {
      const source = getSource();
      if (!source) return;
      const state = getBatchState();
      if (state.running && !state.paused) {
        alert("任务正在运行，请勿重复启动。");
        return;
      }
      if (state.paused) {
        alert("任务处于暂停状态，请使用「继续/恢复正文补全」。");
        return;
      }
      runBatch();
    }
    function pauseBatch() {
      const state = getBatchState();
      if (!state.running) {
        alert("当前没有正在运行的补全任务。");
        return;
      }
      state.paused = true;
      saveBatchState(state);
      log(
        "已请求暂停：当前正在等待的详情页可能会在超时前结束，随后停止领取新任务。"
      );
    }
    function resumeBatch() {
      const keyword = getSearchKeyword();
      const state = getBatchState();
      if (state.running && !state.paused) {
        alert("任务当前正在运行。");
        return;
      }
      writeJSON(
        getBatchLockKey(keyword),
        {
          running: false,
          heartbeat: Date.now(),
          recoveredAt: (/* @__PURE__ */ new Date()).toISOString()
        }
      );
      state.running = false;
      state.paused = false;
      saveBatchState(state);
      log(
        "正在根据已有结果重建待处理队列；已成功提取的微博会自动跳过。"
      );
      runBatch();
    }
    function retryFailed() {
      const failed = getCombinedResults().filter(
        (item) => item.status === "failed" || !item.content
      );
      if (!failed.length) {
        alert("没有需要重试的失败或空正文记录。");
        return;
      }
      if (!confirm(
        `检测到 ${failed.length} 条失败或空正文记录。

将从当前来源中重新筛选所有未成功条目，已有有效正文会跳过。继续吗？`
      )) {
        return;
      }
      const state = getBatchState();
      if (state.running && !state.paused) {
        alert("任务正在运行，请勿重复启动。");
        return;
      }
      state.running = false;
      state.paused = false;
      saveBatchState(state);
      runBatch();
    }
    function showProgress() {
      const source = getSource();
      if (!source) return;
      const state = getBatchState();
      const { success, failed, remaining } = progressOf(
        source,
        getCombinedResults()
      );
      alert(
        `关键词：${getSearchKeyword()}
有效搜索结果：${source.length} 条
已提取正文：${success} 条
失败记录：${failed} 条
尚未成功提取：${remaining} 条

任务运行中：${state.running ? "是" : "否"}
暂停状态：${state.paused ? "是" : "否"}
最近运行ID：${state.runId || "无"}`
      );
    }
    function exportFile(filename, content) {
      const blob = new Blob(
        [content],
        {
          type: "application/json;charset=utf-8"
        }
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(
        () => URL.revokeObjectURL(url),
        5e3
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
          `当前可导出的微博正文：${output.length}/${source.length} 条。
还有 ${missingCount} 条没有成功提取。

是否仍然导出当前已成功提取的数据？`
        );
        if (!proceed) return;
      }
      if (!output.length) {
        alert("没有可导出的微博正文。");
        return;
      }
      const filename = `${getSafeFilename(getSearchKeyword())}.json`;
      exportFile(
        filename,
        JSON.stringify(output, null, 2)
      );
      log(
        "JSON 导出完成：",
        filename,
        "条数：",
        output.length
      );
    }
    if (location.hostname === "weibo.com" || location.hostname === "www.weibo.com") {
      if (/^\/\d+\/[A-Za-z0-9]+\/?$/.test(location.pathname)) {
        detailWorker();
      }
      return;
    }
    if (location.hostname === "s.weibo.com") {
      log("v" + VERSION + " 搜索页控制器已就绪。");
      log("当前关键词：", getSearchKeyword());
      globalThis.GM_registerMenuCommand(
        "第一步：采集当前关键词搜索结果（自动翻页）",
        startCollect
      );
      globalThis.GM_registerMenuCommand(
        "暂停搜索结果采集",
        pauseCollect
      );
      globalThis.GM_registerMenuCommand(
        "恢复搜索结果采集",
        resumeCollect
      );
      globalThis.GM_registerMenuCommand(
        "查看采集进度",
        showCollectProgress
      );
      globalThis.GM_registerMenuCommand(
        "第二步：开始批量补全正文（三并发）",
        startBatch
      );
      globalThis.GM_registerMenuCommand(
        "暂停正文补全",
        pauseBatch
      );
      globalThis.GM_registerMenuCommand(
        "继续/恢复正文补全",
        resumeBatch
      );
      globalThis.GM_registerMenuCommand(
        "重试失败记录",
        retryFailed
      );
      globalThis.GM_registerMenuCommand(
        "查看正文补全进度",
        showProgress
      );
      globalThis.GM_registerMenuCommand(
        "最后：导出JSON文件",
        exportJSON
      );
      autoCollectIfNeeded();
    }
  })();
})();
