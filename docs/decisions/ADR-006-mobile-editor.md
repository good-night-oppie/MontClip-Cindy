# ADR-006 手机上的 MontClip：一个手机页、一条自己的频道、预览走 Cindy 的媒体寄存

日期：2026-12-14　负责人：Cindy（本任务）　状态：待 QQ 核验　需求：#125（主人经 PG 转达）

## 背景
- 主人要在配对的 iPhone 上用 MontClip：打开当前项目、能播放的预览、手指拖时间线、真的能撤销的剪切、让电脑在后台导出 MP4，并且换了客户端进度还在。
- Cindy 手机端只在插件同时声明了桌面 `panel.html` 和 `mobile` 时才显示入口，页面跑在隔离的 WebView 里：`connect-src 'none'`、`frame-src 'none'`、`media-src data: blob:`。它只能用 `mobile.channels` 里声明的 BroadcastChannel（每条消息 48 KiB，手机靠轮询收消息）和宿主放行的几个 `fetch`（其中 `/media/<指纹>` 分段取回）。所以桌面的剪辑器页（要连 `127.0.0.1`、要嵌 iframe）在手机上用不了。
- 核对的宿主：这台 Win11 上装的 Cindy 0.1.180。它的构建提交 `0566f8fe` 不在公开仓库里，源码对照的是公开 tag `v0.1.180-beta` 加随宿主发的创作文档；两者不一致的地方以真机为准，真机还没验。

## 决定
1. **单独写一个手机页** `mobile/panel.html`（`ghost.json` 的 `mobile.panel`），不把桌面面板做成自适应。桌面面板和剪辑器照旧（桌面面板顶部增加一条只读手机代号与音画预览开关条）。
2. **手机只用一条自己的频道 `montclip-mobile`**。现有的 `montclip` 频道会把剪辑器地址连同会话令牌交给桌面页，所以不放进 `mobile.channels`；手机页拿不到地址、令牌、票据和任何路径。若旧宿主不支持该频道，逻辑页安全跳过注册，不影响桌面功能。
3. **手机能发的请求是一张固定的表**（`main.js` 的 `MOBILE_REQUESTS`）：`hello`、`open`、`cut`、`undo`、`redo`、`seek`、`preview-start`、`preview-status`、`preview-release`、`export-start`、`export-status`、`export-cancel`。请求里只能带：一个已经有项目的任务号、时间线上的秒数、读到的修订号、两个导出档位之一。不能带路径、项目号由电脑自己查、不能点名引擎工具。任务没有项目就拒绝（`NO_SUCH_TASK`），手机请求不会新建任务或项目。
4. **剪切、撤销与重做当前保持禁用**（PG #125 评论 7694285284、Deja #125 评论 7693800424、MontClip #480）：写入端保护未获 Deja 签收前，`cut`、`undo`、`redo` 在 `main.js` 频道层、`node/worker.cjs` RPC 写入口和手机页按钮三层全部禁用（返回 `EDIT_DISABLED`），既不回退桌面撤销栈，也不调用无条件版本恢复。
5. **项目识别与隐私（零真实名字到手机）**：项目列表与详情都不传真实项目名、素材名、字幕/听写文字和导出文件名；改用从内部项目 ID 单向派生的稳定代号（`MC-XXXXXX`，不从原名截取）加时长与段数区分，电脑端 MontClip 面板同步显示同一代号供主播对照。
6. **预览（默认关闭）**：电脑端 MontClip 面板或插件设置里的开关「允许把预览小样送到手机（仅控制音画预览）」打开之后才有（见「默认状态、关闭和清理」）。从播放头起最多 30 秒（引擎预览导出本来的上限），做好后由逻辑页分段从 worker 读出，用 `cindy.media: ["deposit"]` 寄存到 Cindy 媒体库，手机经页面桥 `fetch('/media/…')` 取回放进内存播放。关开关、删任务或项目、离开手机页或返回列表（`preview-release`）、满 24 小时均释放；关闭或离页后迟到的结果不得恢复或寄存。上限 48 MiB。
7. **导出**：档位只接受 `youtube`（1080p）、`web`（720p）或省略（默认 `youtube`）；传入未知档位直接拒绝（`BAD_REQUEST`），不静默回退。文件写进 MontClip 自己的导出文件夹，手机只看到进度和出了几个文件，看不到文件名。导出作业记在电脑上，手机切走、换客户端、页面重开都能接着看进度。
8. **不打断别的项目的导出**：引擎一次只开一个项目。手机要打开的项目不是当前项目、而电脑正在导出（或者查不出有没有在导出）时，拒绝（`EXPORT_RUNNING_ELSEWHERE`）。
9. **错误不原样给手机，也不原样进日志**：手机只拿到错误码和一句写好的中文；日志只记错误码和请求类型。
10. **版本与兼容基线**：`version` 升至 `0.6.0`（新增权限独立版本号），`minCindyVersion` 保持 `0.1.180`（开发与核对基线，不虚报回退至 `0.1.122`）。按官方市场选版规则（`plugin-manifest.md` L79-82）和离线兼容矩阵验证（`test/mobile-compat.test.cjs`），同包 `0.1.180` 无法让 `0.1.122` 旧宿主经官方市场收到新桌面修复；因此遵循 Deja 方案 3，桌面修复独立走 `0.1.122` 的 `main`，手机留草稿单向纳入同一修复。

