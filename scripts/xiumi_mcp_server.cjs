// 秀米图文自动化 MCP server（stdio / newline-delimited JSON-RPC，与本机 qwen 客户端、zimage server 同口径）
// 设计：不重写业务逻辑，工具内部 spawn 同目录已实测的 CLI（xiumi.cjs / xiumi-layout.cjs），
//       解析其 stdout 末尾 ===JSON=== 段后返回。CLI 是唯一事实源，server 只做协议适配。
// 工具分两类：只读（ping/status/pages/body/material/listpreview/preview）与写操作
// （migrate/upload/cover/inject/save/sync/new/sendto/close，描述里都标了【写操作】）。写操作会改稿子正文、设置封面、上传图库图片、发另存、写本地文件、关标签页，
// 只在用户明确同意后才调用；save 的护栏沿用 CLI（_qiBlock 里有真正文就 exit 3 中止，force 才覆盖）。
// 依赖：仅 node 内置模块（fs/path/child_process/readline）。playwright 由被 spawn 的 CLI 自行解析固定目录。
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const readline = require("readline");

const PROTOCOL_VERSION = "2024-11-05";
const DIR = __dirname;
const CLI = {
  core: path.join(DIR, "xiumi.cjs"),
  layout: path.join(DIR, "xiumi-layout.cjs"),
};
const SCRATCH = process.env.XIUMI_SCRATCH || path.join(require('os').tmpdir(), 'xiumi-automation');

// ---------- JSON-RPC over stdio ----------
// qwen 客户端用换行分隔的 JSON（每条一行，UTF-8），不是 LSP 的 Content-Length 头。
// 并发工具调用时单条 stdout.write 仍可能交错撕裂，用 promise 链把写出串行化。
let writeChain = Promise.resolve();
function send(msg) {
  writeChain = writeChain.then(() => new Promise((res) => {
    process.stdout.write(JSON.stringify(msg) + "\n", () => res());
  })).catch(() => {});
}
function respond(id, result) { send({ jsonrpc: "2.0", id, result }); }
function respondErr(id, code, message) { send({ jsonrpc: "2.0", id, error: { code, message } }); }

// ---------- CLI 调用封装 ----------
function runCli(cli, cmd, argPairs, timeoutMs) {
  return new Promise((resolve) => {
    let so = "", se = "", done = false;
    let child;
    try {
      child = spawn(process.execPath, [cli, cmd].concat(argPairs), { cwd: DIR, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout: "", stderr: "spawn 失败: " + e.message, json: null });
      return;
    }
    const to = setTimeout(() => { if (!done) { try { child.kill("SIGKILL"); } catch (e) {} } }, timeoutMs || 120000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { so += d; });
    child.stderr.on("data", (d) => { se += d; });
    child.on("error", (e) => {
      if (done) return; done = true; clearTimeout(to);
      resolve({ code: -1, stdout: so, stderr: se + "\n" + e.message, json: null });
    });
    child.on("close", (code) => {
      if (done) return; done = true; clearTimeout(to);
      let json = null;
      const i = so.indexOf("===JSON===");
      if (i >= 0) {
        const nl = so.indexOf("\n", i);
        if (nl >= 0) { try { json = JSON.parse(so.slice(nl + 1)); } catch (e) { se += "\n===JSON=== 解析失败: " + e.message; } }
      }
      resolve({ code, stdout: so, stderr: se, json });
    });
  });
}

function ts() { return new Date().toISOString().replace(/[:.]/g, "-"); }
function scratchFile(name) { try { fs.mkdirSync(SCRATCH, { recursive: true }); } catch (e) {} return path.join(SCRATCH, name); }
function clip(s, n) { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n) + "…(截断)" : s; }
// 把 CLI 的 log 行原样附上，模型能看到 say() 里的判定
function tail(r) { return (r.stdout || "").split("===JSON===")[0].trim(); }

