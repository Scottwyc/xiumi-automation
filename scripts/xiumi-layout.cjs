#!/usr/bin/env node
// 秀米版式验收与同步 CLI（与 xiumi.cjs 分开，避免互相影响）
// 用法：
//   node xiumi-layout.cjs save     --paper <id>                     真实鼠标点画布 + Ctrl+S，录下 PUT 请求
//   node xiumi-layout.cjs body     --paper <id> --out <文件>         取服务端当前正文 HTML（读-改-写第一步）
//   node xiumi-layout.cjs preview  --paper <id> --out <前缀> [--check 文案1,文案2] [--width 375]
//   node xiumi-layout.cjs listpreview --paper <id> [--out <png>] [--check <文案>]   列表预览：判定自动化是否真生效
//   node xiumi-layout.cjs material --q 羽毛球 [--limit 12]           素材库搜图，列 file_uri
//   node xiumi-layout.cjs sync     --paper <id> --out <本地html> [--map <url映射.json>]
//   node xiumi-layout.cjs close    --paper <id> | --blank            只关自己稿子/空白标签
// 结果写人类可读行 + ===JSON=== 后的结构化块。中文一律写 UTF-8 文件再读。
const fs = require("fs");
const os = require("os");
const path = require("path");
// fs.globSync 是 Node 22 才有的；低版本没有就退化成「不做 bundled 兜底」，不影响主流程
const globSync = (() => { try { return require("fs").globSync || null; } catch (e) { return null; } })();

const PORT = Number(process.env.XIUMI_CDP || 9334);
const BASE = "https://xiumi.us";
const OUT = { ok: true, cmd: process.argv[2] || "save", log: [] };
function say(s) { OUT.log.push(s); console.log(s); }
function finish(code) { console.log("===JSON==="); console.log(JSON.stringify(OUT, null, 2)); process.exit(code); }

