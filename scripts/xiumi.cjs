// 秀米图文操作 CLI（范式已实测，见同目录 SKILL.md）
// 用法：
//   node xiumi.cjs status
//   node xiumi.cjs new                      新建图文，打印 show_id 与编辑链接
//   node xiumi.cjs inject --paper <id> --html <file> [--cell <n>] [--noclick] [--no-split]   写正文并存盘；默认拆成多个独立组件，--no-split 退回整篇一个组件
//   node xiumi.cjs upload --dir <图片目录> [--map <json>] [--force]     只把本地图上传到图库并更新映射（配额 100，已传过的复用不重传）
//   node xiumi.cjs migrate --paper <id> --html <本地html> [--map <json>] [--out <html>] [--only-html] [--no-split]   本地 HTML 秀米化（换图床URL）后注入；默认拆分组件
//   node xiumi.cjs cover  --paper <id> --url <图床URL> [--force] [--no-save] [--keep]   设置图文封面（存盘后以「我的图文」卡片为判据）
//   node xiumi.cjs sendto --paper <id> --account <手机或邮箱> [--dry]   另存给其他用户（两次确定，判据是 POST /api/shows/send 201）
//   node xiumi.cjs sendto --paper <id> --team <团队 team_id> [--dry]    另存到团队（team_account 传 [team_id]）
//   node xiumi.cjs dump   --paper <id> [--out <file>]               拉稿子内容 JSON
//   node xiumi.cjs api    --path <path> [--out <file>]              带 cookie GET 任意接口
//   node xiumi.cjs shot   --paper <id> --out <file>
// 所有结果写 UTF-8 JSON 到 stdout 的 ===JSON=== 之后，避免控制台编码问题。
const fs = require("fs");
const path = require("path");
const { globSync } = require("fs");

const PORT = Number(process.env.XIUMI_CDP || 9334);
const BASE = "https://xiumi.us";