// ---------- 工具实现（全部只读 / 查询 / 预览判据） ----------
const HANDLERS = {
  async ping() {
    return {
      text: JSON.stringify({
        pong: true, node: process.version, pid: process.pid, ts: new Date().toISOString(),
        cli: { core: CLI.core, coreExists: fs.existsSync(CLI.core), layout: CLI.layout, layoutExists: fs.existsSync(CLI.layout) },
      }, null, 2),
      isError: false,
    };
  },

  async status() {
    const r = await runCli(CLI.core, "status", [], 60000);
    const j = r.json || {};
    return {
      text: "logged_in=" + j.logged_in + " status=" + j.status + "\n" +
        (j.logged_in ? '已登录' : j.status === 401 ? '请在专用浏览器登录秀米' : '请检查浏览器调试端口和秀米页面') + '\nexit=' + r.code,
      isError: r.code !== 0 || !j.ok,
    };
  },

  async pages() {
    const r = await runCli(CLI.core, "pages", [], 60000);
    const j = r.json || {};
    const list = (j.pages || []).map((p, i) => "[" + i + "] " + (p.site ? "SITE" : "    ") + " paper=" + (p.paper || "-") + "  " + clip(p.url, 120));
    return { text: list.join("\n") || "（无标签页）\n" + tail(r) + "\nexit=" + r.code, isError: r.code !== 0 };
  },

  async body(a) {
    if (!a.paper) return { text: "缺少 paper", isError: true };
    const out = a.out ? String(a.out) : scratchFile("mcp_body_" + a.paper + "_" + ts() + ".html");
    const args = ["--paper", String(a.paper), "--out", out];
    const r = await runCli(CLI.layout, "body", args, 90000);
    const j = r.json || {};
    return {
      text: tail(r) + "\n正文已写入: " + out + "\nexit=" + r.code + (r.stderr ? "\nstderr:" + clip(r.stderr, 300) : ""),
      isError: r.code !== 0,
    };
  },

  async material(a) {
    if (!a.q) return { text: "缺少 q（关键词）", isError: true };
    const args = ["--q", String(a.q)];
    if (a.limit) args.push("--limit", String(a.limit));
    const r = await runCli(CLI.layout, "material", args, 90000);
    // CLI 的 say 行已含 "[i] uri name" 列表与「必须回读像素」提示，不再重复拼一份
    return {
      text: tail(r) + "\nexit=" + r.code,
      isError: r.code !== 0,
    };
  },

  async listpreview(a) {
    if (!a.paper) return { text: "缺少 paper", isError: true };
    const args = ["--paper", String(a.paper)];
    if (a.out) args.push("--out", String(a.out)); else args.push("--out", scratchFile("mcp_lp_" + a.paper + "_" + ts() + ".png"));
    if (a.check) args.push("--check", String(a.check));
    if (a.width) args.push("--width", String(a.width));
    const r = await runCli(CLI.layout, "listpreview", args, 200000);
    const j = r.json || {};
    return {
      text: "判定=" + (j.previewPass ? "PASS" : "FAIL") + " 预览正文字数=" + ((j.previewText || "").length) +
        "\n首段=" + clip(j.previewText, 300) + "\n截图=" + (j.shot || "(无)") + "\n---\n" + tail(r) + "\nexit=" + r.code,
      isError: r.code !== 0,
    };
  },

  async preview(a) {
    if (!a.paper) return { text: "缺少 paper", isError: true };
    const out = a.out ? String(a.out) : scratchFile("mcp_pv_" + a.paper + "_" + ts());
    const args = ["--paper", String(a.paper), "--out", out];
    if (a.check) args.push("--check", String(a.check));
    if (a.width) args.push("--width", String(a.width));
    const r = await runCli(CLI.layout, "preview", args, 200000);
    const j = r.json || {};
    return { text: tail(r) + "\n截图前缀=" + out + "\nexit=" + r.code + (r.stderr ? "\nstderr:" + clip(r.stderr, 300) : ""), isError: r.code !== 0 };
  },

  // ---- 以下 5 个会改稿子 / 写本地 / 关标签页，属写操作，须经用户同意后再调 ----
  async inject(a) {
    if (!a.paper) return { text: "缺少 paper", isError: true };
    let htmlPath = a.html_file ? String(a.html_file) : null;
    if (!htmlPath && a.html) {
      htmlPath = scratchFile("mcp_inject_" + a.paper + "_" + ts() + ".html");
      fs.writeFileSync(htmlPath, String(a.html), "utf8");
    }
    if (!htmlPath) return { text: "缺少 html（正文 HTML 内容）或 html_file（正文文件绝对路径）", isError: true };
    if (!fs.existsSync(htmlPath)) return { text: "html_file 不存在: " + htmlPath, isError: true };
    const args = ["--paper", String(a.paper), "--html", htmlPath];
    if (a.cell !== undefined && a.cell !== null) args.push("--cell", String(a.cell));
    if (a.noclick) args.push("--noclick");
    if (a.keep) args.push("--keep");
    if (a.split === false) args.push("--no-split");
    const r = await runCli(CLI.core, "inject", args, 240000);
    const j = r.json || {};
    const pe = j.persist || {};
    return {
      text: "结构断言 ok=" + pe.ok + " comps=" + pe.comps + " _qiBlock=" + pe.qiBlock +
        " stuckInQiBlock=" + JSON.stringify(pe.stuckInQiBlock || []) +
        "\n正文文件=" + htmlPath + "\n" + tail(r) + "\nexit=" + r.code + (r.stderr ? "\nstderr:" + clip(r.stderr, 300) : ""),
      isError: r.code !== 0,
    };
  },

  // ---- 秀米化迁移：本地 HTML（含相对路径图片）→ 剥外壳 + 图片换图床 URL → 注入 ----
  async migrate(a) {
    if (!a.paper) return { text: "缺少 paper", isError: true };
    let htmlPath = a.html_file ? String(a.html_file) : null;
    if (!htmlPath && a.html) {
      htmlPath = scratchFile("mcp_migrate_" + a.paper + "_" + ts() + ".html");
      fs.writeFileSync(htmlPath, String(a.html), "utf8");
    }
    if (!htmlPath) return { text: "缺少 html（本地 HTML 内容）或 html_file（本地 HTML 文件绝对路径）", isError: true };
    if (!fs.existsSync(htmlPath)) return { text: "html_file 不存在: " + htmlPath, isError: true };
    const args = ["--paper", String(a.paper), "--html", htmlPath];
    if (a.map) args.push("--map", String(a.map));
    if (a.out) args.push("--out", String(a.out));
    if (a.onlyHtml) args.push("--only-html");
    if (a.noUpload || a.onlyHtml) args.push("--no-upload");
    if (a.mode === 'native') args.push('--native');
    if (a.mode === 'legacy') args.push('--legacy');
    if (a.cell !== undefined && a.cell !== null) args.push("--cell", String(a.cell));
    if (a.noclick) args.push("--noclick");
    if (a.keep) args.push("--keep");
    if (a.split === false) args.push("--no-split");
    const r = await runCli(CLI.core, "migrate", args, 300000);
    const j = r.json || {};
    const m = j.migrate || {};
    const pe = j.persist || {};
    let head;
    if (r.code === 3) {
      head = "中止（exit 3）：有本地图片没换成图床 URL，注入进去就是裂图，所以没注入。\n" +
        "缺图=" + JSON.stringify(m.missing || []) + " 残留本地引用=" + JSON.stringify(m.residualLocalRefs || []) +
        "\n补齐图片或带上 --map（映射里有的会复用不重传）再跑。\n";
    } else if (a.onlyHtml) {
      head = "只出秀米化正文（onlyHtml=true），未注入、不占配额。\n";
    } else {
      head = "结构断言 ok=" + pe.ok + " comps=" + pe.comps + " _qiBlock=" + pe.qiBlock +
        " stuckInQiBlock=" + JSON.stringify(pe.stuckInQiBlock || []) +
        " 点击=" + JSON.stringify(j.click || {}) + "\n";
    }
    return {
      text: head + "图片引用 " + (m.refs || 0) + "（本地 " + (m.localRefs || 0) + "）：复用 " + (m.reused || 0) +
        " 新传 " + (m.uploaded || 0) + " 替换 " + (m.replaced || 0) + " 处；缺 " + ((m.missing || []).length) +
        " 残留 " + ((m.residualLocalRefs || []).length) +
        "\n秀米化正文=" + (m.outHtml || "(无)") +
        (a.onlyHtml || r.code === 3 ? "" : "\n注入后必须用 listpreview 确认真的渲染出来") +
        "\n---\n" + tail(r) + "\nexit=" + r.code + (r.stderr ? "\nstderr:" + clip(r.stderr, 300) : ""),
      isError: r.code !== 0,
    };
  },

  async upload(a) {
    if (!a.map) return { text: "upload 需要 map（图片 URL 映射 json 绝对路径，记录已传图避免重传）", isError: true };
    if (!a.dir && !a.file) return { text: "upload 需要 dir（图片目录）或 file（单张图片绝对路径）", isError: true };
    const args = ["--map", String(a.map)];
    if (a.dir) args.push("--dir", String(a.dir));
    if (a.file) args.push("--file", String(a.file));
    if (a.force) args.push("--force");
    const r = await runCli(CLI.core, "upload", args, 300000);
    const j = r.json || {};
    const list = j.upload || [];
    return {
      text: "上传成功 " + (j.upload_ok || 0) + " 失败 " + (j.upload_fail || 0) +
        "（图库是账号级配额约 100 张，成功的不别重传）\n" +
        list.map((x) => (x.ok ? "OK   " : "FAIL ") + x.name + (x.ok ? " -> " + x.uri : " : " + (x.err || ""))).join("\n") +
        "\n映射=" + a.map + "\n---\n" + tail(r) + "\nexit=" + r.code + (r.stderr ? "\nstderr:" + clip(r.stderr, 300) : ""),
      isError: r.code !== 0,
    };
  },

  async cover(a) {
    if (!a.paper) return { text: "缺少 paper", isError: true };
    if (!a.url) return { text: "缺少 url（秀米图床图片 URL，从 map 里按文件名取即可；命令会抽 URL 里的 32 位哈希去图库定位缩略图）", isError: true };
    const args = ["--paper", String(a.paper), "--url", String(a.url)];
    if (a.force) args.push("--force");
    if (a.noSave) args.push("--no-save");
    if (a.keep) args.push("--keep");
    if (a.shot) args.push("--shot", String(a.shot));
    const r = await runCli(CLI.core, "cover", args, 300000);
    const j = r.json || {};
    const c = j.cover || {};
    let head;
    if (r.code === 3) head = "失败或被护栏拦下：服务端 cover 未生效，或存盘后正文对不上，详见下面日志。\n";
    else if (c.reason === "already") head = "封面本来就是这张图，未做任何改动（也没开编辑器页）。\n";
    else if (c.reason === "no-save") head = "只把 cover 写进模型，按 noSave 没有存盘。\n";
    else head = "服务端 cover 已生效。\n";
    return {
      text: head + "changed=" + c.changed + " persisted=" + c.persisted + " bodyKept=" + c.bodyKept +
        " hash=" + (c.hash || "-") +
        "\n最终判据仍要用 listpreview 看「我的图文」卡片缩略图并回读像素。\n---\n" +
        tail(r) + "\nexit=" + r.code + (r.stderr ? "\nstderr:" + clip(r.stderr, 300) : ""),
      isError: r.code !== 0,
    };
  },

  async save(a) {
    if (!a.paper) return { text: "缺少 paper", isError: true };
    const args = ["--paper", String(a.paper)];
    if (a.force) args.push("--force");
    if (a.keep) args.push("--keep");
    const r = await runCli(CLI.layout, "save", args, 240000);
    const j = r.json || {};
    const st = j.structure || {};
    // exit 3 = CLI 护栏拦下来的，不是故障：此时保存会擦掉困在 _qiBlock 的正文
    const head = r.code === 3
      ? "已中止（护栏）：服务器里有正文困在 _qiBlock、画布却是空的，现在保存会把它们擦掉且不可恢复。" +
        "先 inject 注入（注入会真实点击把它升级进 comps.items），确要覆盖再带 force=true。\n"
      : "结构断言 ok=" + st.ok + " comps=" + st.comps + " _qiBlock=" + st.qiBlock + " qiReal=" + st.qiRealContent + "\n";
    return { text: head + tail(r) + "\nexit=" + r.code + (r.stderr ? "\nstderr:" + clip(r.stderr, 300) : ""), isError: r.code !== 0 };
  },

  async sync(a) {
    // out 必须显式给：sync 是往本地骨架回灌，默认路径有覆盖用户成品的风险
    if (!a.paper || !a.out) return { text: "sync 需要 paper 和 out（本地 html 绝对路径，不默认以免覆盖成品）", isError: true };
    const args = ["--paper", String(a.paper), "--out", String(a.out)];
    if (a.map) args.push("--map", String(a.map));
    const r = await runCli(CLI.layout, "sync", args, 180000);
    const j = r.json || {};
    return {
      text: "写入 " + (j.wrote || a.out) + " bytes=" + j.bytes + " 图片回填=" + j.restored +
        " 残留绝对链接=" + j.absLeft + " 备份=" + (j.backup || "(目标原本不存在)") +
        "\nchecks=" + JSON.stringify(j.checks || {}) + "\n" + tail(r) + "\nexit=" + r.code,
      isError: r.code !== 0,
    };
  },

  async sendto(a) {
    if (!a.paper || (!a.account && !a.team)) return { text: "sendto 需要 paper，外加 account（对方账号绑定的手机或邮箱）或 team（团队 team_id）", isError: true };
    const args = ["--paper", String(a.paper)];
    if (a.team) args.push("--team", String(a.team));
    else args.push("--account", String(a.account));
    if (a.dry) args.push("--dry");
    const r = await runCli(CLI.core, "sendto", args, 300000);
    const j = r.json || {};
    const s = j.send || {};
    const resp = s.response || {};
    let head;
    if (r.code === 0 && s.dry && a.team) head = "dry：已校验团队并列出请求体，未发送。team=" + s.team + "\n";
    else if (r.code === 0 && s.dry) head = "dry：已停在第一次「确定」之前，未发出请求。model=" + s.model + "\n";
    else if (resp.status === 201) head = (a.team ? "已发出：另存到团队「" + s.team + "」→ 201，" : "已发出：POST /api/shows/send → 201，对方账号里生成副本 ") + "show_id=" + s.show_id + " title=" + s.title + "\n";
    else head = "未成功（响应 " + (resp.status || "-") + "）：" + (j.error || s.why || "") + "\n";
    return {
      text: head + "request=" + JSON.stringify(s.request || null) + "\nresponse=" + String(resp.body || "").slice(0, 300) +
        "\n---\n" + tail(r) + "\nexit=" + r.code + (r.stderr ? "\nstderr:" + clip(r.stderr, 300) : ""),
      isError: r.code !== 0,
    };
  },

  async new(a) {
    const r = await runCli(CLI.core, "new", [], 120000);
    const j = r.json || {};
    return {
      text: "show_id=" + j.show_id + "（首次保存后才有数字 id） url=" + j.url + "\n" + tail(r) + "\nexit=" + r.code,
      isError: r.code !== 0,
    };
  },

  async close(a) {
    if (!a.paper && !a.blank) return { text: "close 需要 paper（关这篇稿子的标签）或 blank（关空白标签）", isError: true };
    const args = [];
    if (a.paper) args.push("--paper", String(a.paper));
    if (a.blank) args.push("--blank");
    const r = await runCli(CLI.layout, "close", args, 60000);
    const j = r.json || {};
    return {
      text: "closed=" + JSON.stringify(j.closed || []) + "\n剩余 " + ((j.remain || []).length) + " 个标签：" +
        JSON.stringify(j.remain || []) + "\n" + tail(r) + "\nexit=" + r.code,
      isError: r.code !== 0,
    };
  },
};

