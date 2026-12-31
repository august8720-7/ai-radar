# 投研雷达 · AI Radar

把公司、人物、模型和研究方向放进同一份关注清单。后台持续读取公开消息，网页按时间展示，重要动态可以通过飞书提醒。

![投研雷达首页，全部为合成示例](docs/overview.png)

*上图使用虚构公司和合成消息。真实内容由使用者自己的电脑向来源请求。*

## 从一条消息开始

1. 在“管理关注”中添加公司和别名。若填写 A 股或港股代码，点“查资料”可直接查对应公告。给常见姓名加上公司名作为限定，减少同名误报。
2. 在“每项最新”查看各对象的最近一条动态。未命中的对象也有位置。滚动阅读时新消息先提示，点“本次新到”可按接收顺序找晚到的报道。
3. 点标题看命中原因、出处和发布时间。AIHOT 的收录时间与本机接收时间分开显示。时间不完整的材料不会被当成刚刚发布。
4. 在“后台与飞书”中开启重要消息提醒。关闭浏览器后，本机进程继续采集。系统休眠、关机、断网、退出登录或停止进程会中断工作。

## 启动

使用 Python 3.12 或 3.13。启用飞书判断和运行前端测试还需要 Node.js 22 或 24。无需模型账户，阅读基础功能无需任何密钥。

**Windows PowerShell**

```powershell
git clone https://github.com/august8720-7/ai-radar.git
Set-Location ai-radar
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -e .
.venv\Scripts\python.exe scripts\open-finance.py
```

首次安装后，双击 `打开投研雷达.cmd` 即可复用后台。若只想在终端前台运行，请用 `.venv\Scripts\python.exe -m ai_radar.finance`。按 Ctrl+C 结束前台服务。

可选的登录自启只面向当前 Windows 用户。运行 `.\scripts\register-login.ps1` 查看启动命令，加 `-Apply` 才写入。自启不打开网页。可在 Windows 的启动应用设置中停用 FinanceRadar。启动器在异常退出时做有限次重启，持续失败后请查 `.runtime/finance/web.log`。

**macOS 和 Linux**

```bash
git clone https://github.com/august8720-7/ai-radar.git
cd ai-radar
python3.12 -m venv .venv
.venv/bin/python -m pip install -e .
.venv/bin/python -m ai_radar.finance
```