## 没选的做法
- 把桌面面板做成自适应、手机直接用：桌面面板靠 `montclip` 频道和 iframe，手机上两样都没有；硬共用就得把令牌频道放给手机。
- 预览用 `library: true` 的作品库：要多声明一个范围更大的权限，而且作品库是给用户留存作品的，不是给 30 秒临时小样的。
- 预览直接把 MP4 塞进频道消息：一条 48 KiB，一个 30 秒小样要几百上千条，而且频道是轮询的。
- 给手机一个能连剪辑器的地址（隧道、公网地址）：需求明确不要。

## 新增的权限和外发（请 QQ 核验）
- **这是一条新的跨设备外发路径，载体是 Cindy 宿主的设备连接（`@cindy/device-link`）。**
- 新权限一项：`cindy.media: ["deposit"]`，装插件时用户能看到。用途只有上面第 6 条。寄存的内容是合成后的预览小样，存在这台电脑的 Cindy 媒体库里；经 Cindy 宿主的配对设备连接送到手机，插件不新增任何网络请求、地址或依赖。
- 手机页只读写两样本机状态：`cindyMobile.readDraft/writeDraft`（上次打开的任务和播放头）。

## 数据与外发逐项（QQ 2026-12-14 要求；待审，未获授权前只用合成素材）
证据来源标记：【码】本仓库这一版代码；【册】随宿主 0.1.180 发的创作文档；【源】公开 tag `v0.1.180-beta`（`makecindy/cindy` 提交 `21acff9a35e687a93d02b7a228807e8199fbf7a2`）的宿主源码；【未知】没有证据，不能当作已满足。运行构建 `0566f8fe` 不公开，【源】的结论都没有在运行构建上逐行核对。

### 哪些内容会到手机
| 内容 | 是否发送 | 说明 |
|---|---|---|
| 预览的画面和声音 | 发（默认关） | 主播在电脑端打开开关并点「生成预览」后，播放头起最多 30 秒的合成小样（MP4，画面加声音）。关着或未点不做。【码】 |
| 缩略图、波形 | 不发 | 时间线只画色块。【码】 |
| 项目名 | 不发 | `hello` 列表与 `open` 详情都去掉真实项目名；改发从内部项目 ID 单向派生的稳定代号（`MC-XXXXXX`）、段数、时长、修改时间、是否当前打开。`test/mobile-worker.test.cjs` 用两个同长度带模拟昵称的项目断言回包无原名与昵称。【码】 |
| 素材文件名 | 不发 | 片段只给编号、1 起序号（`index`）、轨道、起点、时长、类型；时间线色块上不写字。`test/mobile-model.test.cjs` 断言片段里没有名字字段。【码】 |
| 字幕、听写文字 | 不发 | 文字片段和别的片段一样只是色块；文稿不发。【码】 |
| 导出文件名 | 不发 | 只告诉手机出了几个文件。【码】 |
| 任务号、修订号、时间 | 发 | 任务号是 Cindy 的任务 id。【码】 |
| 路径、项目号、令牌、编辑器地址 | 不发 | `test/mobile-worker.test.cjs` 断言列表和项目视图里没有项目号、盘符路径和数据文件夹名。【码】 |
| 导出的成片 | 不发 | 留在电脑上 MontClip 自己的导出文件夹。【码】 |

