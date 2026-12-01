const fs = require('node:fs/promises');
const path = require('node:path');

function readinessEndpoint(base) {
  const url = new URL(base);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('请使用 HTTPS 站点根地址；HTTP 仅允许本机回环地址');
  }
  return new URL('/api/v1/admin/social/readiness', url);
}
function readinessSummary(body) {
  const report = body?.data || body;
  if (!report || typeof report.configurationReady !== 'boolean' || typeof report.acceptanceComplete !== 'boolean' || !Array.isArray(report.checks) || !Array.isArray(report.platforms)) throw new Error('服务返回的就绪报告结构无效');
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const checks = report.checks.map(check => {
    if (!check || !/^[a-z_]+$/.test(check.key) || !['pass', 'blocked', 'pending'].includes(check.status) || typeof check.message !== 'string') throw new Error('服务返回的检查项结构无效');
    return { key: check.key, status: check.status, message: check.message.slice(0, 500) };
  });
  return { checkedAt: new Date().toISOString(), configurationReady: report.configurationReady && !checks.some(c => c.status === 'blocked'),
    acceptanceComplete: report.acceptanceComplete && !checks.some(c => c.status !== 'pass'), checks,
    platforms: report.platforms.filter(p => ['douyin', 'kuaishou'].includes(p.platform)).map(p => ({ platform: p.platform, enabled: p.enabled === true, configured: p.configured === true,
      boundAccounts: count(p.boundAccounts), verifiedPosts: count(p.verifiedPosts) })),
    rollout: { mode: report.rollout?.mode === 'allowlist' ? 'allowlist' : 'all', owners: count(report.rollout?.owners), accounts: count(report.rollout?.accounts) } };
}
async function checkSocialReadiness({ baseUrl, token, requireAcceptance = false, output }, dependencies = {}) {
  if (!token || /\s/.test(token)) throw new Error('请通过 SOCIAL_READINESS_ADMIN_TOKEN 提供有 social:read 权限的管理员令牌');
  const endpoint = readinessEndpoint(baseUrl);
  const response = await (dependencies.fetch || fetch)(endpoint, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`就绪检查请求失败（HTTP ${response.status}），请检查服务地址和管理员读取权限`);
  const report = readinessSummary(await response.json());
  if (output) {
    const root = path.resolve('output'), target = path.resolve(output);
    if (!target.startsWith(root + path.sep) || path.extname(target) !== '.json') throw new Error('报告仅允许保存为工作区 output/ 内的 JSON 文件');
    await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, JSON.stringify(report, null, 2) + '\n');
  }
  return { report, exitCode: report.configurationReady && (!requireAcceptance || report.acceptanceComplete) ? 0 : 2 };
}
async function main() {
  const args = process.argv.slice(2), value = flag => { const index = args.indexOf(flag); return index < 0 ? undefined : args[index + 1]; };
  if (args.includes('--help')) {
    console.log('发布中心只读就绪检查：npm run social:readiness -- --base-url https://后台站点 --output output/social-readiness.json [--require-acceptance]');
    console.log('令牌仅从 SOCIAL_READINESS_ADMIN_TOKEN 读取；退出码 0=检查通过，1=请求失败，2=存在未就绪或待验收项。'); return;
  }
  const result = await checkSocialReadiness({ baseUrl: value('--base-url') || process.env.SOCIAL_READINESS_BASE_URL || 'http://127.0.0.1:7003', token: process.env.SOCIAL_READINESS_ADMIN_TOKEN,
    output: value('--output') || 'output/social-readiness.json', requireAcceptance: args.includes('--require-acceptance') });
  console.log(JSON.stringify(result.report, null, 2)); process.exitCode = result.exitCode;
}
module.exports = { readinessEndpoint, readinessSummary, checkSocialReadiness };
if (require.main === module) main().catch(error => {
  // 网络错误不输出 URL、请求头、响应体或令牌。
  console.error(error.message?.startsWith('请') || error.message?.startsWith('报告') || error.message?.startsWith('服务') || error.message?.startsWith('就绪') ? error.message : '就绪检查失败，请检查后台连通性与报告路径'); process.exitCode = 1;
});
