# 秀米助手 MCP · 让你的 AI 帮你排公众号推文

把写好的文章和配图交给 AI，让它排版、放进秀米草稿、发回手机预览。你可以在秀米里接着改，不需要学 HTML。

**适用条件**：一台装有 Chrome 或 Edge 的电脑，以及能在本机执行命令、支持本地 MCP 的 AI 客户端。MCP 就是让 AI 调用本机工具的连接方式。只有网页聊天窗口、不能访问电脑的 AI 无法直接安装。

## 这次升级：AI 排第一版，你在秀米接着改

- **原生排版**：独立单图之外，还能按标记生成双图、三图、左右图文、圆角文字卡片、边线章节标题、渐变分隔线和底图叠字。图片和文字分格，改图注不用重做整组图。
- **动态效果**：已有的简单 CSS 动画可转为内嵌 SVG；想让读者点开看结果，可以用一个秀米原生的「封面淡出、展开三图」模板。两种方式不同，均需在目标平台预览。
- **人工接手**：在秀米里换图、改字，保存后可读回支持的组件。下次让 AI 先读最新稿，别用旧 HTML 覆盖手改。

复杂布局需要明确标记，不能从任意网页自动还原。请先确认本机版本支持[这八种标记](#原生可编辑块)。

### 看看迁移后的样子

![秀米列表预览实测：原生分栏、点击前与点击后](examples/native-showcase.png)

左：双图、三图与图文分栏。中：文字卡片、内嵌动效和点击封面。右：点击后图 2、3、4 展开。配图为仓库自带、代码绘制的示例插画（`examples/illus/`，带序号标签），截图取自 375 px 列表预览，非微信发布效果。

[查看示例 HTML](examples/native-showcase.html) · [用自己的测试稿复现](examples/README.md#原生布局与动效展示)

## 第一次用？复制这段给你的 AI

```text
请帮我安装秀米助手 MCP：https://github.com/Scottwyc/xiumi-automation
请使用默认的 main 分支，先读根目录 AGENTS.md，确认我用的 AI 客户端。
帮我检查环境、生成本机配置。改配置前先告诉我改哪个文件，等我确认；不要覆盖其他工具。
专用浏览器可以由你用命令拉起；出现秀米登录页时停下来叫我，我自己扫码完成首次登录。我重启客户端后，请从客户端实际调用 xiumi 的 ping 和 status 验证。
这次只安装和检查，不要新建、修改、上传或发送任何内容。用一句话告诉我下一步做什么。
```

**你需要做的事**：确认安装位置和配置变更 → 按提示重启 AI 客户端（让秀米助手 MCP 的工具加载进来）→ 在 AI 拉起的专用浏览器里自己扫码登录秀米（首次 CDP 登录；拉起浏览器、扫码登录之后都不再需要重启，直接说需求即可）。不要把密码、Cookie、验证码发给 AI。

## 安装后，试着这样说

**只看效果，不改稿**

> 我把秀米稿件链接发给你。请只读打开「我的图文」列表预览，给我 375px 截图，检查图片是否并排、文字有没有截断。不要保存。

**准备一篇新稿**

> 我没有 HTML。请根据我发的文章和图片，在本地排一个手机版给我看。等我确认版式、目标草稿和需要上传的图片后，再迁移到秀米。不要发布或转存。

**用 v1.7.0 排一篇简单图文**

用 `overlay` 做图上标题：秀米原生分组负责背景图，内层文字框中的每个段落可单独修改。`data-x`、`data-y` 分别是左、上外边距百分数（相对容器宽度，默认 12，范围 0–80）。文字增多时框会撑高，背景按 `cover` 裁切；不是任意坐标的自由画布。`sync` 只回读这种结构的背景地址、两个偏移和段落，不保留手调裁剪或装饰层。复杂推荐模板请另存原稿，不要直接覆盖。

```html
<section data-xiumi="overlay" data-x="8" data-y="12">
  <img src="street.jpg">
  <p><strong>周末散步</strong></p>
  <p>老街出发，河边见。</p>
</section>
```

> 请按下方 `data-xiumi` 规范排一篇《周末散步》。街景用双图，照片旁边放一句可编辑的图注，用圆角卡片放路线，最后点封面展开三张照片。素材不足或版本不支持时先问我。用 `migrate` 的 `onlyHtml:true`、`noUpload:true` 预检，把组件顺序和缺图清单给我，先不写稿。确认后只写指定测试稿，保存重开，在「我的图文」预览里点击检查展开效果。

**我已经在秀米改过，想让 AI 继续改**

> 先用 `body` 读取当前稿件，告诉我哪些内容不能完整还原。经我确认后用 `sync` 另存为新文件，不覆盖原稿。只修改我指定的段落，给我看差异，未经确认不要写回秀米。

**遇到问题**：AI 找不到工具，先重连客户端；显示未登录，在专用窗口扫码；连不上浏览器，让 AI 运行 `npm run doctor`。不要重复新建草稿。

[给 AI 的安装步骤](AGENTS.md) · [自己安装](#快速开始) · [现成示例](examples/) · [技术文档](docs/)

以下是给想自己操作或二次开发的读者看的。

---

## 为什么需要它

秀米只在**粘贴入口**做 HTML 过滤。`background`、`padding`、`border-radius`、`color` 这些一律剥掉，只剩标签结构和纯文本，精心排好的版式一粘就散。

但它的**内部数据模型允许任意原始 HTML**。所以这个工具不走粘贴，而是：

1. 用 Playwright 通过 CDP 连上你已登录的 Chrome/Edge；
2. 在编辑器页面里找到正文单元格，直接写 `cell.text`；
3. 用**真实鼠标**点一下那个单元格，再按 `Ctrl+S`。

第 3 步不是装饰。秀米新建稿的正文先落在 `layers[0]._qiBlock.items`（快速输入块），而编辑器和「我的图文」列表预览都只渲染 `comps.items`。只有真实的鼠标点击才会把内容升级成正式组件。跳过它，你会得到「注入成功、接口 200、预览一片空白」。

## 动效与可编辑组件

`migrate` 默认自动识别 SVG、内嵌样式表和通栏图片。CLI `--native` / MCP `mode: "native"` 强制按 DOM 分块；`--legacy` / `mode: "legacy"` 回退旧版，会丢失头部样式。建议先 `--only-html` 预检组件清单（不上传、不写稿），仅处理可信 HTML。

- 独立通栏图可在图库直接换图。复杂图文保留在文本块内，不承诺每一层都能拆开。
- SVG SMIL 可保留；简单块的 CSS 透明度、平移、旋转、缩放按 375px 采样转 SVG，不是原生动画面板。脚本、外链样式、斜切、3D 和复杂交互不支持。
- `listpreview` 输出多帧 `motion`，文案 PASS 不代表动画在播放。微信端还需另验。`body` / `sync` 按顺序还原支持的组件，未知模板中止；另存同步结果，勿覆盖原始 CSS。
- 连接 CDP 后运行 `node scripts/xiumi-rich-test.cjs` 做浏览器回归，不需要登录或写稿。

### 原生可编辑块

用 `migrate` 的 `mode:"native"` 或 auto，保持 `split:true`。先用 `onlyHtml:true,noUpload:true` 预检。标记必须在无样式正文直接子块，按下列顺序给直接子元素；错误标记、嵌套、整篇模式及 legacy 不允许。普通 HTML 不猜测为原生布局。

```html
<section data-xiumi="chapter"><p>01 章节</p></section>
<section data-xiumi="double"><img src="a.jpg"><img src="b.jpg"></section>
<section data-xiumi="triple"><img src="a.jpg"><img src="b.jpg"><img src="c.jpg"></section>
<section data-xiumi="image-text"><img src="a.jpg"><p>右侧文字</p></section>
<section data-xiumi="text-image"><p>左侧文字</p><img src="b.jpg"></section>
<section data-xiumi="card" style="background-color:#eef6ff;border-radius:14px;padding:16px"><p>正文</p></section>
<section data-xiumi="divider"></section>
<section data-xiumi="svg-fade"><img src="cover.jpg"><img src="a.jpg"><img src="b.jpg"><img src="c.jpg"></section>
```

示例本地图需预先映射。等宽列每格一张原生图或一个段落。章节用左边线标题，分隔线用渐变形状。`svg-fade` 使用秀米基础 SVG 66357 的 flow-canvas/overlap 结构，第一图为点击层，后三图为展开内容，建议方图。不是通用模板导入器。`sync` 回读为上述语义 HTML，保留槽内容及卡片三项样式；不是视觉副本，不保留自定义列宽、裁剪、链接、字体面板或动效参数，重新迁移会恢复模板默认值。验收需在列表预览点击封面，不能仅看静态截图。

## 能做什么

| 场景 | 命令 |
|---|---|
| 确认登进来的是哪个号 | `xiumi status` |
| 新建一篇图文 | `xiumi new` |
| 把本地 HTML 迁进秀米（自动换图床 URL） | `xiumi migrate --paper <id> --html <file>`（默认拆成多个可独立编辑的组件，`--no-split` 整篇一个） |
| 只对正文做定点修改后写回 | `xiumi-layout body` → 改 → `xiumi inject` |
| 判定改动是否真的生效 | `xiumi-layout listpreview --paper <id> --check-file 文案.txt` |
| 量手机预览里标题是否居中（375px） | `xiumi-layout preview --paper <id> --out pv` |
| 上传图片到「我的图库」 | `xiumi upload --dir 图片素材 --map image-map.json` |
| 设置封面 | `xiumi cover --paper <id> --url <图床URL>` |
| 另存给其他秀米账号 / 团队 | `xiumi sendto --paper <id> --account <手机/邮箱>` 或 `--team <team_id>` |
| 把秀米里的最新正文同步回本地 | `xiumi-layout sync --paper <id> --out post.html` |

另外提供 `scripts/xiumi_mcp_server.cjs`，把上面这些封装成 16 个 MCP 工具（7 个只读 + 9 个写操作），AI agent 可以直接调用。

## 工作原理（四件事，缺一不可）

**1. 连接方式：CDP，不是启动新浏览器。**
脚本连的是 `http://127.0.0.1:9334` 上那个你亲手登录过的浏览器。登录态、扫码、验证码都留在你手里，脚本不碰账号密码，也**从不调用** `browser.close()`。

**2. 写入方式：内部 Angular 模型。**
在正文单元格的 scope 上赋 `cell.text = ourHtml`，再 `$root.$apply()`。版式一字不差，因为走的是编辑器自己的数据通道。

**3. 保存方式：真实鼠标 + 快捷键。**
`page.mouse.down()/up()` 落在单元格矩形内，然后 `Control+s`。JS 合成事件（`el.click()`、`dispatchEvent`、`ClipboardEvent('paste')`）全部无效，这一点做过 A/B 对照。

**4. 验收方式：「我的图文」列表预览。**
服务端 JSON 里有正文、`PUT` 返回 200，都不代表画面上真有内容。唯一可信的判据是从列表页打开预览 iframe、按手机宽度渲染、看到文字。这个仓库里所有「写」命令都以它为准。

## 快速开始

前置条件：

- Node.js 18+
- 一个 Chrome / Edge，带远程调试端口启动，例如：

```bash
# Windows（在 cmd 中执行，不必关闭日常浏览器）
"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9334 --user-data-dir="%USERPROFILE%\.xiumi-profile" https://xiumi.us/
```

```bash
# macOS
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9334 --user-data-dir="$HOME/.xiumi-profile"
```

在这个浏览器里手动登录秀米，并保持窗口开着。

安装与自检：

```bash
git clone https://github.com/Scottwyc/xiumi-automation.git
cd xiumi-automation
npm install --ignore-scripts
npm run --silent setup  # 只输出本机配置，按下节接入客户端
npm run doctor          # 检查工具和登录态，不写稿
```

跑一篇：

```bash
# 先在秀米手动新建并保存空白稿，把下面的 <id> 换成编辑链接中 /for/ 后面的数字。
# 如用 new 得到空 ID，请在同一窗口先保存，不要再新建。示例可能上传图片并覆盖该稿。
node scripts/xiumi.cjs migrate --paper <id> --html examples/sample-post.html --map image-map.json
node scripts/xiumi-layout.cjs listpreview --paper <id> --check-file examples/check.txt --out lp.png
```

`listpreview` 的截图要自己回读一眼。脚本能断言「正文里出现了这些字」，但版式好不好看仍然要人判断。

## MCP 配置

Qwen Code（`~/.qwen/settings.json`）：

```json
{
  "mcpServers": {
    "xiumi": {
      "command": "node",
      "args": ["/absolute/path/to/xiumi-automation/scripts/xiumi_mcp_server.cjs"],
      "timeout": 600000
    }
  }
}
```

Claude Desktop 等客户端同样是 `command` + `args` 的 stdio 形态。`command` 建议写 node 的绝对路径——某些客户端 spawn 时不继承 `PATH`。

改完配置要**重启客户端**，工具列表在启动时快照。

自检（不需要重启客户端）：

```bash
npm run selftest
```

它会 spawn server，走 `initialize → tools/list → ping → status → pages`，最后打印一份 JSON 汇总。

## 环境变量

| 变量 | 作用 | 默认 |
|---|---|---|
| `XIUMI_CDP` | CDP 端口 | `9334` |
| `XIUMI_PW` | 指定 `playwright-core` 的安装目录 | 仓库 `node_modules` → `~/.qwen/lib` |
| `XIUMI_SCRATCH` | 临时文件目录 | 系统临时目录下的 `xiumi-automation` |
| `XIUMI_TEST_PAPER` / `XIUMI_TEST_ACCOUNT` | 自检里 `sendto --dry` 用的稿子与账号 | 不设则跳过该步 |

## 目录结构

```
scripts/
  xiumi.cjs                 迁移、注入、传图、封面、另存
  xiumi-layout.cjs          取正文、保存、预览、列表预览、同步、关标签
  xiumi_mcp_server.cjs      MCP stdio server（零第三方依赖）
  xiumi_mcp_selftest.cjs    协议级自检
skills/xiumi-migrate/       给 AI agent 的 skill 说明（可放进 Qwen Code skills 目录）
docs/                       原理、命令参考、版式规范、踩坑清单
examples/                   原生排版与动效展示、普通 HTML 示例及试跑说明
```

## 平台支持

**Windows 与 Linux 均已实测。**

- Windows：Windows 10/11 + Node 26 + Edge 常驻 9334（2026-12-03）
- Linux：Ubuntu 22.04 + Node 24.12 + Chromium 151 headless（Playwright 自带构建），`--headless=new --no-sandbox --remote-debugging-port=9334` 常驻（2026-12-03）

Linux 上完整跑通：`status`、`new`（首次保存拿 id）、`migrate`（含图床替换）、`listpreview`（375px 真实预览，三条文案全命中，截图已回读）、`cover`、`sendto --dry`、MCP 自检 16 个工具。

无图形界面的服务器不需要 Xvfb：headless Chromium 里真实鼠标事件仍走 CDP `Input.dispatchMouseEvent`，截图走 `Page.captureScreenshot`。唯一要解决的是登录——

```bash
# 在已登录的机器上导出
node scripts/xiumi.cjs cookies --out cookies.json
# 传到服务器后注入
node scripts/xiumi.cjs cookies --in cookies.json
node scripts/xiumi.cjs status     # 期望 logged_in=true status=200
```

cookie 等同于密码，不要提交进仓库或外发。若偏好扫码，也可以带图形会话或 Xvfb 打开一次登录页。

## 已知限制

- **只支持你已经登录的那个账号。** 跨账号操作请用 `sendto` 另存，脚本不处理登录。
- **免费号配额**：图文 30 篇、组件 100、图库 100 张、单图 10MB。`upload` 会按文件名复用映射，避免重复占额度。
- **图库接口分页未验证**：只在图片数量较少的账号上测过，图多时可能要手动滚动。
- **秀米改版会失效。** 选择器绑定的是当前 v5 编辑器的 DOM 与 `/api` 路径，改版后需要跟着修。
- **保存会覆盖正文。** `save` 在服务端 `_qiBlock` 里还有内容时会主动中止（exit 3），确认要覆盖才加 `--force`；`migrate`/`inject` 本身就会覆盖现有正文。

## 使用边界

这是给**自己的账号**做效率工具的项目，不绕过登录、验证码、风控，也不做批量注册或多账号刷量。使用前请自行确认符合秀米的服务条款；因自动化操作导致的账号限制、内容丢失，作者不承担责任。重要的稿子先备份。

## 许可

MIT，见 [LICENSE](LICENSE)。
