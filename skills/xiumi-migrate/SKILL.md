---
name: xiumi-migrate
description: 在秀米（xiumi.us）里程序化制作、修改、验收公众号图文——CDP 接管已登录浏览器，走编辑器内部数据模型写正文保住内联样式，真实鼠标点文本格 + 存盘把内容升级进 comps.items，以「我的图文」列表预览为唯一判据；含迁移、取正文、375px 预览、传图、封面、另存给其他账号，以及一份零依赖 MCP server。Use when 要把本地 HTML 迁进秀米、在秀米里改稿后核验、批量上传图片、设置封面、把图文另存给别的秀米账号，或排查「保存了但预览是空的」。
---

# 秀米图文自动化

**核心事实：** 秀米只在粘贴入口过滤 HTML，它的内部数据模型允许任意原始 HTML。走内部模型写入再保存，版式不丢。

**配套：** 命令行与原理见仓库 `README.md`、`docs/原理.md`、`docs/命令参考.md`；版式与对齐口径见 `docs/版式规范.md`；已知坑见 `docs/踩坑清单.md`。

## 0. 先探路

```
node scripts/xiumi.cjs status      # GET /api/user/info：200 已登录 / 401 未登录
node scripts/xiumi.cjs pages       # 列出标签页与 paper id
```

`status` 里的 `phone` / `nickname` 用来确认登进来的是哪个号——跨号才叫另存，同号只是原地不动。

连接的是 `http://127.0.0.1:9334` 上那个用户亲手登录的浏览器（`XIUMI_CDP` 可覆盖）。脚本不接触账号密码，也不调用 `browser.close()`。

无图形界面的 Linux：`xiumi cookies --out c.json` 在已登录机器导出，目标机 `xiumi cookies --in c.json` 注入，再 `status` 校验。cookie 等同密码，别入库、别外发。

## 1. 三条必须记住的规则

**规则一：注入之后必须有真实鼠标点击。**
新建稿的正文落在 `layers[0]._qiBlock.items`（快速输入块），而编辑器与列表预览只渲染 `comps.items`。真实左键点一下文本格，才会把内容升级成正式组件。JS 合成事件无效。跳过这一步的症状是「接口 200、服务端 JSON 里有正文、预览一片空白」。

**规则二：判据只有「我的图文」列表预览。**
`PUT` 200、服务端 JSON 有正文、编辑器画布有内容，都可能假成功。用 `listpreview`：按 `show_id` 定位卡片 → 点「预览」→ 取 iframe `src` → 375px 加载 → 正文里能看到目标文案。

**规则三：真源在秀米，不在本地。**
用户会随时在编辑器里手改。改稿顺序永远是：`body` 取服务端当前正文 → 定点替换 → `inject` 写回 → `listpreview` 核验 → `sync` 回本地。整篇覆盖会毁掉手改。

## 2. 标准流程

```
# 迁移一篇新稿
xiumi new                                             # 记下 show_id
xiumi migrate --paper <id> --html post.html --map image-map.json
xiumi-layout listpreview --paper <id> --check-file check.txt --out lp.png

# 改稿一轮
xiumi-layout body --paper <id> --out cur.html         # 1 取真源
（在 cur.html 上定点替换）
xiumi inject --paper <id> --html cur.html             # 2 写回 + 点击 + 存盘 + 结构回读
xiumi-layout body --paper <id>                        # 3 items=1、qiReal=0、imgs、fffd、混入模板=0
xiumi-layout listpreview --paper <id> --check-file check.txt --out lp.png   # 4 最终判据
xiumi-layout preview --paper <id> --out pv --check-file titles.txt          # 5 版式改动才做
xiumi-layout sync --paper <id> --out post.html --map image-map.json         # 6 回灌本地
```

`migrate` 有本地图片没换成图床 URL 时 exit 3 中止，不会注入裂图。`save` 在服务端 `_qiBlock` 里还有正文时会中止（会把内容擦掉），确认覆盖才 `--force`。

## 3. 写操作与授权

只读：`status` `pages` `body` `material` `listpreview` `preview`。
会改外部状态的：`migrate` `inject` `save` `sync` `upload` `cover` `new` `sendto` `close`。

后一组在替用户执行前要拿到明确同意，尤其：

- `sendto --account <手机/邮箱>` 每成功一次，对方账号下就多一份副本，不会去重，别重跑；
- `sendto --team <team_id>` 另存到团队：直接 `POST /api/shows/send`，`team_account` 必须传 **`[team_id]` 数组**（传 sid 会 `Failed_TeamNotFoundOrUserNotIn`，传裸数字会 `InvalidParam`）；`--dry` 只校验团队并打印请求体；
- `upload` 占账号图库配额（免费号 100 张）；
- `cover` 会连带整篇重存；
- `migrate` / `inject` 覆盖现有正文。

`--dry` 是安全探路方式（`sendto` 停在第一次「确定」前，不发请求）。

## 4. MCP

`scripts/xiumi_mcp_server.cjs` 把上述命令封成 16 个工具（7 只读 + 9 写操作），stdio newline-delimited JSON-RPC，兼容 Qwen Code / Claude Desktop。工具描述里写操作都标了【写操作】。

新增或修改 MCP 配置后必须重启客户端，工具列表在启动时快照；不想重启就用 `npm run selftest` 直接验证 server。

## 6. 拆分模式（默认开启）

**2026-12-04 起默认拆分成多个独立文本组件**，方便在秀米里单独选中某块改样式；要整篇一个组件时加 `--no-split`。

- 拆法：顶层块各自成组件；带 `background:#4289EF` 的页面容器，把直接子块逐个包上同样蓝底再各自成组件（首块 `padding-top:28px`、末块 `padding-bottom:32px`，中间块 1px 防外边距塌陷），视觉上仍是连续一页。
- **必须**把每个组件的 `_comp.constraint.opMenu["text-merged"]` 设为 `false`，否则相邻文本组件存盘时会被合并（实测 4 个 → 1 个）。
- 组件数组是 `cell.items`，挂在「组」的 cell 上，不是文本格的 cell。
- 实测：一篇 11 块的长推文拆成 11 个组件，列表预览文案全中、版式与整篇注入一致。
- 粒度到块级（卡片/段落组），不是每个 `<p>`。

## 7. 验收口径

| 项 | 判据 |
|---|---|
| 组件数 | `cubes[0].pages[0].layers[0].comps.items` 长度 = 1 |
| 正文位置 | 在 `comps.items[*].txt1.text`，不在 `layers[0]._qiBlock` |
| 混入模板 | `点击蓝字`、`关注我们` 命中 0 |
| 图片 | `<img>` 数与预期一致，`naturalWidth > 0` |
| 乱码 | U+FFFD 计数 0 |
| 居中 | 375px 预览里左右留白相等 |
| 逐行对齐 | 各行 `getBoundingClientRect().left` 全等 |

核验正则要宽松：秀米会把 `font-size:14px` 写成 `font-size: 87.5%`、`#1A1A1A` 写成 `rgb(26, 26, 26)`、`text-align:left` 写成 `text-align: left;`。

观感类改动必须在手机预览里核实，不能只靠编辑器 DOM 计数说「已居中」。截图要自己回读像素再引用。

## 6. Windows 命令行编码

cmd.exe 按 ACP 936 解析参数，中文会被弄坏。传文案用 `%uXXXX` 转义，或写进 UTF-8 文件用 `--check-file`。MCP 走 spawn 的 argv，不经 cmd，不受影响。
