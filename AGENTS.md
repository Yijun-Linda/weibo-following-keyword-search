# AGENTS.md

这个文件是本项目的局部规则。它只约束这个目录，不覆盖 workspace 根目录的 AGENTS.md。

## 项目是什么

一个 Tampermonkey 用户脚本，按关键词采集微博搜索结果、补全正文、导出 JSON。仓库是公开的，任何写进这里的内容都会公开。

## 结构

```
src/core.js      纯逻辑，不碰 DOM、localStorage、GM_*、时钟。测试全覆盖。
src/storage.js   localStorage 读写封装，后端可注入。
src/app.js       浏览器侧调度：读页面、维护任务状态、开后台标签页。
scripts/build.mjs   esbuild 打包，注入版本号与 UserScript 头。
scripts/verify.mjs  产物校验。
tests/           node:test 单元测试。
docs/            prd / rfc / working / test。
weibo-following-search.user.js   构建产物，仓库根目录，是安装入口。
```

## 每次改完要做的三件事

一，改 `src/` 之后跑 `npm run build`，产物必须同步更新。根目录的产物文件是用户安装时抓的那个文件，产物落后于源码等于改动没发布。

二，跑 `npm run check`。构建、产物校验、单元测试三步都要过，任何一步失败就不算完成。

三，把当天改了什么写进 `docs/working.md` 的 Changelog，日期小标题加一行一条。踩到的坑写进 Lessons Learned。没写等于这次改动对下一个接手的 agent 不存在。

## 提交节奏

小步提交，不要攒。一次提交只做一件事：改逻辑一次、补文档一次、修测试一次。提交信息用 `type(scope): 中文摘要` 的形式，`type` 取 `feat`、`fix`、`docs`、`test`、`chore`。

## 不能破坏的兼容约束

根目录的 `weibo-following-search.user.js` 路径是安装入口，改路径等于让所有已安装的用户失去升级来源。产物文件名不要动。

版本号只有一个来源，`package.json` 的 `version`。头部 `@version` 由构建脚本注入，源码里不要手写版本字符串。发版改 `package.json`。

localStorage 的键名是数据契约，用户已经采到的数据挂在 `WB_V32_*` 与 `WB_V33_*` 上。改键名必须同时写迁移，否则用户数据看起来像凭空消失。

`src/core.js` 里的 `LEGACY_*` 常量与 `legacySourceFrom` 服务于作者本人在 v3.1 时期的一份旧数据。这段迁移逻辑在公开版里对其他用户无用，但在作者本人的浏览器里仍然生效。删除要单独一个提交，并在 working.md 里记下原因与影响范围。

`src/app.js` 里的 `canonicalUrl` 包装函数必须把 `location.href` 作为解析基准传下去。写成写死域名会让搜索页上的相对链接被当成站外链接丢掉。

## 环境

Node 20 以上，唯一依赖是 esbuild，走 `npm install`。没有 Python 依赖，不要引入需要编译的工具链。

脚本本身跑在浏览器里，用到的 GM API 只有 `GM_openInTab`、`GM_setValue`、`GM_getValue`、`GM_registerMenuCommand`。新增 GM API 要同步改 UserScript 头的 `@grant` 与 `scripts/verify.mjs` 的检查列表。

## 公开仓库的底线

不提交 `.env`、cookie、token、真实账号信息、内网地址。测试与文档里的示例一律用 `example.com`、`1234567890`、`某个昵称` 这类占位。

提交前如果改了文档或测试，跑一遍：

```bash
grep -rn "@[a-z0-9.-]*\.(com|cn|net)" docs README.md tests | grep -v example
```

命中真实域名就换成占位。