// playwright-core 解析：环境变量 → 仓库 node_modules → ~/.qwen/lib → Qwen Code bundled
function findPlaywright() {
  if (process.env.XIUMI_PW) { try { require(process.env.XIUMI_PW); return process.env.XIUMI_PW; } catch (e) { } }
  const local = path.join(__dirname, "..", "node_modules", "playwright-core");
  if (fs.existsSync(path.join(local, "package.json"))) return local;
  const stable = path.join(os.homedir(), ".qwen", "lib", "node_modules", "playwright-core");
  if (fs.existsSync(path.join(stable, "package.json"))) return stable;
  let best = null, hits = [];
  try {
    hits = globSync(path.join(os.homedir(), ".qwen", "updates", "npm", "*", "versions", "*", "node_modules", "@qwen-code", "qwen-code", "bundled", "browser-use", "runtime", "node_modules", "playwright-core"));
  } catch (e) { hits = []; }
  for (const h of hits) {
    const v = (h.match(/versions[\\/](\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
    const rank = v.length === 3 ? v[0] * 1e6 + v[1] * 1e3 + v[2] : 0;
    if (!best || rank > best.rank) best = { dir: h, rank };
  }
  if (best) return best.dir;
  throw new Error("找不到 playwright-core。在仓库根目录跑 npm install，或用 XIUMI_PW 指定安装路径。");
}

function args() {
  const a = {}; const v = process.argv.slice(3);
  for (let i = 0; i < v.length; i++) if (v[i].startsWith("--")) a[v[i].slice(2)] = (v[i + 1] && !v[i + 1].startsWith("--")) ? v[++i] : true;
  return a;
}
const isSite = (u) => /^https:\/\/xiumi\.us\//.test(u || "");

// cmd.exe 按 ACP 936 解析命令行，中文参数会被弄坏（实测 copy 中文路径直接失败）。
// 所以要量的文案、要搜的关键词一律支持 %uXXXX 转义，或写进 UTF-8 文件用 --check-file。
function unu(s) {
  return String(s).replace(/%u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
// 先解 %uXXXX（cmd.exe 下中文参数的安全写法），剩下真的含 %XX 的才做百分号解码
// 顺序反了会抛 URIError: URI malformed（%u7fbd 不是合法百分号转义）
function decArg(v) {
  const u = unu(v);
  if (/%[0-9A-Fa-f]{2}/.test(u)) { try { return decodeURIComponent(u); } catch (e) { return u; } }
  return u;
}
function listArg(v) {
  return decArg(v).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
}
const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "_" + p(d.getHours()) + p(d.getMinutes());
};

async function connect() {
  const pw = findPlaywright();
  OUT.playwright = pw;                       // 回显实际用的那份，排查版本问题不用猜
  const browser = await require(pw).chromium.connectOverCDP("http://127.0.0.1:" + PORT);
  return { browser, ctx: browser.contexts()[0] };
}

// 打开已有稿子。直接 goto 带 hash 的地址会 ERR_ABORTED，必须先 goto 根再设 hash。
async function openPaper(ctx, id) {
  const p = await ctx.newPage();
  await p.goto("about:blank");
  await p.goto(BASE + "/studio/v5", { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => { });
  await p.waitForTimeout(2500);
  await p.evaluate((x) => { location.hash = "#/paper/for/" + x + "/cube/0"; }, id).catch(() => { });
  await p.waitForTimeout(11000);
  return p;
}

// 「检测到…上次没有保存到服务器，是否恢复？」必须点取消，否则 Ctrl+S 会把本地旧草稿写回服务器
async function dismissRestore(p) {
  return p.evaluate(() => {
    const txt = "\u68c0\u6d4b\u5230";                       // 检测到
    const boxes = [...document.querySelectorAll(".modal, .tn-dialog, .modal.in, div")].filter((e) => {
      const s = getComputedStyle(e);
      return s.display !== "none" && s.visibility !== "hidden" && (e.innerText || "").indexOf(txt) >= 0 && (e.innerText || "").length < 400;
    });
    boxes.sort((a, b) => a.innerText.length - b.innerText.length);
    for (const b of boxes) {
      const btn = [...b.querySelectorAll("button, a, span")].find((x) => /^\s*\u53d6\s*\u6d88\s*$/.test(x.innerText || ""));
      if (btn) { btn.click(); return { dismissed: true }; }
    }
    return { dismissed: false };
  }).catch((e) => ({ err: String(e) }));
}

// 服务端取正文（items 全部，附带组件数）
async function serverText(p, id) {
  return p.evaluate(async (sid) => {
    const meta = await (await fetch("/api/shows/" + sid + "?include=showTags", { credentials: "include" })).json();
    const dp = meta.data.show_data_path;
    const d = await (await fetch("/api/shows/" + sid + "/data/editing?path=" + encodeURIComponent(dp) + "&origin_tag=xiumi_us_443", { credentials: "include" })).json();
    const L = d.cubes[0].pages[0].layers[0];
    const items = (L.comps && L.comps.items) || [];
    const qi = (L._qiBlock && L._qiBlock.items) || [];
    const unsupported = [];
    const texts = items.map((it,i) => {
      if (it._comp?.tplId === 'paper-cp:header/1-txt-normal' && typeof it.txt1?.text === 'string') return it.txt1.text;
      if (it._comp?.tplId === 'paper-cp:image/img-autowidth' && it.img1?.src) {
        const img=document.createElement('img'); img.setAttribute('src',it.img1.src); img.style.width=it.img1.style?.width || '100%'; img.style.display='block';
        for(const k of ['marginTop','marginBottom']) if(parseFloat(it._comp.style?.[k]))img.style[k]=it._comp.style[k];
        return img.outerHTML;
      }
      const block=document.createElement('section');
      const id=it._comp?.tplId;
      const cols=Object.keys(it).filter(k=>/^col\d+$/.test(k)).sort().map(k=>it[k]);
      const appendImage=src=>{const img=document.createElement('img');img.setAttribute('src',src);block.append(img)};
      const fail=()=>{unsupported.push([i,id]);return ''};
      if(id==='paper-cp:other/000-base-line' && it.line1?.type==='shape')block.dataset.xiumi='divider';
      else if(id==='paper-cp:layout/flow-canvas'){
        const layers=it.col1?.items;
        const anim=layers?.[1]?.col1?.svgAnim;
        const fx=anim?.[0];
        const imgs=layers?.[0]?.col1?.items;
        if(layers?.length!==2 || layers[1]._comp.tplId!=='paper-cp:layout/overlap' || anim?.length!==1 || fx.begin!=='click' || !fx.image || fx.animationItems?.map(a=>a.type).join()!=='Fade,Expand' || imgs?.length!==3 || imgs.some(v=>!v.img1?.src || v._comp.tplId!=='paper-cp:image/img-autowidth'))return fail();
        block.dataset.xiumi='svg-fade';appendImage(fx.image);imgs.forEach(v=>appendImage(v.img1.src));
      } else if(id==='paper-cp:layout/row1-r1c1' && it.col1?.style?.backgroundImage){
        const bg=it.col1.style.backgroundImage.match(/^url\(["']?((?:https?:)?\/\/[^"'()\s]+)["']?\)$/);
        const panel=it.col1.items?.[0], texts=panel?.col1?.items;
        if(!bg || cols.length!==1 || it.col1.items.length!==1 || panel?._comp?.tplId!==id || panel.col2 || !texts?.length || panel.col1.style?.backgroundImage)return fail();
        block.dataset.xiumi='overlay';appendImage(bg[1]);
        for(const [key,prop] of [['x','marginLeft'],['y','marginTop']]){
          const s=panel._comp.style?.[prop]||'0%';
          if(!/^\d{1,2}(?:\.\d+)?%$/.test(s)||parseFloat(s)>80)return fail();
          block.dataset[key]=String(parseFloat(s));
        }
        for(const item of texts){
          if(item._comp?.tplId!=='paper-cp:header/1-txt-normal'||!item.txt1?.text)return fail();
          const tmp=document.createElement('template');tmp.innerHTML=item.txt1.text.trim();
          if(tmp.content.childNodes.length!==1||tmp.content.firstChild.tagName!=='P'||tmp.content.querySelector('img,svg'))return fail();
          block.append(tmp.content);
        }
      } else if(id==='paper-cp:card/001-cd1-base' || id==='paper-cp:layout/row1-r1c'+cols.length){
        let shape='';
        for(const col of cols){
          if(col.items?.length!==1)return fail();
          const v=col.items[0];
          if(v._comp.tplId==='paper-cp:image/img-autowidth' && v.img1?.src){shape+='i';appendImage(v.img1.src)}
          else if(v._comp.tplId==='paper-cp:header/1-txt-normal' && v.txt1?.text){
            const tmp=document.createElement('template');tmp.innerHTML=v.txt1.text.trim();
            if(tmp.content.childNodes.length!==1 || tmp.content.firstChild.tagName!=='P' || tmp.content.querySelector('img,svg'))return fail();
            shape+='t';block.append(tmp.content);
          }else return fail();
        }
        const card=id==='paper-cp:card/001-cd1-base';
        const kind=card ? (shape==='t'?'card':null) : ({ii:'double',iii:'triple',it:'image-text',ti:'text-image',t:it.col1.style?.borderLeftStyle==='solid'?'chapter':null})[shape];
        if(!kind)return fail();
        block.dataset.xiumi=kind;
        if(card)for(const k of ['backgroundColor','borderRadius','padding'])block.style[k]=it.col1.style[k]||'';
      } else return fail();
      return block.outerHTML;
    });
    return { path: dp, n: items.length, texts, unsupported, qiN: qi.length, qiTexts: qi.map((it) => (it.txt1 || {}).text || ''), cover: d.cover || null, title: d.title || null };
  }, id);
}

// 真实鼠标点画布 + Ctrl+S，并录下保存请求
// 画布上真正的文本格：全页有 46 个 .tn-cell-text（左侧模板缩略图同名），
// 只有 scope 链上拿到 cell.type==="text" 的那个能注入，点击也必须落在它矩形内。
// _qiBlock 里健康稿也会留一个 <p><br></p> 空占位，只有装了真正文才算卡住
function qiReal(srv) {
  return ((srv && srv.qiTexts) || []).filter((t) => (t || "").replace(/<[^>]*>|&nbsp;|\s/g, "").length > 0);
}
async function textCellRect(p) {
  return p.evaluate(() => {
    const els = [...document.querySelectorAll(".tn-cell-text")];
    for (let i = 0; i < els.length; i++) {
      let sc = window.angular.element(els[i]).scope(), depth = 0, cell = null;
      while (sc && depth < 12) { if (sc.cell) { cell = sc.cell; break; } sc = sc.$parent; depth++; }
      if (cell && cell.type === "text") {
        els[i].scrollIntoView({ block: "center", behavior: "instant" });
        const r = els[i].getBoundingClientRect();
        return { i: i, x: r.x, y: r.y, w: r.width, h: r.height, len: (cell.text || "").length };
      }
    }
    return null;
  }).catch((e) => ({ err: String(e) }));
}

// 真实鼠标左键单击文本格：把 _qiBlock 升级进 comps.items（编辑器与列表预览只渲染后者）。
// 点纸面空白不算；格高可能只有 26px，所以 y 取 min(12, h/2)，不能写死 30。
async function clickTextCell(p) {
  const r = await textCellRect(p);
  if (!r || r.err || !r.h) return { clicked: false, why: (r && r.why) || "找不到画布文本格", rect: r };
  const x = r.x + 30, y = r.y + Math.min(12, Math.max(2, r.h / 2));
  await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.up();
  return { clicked: true, cell: r, at: [Math.round(x), Math.round(y)] };
}

async function savePaper(p, id) {
  const reqs = [];
  const onReq = (r) => { if (/\/api\/shows\/[^/]+(\?|$)/.test(r.url()) && r.method() !== "GET") reqs.push({ url: r.url(), method: r.method(), body: (r.postData() || "").slice(0, 300) }); };
  p.on("request", onReq);
  const clk = await clickTextCell(p);
  await p.waitForTimeout(1200);
  await p.keyboard.press("Control+s");
  await p.waitForTimeout(7000);
  p.off("request", onReq);
  return { click: clk, requests: reqs, put: reqs.filter((r) => r.method === "PUT").length };
}

async function main() {
  const cmd = OUT.cmd, A = args();
  const { browser, ctx } = await connect();

  if (cmd === "save") {
    if (!A.paper) throw new Error("save 需要 --paper");
    const p = await openPaper(ctx, A.paper);
    OUT.restore = await dismissRestore(p);
    say("restore=" + JSON.stringify(OUT.restore));
    // 危险：编辑器不会把 _qiBlock 的内容装进画布，直接 save 会用画布上的空正文把它覆盖掉
    const pre = await serverText(p, A.paper).catch(() => null);
    if (pre) {
      const stuck = qiReal(pre);
      OUT.pre = { comps: pre.n, qiBlock: pre.qiN, qiHasContent: stuck.length };
      say("before: comps.items=" + pre.n + " _qiBlock=" + pre.qiN + (stuck.length ? " (\u5176\u4e2d\u6709\u6b63\u6587 " + stuck[0].length + " \u5b57)" : ""));
      if (stuck.length && !A.force) {
        say("\u4e2d\u6b62\uff1a\u670d\u52a1\u5668\u91cc\u6709 " + stuck.length + " \u9879\u6b63\u6587\u56f0\u5728 _qiBlock\uff0c\u753b\u5e03\u5374\u662f\u7a7a\u7684\uff0c\u73b0\u5728\u4fdd\u5b58\u4f1a\u628a\u5b83\u4eec\u64e6\u6389");
        say("\u4fee\u590d\u529e\u6cd5\uff1a\u5148 xiumi.cjs inject --paper " + A.paper + " --html <\u6b63\u6587>\uff08\u6ce8\u5165\u540e\u4f1a\u771f\u5b9e\u70b9\u51fb\uff09\uff1b\u786e\u8981\u8986\u76d6\u52a0 --force");
        if (!A.keep) await p.close().catch(() => { });
        finish(3);
      }
    }
    OUT.save = await savePaper(p, A.paper);
    OUT.save.imgs = await p.evaluate(() => document.querySelectorAll(".tn-cell-text img").length);
    say("put=" + OUT.save.put + " clicked=" + (OUT.save.click && OUT.save.click.clicked) + " requests=" + JSON.stringify(OUT.save.requests).slice(0, 400));
    say("canvas imgs=" + OUT.save.imgs);
    // 存完立刻结构断言：正文必须在 comps.items、不在 _qiBlock，否则列表预览是空的
    try {
      OUT.server = await serverText(p, A.paper);
      const qiRealN = qiReal(OUT.server).length;
      OUT.structure = { comps: OUT.server.n, qiBlock: OUT.server.qiN, qiRealContent: qiRealN, ok: OUT.server.n > 0 && qiRealN === 0 };
      say("comps.items=" + OUT.structure.comps + " _qiBlock=" + OUT.structure.qiBlock + " qiReal=" + OUT.structure.qiRealContent + " ok=" + OUT.structure.ok + (OUT.structure.ok ? "" : "  <-- \u9884\u89c8\u4f1a\u662f\u7a7a\u7684\uff1a\u5148 inject \u518d save"));
    } catch (e) { say("结构断言失败 " + e.message); }
    if (!A.keep) await p.close().catch(() => { });
  } else if (cmd === "body") {
    if (!A.paper) throw new Error("body 需要 --paper");
    const p = await ctx.pages().find((x) => isSite(x.url())) || await openPaper(ctx, A.paper);
    OUT.server = await serverText(p, A.paper);
    if (OUT.server.unsupported.length) throw Error('Unsupported components: '+JSON.stringify(OUT.server.unsupported));
    const one = OUT.server.texts.join('');
    if (A.out) { fs.writeFileSync(A.out, one, "utf8"); OUT.wrote = A.out; }
    say("items=" + OUT.server.n + " _qiBlock=" + OUT.server.qiN + " qiReal=" + qiReal(OUT.server).length + " bytes=" + one.length + " cover=" + OUT.server.cover + (A.out ? " -> " + A.out : ""));
    OUT.checks = {
      qiBlock: OUT.server.qiN, qiRealContent: qiReal(OUT.server).length,
      imgs: (one.match(/<img/g) || []).length,
      fffd: (one.match(/\uFFFD/g) || []).length,
      offsetShadow: (one.match(/#246CFC/gi) || []).length + (one.match(/rgb\(36,\s*108,\s*252\)/gi) || []).length,
      blueBlock: (one.match(/background:\s*#4289EF/gi) || []).length,
      placeholder: (one.match(/\u5f85\u586b|\u5f85\u786e\u8ba4/g) || []).length,
      templateJunk: (one.match(/\u70b9\u51fb\u84dd\u5b57|\u5173\u6ce8\u6211\u4eec/g) || []).length
    };
    say("checks=" + JSON.stringify(OUT.checks));
  } else if (cmd === "preview") {
    // 真手机预览：点顶栏「预览」→ 取 iframe src → 另开一页按手机宽度量左右留白并截图
    if (!A.paper || !A.out) throw new Error("preview 需要 --paper 和 --out（前缀）");
    const W = Number(A.width || 375);
    let checks = A.check ? listArg(A.check) : [];
    if (A["check-file"]) checks = checks.concat(fs.readFileSync(String(A["check-file"]), "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    OUT.measureTargets = checks;
    if (!checks.length) say("\u6ca1\u7ed9 --check/--check-file\uff0c\u53ea\u51fa\u6574\u9875\u622a\u56fe");   // 没给就只出整页截图
    const p = await openPaper(ctx, A.paper);
    OUT.restore = await dismissRestore(p);
    await p.locator("text=\u9884\u89c8").first().click({ timeout: 8000 }).catch(() => { });   // 预览
    await p.waitForTimeout(4000);
    OUT.previewSrc = await p.evaluate(() => { const f = document.querySelector(".tn-dialog-show-preview iframe"); return f ? f.src : null; });
    say("previewSrc=" + String(OUT.previewSrc).slice(0, 110));
    if (!OUT.previewSrc) { await p.close().catch(() => { }); finish(1); }
    const p2 = await ctx.newPage();
    await p2.setViewportSize({ width: W, height: 900 });
    await p2.goto(OUT.previewSrc, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => say("goto fail " + e.message));
    await p2.waitForTimeout(8000);
    OUT.measure = await p2.evaluate((list) => {
      const out = [];
      list.forEach((t) => {
        const els = [...document.querySelectorAll("section,div,p")].filter((e) => {
          const s = (e.innerText || "").trim();
          return s.indexOf(t) >= 0 && s.length < 40;
        });
        els.sort((a, b) => (a.innerText || "").length - (b.innerText || "").length);
        const el = els[0];
        if (!el) { out.push({ t, missing: true }); return; }
        const er = el.getBoundingClientRect();
        let host = el.parentElement;
        for (let i = 0; i < 4 && host && host.getBoundingClientRect().width < 280; i++) host = host.parentElement;
        const hr = host.getBoundingClientRect();
        out.push({ t, left: Math.round(er.left - hr.left), right: Math.round(hr.right - er.right), ew: Math.round(er.width), hw: Math.round(hr.width), centered: Math.abs((er.left - hr.left) - (hr.right - er.right)) <= 1 });
      });
      return { vw: window.innerWidth, textLen: (document.body.innerText || "").length, out };
    }, checks);
    say("vw=" + OUT.measure.vw + " textLen=" + OUT.measure.textLen);
    (OUT.measure.out || []).forEach((o) => say("  " + o.t + (o.missing ? " MISSING" : " left=" + o.left + " right=" + o.right + (o.centered ? "  <-- \u5bf9\u79f0\u5c45\u4e2d" : "  <-- \u4e0d\u5bf9\u79f0"))));
    for (let k = 0; k < checks.length; k++) {
      const f = A.out + "_" + (k + 1) + ".png";
      await p2.locator("section:has-text('" + checks[k] + "')").last().screenshot({ path: f }).catch(() => { });
      say("shot -> " + f);
    }
    await p2.screenshot({ path: A.out + "_full.png", fullPage: true }).catch(() => { });
    await p2.close().catch(() => { });
    if (!A.keep) await p.close().catch(() => { });
  } else if (cmd === "listpreview") {
    // 「我的图文」列表预览：判定自动化生效与否的唯一依据（编辑器重开和服务端 JSON 都会假成功）
    if (!A.paper) throw new Error("listpreview \u9700\u8981 --paper");
    let checks = A.check ? listArg(A.check) : [];
    if (A["check-file"]) checks = checks.concat(fs.readFileSync(String(A["check-file"]), "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    const p = await ctx.newPage();
    await p.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => { });
    await p.waitForTimeout(2000);
    await p.evaluate(() => { location.hash = "#/studio/papers"; }).catch(() => { });
    await p.waitForTimeout(14000);
    const sel = "[ng-click*='onPreviewShowClicked']";
    const nBtn = await p.locator(sel).count();
    let idx = -1;
    for (let i = 0; i < nBtn; i++) {
      const hit = await p.locator(sel).nth(i).evaluate((el, sid) => {
        if (!window.angular || !window.angular.element) return false;
        let sc = window.angular.element(el).scope();
        while (sc) { if (sc.sh && String(sc.sh.show_id) === String(sid)) return true; sc = sc.$parent; }
        return false;
      }, String(A.paper)).catch(() => false);
      if (hit) { idx = i; break; }
    }
    OUT.buttons = nBtn; OUT.cardFound = idx >= 0;
    say("\u5217\u8868\u9884\u89c8\u6309\u94ae " + nBtn + " \u4e2a\uff0c\u627e\u5230 " + A.paper + " \u7684\u5361\u7247=" + (idx >= 0));
    if (idx < 0) { await p.close().catch(() => { }); finish(1); }
    await p.locator(sel).nth(idx).hover().catch(() => { });
    await p.waitForTimeout(800);
    await p.locator(sel).nth(idx).click({ timeout: 8000 }).catch((e) => say("click fail " + e.message));
    await p.waitForTimeout(5000);
    OUT.previewSrc = await p.evaluate(() => {
      const f = [...document.querySelectorAll("iframe")].find((x) => /in_preview=true/.test(x.src || ""));
      return f ? f.src : null;
    });
    say("previewSrc=" + String(OUT.previewSrc).slice(0, 120));
    if (!OUT.previewSrc) { await p.close().catch(() => { }); finish(1); }
    const p2 = await ctx.newPage();
    await p2.setViewportSize({ width: Number(A.width || 375), height: 900 });
    await p2.goto(OUT.previewSrc, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => say("goto fail " + e.message));
    await p2.waitForTimeout(9000);
    OUT.previewText = await p2.evaluate(() => (document.body.innerText || "").replace(/\s+/g, " ").trim());
    say("\u9884\u89c8\u6b63\u6587\u5b57\u6570=" + OUT.previewText.length + "  \u9996\u6bb5=" + OUT.previewText.slice(0, 140));
    OUT.previewChecks = checks.map((t) => ({ t: t, hit: OUT.previewText.indexOf(t) >= 0 }));
    OUT.previewChecks.forEach((c) => say((c.hit ? "HIT  " : "MISS ") + c.t));
    OUT.previewPass = !checks.length || OUT.previewChecks.every((c) => c.hit);
    OUT.motion = await p2.evaluate(async () => {
      const read = () => ({ css: document.getAnimations().filter(a => a.animationName).map(a => [a.animationName, a.currentTime, getComputedStyle(a.effect.target).opacity]), svg: [...document.querySelectorAll('svg animate,svg animateTransform,svg animateMotion')].map(a => [a.getAttribute('attributeName'), a.targetElement?.getBoundingClientRect().x, a.targetElement && getComputedStyle(a.targetElement).opacity]) });
      const frames = [read()];
      if (frames[0].css.length || frames[0].svg.length) for (const delay of [257, 418]) { await new Promise(r => setTimeout(r, delay)); frames.push(read()); }
      return frames;
    });
    say('motion=' + JSON.stringify(OUT.motion).slice(0, 1000));
    OUT.viewportWidth = await p2.evaluate(() => window.innerWidth);
    if (A.out) {
      const f = String(A.out).replace(/\.png$/i, "") + ".png";
      await p2.screenshot({ path: f, fullPage: true }).then(() => { OUT.shot = f; say("shot -> " + f); }).catch((e) => say("shot fail " + e.message));
    }
    await p2.close().catch(() => { });
    if (!A.keep) await p.close().catch(() => { });
    say("\u5217\u8868\u9884\u89c8\u5224\u5b9a\uff1a" + (OUT.previewPass ? "PASS" : "FAIL"));
  } else if (cmd === "material") {
    if (!A.q) throw new Error("material 需要 --q <关键词>");
    const p = await ctx.pages().find((x) => isSite(x.url())) || await openPaper(ctx, A.paper || "0");
    const q = decArg(A.q);
    const u = "/api/templates?tag_category=material-img&q=" + encodeURIComponent(q) + "&match_level=default&template_category=material-img&sort=DESC&limit=" + (A.limit || 12) + "&page=0";
    OUT.material = await p.evaluate(async (api) => {
      const r = await (await fetch(api, { credentials: "include" })).json();
      const D = r.data || {};
      const arr = Array.isArray(D) ? D : (D.templates || []);
      const list = arr.map((x) => {
        const raw = String(x.display_name || x.title || x.name || "");
        let name = raw; try { name = decodeURIComponent(raw); } catch (e) { }
        return { name: name, uri: (x.material && x.material.file_uri) || x.file_uri || "", size: (x.material && x.material.file_size) || null };
      });
      return { total: D.count || list.length, list };
    }, u);
    OUT.material.list.forEach((m, i) => say("[" + i + "] " + m.uri + "  " + m.name));
    say("命中 " + OUT.material.list.length + " 条；**必须下载回读像素确认语义**（搜「羽毛球」会命中毽子和网球拍）");
  } else if (cmd === "sync") {
    if (!A.paper || !A.out) throw new Error("sync 需要 --paper 和 --out");
    const p = await ctx.pages().find((x) => isSite(x.url())) || await openPaper(ctx, A.paper);
    const srv = await serverText(p, A.paper);
    OUT.items = srv.n; OUT.dataPath = srv.path; OUT.qiBlock = srv.qiN;
    if (qiReal(srv).length || srv.unsupported.length || !srv.texts.join('').trim()) throw Error('Incomplete body; refusing sync: '+JSON.stringify(srv.unsupported));
    let html = srv.texts.join('');
    let map = {};
    if (A.map) { try { map = JSON.parse(fs.readFileSync(A.map, "utf8").replace(/^\uFEFF/, "")); } catch (e) { say("映射读取失败 " + e.message); } }
    let back = 0;
    Object.keys(map).forEach((name) => {
      const url = map[name]; if (!url) return;
      [url, url.replace(/^https?:/, "")].forEach((u) => {
        const n = html.split(u).length - 1;
        if (n) { html = html.split(u).join("\u56fe\u7247\u7d20\u6750/" + name); back += n; }   // 图片素材/
      });
    });
    OUT.restored = back;
    OUT.absLeft = (html.match(/\/\/img\.xiumi\.us\/xmi\/ua\//g) || []).length;
    if (fs.existsSync(A.out)) {
      const bak = A.out.replace(/(\.html?)$/i, "") + "_" + stamp() + ".bak.html";
      fs.copyFileSync(A.out, bak); OUT.backup = bak; say("backup -> " + bak);
    }
    const head = "<!--\n\u672c\u6587\u4ef6\u7684\u6b63\u6587\u5185\u5bb9\u4ece\u79c0\u7c73\u6b63\u5f0f\u7a3f " + A.paper + " \u540c\u6b65\u5f97\u5230\u3002\n" +
      "\u540c\u6b65\u65f6\u95f4\uff1a" + stamp() + "\n" +
      "\u56fe\u7247\u5df2\u6362\u56de\u540c\u76ee\u5f55\u300c\u56fe\u7247\u7d20\u6750/\u300d\u76f8\u5bf9\u8def\u5f84\u3002\n" +
      "\u6ce8\u610f\uff1a\u5b57\u53f7\u4e0e\u989c\u8272\u5df2\u88ab\u79c0\u7c73\u5f52\u4e00\u5316\uff08\u767e\u5206\u6bd4\u5b57\u53f7\u3001rgb() \u989c\u8272\uff09\u3002\n-->\n";
    fs.writeFileSync(A.out, head + html, "utf8");
    const after = fs.readFileSync(A.out, "utf8");
    OUT.wrote = A.out; OUT.bytes = after.length;
    OUT.checks = {
      imgs: (after.match(/<img/g) || []).length,
      relPaths: (after.match(/\u56fe\u7247\u7d20\u6750\//g) || []).length,
      fffd: (after.match(/\uFFFD/g) || []).length,
      offsetShadow: (after.match(/#246CFC/gi) || []).length,
      placeholder: (after.match(/\u5f85\u586b|\u5f85\u786e\u8ba4/g) || []).length
    };
    say("written bytes=" + after.length + " restored=" + back + " absLeft=" + OUT.absLeft);
    say("checks=" + JSON.stringify(OUT.checks));
  } else if (cmd === "close") {
    // 只关自己稿子的标签或空白标签，绝不关别人的页面，更绝不 browser.close()
    let closed = [];
    if (A.paper) {
      const rx = new RegExp("paper/for/" + A.paper);
      for (const pg of ctx.pages()) if (rx.test(pg.url())) { closed.push(pg.url().slice(0, 90)); await pg.close().catch(() => { }); }
    }
    if (A.blank) {
      for (const pg of ctx.pages()) if (/^about:blank$/.test(pg.url())) { closed.push("about:blank"); await pg.close().catch(() => { }); }
    }
    OUT.closed = closed;
    closed.forEach((u) => say("closed " + u));
    OUT.remain = ctx.pages().map((pg) => pg.url().slice(0, 90));
    say("剩余 " + OUT.remain.length + " 个标签");
  } else {
    OUT.ok = false; OUT.error = "未知命令 " + cmd;
    say("\u672a\u77e5\u547d\u4ee4\uff1a" + cmd + "\uff08\u53ef\u7528\uff1asave / body / preview / listpreview / material / sync / close\uff09");
    finish(2);
  }
  // 绝不 browser.close()：CDP 连上去调它会真的关掉用户的 Edge
  finish(0);
}

main().catch((e) => { OUT.ok = false; OUT.error = String(e && e.stack ? e.stack : e); say("ERROR " + OUT.error); finish(1); });