// ---------- 工具声明 ----------
const TOOLS = [
  { name: "ping", description: "通道自检：返回 pong 与 server/CLI 路径，不连 Edge、无副作用。用来验证 MCP 链路是否通。", inputSchema: { type: "object", properties: {} } },
  { name: "status", description: "查秀米登录态：连常驻 Edge（CDP 9334）后 fetch /api/user/info，返回 logged_in/status。只读。", inputSchema: { type: "object", properties: {} } },
  { name: "pages", description: "只读列出常驻 Edge 里所有标签页（url/是否秀米源/paper id），多任务并发时用来分清谁的稿子。只读。", inputSchema: { type: "object", properties: {} } },
  { name: "body", description: "取秀米稿子服务端当前正文 HTML，写入本地临时文件并回摘要（items/_qiBlock/图片数/fffd/配色检查）。只读，不改稿。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id" }, out: { type: "string", description: "正文输出文件绝对路径（省略则写到 scratch 临时文件）" } }, required: ["paper"] } },
  { name: "material", description: "秀米素材库搜图，列 file_uri 与名称。只读。注意：命中后仍须下载回读像素确认语义（搜羽毛球会命中毽子/网球拍）。", inputSchema: { type: "object", properties: { q: { type: "string", description: "搜索关键词（中文直接传）" }, limit: { type: "integer", description: "返回条数，默认 12" } }, required: ["q"] } },
  { name: "listpreview", description: "「我的图文」列表预览：判定自动化改动是否真生效的唯一依据（编辑器重开和服务端 JSON 都会假成功）。开 375 预览页截图后自动关闭自己开的标签。只读判据。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id" }, check: { type: "string", description: "逗号分隔的文案，逐个在预览正文里核对是否出现" }, out: { type: "string", description: "截图 png 路径（省略写 scratch）" }, width: { type: "integer", description: "预览页宽，默认 375" } }, required: ["paper"] } },
  { name: "preview", description: "真手机预览：点顶栏预览→取 iframe src→另开一页按手机宽度量左右留白并截图，截图后自动关闭自己开的标签。只读判据。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id" }, out: { type: "string", description: "截图文件名前缀（省略写 scratch）" }, check: { type: "string", description: "逗号分隔文案，量其左右留白是否对称居中" }, width: { type: "integer", description: "视口宽，默认 375" } }, required: ["paper"] } },
  { name: "inject", description: "【写操作】把正文 HTML 写进稿子的 cell.text，然后真实鼠标点文本格（把内容从 _qiBlock 升级进 comps.items）再 Ctrl+S 存盘，最后回读做结构断言。会覆盖稿子现有正文，必须先经用户同意。注入后仍要用 listpreview 确认真的生效。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id（必须是已存在的数字 id，在 new 出来的稿上注入会被首次保存冲掉）" }, html: { type: "string", description: "正文 HTML 内容（与 html_file 二选一）" }, html_file: { type: "string", description: "正文 HTML 文件绝对路径（与 html 二选一）" }, cell: { type: "integer", description: "指定第几个 .tn-cell-text，省略则自动找 cell.type===\"text\" 的那个" }, noclick: { type: "boolean", description: "跳过真实点击——除非明知在做什么否则别开，不开的话内容会滞留 _qiBlock，存得上去但预览是空的" }, keep: { type: "boolean", description: "注入后保留自己开的编辑器标签，默认关掉" }, split: { type: "boolean", description: "默认 true：拆成多个独立文本组件；传 false 退回整篇一个组件" } }, required: ["paper"] } },
  { name: "migrate", description: "【写操作】把本地 HTML 准确迁移到秀米（秀米化）：剥掉 html/head/body 外壳与同步注释→按 basename 查 map 把相对路径图片换成图床绝对 URL（映射里没有、本地存在的会上传，账号级配额约 100）→注入→真实点击把内容升级进 comps.items→Ctrl+S→结构断言。有本地图片没换成图床 URL 时以 exit 3 中止、绝不注入裂图。onlyHtml=true 只出秀米化正文、不注入不占配额。会覆盖稿子现有正文，必须先经用户同意；注入后仍要用 listpreview 核认真的渲染出来。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id（必须是已存在的数字 id，在 new 出来的稿上注入会被首次保存冲掉）" }, html: { type: "string", description: "本地 HTML 内容（与 html_file 二选一）" }, html_file: { type: "string", description: "本地 HTML 文件绝对路径（与 html 二选一；相对图片路径按该文件所在目录解析）" }, map: { type: "string", description: "图片 URL 映射 json 绝对路径（basename→图床URL；已传过的复用，新传的写回）" }, out: { type: "string", description: "秀米化正文输出 html 路径（省略写 scratch 临时文件）" }, onlyHtml: { type: "boolean", description: "true 只做秀米化、不注入、不占配额（用来先看转换结果）" }, noUpload: { type: "boolean", description: "true 则映射里没有的图不上传（会按缺图 exit 3 中止）" }, cell: { type: "integer", description: "指定第几个文本格，省略则自动找" }, noclick: { type: "boolean", description: "跳过真实点击——除非明知否则别开，不开内容会滞留 _qiBlock、预览为空" }, keep: { type: "boolean", description: "注入后保留自开的编辑器标签，默认关掉" }, split: { type: "boolean", description: "默认 true：拆成多个独立文本组件（每个卡片/段落可单独改样式）；传 false 退回整篇一个组件" } }, required: ["paper"] } },
  { name: "upload", description: "【写操作】把本地图片上传到秀米图库，把上传 201 响应里的 target_uri 记进 map。已在映射里的按 basename 复用不重传（force=true 才重传）。图库是账号级配额约 100 张，用前先跟用户确认。migrate 会自动调用它，一般不必单独调。", inputSchema: { type: "object", properties: { map: { type: "string", description: "图片 URL 映射 json 绝对路径（必填，用来记录与去重）" }, dir: { type: "string", description: "图片目录（上传其中所有 jpg/png/gif/webp）" }, file: { type: "string", description: "单张图片绝对路径" }, force: { type: "boolean", description: "true 则已在映射里的也重传（消耗配额）" } }, required: ["map"] } },
  { name: "cover", description: "【写操作】给稿子设封面。入口不是顶栏那个 ng-hide 的「设置封面」按钮，而是画布顶部元信息面板里那个灰色封面框（[ng-click*=onCoverEditingStart]）：先滚进视口再真实鼠标点它，左侧栏切到「我的图库」并进封面设置态，然后点中目标缩略图（只认 img.asset-image-inst，否则会同 URL 命中正文里那张图），最后 Ctrl+S 让秀米自己发 PUT，服务端同时更新 meta.cover 与 data.cover。url 传秀米图床图片地址（从 map 按文件名取即可），命令抽 URL 里的 32 位哈希去图库定位。护栏：正文困在 _qiBlock、恢复弹窗点不掉、图库找不到该哈希、cover 没变成目标图，四种都不发写请求。注意设封面会连带触发整篇 PUT（秀米顺手把 https:// 重编码成 //），正文长度会变，不代表出事。设完仍要用 listpreview 回读卡片缩略图确认。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id" }, url: { type: "string", description: "秀米图床图片 URL（须已在「我的图库」里；带不带 https: 与 ?x-oss-process 后缀都行）" }, force: { type: "boolean", description: "封面已是这张图时也重走一遍" }, noSave: { type: "boolean", description: "只设模型不存盘（用来看点击能不能成）" }, keep: { type: "boolean", description: "保留自开的编辑器标签，默认关掉" }, shot: { type: "string", description: "存盘前截一张编辑器图的 png 路径前缀" } }, required: ["paper", "url"] } },
  { name: "save", description: "【写操作】真实鼠标点画布 + Ctrl+S 单独存一次盘。护栏：服务端若还有正文困在 _qiBlock 而画布是空的，会以 exit 3 中止——这时保存会把那部分内容擦掉且不可恢复，要先 inject。inject 已含存盘，一般不需要单独调它。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id" }, force: { type: "boolean", description: "越过护栏强行覆盖（会擦掉困在 _qiBlock 的正文，确要如此才给 true）" }, keep: { type: "boolean", description: "保留自己开的编辑器标签，默认关掉" } }, required: ["paper"] } },
  { name: "sync", description: "【写操作】把秀米服务端当前正文回灌到本地骨架 HTML，按映射把图床绝对链接换回相对路径，写之前会给目标文件留 .bak。字号与颜色已被秀米归一化（百分比字号、rgb 颜色）。out 必须显式给，避免误覆盖成品。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id" }, out: { type: "string", description: "本地骨架 HTML 绝对路径" }, map: { type: "string", description: "图片 URL 映射 json 绝对路径（键是素材名，值是图床绝对 URL）" } }, required: ["paper", "out"] } },
  { name: "sendto", description: "【写操作】把稿子另存出去：给个人（account）或给团队（team）。给个人走「我的图文」卡片悬停后的「另存给其他用户」，弹窗里优先勾联系人、否则填手机/邮箱，必须连点两次「确定」才发 POST /api/shows/send；给团队直接 POST 同一接口，team_account 传 [team_id]（传 sid 会 TeamNotFound，传裸数字会 InvalidParam）。两种都只看响应 201 与返回的新 show_id，界面提示不算；成功会生成一份新副本（团队副本落在团队图床桶）。dry=true 时：个人模式停在第一次确定前；团队模式只校验团队并打印请求体，不发请求。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "稿子 show_id" }, account: { type: "string", description: "对方账号绑定的手机号或邮箱（给个人时用）" }, team: { type: "string", description: "团队 team_id（给团队时用；与 account 二选一）" }, dry: { type: "boolean", description: "true 只校验、不真正发送" } }, required: ["paper"] } },
  { name: "new", description: "【写操作】新建一篇图文，返回编辑链接；数字 show_id 要等首次保存后才有。会占用账号配额，用前先跟用户确认。", inputSchema: { type: "object", properties: {} } },
  { name: "close", description: "【写操作】关掉标签页：按 paper 关这篇稿子的标签，或 blank 关空白标签。只关匹配的，绝不关别人的页面、绝不关整个浏览器。", inputSchema: { type: "object", properties: { paper: { type: "string", description: "要关闭的稿子 show_id" }, blank: { type: "boolean", description: "true 则关 about:blank 空白标签" } } } },
];

