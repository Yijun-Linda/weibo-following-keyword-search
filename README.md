# weibo-following-keyword-search

A Tampermonkey userscript that collects Weibo search results for a keyword, fills in the full text of every post, and exports the result as JSON.

按关键词采集微博搜索结果，逐条补全正文，导出 JSON。

## 它解决什么问题

微博的搜索结果页只显示摘要，长文要一条条点进去看。想按关键词攒一批语料时，手动翻页、手动点开、手动复制，几百条就是几个小时。

这个脚本把这段流程自动化：先沿搜索结果一路翻到底，按微博 ID 去重落进本地；再开三个后台标签页并发打开详情页，把正文抠出来；最后导出一份只有四个字段的 JSON，直接可以喂给后续的文本处理。

它不判断关注关系。要限定在关注的人，用微博搜索页自带的「关注的人」筛选，脚本采集的是当前结果页上的全部卡片。

## 安装

先装 Tampermonkey（Chrome、Edge、Firefox 都有对应版本），然后打开：

```
https://raw.githubusercontent.com/Yijun-Linda/weibo-following-keyword-search/main/weibo-following-search.user.js
```

Tampermonkey 会拦截并弹出安装页，点安装即可。以后升级重新打开同一个链接覆盖安装，本地已采集的数据不会丢。

## 使用

第一步，在 `s.weibo.com` 搜索关键词，需要限定范围就先切到「关注的人」。点开浏览器工具栏上的 Tampermonkey 图标，展开这个脚本，能看到十个菜单项：

![Tampermonkey 菜单里的十个菜单项](./image/wb-collection.png)

第二步，点「第一步：采集当前关键词搜索结果（自动翻页）」。脚本会识别当前页的结果卡片，写入本地，然后自动跳到下一页，直到没有下一页为止。中途可以暂停和恢复，关掉标签页再回来也会接着跑。

第三步，点「第二步：开始批量补全正文（三并发）」。脚本按三条并发打开详情页后台标签，等正文稳定后取值，失败的条目会在下一轮重新入队。这一步可以暂停、恢复、重试失败记录，进度随时可查。

第四步，点「最后：导出JSON文件」。文件名是 `weibo_<关键词>.json`，如果还有条目没取到正文，会先告诉你有多少条缺失，再问你确认。

## 输出格式

一个 JSON 数组，每条只有四个字段：

```json
[
  {
    "author": "某个昵称",
    "time": "11月08日 21:34",
    "url": "https://weibo.com/1234567890/AbCdEfGhI",
    "content": "正文全文"
  }
]
```

顺序跟搜索结果页一致，缺正文的条目不会出现在文件里。

## 已知限制

脚本靠页面结构取数据，微博改版就会失效，这一点没有绕过的办法。

三条并发已经比较克制，但短时间打开几百个详情页仍有触发风控的可能。建议一次处理控制在几百条以内，分几次跑。

断点续跑的状态存在浏览器本地，换浏览器、清缓存、换设备都会丢。要长期保留，及时导出 JSON。

正文取的是页面上渲染出来的文本，图片只保留 alt 文字，视频和转发链的原文不在其中。

## 开发

需要 Node 20 以上，不需要 Python。

```bash
npm install      # 只有一个 devDependency：esbuild
npm run build    # 把 src/ 打成根目录的 weibo-following-search.user.js
npm run test     # node:test，纯逻辑单元测试
npm run verify   # 校验产物的头部字段、版本号、是否打成一个文件
npm run check    # 上面三步串起来跑
```

源码分三层。`src/core.js` 是纯逻辑，不碰 DOM 与存储，测试全覆盖。`src/storage.js` 是 localStorage 的读写封装，后端可注入。`src/app.js` 是浏览器侧的调度代码，负责读页面、维护任务状态、开标签页。

根目录的 `weibo-following-search.user.js` 是构建产物，不要手改。改 `src/`，再 `npm run build`。

## Privacy

This repository is designed to be publishable with only fake examples.

脚本不读取 cookie，不上传任何数据，采集结果只写进当前浏览器的 localStorage。仓库里没有任何真实账号、邮箱、手机号、token 或内网地址，文档与测试里的链接和 ID 都是示例值。

## License

MIT，见 [LICENSE](./LICENSE)。
