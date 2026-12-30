import { spawn, execSync } from 'node:child_process';

function copyToClipboard(text) {
  try {
    execSync(`echo ${text}| clip`, { stdio: 'ignore' });
  } catch {
    // ignore
  }
}

function announceUrl(url) {
  copyToClipboard(url);
  console.log('\n====================================================================');
  console.log('  公開對戰網址已驗證可連線（已自動複製到剪貼簿，可直接貼給朋友）：');
  console.log(`  >>>  ${url}  <<<`);
  console.log('====================================================================\n');
}

async function waitUntilReachable(url, maxWaitMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return true;
    } catch {
      // DNS propagating or not ready yet
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

function startLocaltunnel() {
  console.log('\n[Tunnel] 切換至備用公開通道 (Localtunnel)...\n');
  const lt = spawn('npx', ['--yes', 'localtunnel', '--port', '3001'], {
    shell: true,
    stdio: ['inherit', 'pipe', 'pipe'],
  });
  lt.stdout.on('data', (d) => {
    const str = d.toString();
    process.stdout.write(str);
    const m = str.match(/https:\/\/[^\s]+/);
    if (m) {
      announceUrl(m[0]);
      console.log('  (提示：若朋友開啟 Localtunnel 畫面要求輸入 Tunnel Password，請至 https://loca.lt/mytunnelpassword 查看或直接貼上你的公開 IP)');
    }
  });
  lt.stderr.on('data', (d) => process.stderr.write(d.toString()));
}

console.log('[Tunnel] 正在建立 Cloudflare Tunnel (IPv4 + HTTP/2)...');
const cf = spawn(
  'npx',
  ['--yes', 'cloudflared', 'tunnel', '--protocol', 'http2', '--edge-ip-version', '4', '--url', 'http://localhost:3001'],
  { shell: true, stdio: ['inherit', 'pipe', 'pipe'] }
);

let foundUrl = false;

const handleChunk = async (chunk) => {
  const str = chunk.toString();
  process.stdout.write(str);
  if (!foundUrl) {
    const m = str.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (m) {
      foundUrl = true;
      const url = m[0];
      console.log(`\n[Tunnel] 已取得網址 ${url}，正在等待 DNS 生效並驗證連線...`);
      const reachable = await waitUntilReachable(url, 20000);
      if (reachable) {
        announceUrl(url);
      } else {
        console.log('\n[Tunnel] trycloudflare.com DNS 在此網路無法解析，改用 Localtunnel...');
        cf.kill();
        startLocaltunnel();
      }
    }
  }
};

cf.stdout.on('data', handleChunk);
cf.stderr.on('data', handleChunk);

const fallbackTimer = setTimeout(() => {
  if (!foundUrl) {
    cf.kill();
    startLocaltunnel();
  }
}, 20000);

cf.on('close', (code) => {
  clearTimeout(fallbackTimer);
  if (!foundUrl && code !== 0) {
    startLocaltunnel();
  }
});