访问 [http://127.0.0.1:8011](http://127.0.0.1:8011)。保持进程运行即可关掉网页。Windows 启动器在原端口被占用时会尝试 8017。同一运行目录只允许一套常驻采集和投递进程。

## 配置关注

示例清单含虚构的公司、人物、模型以及普通研究方向。可直接在网页中修改。需要自备初始清单时，首次运行前将 `config.example.yaml` 复制为 `config.local.yaml`，保持条目编号稳定。网页保存后以本机后台的关注清单为准。

| 功能 | 使用方式 |
| --- | --- |
| 公司 | 支持别名和证券代码，例如六位 A 股代码或五位港股代码 |
| 人物 | 可要求公司或模型同时出现，也可排除不相关的同名场景 |
| 模型 | 区分模型家族、版本、预览与正式发布。公开仓库创建时间不能证明产品正式上线 |
| 方向 | 用同义词扩大覆盖，再用同时包含和排除词收窄。普通关注在本机匹配 |
| 主动追踪 | 手动开启后，把该追踪词发送给 AIHOT 补查。最多八项，每项以三分钟为目标间隔 |

关注和屏蔽词保存在本机后台，跨同一服务的页面共享。收藏和已读留在当前浏览器与地址。换浏览器或端口前可在设置中导出备份。备份含个人设置和收藏摘录，不要公开。

## 公开来源与时效

| 入口 | 用途 |
| --- | --- |
| [新浪财经](https://finance.sina.com.cn/7x24/) | 7×24 快讯和财经滚动新闻。消息密集时自动缩短检查间隔 |
| [东方财富公告](https://data.eastmoney.com/notices/) 和 [港交所披露易](https://www.hkexnews.hk/listedco/listconews/index/lci.html?lang=zh) | A 股公告详情、港股主板公告原件。按披露市场归类 |
| [东方财富研报](https://data.eastmoney.com/report/) | 个股研究目录、机构、日期和公开详情页。全文权限由原站决定 |
| [AIHOT](https://aihot.news/agent?tab=api) | 最新动态、精选、热点与显式发起的七天关键词检索，保留站内页和原文 |
| [美联储](https://www.federalreserve.gov/feeds/feeds.htm) 及机构的公开订阅 | 宏观政策、官方产品与技术新闻 |
| [Hugging Face](https://huggingface.co/models) | 公开模型仓库创建动态 |

搜索框输入时筛本机记录，按回车查 AIHOT 和已收录材料。有明确证券代码才向相应平台查询公告原件。普通查询只返回已有窗口内能核对的条目，无法保证全量。

目标检查间隔与消息实际延迟不同。快讯默认 20 秒，滚动新闻默认 45 秒。最近 90 秒有两条快讯或五条资讯时，相应渠道缩短到 10 秒或 15 秒。恢复平静后自动放慢。来源的缓存和等待要求优先。来源与时效面板会列出最近成功时间、失败原因、跳过数量和连续采集的延迟样本。

## 飞书提醒

参考 [飞书自定义机器人指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN) 在自己的群里新建机器人，启用签名校验。将以下变量放在启动进程的环境中，或放在项目根目录已忽略的 `.env` 中。

| 变量 | 用途 |
| --- | --- |
| `FEISHU_WEBHOOK_URL` | 自定义机器人的完整地址，仅接受飞书官方域名 |
| `FEISHU_SIGNING_SECRET` | 该机器人的签名密钥 |

确认 Node.js 在系统可执行路径中，重新启动服务后点“后台与飞书”启用。未配置时默认关闭。没有必要在网页、议题或聊天中填写密钥。

- 只发送能命中关注且可回看原文的重要消息。示例包括关键人事、财报、重大合同、监管风险、产品和模型发布。关键词判断会出错，重要结论请打开原文核实。
- 按首次启用时间过滤历史记录，关闭再开启不会补发旧闻。可选择夜间暂存，北京时间 23:00 至 08:00 之间不向群里发消息。
- 飞书明确返回成功才计为已接收。连接失败或限流时有限重试，结果不确定时保留回执供人工核对，不自动重发。相同内容、部分同版本发布通知会合并，明确更正和不同版本分开。
- 发送内容为来源标题、关注命中、时间和原文链接。只发到你配置的机器人所在群，群成员均可看到。浏览器通知另行开启。

<details>
<summary>查看后台面板和回执示例</summary>

![本机模拟投递记录，使用合成数据](docs/alerts.png)

</details>

## 验证

在项目环境安装开发依赖后运行离线检查。

```bash
python -m pip install -e ".[dev]"
python -m pytest -q -p no:cacheprovider
node --test tests/alerts.test.mjs tests/finance.test.mjs
```

自备 Edge 和 Python Playwright 后可执行 `python scripts/verify-resident.py`。该脚本只使用临时配置、模拟信源和本地接收器，会实际关闭浏览器页面超过 32 秒，核验后台取数、去重、触发、持久化与重新打开的回执。不会向飞书发消息。

## 使用边界

本项目面向个人在本机使用，只监听回环地址。请勿直接暴露给公网。新闻内容是外部输入，不应作为命令执行。项目未提供交易功能，不构成投资建议。公开接口可能变更或有限流，请遵守各来源规则。

自有代码按 [Apache-2.0](LICENSE) 授权。代码许可不涵盖第三方服务、商标、资讯内容或原文转载。AIHOT 的商业使用及公开再分发限制见其[公开使用规则](https://aihot.news/terms)。请勿使用本项目搭建未经授权的数据镜像。