const migration = TOOLS.find(t => t.name === 'migrate');
migration.inputSchema.properties.mode = { type:'string', enum:['auto','native','legacy'], description:'auto 自动识别样式表、动效和独立图片；native 强制 DOM 分块；legacy 使用旧文本拆分，会丢失头部样式。' };
migration.description += ' 支持 SVG SMIL、部分 CSS 透明度/平移/旋转/缩放动画及通栏原生图片；仅处理可信 HTML。';

// ---------- 主循环 ----------
async function handle(msg) {
  const method = msg.method, id = msg.id;
  if (method === "initialize") {
    respond(id, { protocolVersion: (msg.params && msg.params.protocolVersion) || PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "xiumi", version: require("../package.json").version } });
  } else if (method === "notifications/initialized" || method === "initialized") {
    // 通知，无需响应
  } else if (method === "tools/list") {
    respond(id, { tools: TOOLS });
  } else if (method === "tools/call") {
    const name = (msg.params || {}).name;
    const fn = HANDLERS[name];
    if (!fn) { respondErr(id, -32601, "unknown tool: " + name); return; }
    let out;
    try { out = await fn((msg.params || {}).arguments || {}); }
    catch (e) { out = { text: "工具执行异常: " + (e && e.stack ? e.stack : e), isError: true }; }
    respond(id, { content: [{ type: "text", text: out.text }], isError: !!out.isError });
  } else if (method === "ping") {
    respond(id, {});
  } else if (id !== undefined && id !== null) {
    respondErr(id, -32601, "unknown method: " + method);
  }
}

function main() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on("line", (line) => {
    line = line.trim();
    if (!line) return;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { return; }
    // 不 await：并发调用按 id 回填；写出已串行化
    handle(msg).catch((e) => { if (msg.id !== undefined) respondErr(msg.id, -32603, String(e && e.message ? e.message : e)); });
  });
  rl.on("close", () => process.exit(0));
}

main();
