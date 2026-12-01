import { studioTaskError } from './studio-task-error';
describe('Studio generation failure guidance', () => {
  it('distinguishes authentication, throttling and unreadable output without leaking raw error messages', () => {
    expect(studioTaskError({ status: 'FAILED', error: { code: 'AKOOL_403' } })).toContain('供应商认证失败');
    expect(studioTaskError({ status: 'FAILED', error: { code: 'MAAS_429' } })).toContain('过于频繁');
    expect(studioTaskError({ status: 'SUCCESS' })).toContain('输出配置');
    expect(studioTaskError({ status: 'FAILED', error: { code: 'secret/value' } })).not.toContain('secret');
  });
});
