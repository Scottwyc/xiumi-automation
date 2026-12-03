// MCP 协议级测试客户端：spawn 秀米 MCP server，按 stdio newline-delimited JSON-RPC 走一遍完整链路。
// 直接验证 server 本身可用：initialize -> initialized -> tools/list -> tools/call(ping) -> tools/call(status) -> tools/call(pages)
// sendto(dry) 需要一篇真实稿子和一个真实账号，用环境变量给：XIUMI_TEST_PAPER / XIUMI_TEST_ACCOUNT；不给则跳过。
const path = require("path");
const { spawn } = require("child_process");
const readline = require("readline");

const SERVER = process.env.XIUMI_SERVER || path.join(__dirname, "xiumi_mcp_server.cjs");
const TEST_PAPER = process.env.XIUMI_TEST_PAPER || "";
const TEST_ACCOUNT = process.env.XIUMI_TEST_ACCOUNT || "";
const child = spawn(process.execPath, [SERVER], { windowsHide: true });
child.stderr.setEncoding("utf8");
let stderrBuf = "";
child.stderr.on("data", (d) => { stderrBuf += d; });

const pending = new Map();
const rl = readline.createInterface({ input: child.stdout, terminal: false });
rl.on("line", (line) => {
  line = line.trim();
  if (!line) return;
  let m; try { m = JSON.parse(line); } catch (e) { console.log("NON-JSON << " + line.slice(0, 200)); return; }
  if (m.id !== undefined && pending.has(m.id)) {
    const fn = pending.get(m.id); pending.delete(m.id); fn(m);
  } else {
    console.log("NOTIFY << " + JSON.stringify(m).slice(0, 200));
  }
});

let seq = 0;
function rpc(method, params, timeoutMs) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => { pending.delete(id); reject(new Error("TIMEOUT " + method)); }, timeoutMs || 30000);
    pending.set(id, (m) => { clearTimeout(to); resolve(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}
function notify(method, params) { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"); }

function show(label, m) {
  if (m.error) { console.log(label + " ERROR " + JSON.stringify(m.error)); return false; }
  console.log(label + " OK");
  return true;
}

(async () => {
  const results = {};

  const init = await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "probe", version: "1.0.0" } }, 15000);
  results.initialize = show("[1] initialize", init);
  console.log("    protocolVersion=" + (init.result && init.result.protocolVersion) + " serverInfo=" + JSON.stringify(init.result && init.result.serverInfo) + " caps=" + JSON.stringify(init.result && init.result.capabilities));
  notify("notifications/initialized", {});

  const tl = await rpc("tools/list", {}, 15000);
  results.tools_list = show("[2] tools/list", tl);
  const names = ((tl.result || {}).tools || []).map((t) => t.name);
  console.log("    tools(" + names.length + "): " + names.join(", "));

  const p = await rpc("tools/call", { name: "ping", arguments: {} }, 20000);
  results.ping = show("[3] tools/call ping", p);
  const pingText = (((p.result || {}).content || [{}])[0].text) || "";
  console.log(pingText.split("\n").map((s) => "    " + s).join("\n"));
  results.ping_pass = !p.result.isError && /"pong": true/.test(pingText);

  const st = await rpc("tools/call", { name: "status", arguments: {} }, 90000);
  results.status = show("[4] tools/call status", st);
  console.log((((st.result || {}).content || [{}])[0].text || "").split("\n").slice(0, 6).map((s) => "    " + s).join("\n"));

  const pg = await rpc("tools/call", { name: "pages", arguments: {} }, 90000);
  results.pages = show("[5] tools/call pages", pg);
  console.log((((pg.result || {}).content || [{}])[0].text || "").split("\n").slice(0, 12).map((s) => "    " + s).join("\n"));

  // sendto 的 dry 只走到第一次「确定」前，不发请求；用来证明新工具链路通而不产生副本
  if (TEST_PAPER && TEST_ACCOUNT) {
    const sd = await rpc("tools/call", { name: "sendto", arguments: { paper: TEST_PAPER, account: TEST_ACCOUNT, dry: true } }, 300000);
    results.sendto_dry = show("[6] tools/call sendto(dry)", sd);
    const sdText = (((sd.result || {}).content || [{}])[0].text || "");
    console.log(sdText.split("\n").slice(0, 8).map((s) => "    " + s).join("\n"));
    results.sendto_dry_pass = !sd.result.isError && /dry：已停在第一次/.test(sdText);
  } else {
    results.sendto_dry_pass = "skipped（设 XIUMI_TEST_PAPER / XIUMI_TEST_ACCOUNT 后再跑）";
    console.log("[6] tools/call sendto(dry) SKIP  （设 XIUMI_TEST_PAPER / XIUMI_TEST_ACCOUNT 后再跑）");
  }

  console.log("\n===== 汇总 =====");
  console.log(JSON.stringify(results, null, 2));
  console.log("server stderr: " + (stderrBuf.trim() ? stderrBuf.slice(0, 500) : "(空)"));

  child.stdin.end();
  child.kill();
  process.exit(0);
})().catch((e) => {
  console.log("FATAL " + (e && e.stack ? e.stack : e));
  console.log("server stderr: " + stderrBuf.slice(0, 800));
  child.kill();
  process.exit(1);
});