昵称处理：
- 项目名、素材文件名、字幕和听写文字、导出文件名都**不到手机**，所以里面的观众昵称不会经文本字段出去。【码】
- **预览小样的画面和声音**里如果有弹幕、昵称、人声，会随小样到手机：小样就是成片的一段，没有做遮盖。这是这条外发路径本身要授权的内容，且默认关闭。

### 寄存在哪里、怎么到手机
- 寄存地点：`deposit_media` 把字节存进这台电脑上 Cindy 的媒体库，记在本插件名下；不进聊天、不进 IM、不进 `/gallery`。【册 §4.0.1】磁盘上的具体位置、是否加密存放：【未知】。
- 留存：跨会话保留，直到插件 `release_media` 或用户卸载插件。【册】本插件每个任务只留最新一份，做出新的就放掉旧的；关开关、删任务或项目、离开手机页/返回列表、满 24 小时均主动调用 `release_media`。【码】每个插件配额 1 GB，单次 50 MB（本插件自己限 48 MiB）。【册】
- 到手机的路：手机页的 `fetch('/media/<指纹><后缀>')` 和频道消息都经宿主的设备连接（`@cindy/device-link`）。在 `v0.1.180-beta`（`21acff9a`）中，`packages/device-link/src/directPath.ts#L25` 定义 `DeviceLinkPeerPath = 'direct' | 'relay'`（支持直连与中转两条路径），`packages/device-link/src/nodeRelayCrypto.ts#L1-L35` 实现中转认证签名（Ed25519 / HMAC-SHA256）【源】。但**实际运行中走直连还是中转、中转服务器能否读取明文、中转方是否留存及留存多久**：【未知】（服务端代码不在 `makecindy/cindy` 开源仓库内，`plugin-source-verification.md` L6）。
- 手机上：小样只在页面内存里（blob），离开页面或返回列表时销毁并通知电脑释放。【码】手机系统或宿主是否另有缓存：【未知】。
- 插件自己不发任何网络请求，不新增地址、依赖或公开链接。【码】

### 默认状态、关闭和清理
- 默认：**预览关闭**。手机预览区直接显示关闭原因与开启位置（电脑端 MontClip 面板或 Cindy 插件设置）；点「生成预览」会被拒绝（`PREVIEW_OFF`）。关着的时候不做小样、不调用 `deposit_media`。【码】
- 开关位置：电脑端 MontClip 面板顶部（`panel.html` `#mobileBar`）以及 Cindy 插件页 → MontClip → 设置（`settings.html`）里的「允许把预览小样送到手机（仅控制音画预览）」。文案明确说明仅控制音画预览，不关闭时间线查看或导出。开关值保存在 `<DATA>/cindy-mobile.json`，只走桌面频道 `montclip`（不在 `mobile.channels` 里），手机发 `mobile-preview-setting` 会被拒绝。【码】
- 释放与清理（4 个触发点）：
  1. **关闭开关**：取消在途预览作业（尽力而为），忘掉所有记录并调用 `release_media`；正在寄存途中被关闭的迟到结果在 `mobile-preview-kept` 被拒后立即 `release_media`，不得恢复预览。【码】
  2. **离开手机页或返回项目列表**：手机页在 `leave()` 和 `pagehide` 发送 `preview-release`，电脑端取消在途预览作业并调用 `release_media`。【码】
  3. **删除任务或项目**：`sweepPreviews` 在 `hello`/`open`/`preview-status` 时检查存活任务与项目，放掉已删任务或已删项目的小样。【码】
  4. **满 24 小时**：`sweepPreviews` 释放寄存满 24 小时（`PREVIEW_TTL_MS`）的小样（`test/mobile-model.test.cjs` 已测）。【码】
