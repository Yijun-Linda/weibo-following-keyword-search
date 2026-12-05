# Working Log

## Changelog

### 2026-12-05

- 建立项目骨架：`docs/`、`src/`、`scripts/`、`tests/`，以及 `.gitignore`、`.gitattributes`、`.env.example`、`AGENTS.md`、`README.md`
- `src/core.js` 纯逻辑、`src/storage.js` 读写封装、`src/app.js` 浏览器调度
- 纯逻辑抽出 14 组函数，含六个存储键、两个 URL 处理、文件名清洗、完成判定、链接归一、来源合并、结果合并、待处理队列、导出整形、进度统计、锁判定、旧数据迁移，对外行为不变
- 新增 esbuild 构建，产物写回仓库根目录，版本号与 UserScript 头从 `package.json` 注入
- 新增产物校验脚本，查头部字段、`@match`、`@grant`、版本一致、import 残留、`node --check`
- 新增 47 个断言，分 19 组：core 与 storage 覆盖判断逻辑，bundle 冒烟覆盖产物能否在页面环境里加载
- 三个菜单项文案从混杂英文改成中文，功能不变
- 版本号从 1.3 升到 1.4.0
- 验证结果：build 通过，verify 通过（10 个菜单项），test 47 passed / 0 failed，隐私扫描零命中
- README 补 Tampermonkey 菜单截图，菜单项数量从「四个」修正为「十个」
- 测试策略去掉手工四步验证一节，验证标准收敛为 `npm run check` 全过

## Lessons Learned

`canonicalUrl` 的解析基准必须来自 `location.href`。core.js 里的默认基准 `https://weibo.com/` 只服务测试，app.js 用包装函数把页面地址传下去。写成写死域名会让搜索页上的相对链接被判成站外链接，采集范围随之变化。

在这台机器的 Node 22 上，`node --test tests/` 会报 MODULE_NOT_FOUND，要写成 `node --test "tests/*.test.mjs"`。

校验脚本统计 `GM_registerMenuCommand` 时只数带括号的调用。头部的 `@grant` 行会把计数多算一次，导致菜单数虚高。

根目录的产物是安装入口，不能挪进 `dist/`。挪了等于让已安装的用户失去升级来源。

版本号只能来自 `package.json`。产物里残留 `__VERSION__` 说明注入没生效，verify 会拦下。

冒烟测试依赖构建产物，所以 `npm run check` 的顺序必须是 build、verify、test。单独跑 `npm test` 时如果产物不存在，那四个用例会被跳过，不算通过。
