'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const server = path.join(__dirname, 'xiumi_mcp_server.cjs');
const port = Number(process.env.XIUMI_CDP || 9334);

async function main() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('XIUMI_CDP 必须是有效的端口号。');
  try { require('playwright-core'); } catch {
    throw Error('无法加载 playwright-core，请在仓库根目录执行 npm install --ignore-scripts。');
  }
  const entry = { command: process.execPath, args: [server] };
  if (port !== 9334) entry.env = { XIUMI_CDP: String(port) };
  if (!process.argv.includes('--doctor')) {
    console.log(JSON.stringify({ mcpServers: { xiumi: entry } }, null, 2));
    return;
  }
  const messages = [
    ['initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'doctor', version: '1' } }],
    ['notifications/initialized', {}], ['tools/list', {}],
    ['tools/call', { name: 'ping', arguments: {} }], ['tools/call', { name: 'status', arguments: {} }]
  ];
  const child = spawn(entry.command, entry.args, { cwd: require('os').tmpdir(), timeout: 75000, stdio: ['pipe','pipe','ignore'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const replies = [];
  try {
    for (const [i, [method, params]] of messages.entries()) {
      const id = i === 1 ? undefined : i;
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      if (id === undefined) continue;
      for (;;) {
        const line = await lines.next();
        if (line.done) throw Error('服务提前退出，请检查安装目录和 Node 版本。');
        const reply = JSON.parse(line.value);
        if (reply.id !== id) continue;
        if (reply.error) throw Error(`MCP 请求失败：${method}`);
        replies.push(reply);
        break;
      }
    }
  } finally { child.stdin.end(); }
  const result = id => replies.find(r => r.id === id)?.result;
  const tools = result(2)?.tools || [];
  if (!result(0)?.serverInfo || !tools.some(t => t.name === 'migrate') || !JSON.parse(result(3)?.content[0].text || '{}').pong) throw Error('MCP 握手或工具检查失败。');
  console.log(`本机服务正常：${tools.length} 个工具，ping 成功。尚需在 AI 客户端内验证。`);
  const status = result(4)?.content[0]?.text || '';
  if (/logged_in=true status=200/.test(status)) console.log('秀米已登录。未改稿。');
  else if (/status=401/.test(status)) throw Error('请在专用窗口登录秀米后重试。');
  else throw Error(`未确认登录。检查专用浏览器是否运行在 127.0.0.1:${port}，并打开 https://xiumi.us/ 后重试。`);
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