- **寄存指纹存储与上限回收**：已寄存的小样指纹保存在 `<DATA>/cindy-mobile.json` 的 `previews[session].media.hash` 中。`createMobileStore().set("previews", …)` 超过 100 条淘汰最旧记录时，会在删除前收集被淘汰条目的 `media.hash` 并返回给 `node/worker.cjs`（`mobile-preview-start` / `mobile-preview-kept`），再由 `main.js` 调用 `release_media`，不会因上限淘汰漏放（`test/mobile-model.test.cjs` 与 `test/mobile-channel.test.cjs` 已测）。【码】
- `release_media` 之后宿主是否立即删除磁盘上的字节：【未知】。
- 整个手机入口没有单独的开关：停用或卸载插件才会去掉。宿主有没有「只关手机入口」的设置：【未知】。

### 谁能读
- 按 `v0.1.180-beta`（`21acff9a`）源码，`apps/desktop/src/main/cindy-brain/mobilePageService.ts#L177-L185`（`page()`）、`#L854-L857` 和 `#L1039-L1078`（`/media/` 与 `/library/` 的 `fetch`）：每次页面请求都按 `input.pageId` + `context.controllerDeviceId` 校验绑定到发起该页的那台设备，且经过 `check()`（`#L160-L168`）校验 `currentOwner()`、`currentController()`、插件修订号与启用状态【源】。
- 解绑/撤销控制端后：`mobilePageService.ts#L162-L168`、`#L195` 在 `currentController()` 或 `currentOwner()` 失效时立即 `close(page)` 断开页面并清空 `page.previews`【源】。
- 同一账号下另一台设备能否另开新页并读取本插件此前已寄存的媒体、解绑后磁盘上已寄存的媒体字节是否由宿主回收：【未知】，需随授权申请一并呈交主人决策。

### 频道请求逐条校验和本机动作
所有请求：`requestId` 必须匹配 `^[A-Za-z0-9_-]{8,64}$`，否则不回；类型不在表里回 `BAD_REQUEST`；同一 `requestId` 重发只回上次的答案，不再执行。`session` 必须匹配 `^[A-Za-z0-9_-]{1,128}$` 且是已有项目的任务，否则 `NO_SUCH_TASK`。页面给的值不用来拼路径或命令。【码】

| 请求 | 接受的值 | 电脑上做什么 |
|---|---|---|
| `hello` | 无 | 列出已有项目的任务（最多 60 个，只含稳定代号 `MC-XXXXXX`、段数、时长、修改时间、是否当前打开）；顺带释放已删任务/项目或满 24 小时的小样 |
| `open` | `session` | 打开该任务的项目，读时间线（稳定代号，无真实项目名）。别的项目正在导出时拒绝 |
| `cut` | 当前禁用 | 在频道层与 worker 层均直接拒绝（`EDIT_DISABLED`），不改项目，待 #480 写入端保护签收 |
| `undo` / `redo` | 当前禁用 | 在频道层与 worker 层均直接拒绝（`EDIT_DISABLED`），不调用桌面撤销栈或无条件恢复，待 #480 签收 |
| `seek` | `session`、`t`（非负数字） | 编辑器开着时移动它的播放头，不改项目 |
| `preview-start` | `session`、`project`（比对）、`start`（数字，夹到时间线内） | 开关关着就拒绝（`PREVIEW_OFF`）。开着：引擎预览导出写进 `previews/`；若途中被关闭则立即取消 |
| `preview-status` | `session` | 开关关着回 `status:"off"`；开着查作业，做好后读该任务自己作业的文件并寄存。文件名来自作业记录，不来自请求 |
| `preview-release` | `session` | 离开手机页或返回列表时调用：取消在途预览作业并调用 `release_media` 释放已寄存小样 |
| `export-start` | `session`、`project`（比对）、`preset`（只认 `youtube`、`web` 或省略；未知值拒绝 `BAD_REQUEST`） | 引擎的导出队列；已有一个在跑就返回它 |
| `export-status` / `export-cancel` | `session` | 查或取消这个任务记下的那个作业，作业号不来自请求 |

表外的类型一律拒绝（`BAD_REQUEST`），不到 worker；`test/mobile-channel.test.cjs` 用 `editor`、`token`、`call`、`mobile-preview-setting`、`__proto__` 等试过。

