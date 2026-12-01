const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { readinessEndpoint, readinessSummary, checkSocialReadiness } = require('./check-social-readiness.cjs');

test('令牌仅向 HTTPS 或本机回环地址发送，拒绝 URL 中嵌入凭证与参数', () => {
  for (const url of ['http://example.com', 'https://user:pass@example.com', 'https://example.com/?token=bad', 'https://example.com/#bad', 'https://example.com/wrong']) assert.throws(() => readinessEndpoint(url));
  assert.equal(readinessEndpoint('https://example.com').pathname, '/api/v1/admin/social/readiness');
});
test('就绪报告显式区分环境检查与真实验收，并排除任意配置字段', async () => {
  const report = { configurationReady: true, acceptanceComplete: false, checks: [{ key: 'platform_acceptance', status: 'pending', message: '真实平台待验收' }], platforms: [], encryptionKeys: 'private-key' };
  const summary = readinessSummary(report); assert.equal(summary.acceptanceComplete, false); assert.equal(JSON.stringify(summary).includes('private-key'), false);
  const run = options => checkSocialReadiness({ baseUrl: 'https://example.com', token: 'fixture', ...options }, { fetch: async () => ({ ok: true, json: async () => ({ data: report }) }) });
  assert.equal((await run({})).exitCode, 0); assert.equal((await run({ requireAcceptance: true })).exitCode, 2);
  assert.throws(() => readinessSummary({ configurationReady: true, checks: [] }));
});
test('实际 HTTP 调用只读就绪接口，携带鉴权并识别未就绪状态', async () => {
  const calls = [], server = http.createServer((request, response) => {
    calls.push({ method: request.method, url: request.url, token: request.headers.authorization });
    response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ data: { configurationReady: false, acceptanceComplete: false, checks: [{ key: 'worker', status: 'blocked', message: '消费者未就绪' }], platforms: [] } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await checkSocialReadiness({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: 'fixture' });
    assert.equal(result.exitCode, 2); assert.deepEqual(calls, [{ method: 'GET', url: '/api/v1/admin/social/readiness', token: 'Bearer fixture' }]);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