// playwright-core 解析顺序（写死版本号路径是雷，qwen 一升级就失效）：
// 1) 环境变量 XIUMI_PW 显式指定
// 2) 项目依赖，其次是当前用户的共享安装
// 3) 兜底：运行时 glob qwen bundled 里版本最高的那份（绝不写死版本目录）
function findPlaywright() {
  if (process.env.XIUMI_PW) {
    try { require(process.env.XIUMI_PW); return process.env.XIUMI_PW; } catch (e) { /* 往下兜底 */ }
  }
  const local = path.resolve(__dirname, '../node_modules/playwright-core');
  if (fs.existsSync(path.join(local, 'package.json'))) return local;
  const home = path.join(require('os').homedir(), '.qwen');
  const stable = path.join(home, 'lib/node_modules/playwright-core');
  if (fs.existsSync(path.join(stable, 'package.json'))) return stable;
  const root = path.join(home, 'updates/npm');
  let best = null;
  let hits = [];
  try {
    hits = globSync(path.join(root, "*/versions/*/node_modules/@qwen-code/qwen-code/bundled/browser-use/runtime/node_modules/playwright-core"));
  } catch (e) { hits = []; }
  for (const h of hits) {
    const v = (h.match(/versions\/(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
    const rank = v.length === 3 ? v[0] * 1e6 + v[1] * 1e3 + v[2] : 0;
    if (!best || rank > best.rank) best = { dir: h, rank: rank };
  }
  if (best) return best.dir;
  throw new Error('找不到 playwright-core，请在仓库根目录运行 npm install --ignore-scripts');
}

const out = { ok: true, cmd: process.argv[2] || "status", log: [] };
function say(s) { out.log.push(s); console.log(s); }
function finish(code) {
  console.log("===JSON===");
  console.log(JSON.stringify(out, null, 2));
  process.exit(code);
}

function args() {
  const a = {};
  const v = process.argv.slice(3);
  for (let i = 0; i < v.length; i++) {
    if (v[i].startsWith("--")) { a[v[i].slice(2)] = v[i + 1] && !v[i + 1].startsWith("--") ? v[++i] : true; }
  }
  return a;
}

async function connect() {
  const pw = findPlaywright();
  out.playwright = pw;                 // 回显实际用的那份，排查版本问题不用猜
  const chromium = require(pw).chromium;
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + PORT);
  return { browser, ctx: browser.contexts()[0] };
}

// 必须是 xiumi.us 这个源。/xiumi/ 会误匹配 a.xiumius.cn 等标签，
// 那样相对路径的 fetch 会打到别的域上，接口全部假 404。
function isSite(url) { return /^https:\/\/xiumi\.us\//.test(url || ""); }

// 只找秀米页面；exclude 用来避开别人的稿子
function pickPage(ctx, paperId, mustExist) {
  const rx = paperId ? new RegExp("paper/for/" + paperId) : /paper\/for/;
  let p = ctx.pages().find((x) => isSite(x.url()) && rx.test(x.url()));
  if (!p && mustExist) throw new Error("没有找到稿子页面 " + (paperId || ""));
  return p;
}

// 给相对接口调用挑一个确定在 xiumi.us 上的页面；没有就自己开一个
async function sitePage(ctx) {
  let p = ctx.pages().find((x) => isSite(x.url()));
  if (!p) {
    p = await ctx.newPage();
    await p.goto(BASE + "/studio/v5", { waitUntil: "domcontentloaded", timeout: 90000 });
    await p.waitForTimeout(2500);
  }
  return p;
}

// 打开已有稿子。直接 goto 带 hash 的地址会 ERR_ABORTED，必须先 goto 根再设 hash。
async function openPaper(ctx, id) {
  const p = await ctx.newPage();
  await p.goto("about:blank");
  await p.goto(BASE + "/studio/v5", { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => { });
  await p.waitForTimeout(2500);
  await p.evaluate((x) => { location.hash = "#/paper/for/" + x + "/cube/0"; }, id).catch(() => { });
  await p.waitForTimeout(13000);
  return p;
}
// ============ 本地 HTML 秀米化（迁移用）============
const SCRATCH = process.env.XIUMI_SCRATCH || path.join(require('os').tmpdir(), 'xiumi-automation');
function stamp() { return new Date().toISOString().replace(/[:.]/g, "-"); }
function scratchFile(name) { try { fs.mkdirSync(SCRATCH, { recursive: true }); } catch (e) { } return path.join(SCRATCH, name); }

// 取 HTML 里所有图片引用：<img src> 与样式里的 url(...)，去重
function collectImgRefs(html) {
  const refs = new Set();
  let m;
  const reSrc = /<img[^>]+src\s*=\s*["']([^"']+)["']/gi;
  while ((m = reSrc.exec(html))) refs.add(m[1]);
  const reUrl = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;
  while ((m = reUrl.exec(html))) if (!m[1].startsWith('#')) refs.add(m[1]);
  const svgImage = /<image\b[^>]*?\s(?:xlink:)?href\s*=\s*["']([^"']+)["']/gi;
  while ((m = svgImage.exec(html))) if (!m[1].startsWith('#')) refs.add(m[1]);
  return [...refs];
}
function isRemoteRef(ref) { return /^(https?:)?\/\//i.test(ref) || /^data:/i.test(ref); }

// 剭掉同步说明注释与 <html>/<head>/<body> 外壳，只留正文片段（秀米 cell.text 要的是片段）
function toFragment(html) {
  let s = String(html).replace(/^\uFEFF/, "");
  s = s.replace(/<head[\s\S]*?<\/head>/gi, "");
  const bm = s.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bm) s = bm[1];
  s = s.replace(/<\/?html[^>]*>/gi, "");
  s = s.replace(/<!--[\s\S]*?-->/g, "");   // 去掉「本文件已同步…」这类说明头
  return s.trim();
}

// 走 §6 已验证的接管原生文件框路线上传（绝不自己拼 multipart）。
// 前置：必须有编辑器页，再切「我的图库」，才 dump 得到隐藏的 #imageFileUploadInput。
// 没有编辑器页时开一个 /new 编辑器（不 Ctrl+S 就不落库、不占 showLimit），用完关掉。
async function uploadImages(ctx, files) {
  let p = ctx.pages().find((x) => isSite(x.url()) && /paper\/for/.test(x.url()));
  let opened = false;
  if (!p) {
    p = await ctx.newPage();
    await p.goto("about:blank");
    await p.goto(BASE + "/studio/v5#/index", { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => { });
    await p.waitForTimeout(4000);
    const cp = ctx.waitForEvent("page", { timeout: 8000 }).catch(() => null);
    await p.getByText("图文排版", { exact: true }).first().click({ timeout: 15000 }).catch(() => { });
    p = (await cp) || p;
    await p.waitForTimeout(8000);
    opened = true;
  }
  await p.bringToFront();
  await p.getByText("我的图库", { exact: false }).first().click({ timeout: 8000 }).catch(() => { });
  await p.waitForTimeout(2000);
  const results = [];
  for (const fp of files) {
    const name = path.basename(fp);
    const rec = { file: fp, name, ok: false, uri: null, bytes: null };
    try {
      const fcp = p.waitForEvent("filechooser", { timeout: 8000 });
      await p.getByText("上传图片", { exact: false }).first().click({ timeout: 8000 });
      const fc = await fcp;
      const respP = p.waitForResponse((r) => /upload-cdn\/image\/file/.test(r.url()) && r.status() === 201, { timeout: 40000 }).catch(() => null);
      await fc.setFiles(fp);
      const resp = await respP;
      if (resp) {
        try {
          const j = await resp.json();
          const d = j.data || j;
          const arr = Array.isArray(d) ? d : (d.images || [d]);
          const hit = arr.find((x) => x && (x.target_uri || x.url)) || arr[0] || {};
          rec.uri = hit.target_uri || hit.url || null;
          rec.bytes = hit.file_size || hit.size || null;
          rec.ok = !!rec.uri;
        } catch (e) { rec.err = "响应解析失败 " + e.message; }
      } else rec.err = "没抓到 upload-cdn 201 响应";
    } catch (e) { rec.err = String(e && e.message ? e.message : e); }
    if (rec.uri && rec.uri.startsWith("//")) rec.uri = "https:" + rec.uri;
    say((rec.ok ? "UP   " : "FAIL ") + name + " -> " + (rec.uri || rec.err || ""));
    results.push(rec);
    await p.waitForTimeout(1500);
  }
  if (opened && !process.env.XIUMI_KEEP_EDITOR) { await p.close().catch(() => { }); say("已关自开的上传编辑器页"); }
  return results;
}

// 注入 + 真实点击 + Ctrl+S + 结构回读（inject 与 migrate 共用这一份，别写两遍）
async function doInject(ctx, paperId, html, opts) {
  opts = opts || {};
  let p = pickPage(ctx, paperId, false), opened = false;
  if (!p) { p = await openPaper(ctx, paperId); opened = true; say("自己打开了编辑器页 " + paperId); }
  await p.bringToFront();
  // 默认拆分；--no-split 用整篇一个组件。两种模式都重建 items，避免旧组件残留。
  const chunks = opts.chunks || (opts.split ? buildSplitChunks(html) : [html]);
  if (opts.chunks && (await p.evaluate(() => /是否恢复|没有保存到服务器/.test(document.body.innerText)))) {
    if (opened) await p.close();
    throw Error('Recovery dialog: resolve manually before migration');
  }
  say(opts.split ? ("拆分模式：将写入 " + chunks.length + " 个独立组件") : "整篇模式：将写入 1 个组件");
  const cellIdx = Number(opts.cell === undefined ? -1 : opts.cell);
  let inj = await pageInjectSplit(p, chunks, cellIdx);
  if (!inj.ok && /组 cell/.test(inj.why || "")) {
    say("没找到组件数组，退回整篇 cell.text 注入");
    inj = await pageInject(p, html, cellIdx);
  }
  out.inject = inj;
  out.split = opts.split ? chunks.length : 1;
  say("inject=" + JSON.stringify(inj));
  if (!inj.ok) { if (opened && !opts.keep) await p.close().catch(() => { }); finish(1); }
  await p.waitForTimeout(2000);
  if (opts.noclick || inj.directOnly) { out.click = { clicked: false, why: "noclick" }; say("skip click (noclick)"); }
  else {
    const r = inj.rect;
    const vp = p.viewportSize() || { width: 1280, height: 800 };
    // 文本格可能有几千像素高，整格顶部常滚到视口上方（rect.y 为负）。
    // 这时按 r.y+12 去点会点到视口外、等于没点，_qiBlock 就升级不进 comps（预览会空）。
    // 取「格子 ∩ 视口」可见带中间的一点，顶部留 80px 躲开编辑器工具条。
    const top = Math.max(r.y, 80);
    const bottom = Math.min(r.y + r.h, vp.height - 40);
    let cy;
    if (bottom >= top) cy = Math.round((top + bottom) / 2);
    else cy = Math.round(Math.min(Math.max(r.y + 12, 80), vp.height - 40));
    const cx = Math.round(Math.min(r.x + 30, vp.width - 20));
    await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.up();
    out.click = { clicked: true, at: [cx, cy], cell: { y: Math.round(r.y), h: Math.round(r.h) } };
    say("clicked text cell at " + JSON.stringify(out.click.at) + " (cell y=" + Math.round(r.y) + " h=" + Math.round(r.h) + ")");
    await p.waitForTimeout(1200);
  }
  await p.keyboard.press("Control+s");
  say("saved (Ctrl+S)");
  await p.waitForTimeout(7000);
  out.persist = await verifyPersist(p, paperId, html, opts.chunks);
  if (opts.split && out.persist && out.persist.comps !== chunks.length) {
    say("警告：组件数 " + out.persist.comps + " 与拆分块数 " + chunks.length + " 不一致（可能被秀米合并）");
  }
  say("persist=" + JSON.stringify(out.persist));
  if (opened && !opts.keep) { await p.close().catch(() => { }); say("已关自己开的标签"); }
  return out.persist;
}

// ============ 封面（2026-11-16 实测跑通）============
// 机制：画布顶部元信息面板里那个灰色封面框 [ng-click*="onCoverEditingStart"]（DIV.image.tn-lighting-box），
// 它的 ng-style 绑的是 deskCtrl.showData.cover。真实鼠标点它 → 左侧栏切到「我的图库」并进封面设置态；
// 再真实鼠标点图库缩略图 img.asset-image-inst[src*=<哈希>] → showData.cover 写成
// //img.xiumi.us/...jpg?x-oss-process=style/xm。此后 Ctrl+S 发 PUT /api/shows/<id>，
// 服务端同时更新 meta.cover 与 data.cover，「我的图文」卡片缩略图随之改变。
// 顶栏「同步到公众号」与挂 onClickSetCover 的 op-ce-profile-card 面板在免费号上是 ng-hide，点不到，别绕那边。
function coverHash(u) {
  const m = String(u || "").match(/\/i\/([0-9a-fA-F]{32})/);
  return m ? m[1] : null;
}

// 服务端封面与正文结构（一次取全，改动前后各读一遍做对照）
async function coverState(p, paperId) {
  return p.evaluate(async (id) => {
    const meta = await (await fetch("/api/shows/" + id + "?include=showTags", { credentials: "include" })).json();
    const dp = (meta.data || {}).show_data_path;
    if (!dp) return { ok: false, why: "meta 里没有 show_data_path" };
    const d = await (await fetch("/api/shows/" + id + "/data/editing?path=" + encodeURIComponent(dp) + "&origin_tag=xiumi_us_443", { credentials: "include" })).json();
    const L = d.cubes[0].pages[0].layers[0];
    const items = (L.comps && L.comps.items) || [];
    const qi = (L._qiBlock && L._qiBlock.items) || [];
    const strip = (s) => (s || "").replace(/<[^>]*>|&nbsp;|\s/g, "");
    const texts = items.map((it) => (it.txt1 || {}).text || "");
    return {
      ok: true,
      meta_cover: (meta.data || {}).cover || null,
      data_cover: d.cover || null,
      comps: items.length,
      qiReal: qi.map((it) => (it.txt1 || {}).text || "").filter((t) => strip(t).length > 0).length,
      plain: strip(texts.join("")).length,
      imgs: (texts.join("").match(/<img/g) || []).length
    };
  }, String(paperId));
}

// 「检测到…上次没有保存到服务器，是否恢复？」：带着它 Ctrl+S 会把本地旧草稿写回服务器、把稿子退回旧版本。
// 只看有没有可见按钮会漏判，所以先按整页文字探测，再找最小容器里的「取消」。
async function dismissRestore(p) {
  return p.evaluate(() => {
    const HIT = "\u68c0\u6d4b\u5230";                       // 检测到
    const HIT2 = "\u6ca1\u6709\u4fdd\u5b58\u5230\u670d\u52a1\u5668";  // 没有保存到服务器
    const HIT3 = "\u662f\u5426\u6062\u590d";                  // 是否恢复
    const t = document.body.innerText || "";
    const present = t.indexOf(HIT2) >= 0 || t.indexOf(HIT3) >= 0;
    if (!present) return { present: false, dismissed: false };
    const boxes = [...document.querySelectorAll("div,section")].filter((e) => {
      const s = getComputedStyle(e);
      return s.display !== "none" && s.visibility !== "hidden" && (e.innerText || "").indexOf(HIT) >= 0 && (e.innerText || "").length < 400;
    });
    boxes.sort((a, b) => a.innerText.length - b.innerText.length);
    for (const b of boxes) {
      const btn = [...b.querySelectorAll("button, a, span")].find((x) => /^\s*\u53d6\s*\u6d88\s*$/.test((x.innerText || "").trim()));
      if (btn) { btn.click(); return { present: true, dismissed: true }; }
    }
    return { present: true, dismissed: false };
  }).catch((e) => ({ present: true, dismissed: false, err: String(e) }));
}

// 设封面：真实点灰框 → 真实点图库缩略图 → 核验模型 → Ctrl+S → 服务端回读
async function doCover(ctx, paperId, url, opts) {
  opts = opts || {};
  const hash = coverHash(url);
  out.cover = { paper: String(paperId), url: url, hash: hash };
  if (!hash) { say("url 里找不到 32 位图片哈希（形如 /i/<32hex>-sz_*.jpg），无法在图库里定位缩略图：" + url); return finish(2); }

  // 读状态要有 xiumi.us 同源页：有现成的就用，没有就开编辑器页顺手当探针，绝不额外多开一页
  let p = pickPage(ctx, paperId, false), opened = false;
  let probe = ctx.pages().find((x) => isSite(x.url()));
  const ensureEditor = async () => { if (!p) { p = await openPaper(ctx, paperId); opened = true; say("自己打开了编辑器页 " + paperId); } return p; };
  const cleanup = async () => { if (opened && !opts.keep) { await p.close().catch(() => { }); say("已关自己开的标签"); } };

  if (!probe) await ensureEditor();
  const before = await coverState(probe || p, paperId);
  out.before = before;
  if (!before.ok) { say("读不到稿子状态：" + before.why); await cleanup(); return finish(1); }
  say("before meta_cover=" + before.meta_cover + " comps=" + before.comps + " qiReal=" + before.qiReal + " plain=" + before.plain + " imgs=" + before.imgs);
  // 护栏一：正文困在 _qiBlock 时画布是空的，存盘会把它擦掉（同 save 的护栏）
  if (before.qiReal > 0) {
    say("中止：服务端有 " + before.qiReal + " 项正文困在 _qiBlock，画布是空的，存盘会擦掉它们。先 inject 再设封面。");
    await cleanup(); return finish(3);
  }
  if (before.meta_cover && String(before.meta_cover).indexOf(hash) >= 0 && !opts.force) {
    out.cover.changed = false; out.cover.reason = "already";
    say("封面已经是这张图，未改动（要重走一遍加 --force）");
    await cleanup(); return finish(0);
  }

  await ensureEditor();
  await p.bringToFront();
  out.restore = await dismissRestore(p);
  say("restore=" + JSON.stringify(out.restore));
  // 护栏二：恢复弹窗点不掉就停手，否则存盘等于把稿子退回旧版本
  if (out.restore.present && !out.restore.dismissed) {
    say("中止：恢复弹窗没能点掉，带着它存盘会把稿子退回旧版本。请人工进编辑器处理。");
    await cleanup(); return finish(3);
  }
  await p.waitForTimeout(out.restore.dismissed ? 2500 : 1000);

  // 1) 真实鼠标点封面灰框（它常滚在视口上方几千像素，必须先 scrollIntoView）
  const box = p.locator("[ng-click*='onCoverEditingStart']").first();
  if (!(await box.count().catch(() => 0))) {
    say("中止：页面里没有封面框 [ng-click*='onCoverEditingStart']，编辑器可能没加载完");
    await cleanup(); return finish(1);
  }
  await box.scrollIntoViewIfNeeded().catch(() => { });
  await p.waitForTimeout(900);
  const br = await box.evaluate((el) => { const q = el.getBoundingClientRect(); return { x: q.x, y: q.y, w: q.width, h: q.height }; });
  const bx = Math.round(br.x + br.w / 2), by = Math.round(br.y + br.h / 2);
  await p.mouse.move(bx, by); await p.waitForTimeout(250);
  await p.mouse.down(); await p.mouse.up();
  out.cover.clickBox = { at: [bx, by], rect: br };
  say("REAL CLICK \u5c01\u9762\u6846 at " + bx + "," + by + " rect=" + JSON.stringify(br));
  await p.waitForTimeout(4500);

  // 2) 在「我的图库」里定位目标缩略图。只认 .asset-image-inst：
  //    画布正文里那张同 URL 的 <img> 也在 DOM 里，按 URL 全局找会点到正文图（踩过）。
  const sel = "img.asset-image-inst[src*='" + hash + "']";
  let n = await p.locator(sel).count().catch(() => 0);
  if (!n) {
    // 图库默认停在「未标签图片」，目标图可能打了标签 → 点一下「我的图库」根节点再看
    await p.getByText("\u6211\u7684\u56fe\u5e93", { exact: false }).first().click({ timeout: 6000 }).catch(() => { });
    await p.waitForTimeout(3000);
    n = await p.locator(sel).count().catch(() => 0);
  }
  if (!n) {
    out.cover.gallery = await p.evaluate(() => [...document.querySelectorAll("img.asset-image-inst")].slice(0, 12)
      .map((e) => (e.currentSrc || e.src || "").replace(/^https?:/, "").slice(0, 90)));
    out.cover.galleryCount = await p.locator("img.asset-image-inst").count().catch(() => 0);
    say("中止：图库里没找到哈希 " + hash + " 的缩略图（当前图库 " + out.cover.galleryCount + " 张）。"
      + "先用 upload 把图传进「我的图库」，或核对 --url 是不是秀米图床地址。");
    (out.cover.gallery || []).forEach((s) => say("  图库有: " + s));
    await cleanup(); return finish(3);
  }

  // 3) 真实鼠标点缩略图（缩略图列表可能要先滚进视口）
  const thumb = p.locator(sel).first();
  await thumb.scrollIntoViewIfNeeded().catch(() => { });
  await p.waitForTimeout(900);
  const tr = await thumb.evaluate((el) => { const q = el.getBoundingClientRect(); return { x: q.x, y: q.y, w: q.width, h: q.height }; });
  const tx = Math.round(tr.x + tr.w / 2), ty = Math.round(tr.y + tr.h / 2);
  await p.mouse.move(tx, ty); await p.waitForTimeout(250);
  await p.mouse.down(); await p.mouse.up();
  out.cover.clickThumb = { at: [tx, ty], rect: tr, matches: n };
  say("REAL CLICK \u56fe\u5e93\u7f29\u7565\u56fe at " + tx + "," + ty + " (\u547d\u4e2d " + n + " \u5f20)");
  await p.waitForTimeout(4500);

  // 4) 先验模型，别拿没设上的状态去存盘
  out.cover.model = await p.evaluate((h) => {
    const el = document.querySelector("[ng-click*='onCoverEditingStart']");
    let sc = window.angular.element(el).scope(), d = 0, best = null;
    while (sc && d < 12) { if (sc.deskCtrl && sc.deskCtrl.showData) { best = sc.deskCtrl.showData; break; } sc = sc.$parent; d++; }
    if (!best) return { ok: false, why: "scope \u94fe\u4e0a\u627e\u4e0d\u5230 deskCtrl.showData" };
    const c = best.cover || null;
    return { ok: !!c && String(c).indexOf(h) >= 0, cover: c };
  }, hash);
  say("model cover=" + JSON.stringify(out.cover.model));
  if (opts.shot) { await p.screenshot({ path: String(opts.shot) + "_cover.png" }).catch(() => { }); say("shot -> " + opts.shot + "_cover.png"); }
  if (!out.cover.model.ok) {
    say("中止：模型里 cover 没变成目标图，不存盘（避免把稿子存成半改状态）。");
    await cleanup(); return finish(3);
  }
  if (opts.noSave) {
    out.cover.saved = false; out.cover.reason = "no-save";
    say("--no-save\uff1a\u6a21\u578b\u5df2\u8bbe\u4e0a cover\uff0c\u4f46\u6ca1\u5b58\u76d8\uff0c\u9000\u51fa\u540e\u4e0d\u4f1a\u7559\u5728\u670d\u52a1\u5668\u3002");
    await cleanup(); return finish(0);
  }

  // 5) 存盘并录请求
  const reqs = [];
  const onReq = (r) => { if (/\/api\/shows\/[^/]+(\?|$)/.test(r.url()) && r.method() !== "GET") reqs.push({ m: r.method(), u: r.url().replace(/^https:\/\/xiumi\.us/, "").slice(0, 90), bytes: (r.postData() || "").length }); };
  p.on("request", onReq);
  await p.keyboard.press("Control+s");
  say("Ctrl+S \u5df2\u53d1");
  await p.waitForTimeout(9000);
  p.off("request", onReq);
  out.cover.requests = reqs;
  say("requests=" + JSON.stringify(reqs));

  // 6) 服务端回读：封面字段 + 正文有没有被这次存盘动坏
  const after = await coverState(p, paperId);
  out.after = after;
  out.cover.changed = !!(after.meta_cover && String(after.meta_cover).indexOf(hash) >= 0);
  out.cover.persisted = !!(after.data_cover && String(after.data_cover).indexOf(hash) >= 0);
  out.cover.bodyKept = after.comps === before.comps && after.imgs === before.imgs && after.plain >= before.plain;
  say("after meta_cover=" + after.meta_cover);
  say("after data_cover=" + after.data_cover);
  say("\u6b63\u6587\u5b8c\u6574\u6027 comps " + before.comps + "->" + after.comps + " imgs " + before.imgs + "->" + after.imgs
    + " plain " + before.plain + "->" + after.plain + " ok=" + out.cover.bodyKept);
  say("\u5224\u636e\uff1a\u670d\u52a1\u5668 cover \u5df2\u751f\u6548=" + out.cover.changed + "\uff08\u6700\u7ec8\u4ecd\u4ee5\u300c\u6211\u7684\u56fe\u6587\u300d\u5361\u7247\u7f29\u7565\u56fe\u4e3a\u51c6\uff0c\u8dd1 listpreview/截图回读）");
  await cleanup();
  return finish(out.cover.changed && out.cover.persisted && out.cover.bodyKept ? 0 : 3);
}

// ============ 另存给其他用户（我的图文 → 卡片图标 → 弹窗，两次「确定」才真发请求）============
// 卡片的「另存给其他用户」是 title 属性为中文的 icon（ng-click=onSendToUser(sh)）；
// 弹窗 .tn-dialog-send-to 默认就在「另存给个人」页签，可点联系人行，也可直接填手机/邮箱。
// 判据只认 POST /api/shows/send 的响应（201 且带新 show_id），界面提示不算。
async function doSendTo(ctx, paperId, account, opts) {
  const reqs = [], resps = [];
  const p = await ctx.newPage();
  try {
    p.on("request", (r) => {
      if (/\/api\/shows\/send(\?|$)/.test(r.url())) reqs.push({ method: r.method(), body: r.postData() });
    });
    p.on("response", async (r) => {
      if (/\/api\/shows\/send(\?|$)/.test(r.url())) {
        try { resps.push({ status: r.status(), body: (await r.text()).slice(0, 600) }); } catch (e) { }
      }
    });
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto("about:blank");
    await p.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 });
    await p.waitForTimeout(2500);
    await p.evaluate(() => { location.hash = "#/studio/papers"; });
    await p.waitForTimeout(16000);

    const card = await p.evaluate((sid) => {
      for (const c of document.querySelectorAll(".show-item")) {
        let s = null; try { s = window.angular.element(c).scope(); } catch (e) { }
        let d = 0;
        while (s && d < 8) {
          if (s.sh && String(s.sh.show_id) === sid) {
            c.scrollIntoView({ block: "center" });
            const r = c.getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height, title: (s.sh.title || "") };
          }
          s = s.$parent; d++;
        }
      }
      return null;
    }, String(paperId));
    if (!card) { say("列表里找不到稿子 " + paperId); return { code: 2, why: "card not found" }; }
    say("卡片 title=" + card.title);

    await p.mouse.move(10, 10); await p.waitForTimeout(400);
    await p.mouse.move(card.x + card.w / 2, card.y + card.h / 2); await p.waitForTimeout(1200);
    const ic = await p.evaluate(() => {
      const e = [...document.querySelectorAll('[title="另存给其他用户"]')].find((x) => x.getBoundingClientRect().width > 0);
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    if (!ic) { say("悬停后没出现「另存给其他用户」图标"); return { code: 2, why: "no icon" }; }
    await p.mouse.move(ic.x + ic.w / 2, ic.y + ic.h / 2); await p.waitForTimeout(400);
    await p.mouse.down(); await p.mouse.up();

    // 等弹窗
    let dlg = null;
    for (let i = 0; i < 20; i++) {
      dlg = await p.evaluate(() => {
        const d = document.querySelector(".tn-dialog-send-to");
        if (!d) return null;
        const s = getComputedStyle(d);
        return { vis: s.display !== "none" && d.getBoundingClientRect().width > 0 };
      });
      if (dlg && dlg.vis) break;
      await p.waitForTimeout(600);
    }
    if (!dlg || !dlg.vis) { say("没有出现另存弹窗 .tn-dialog-send-to"); return { code: 2, why: "no dialog" }; }

    // 定位到「另存给个人」页签（默认就是，点上保险）
    await p.evaluate(() => {
      const d = document.querySelector(".tn-dialog-send-to");
      const t = [...d.querySelectorAll("li,a,span")].find((x) => /^\s*另存给个人\s*$/.test(x.innerText || "") && x.getBoundingClientRect().width > 0);
      if (t) t.click();
    });
    await p.waitForTimeout(600);

    // 联系人列表里已有该账号就直接勾选；没有就把手机/邮箱填进输入框
    const picked = await p.evaluate((acc) => {
      const d = document.querySelector(".tn-dialog-send-to");
      const rows = [...d.querySelectorAll("tr,li,div")].filter((x) => (x.innerText || "").includes(acc) && (x.innerText || "").length < 60);
      rows.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
      const row = rows[0];
      if (!row) return { hit: false };
      const cb = row.querySelector("input[type=checkbox]");
      if (cb) { cb.click(); return { hit: true, how: "checkbox" }; }
      row.click(); return { hit: true, how: "row" };
    }, account);
    say("联系人命中=" + JSON.stringify(picked));
    if (!picked.hit) {
      const inp = p.locator('.tn-dialog-send-to input[ng-model="state.userAccount"]');
      await inp.click();
      await inp.type(account, { delay: 60 });
      await p.waitForTimeout(500);
    }

    const st = await p.evaluate(() => {
      const d = document.querySelector(".tn-dialog-send-to");
      const ok = [...d.querySelectorAll("button.btn-green")].find((x) => /确定/.test(x.innerText || "") && x.getBoundingClientRect().width > 0);
      let model = null;
      try { model = window.angular.element(d).scope().state.userAccount; } catch (e) { }
      if (!ok) return { ok: false, why: "no 确定 button", model: model };
      const r = ok.getBoundingClientRect();
      return { ok: !ok.disabled, model: model, x: r.x, y: r.y, w: r.width, h: r.height };
    });
    say("可提交=" + JSON.stringify(st));
    if (!st.ok) return { code: 3, why: "确定不可用（账号没被接受）", model: st.model };
    if (opts.dry) { say("--dry：停在第一次确定之前，未发送"); return { code: 0, dry: true, model: st.model }; }

    await p.mouse.move(st.x + st.w / 2, st.y + st.h / 2); await p.waitForTimeout(300);
    await p.mouse.down(); await p.mouse.up();

    // 二次确认「确认另存给“X”？」不点就不会发请求
    let second = null;
    for (let i = 0; i < 15; i++) {
      second = await p.evaluate(() => {
        const vis = (e) => { const s = getComputedStyle(e); return s.display !== "none" && s.visibility !== "hidden" && e.getBoundingClientRect().width > 0; };
        const cands = [...document.querySelectorAll("div,section")].filter((e) => vis(e) && /确认另存给/.test(e.innerText || "") && (e.innerText || "").length < 120);
        cands.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
        const c = cands[0];
        if (!c) return null;
        let host = c;
        for (let k = 0; k < 6 && host; k++) {
          const ok = [...host.querySelectorAll("button,a,span")].find((x) => /^\s*确定\s*$/.test(x.innerText || "") && vis(x));
          if (ok) { const r = ok.getBoundingClientRect(); return { text: (c.innerText || "").replace(/\s+/g, " ").slice(0, 80), x: r.x, y: r.y, w: r.width, h: r.height }; }
          host = host.parentElement;
        }
        return null;
      });
      if (second) break;
      await p.waitForTimeout(700);
    }
    say("二次确认=" + JSON.stringify(second));
    if (!second) return { code: 3, why: "没有出现二次确认框，请求未发出" };

    await p.mouse.move(second.x + second.w / 2, second.y + second.h / 2); await p.waitForTimeout(400);
    await p.mouse.down(); await p.mouse.up();

    for (let i = 0; i < 20 && !resps.length; i++) await p.waitForTimeout(500);
    let newId = null, title = null;
    if (resps[0]) {
      try {
        const j = JSON.parse(resps[0].body);
        const sh = j && j.data && j.data[0] && j.data[0][0] && j.data[0][0].show;
        if (sh) { newId = sh.show_id; title = sh.title; }
      } catch (e) { }
    }
    say("请求=" + JSON.stringify(reqs));
    say("响应=" + JSON.stringify(resps).slice(0, 400));
    say("新稿 show_id=" + newId + " title=" + title);
    return { code: resps[0] && resps[0].status === 201 ? 0 : 3, request: reqs[0] || null, response: resps[0] || null, show_id: newId, title: title };
  } finally {
    await p.close().catch(() => { });
  }
}

// ============ 另存到团队（POST /api/shows/send，team_account 传 [team_id]）============
// 团队弹窗里的「团队收件箱」是手机/邮箱，但列表选择走 team_id；请求体里 team_account 必须是数组，
// 传字符串 sid 会报 Camus:Failed_TeamNotFoundOrUserNotIn，传裸数字会报 InvalidParam。
async function doSendToTeam(ctx, paperId, teamId, opts) {
  const p = await ctx.newPage();
  try {
    await p.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 90000 });
    await p.waitForTimeout(2000);
    const teams = await p.evaluate(async () => {
      const r = await fetch("/api/teams", { credentials: "include" });
      const j = await r.json();
      return j.data || [];
    });
    const t = teams.find((x) => String(x.team_id) === String(teamId));
    if (!t) { say("不在该团队里，或团队不存在：" + teamId); return { code: 3, why: "team not found" }; }
    say("团队=" + t.display_name + " (team_id=" + t.team_id + ")");

    const body = {
      show_id: [Number(paperId)],
      title_postfix: "- 拷贝",
      team_account: [Number(teamId)],
    };
    if (opts.dry) {
      say("--dry：只校验团队与请求体，未发送 " + JSON.stringify(body));
      return { code: 0, dry: true, team: t.display_name, request: body };
    }

    const r = await p.evaluate(async (b) => {
      const res = await fetch("/api/shows/send", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(b),
      });
      return { status: res.status, body: await res.text() };
    }, body);

    let j = {};
    try { j = JSON.parse(r.body); } catch (e) { }
    const slot = j && j.data && j.data[0] && j.data[0][0];
    const sh = slot && slot.show;
    const err = slot && slot.err;
    if (err) say("错误=" + JSON.stringify(err));
    say("状态=" + r.status + " 新稿=" + (sh && sh.show_id) + " title=" + (sh && sh.title));
    return {
      code: r.status === 201 && sh ? 0 : 3,
      request: body,
      response: { status: r.status, body: r.body.slice(0, 600) },
      show_id: sh ? sh.show_id : null,
      title: sh ? sh.title : null,
      team: t.display_name,
    };
  } finally {
    await p.close().catch(() => { });
  }
}

async function main() {
  const cmd = out.cmd;
  const A = args();
  const { browser, ctx } = await connect();

  if (cmd === "status") {
    const p = await sitePage(ctx);
    const r = await p.evaluate(async () => {
      const res = await fetch("/api/user/info", { credentials: "include" });
      return { s: res.status, t: (await res.text()).slice(0, 1200) };
    });
    out.status = r.s;
    out.logged_in = r.s === 200;            // 200 已登录 / 401 未登录，别猜 cookie
    out.info = r.t;
    say("logged_in=" + out.logged_in + " status=" + r.s);
  } else if (cmd === "new") {
    // 必须自开标签：在别人（sub）的页面上 goto 等于把它的页面抢走
    const p = await ctx.newPage();
    await p.goto(BASE + "/studio/v5#/index", { waitUntil: "domcontentloaded", timeout: 90000 });
    await p.waitForTimeout(4000);
    const cp = ctx.waitForEvent("page", { timeout: 8000 }).catch(() => null);
    await p.getByText("图文排版", { exact: true }).first().click({ timeout: 15000 });
    const t = await cp;
    const ep = t || p;
    await ep.waitForTimeout(8000);
    const m = ep.url().match(/paper\/for\/(\d+)/);
    out.url = ep.url();
    out.show_id = m ? m[1] : null;          // 首次保存后才会拿到数字 id
    say("url=" + out.url + " show_id=" + out.show_id);
  } else if (cmd === "inject") {
    if (!A.paper || !A.html) throw new Error("inject 需要 --paper 和 --html");
    const html = fs.readFileSync(A.html, "utf8");
    // 关键：cell 本身就是文本对象 {type:"text", text:"<p>…</p>", style, constraint}
    await doInject(ctx, A.paper, html, { cell: A.cell, noclick: !!A.noclick, keep: !!A.keep, split: !A["no-split"] });
  } else if (cmd === "upload") {
    // 只上传不注入：--dir 目录里所有图，或 --file 单个；已在 --map 里的按文件名复用不重传（配额 100）
    const list = [];
    if (A.dir) {
      const dir = path.resolve(A.dir);
      for (const f of fs.readdirSync(dir)) { if (/\.(jpe?g|png|gif|webp)$/i.test(f)) list.push(path.join(dir, f)); }
    }
    if (A.file) list.push(path.resolve(String(A.file)));
    if (!list.length) throw new Error("upload 需要 --dir <图片目录> 或 --file <图片>");
    let map = {};
    if (A.map && fs.existsSync(A.map)) { try { map = JSON.parse(fs.readFileSync(A.map, "utf8").replace(/^\uFEFF/, "")); } catch (e) { say("映射读取失败 " + e.message); } }
    const todo = A.force ? list : list.filter((f) => !map[path.basename(f)]);
    say("待上传 " + todo.length + " 张（跳过已在映射里 " + (list.length - todo.length) + " 张）");
    out.upload = await uploadImages(ctx, todo);
    out.upload.forEach((u) => { if (u.ok) map[u.name] = u.uri; });
    if (A.map) { fs.writeFileSync(A.map, JSON.stringify(map, null, 2), "utf8"); out.map = A.map; say("映射已更新 -> " + A.map); }
    out.upload_ok = out.upload.filter((u) => u.ok).length;
    out.upload_fail = out.upload.filter((u) => !u.ok).length;
    say("成功 " + out.upload_ok + " 失败 " + out.upload_fail + "；图库配额是账号级 100 张，别重跑");
  } else if (cmd === "migrate") {
    // 本地 HTML → 秀米：剥外壳 → 本地图片换图床URL（已传过的复用、缺的上传）→ 注入
    if (!A.paper || !A.html) throw new Error("migrate 需要 --paper 和 --html <本地html> [--map <json>] [--out <html>]");
    const htmlPath = path.resolve(A.html);
    const dir = path.dirname(htmlPath);
    const source = fs.readFileSync(htmlPath, 'utf8');
    const rich = require('./xiumi-rich.cjs');
    if(A.legacy && /data-xiumi\s*=/i.test(source))throw Error('Native markers require native mode');
    const useRich = !A.legacy && (A.native || /data-xiumi\s*=/i.test(source) || /<style\b|<svg\b|@keyframes|animation\s*[:-]|<script\b|<link\b/i.test(source));
    const compiled = useRich ? await rich.compile(ctx, source, !A['no-split']) : null;
    const matrices=await rich.templates(ctx,compiled?.slots||[]);
    const frag = compiled ? compiled.parts.join('') : toFragment(source);
    let map = {};
    if (A.map && fs.existsSync(A.map)) { try { map = JSON.parse(fs.readFileSync(A.map, "utf8").replace(/^\uFEFF/, "")); } catch (e) { say("映射读取失败 " + e.message); } }

    const refs = collectImgRefs(frag);
    const localRefs = refs.filter((r) => !isRemoteRef(r));
    const plan = [];
    const needUpload = [];
    for (const ref of localRefs) {
      const clean = decodeURIComponent(ref.replace(/^\.\//, ""));
      const abs = path.isAbsolute(clean) ? clean : path.resolve(dir, clean);
      const name = path.basename(abs);
      if (map[name]) { plan.push({ ref, name, url: map[name], action: "reuse" }); continue; }
      if (fs.existsSync(abs)) {
        if (A['only-html'] || A['no-upload']) { plan.push({ ref, name, action: "missing", why: "不在映射里且带了 --no-upload" }); continue; }
        needUpload.push(abs); plan.push({ ref, name, abs, action: "upload" });
      } else plan.push({ ref, name, action: "missing", why: "本地文件不存在 " + abs });
    }
    if (needUpload.length) {
      say("要新传 " + needUpload.length + " 张（账号级配额 100，已用可查 /api/assets/list/image/count）");
      const up = await uploadImages(ctx, needUpload);
      up.forEach((u) => { if (u.ok) map[u.name] = u.uri; });
      plan.forEach((pl) => {
        if (pl.action !== "upload") return;
        if (map[pl.name]) { pl.url = map[pl.name]; pl.action = "uploaded"; }
        else { pl.action = "missing"; pl.why = "上传失败"; }
      });
      if (A.map) { fs.writeFileSync(A.map, JSON.stringify(map, null, 2), "utf8"); say("映射已更新 -> " + A.map); }
    }

    let outHtmlStr = frag, replaced = 0;
    const missing = [];
    for (const pl of plan) {
      if (pl.url) { const n = outHtmlStr.split(pl.ref).length - 1; if (n) { outHtmlStr = outHtmlStr.split(pl.ref).join(pl.url); replaced += n; } }
      else missing.push(pl.ref + "（" + (pl.why || "") + "）");
    }
    const residual = collectImgRefs(outHtmlStr).filter((r) => !isRemoteRef(r));
    const written = A.out ? path.resolve(A.out) : scratchFile("migrated_" + A.paper + "_" + stamp() + ".html");
    fs.writeFileSync(written, outHtmlStr, "utf8");
    out.migrate = {
      refs: refs.length, localRefs: localRefs.length, replaced,
      reused: plan.filter((p) => p.action === "reuse").length,
      uploaded: plan.filter((p) => p.action === "uploaded").length,
      missing, residualLocalRefs: residual, outHtml: written, bytes: outHtmlStr.length
    };
    say("图片引用 " + refs.length + " 处（本地 " + localRefs.length + "）：复用 " + out.migrate.reused +
      " 新传 " + out.migrate.uploaded + " 替换 " + replaced + " 处；缺 " + missing.length +
      "；残留本地引用 " + residual.length);
    say("秀米化后的正文 -> " + written);
    // 有断图就别注入，灌进去就是一堆裂图，比不灌更糟
    if (missing.length || residual.length) {
      say("中止：还有本地图片没换成图床URL，注入进去就是裂图。补齐图片或 --map 再跑。");
      finish(3);
    }
    const parts = compiled ? compiled.parts.map(part => plan.reduce((s, pl) => pl.url ? s.split(pl.ref).join(pl.url) : s, part)) : (A['no-split'] ? [outHtmlStr] : buildSplitChunks(outHtmlStr));
    const slots=compiled?.slots||[];
    const groups=parts.map((s,i)=>slots[i]?.kind==='template' ? rich.fill(slots[i],matrices,plan) : [slots[i] ? rich.native(slots[i],plan) : A['no-split'] ? s : rich.component(s)]);
    const chunks = A.legacy ? null : groups.flat();
    out.migrate.components = groups.flatMap((group,i)=>group.map(c=>slots[i]?.kind==='template'?'template:'+slots[i].id:slots[i]?.kind || (c.img1 ? 'image' : /<svg\b/i.test(c) ? 'svg-text' : 'text')));
    say('components='+JSON.stringify(out.migrate.components)+' converted='+ (compiled?.converted || 0)+' animations='+(compiled?.animations || 0));
    if (A['only-html']) finish(0);
    await doInject(ctx, A.paper, outHtmlStr, { cell: A.cell, noclick: !!A.noclick, keep: !!A.keep, split: !A['no-split'], chunks });
    if (!out.persist?.ok) finish(4);
  } else if (cmd === "dump" || cmd === "api") {
    const p = await sitePage(ctx);
    let api = A.path;
    if (cmd === "dump") {
      if (!A.paper) throw new Error("dump 需要 --paper");
      const meta = await p.evaluate(async (id) => (await (await fetch("/api/shows/" + id + "?include=showTags", { credentials: "include" })).text()), A.paper);
      const dp = (meta.match(/xmi\/[^"'\\]+\.json/) || [])[0];
      if (!dp) throw new Error("meta 里没有 show_data_path：" + meta.slice(0, 300));
      api = "/api/shows/" + A.paper + "/data/editing?path=" + encodeURIComponent(dp) + "&origin_tag=xiumi_us_443";
      out.data_path = dp;
    }
    const r = await p.evaluate(async (u) => {
      const res = await fetch(u, { credentials: "include" });
      return { s: res.status, t: await res.text() };
    }, api);
    out.api = api; out.status = r.s; out.bytes = r.t.length;
    if (A.out) { fs.writeFileSync(A.out, r.t, "utf8"); out.wrote = A.out; }
    else out.body = r.t.slice(0, 4000);
    say("api=" + api + " status=" + r.s + " bytes=" + r.t.length + (A.out ? " -> " + A.out : ""));
  } else if (cmd === "pages") {
    // 只读列出所有标签页：多 agent 并发时靠它分清谁的稿子，并从编辑器 URL 取 show_id
    out.pages = ctx.pages().map((p) => {
      const m = p.url().match(/paper\/for\/(\d+|new)/);
      return { url: p.url(), site: isSite(p.url()), paper: m ? m[1] : null };
    });
    out.pages.forEach((p, i) => say("[" + i + "] " + (p.site ? "SITE" : "    ") + " paper=" + (p.paper || "-") + "  " + p.url.slice(0, 120)));
  } else if (cmd === "imgs") {
    // 图是不是真渲染出来了：naturalWidth>0 才算加载成功，比看截图可靠
    const p = pickPage(ctx, A.paper, true);
    // 默认只看本账号传到秀米图床的图（/xmi/ua/）：侧栏模板缩略图有 200+ 张会淹掉输出
    const ALL = !!A.all;
    out.imgs = await p.evaluate((all) => [...document.querySelectorAll("img")].map((i) => ({
      src: (i.currentSrc || i.src || "").slice(0, 110),
      ok: i.complete && i.naturalWidth > 0,
      w: i.naturalWidth, h: i.naturalHeight
    })).filter((x) => (all ? !x.ok : /img\.xiumi\.us\/xmi\/ua\//.test(x.src))), ALL);
    const bad = out.imgs.filter((x) => !x.ok);
    out.img_total = out.imgs.length;
    out.img_failed = bad.length;
    out.imgs.forEach((x) => say((x.ok ? "OK   " : "FAIL ") + x.w + "x" + x.h + "  " + x.src));
    say("total=" + out.img_total + " failed=" + bad.length);
  } else if (cmd === "cover") {
    // 设封面：--url 传秀米图床图片地址，命令按 URL 里的 32 位哈希在「我的图库」里定位缩略图
    if (!A.paper || !A.url) throw new Error("cover \u9700\u8981 --paper \u548c --url <\u79c0\u7c73\u56fe\u5e8a\u56fe\u7247URL>");
    await doCover(ctx, A.paper, String(A.url), { force: !!A.force, noSave: !!A["no-save"], keep: !!A.keep, shot: A.shot });
  } else if (cmd === "sendto") {
    // 另存：--account 给个人，--team 给团队（team_id）；--dry 不发请求
    if (!A.paper || (!A.account && !A.team)) throw new Error("sendto 需要 --paper，外加 --account <手机或邮箱> 或 --team <团队 team_id>");
    const r = A.team
      ? await doSendToTeam(ctx, String(A.paper), String(A.team), { dry: !!A.dry })
      : await doSendTo(ctx, String(A.paper), String(A.account), { dry: !!A.dry });
    out.send = r;
    if (r.code !== 0) { out.ok = false; out.error = r.why || ("响应异常 " + JSON.stringify(r.response || {})); }
  } else if (cmd === "shot") {
    const p = pickPage(ctx, A.paper, true);
    await p.bringToFront();
    if (!A.out) throw new Error("shot 需要 --out");
    await p.screenshot({ path: A.out, fullPage: true });
    out.shot = A.out;
    say("shot -> " + A.out);
  } else {
    out.ok = false; out.error = "未知命令 " + cmd;
    say("未知命令：" + cmd);
    finish(2);
  }
  // 绝不 browser.close()：CDP 连接上它会真的关掉用户的 Edge。
  // 只退出本进程，连接随进程一起断。
  finish(out.send ? (out.send.code || 0) : 0);
}

// ===== 拆分模式：把整篇 HTML 拆成多个独立文本组件（--split）=====
// 秀米原生稿件就是多组件；默认的整篇注入只有一个大组件，别人不好单独改某块样式。
// 拆法：顶层块各自成组件；带 #4289EF 背景的页面容器，把它的直接子块逐个包上同样的蓝底再各自成组件，
// 这样视觉上仍是连续一页，编辑时每个卡片/段落却是独立组件。
const VOID_TAGS = new Set(["img", "br", "hr", "meta", "link", "input", "source", "area", "base", "col", "embed", "param", "track", "wbr"]);

function splitTopLevel(html) {
  const parts = [];
  let depth = 0, start = -1;
  const re = /<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g;
  let m;
  while ((m = re.exec(html))) {
    const closing = m[1] === "/";
    const name = m[2].toLowerCase();
    const self = m[4] === "/" || VOID_TAGS.has(name);
    if (!closing && depth === 0) start = m.index;
    if (!self) { if (closing) depth--; else depth++; }
    if (depth === 0 && start >= 0) { parts.push(html.slice(start, re.lastIndex)); start = -1; }
  }
  if (start >= 0) parts.push(html.slice(start));
  return parts.map((s) => s.trim()).filter(Boolean);
}

function buildSplitChunks(html) {
  let root = String(html).trim();
  const wrap = root.match(/^<div[^>]*>([\s\S]*)<\/div>$/i);
  if (wrap) root = wrap[1].trim();
  const blocks = splitTopLevel(root);
  const out = [];
  for (const b of blocks) {
    const t = b.trim();
    const head = t.slice(0, 400);
    if (/^<section/i.test(t) && /background:\s*#4289EF/i.test(head)) {
      const openEnd = t.indexOf(">") + 1;
      const inner = t.slice(openEnd, t.lastIndexOf("</section>"));
      const kids = splitTopLevel(inner);
      kids.forEach((k, i) => {
        const pt = i === 0 ? "padding-top:28px;" : "padding-top:1px;";
        const pb = i === kids.length - 1 ? "padding-bottom:32px;" : "padding-bottom:1px;";
        out.push('<section style="background:#4289EF;padding:0 16px;' + pt + pb + 'box-sizing:border-box;">' + k + '</section>');
      });
    } else {
      out.push(t);
    }
  }
  return out;
}

async function pageInjectSplit(p, chunks, cellIndex) {
  return p.evaluate((o) => {
    const chunks = o.chunks, idx = o.idx;
    if (!window.angular || !window.angular.element) return { ok: false, why: "angular 不可用（页面没加载完？）" };
    const els = [...document.querySelectorAll(".tn-cell-text")];
    const cellOf = (el) => {
      let sc = window.angular.element(el).scope(), depth = 0;
      while (sc && depth < 12) { if (sc.cell) return sc.cell; sc = sc.$parent; depth++; }
      return null;
    };
    // 组件数组挂在「组」的 cell 上（cell.items），不是文本格的 cell；沿 scope 往上找带 items 的那个
    const hostOf = (el) => {
      let sc = window.angular.element(el).scope(), depth = 0;
      while (sc && depth < 14) { if (sc.cell && Array.isArray(sc.cell.items)) return sc.cell; sc = sc.$parent; depth++; }
      return null;
    };
    let hit = (idx >= 0 && els[idx] && cellOf(els[idx]) || {}).type === "text" ? idx : -1;
    if (hit < 0) for (let i = 0; i < els.length; i++) { if ((cellOf(els[i]) || {}).type === "text") { hit = i; break; } }
    if (hit < 0) return { ok: false, why: "找不到画布文本格，共 " + els.length + " 个 .tn-cell-text" };
    const el = els[hit], cell = hostOf(el);
    if (!cell) return { ok: false, why: "沿 scope 没找到带 items 的组 cell", keys: Object.keys(cellOf(el) || {}) };

    let base = null;
    try { base = JSON.parse(JSON.stringify(cell.items.find((it) => it && it.txt1) || cell.items[0])); } catch (e) { }
    const mk = (txt) => {
      const it = base ? JSON.parse(JSON.stringify(base)) : {
        _comp: { constraint: { opMenu: { "text-merged": false }, pose: { resize: "h" } }, pose: {}, style: {}, tplId: "paper-cp:header/1-txt-normal" },
        txt1: { type: "text", text: "", style: { textAlign: "justify" } },
      };
      it._comp = it._comp || {};
      it._comp._$uuid = "comp-" + Math.random().toString(36).slice(2, 18);
      it._comp.constraint = { pose: { resize: "h" }, opMenu: { "text-merged": false } };
      delete it._comp._viewport;
      delete it._comp.$$tnEditingAttr;
      delete it._comp.$$tnPresentAttr;
      it.txt1 = it.txt1 || { type: "text", style: { textAlign: "justify" } };
      it.txt1.text = txt;
      it.txt1.style = it.txt1.style || { textAlign: "justify" };
      delete it.$$hashKey;
      return it;
    };
    const slot = document.querySelector('.tn-working-pallet .tn-comp-slot.tn-child-position-static');
    const host = slot && window.angular.element(slot).scope().cell;
    if (!Array.isArray(host?.items)) return {ok:false,why:'Missing editor layer'};
    if (base?._comp?.tplId !== 'paper-cp:header/1-txt-normal') base=null;
    const next = chunks.map(c => {
      if (typeof c === 'string') return mk(c);
      function renew(item){
        item._comp._$uuid='comp-'+Math.random().toString(36).slice(2);
        for(const cell of Object.values(item))cell?.items?.forEach(renew);
      }
      renew(c);
      return c;
    });
    if (!next.length) return {ok:false,why:'Empty migration'};
    host.items.splice(0,host.items.length,...next);
    try { window.angular.element(el).scope().$root.$apply(); } catch (e) { return { ok: false, why: "$apply 失败 " + e.message }; }
    const fresh = [...slot.querySelectorAll('.tn-cell-text')].find(n => !n.querySelector('svg,img') && n.innerText.trim());
    fresh?.scrollIntoView({block:'center',behavior:'instant'});
    const r = (fresh || slot).getBoundingClientRect();
    return { ok: true, directOnly: !fresh, chunks: chunks.length, cells: els.length, cell: hit, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
  }, { chunks: chunks, idx: cellIndex });
}

async function pageInject(p, html, cellIndex) {
  // page.evaluate 只吃一个附加参数，多个参数必须打包成对象（传两个会直接抛 Too many arguments）
  return p.evaluate((o) => {
    const h = o.h, idx = o.idx;
    if (!window.angular || !window.angular.element) return { ok: false, why: "angular 不可用（页面没加载完？）" };
    const els = [...document.querySelectorAll(".tn-cell-text")];
    const cellOf = (el) => {
      let sc = window.angular.element(el).scope(), depth = 0;
      while (sc && depth < 12) { if (sc.cell) return sc.cell; sc = sc.$parent; depth++; }
      return null;
    };
    // 全页 46 个 .tn-cell-text（左侧模板缩略图同名），只认 scope 上 cell.type==="text" 的那个
    let hit = (idx >= 0 && els[idx] && cellOf(els[idx]) || {}).type === "text" ? idx : -1;
    if (hit < 0) for (let i = 0; i < els.length; i++) { if ((cellOf(els[i]) || {}).type === "text") { hit = i; break; } }
    if (hit < 0) return { ok: false, why: "找不到画布文本格，共 " + els.length + " 个 .tn-cell-text" };
    const el = els[hit], cell = cellOf(el);
    if (typeof cell.text !== "string") return { ok: false, why: "cell 不是文本对象", keys: Object.keys(cell) };
    cell.text = h;
    try { window.angular.element(el).scope().$root.$apply(); } catch (e) { return { ok: false, why: "$apply 失败 " + e.message }; }
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    return { ok: true, cells: els.length, cell: hit, rect: { x: r.x, y: r.y, w: r.width, h: r.height }, len: (cell.text || "").length };
  }, { h: html, idx: cellIndex });
}

// 存盘后回读稿子 JSON，确认内联样式真的落下来了（粘贴会被剥样式，这步是判据）
async function verifyPersist(p, paperId, html, chunks) {
  const probe = ["#4289EF", "#246CFC", "#EF9456", "#FFF1B1"].filter((c) => html.toUpperCase().includes(c.toUpperCase()));
  const meta = await p.evaluate(async (id) => (await (await fetch("/api/shows/" + id + "?include=showTags", { credentials: "include" })).text()), paperId);
  const dp = (meta.match(/xmi\/[^"'\\]+\.json/) || [])[0];
  if (!dp) return { ok: false, why: "没有 show_data_path" };
  const d = await p.evaluate(async (u) => (await (await fetch(u, { credentials: "include" })).json()),
    "/api/shows/" + paperId + "/data/editing?path=" + encodeURIComponent(dp) + "&origin_tag=xiumi_us_443");
  const L = d.cubes[0].pages[0].layers[0];
  const items = (L.comps && L.comps.items) || [];
  const qi = (L._qiBlock && L._qiBlock.items) || [];
  const inComps = items.map((it) => (it.txt1 || {}).text || "").join("").toUpperCase();
  const inQi = qi.map((it) => (it.txt1 || {}).text || "").join("").toUpperCase();
  const found = probe.filter((c) => inComps.includes(c.toUpperCase()));
  const stuck = probe.filter((c) => inQi.includes(c.toUpperCase()));
  // 只看 raw JSON 有没有样式会假通过：内容落在 _qiBlock 时编辑器重开和列表预览都是空的
  return {
    ok: items.length > 0 && stuck.length === 0 && (chunks ? items.length === chunks.length && chunks.every((c,i) => {
      const it = items[i];
      if (c._comp) return require('./xiumi-rich.cjs').matches(c,it);
      const signature = s => JSON.stringify([s.replace(/<[^>]+>|&nbsp;|\s/g,''), (s.match(/<img\b/gi)||[]).length, (s.match(/<animate(?:Motion|Transform)?\b/gi)||[]).length]);
      return !!it.txt1 && signature(it.txt1.text) === signature(c);
    }) : found.length === probe.length),
    types: items.map(it=>it._comp.tplId),
    comps: items.length, qiBlock: qi.length, probed: probe, foundInComps: found, stuckInQiBlock: stuck, data_path: dp
  };
}

main().catch((e) => { out.ok = false; out.error = String(e && e.stack ? e.stack : e); say("ERROR " + out.error); finish(1); });