- `session` 先过格式检查（字母、数字、`_`、`-`，最多 128 个字），再必须是一个已经有项目的任务；它只用来查表，不拼进路径、URL 或命令。项目号由电脑查出，请求里的 `project` 只用来比对。【码】
- 发给引擎的都是本机 HTTP 请求的 JSON 正文里的字段（数字、任务号、档位名），地址是固定的。【码】
- 导出目录：MontClip 自己的导出文件夹，固定，请求里没有文件夹这个字段（多带的字段被丢掉，`test/mobile-channel.test.cjs` 带着 `folder` 和 `args` 试过）。【码】
- 不覆盖已有文件：靠引擎现有的导出命名（`engine/server/server.js` `reserveExportPaths`，通过 `wx` 独占创建 `.part` 文件并按 `_1`、`_2` 递增）。隔离实测（#125 评论 7693683267）中同一项目同一档位导出第二次产生 `_1` 后缀、第一份保留；`test/mobile-model.test.cjs` 已补同名导出不覆盖自动测试。【码】
- ffmpeg：本 PR 不组装任何 ffmpeg 参数。引擎用参数数组调 `spawn`，不经 shell（`engine/server/encode-profiles.js` 开头的说明；`engine/server` 里没有 `shell: true`）。手机能影响的只有档位名（二选一）和起止秒数（数字）。【码】
- 预览文件：文件名来自这个任务自己的作业记录，必须是 `previews/` 里的一个普通文件名（不含分隔符、不以点开头），解析真实路径后仍在该文件夹内，最大 48 MiB。【码】

### 日志
- 令牌、账号：不记。手机请求的处理里没有读过账号；编辑器令牌不经过这段代码。【码】
- 昵称、文件名：手机请求失败时，日志只记错误码和请求类型（例如 `STALE`、`phone request cut`），不记错误原文——引擎的原话里可能有文件名。寄存失败只记宿主给的错误码（最多 40 个字）。【码】
- worker 的记录只有事件名、修订号、走了哪条路、开关的开和关、放掉了几份，经现有的脱敏函数写出。【码】
- 没有覆盖的：桌面功能原有的日志（导出卡片、打开剪辑器等）照旧会记错误原文，本 PR 没有改；引擎自己的日志本 PR 没有看。

## 已知的限制
- **这台 Win11 上 Cindy 是提权运行的**，引擎拒绝在提权进程里做无界面导出（`EXPORT_ELEVATED_CINDY`，QQ 之前裁定不加绕过开关）。所以在这台电脑上，剪辑器页没开时手机发起的预览和导出会失败并显示那句现成的说明；剪辑器页开着时走页内导出。不提权的进程里两条路都实测通过。
- Cindy 手机端打开插件页之前会把包里所有网页类文件都下载一遍（现在约 240 个、6.4 MiB，引擎的页面也在里面），首次打开会慢。要不要把引擎页面挪出手机能看到的清单，另开 issue。
- 手机上只有「删掉一段并合拢」这一种剪辑；字幕、音量、多轨等仍然在电脑上或交给 AI。

## 验证
- `test/mobile-model.test.cjs`、`test/mobile-channel.test.cjs`、`test/mobile-worker.test.cjs`（真 worker + 钉住的引擎 + 合成样片：剪切、撤销、重做、拒绝的各种情况）、`test/mobile-page-chromium.test.cjs`（真页面在无头浏览器里，320 px 和 390 px、浅色和深色，静音）。
- 隔离实测（2026-12-14，非提权进程、一次性数据文件夹、合成样片、文件监视开着、剪辑器页是静音的无头浏览器，没有安装）：剪辑器开着时手机的小样和 720p 导出都走页内路径（`via: tab`），都出了文件；剪辑器页读到了手机的剪切，手机撤销后时间线回到剪之前；剪辑器关着时，同一时刻发出的电脑改动和手机撤销 6 轮，结果只有两种——撤销先到、电脑改动被拒（`CONFLICT`），或电脑改动先到、撤销被拒（`CHANGED_SINCE`），没有丢改动；剪辑器开着时同一时刻的电脑撤销和手机撤销 4 轮，时间线都回到剪之前。轮数少，不是证明。一次运行里导出进度查询出现过一次连接重置，后一次运行没有再出现，原因没查清。
- 还没做的：真实 Cindy 窗口里装上这一版、真实 iPhone 上打开、在真实设置页里拨开关、宿主的 `deposit_media` / `release_media`。
