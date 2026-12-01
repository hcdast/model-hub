import axios from 'axios';
import { createHash } from 'crypto';
import * as fc from 'fast-check';
import { SocialCryptoService } from './social-crypto.service';
import { SocialAdapterService } from './social-adapter.service';
import { downloadSocialMedia } from './social-download';
import { AppConfig } from '../config/interfaces/config.interface';
import { SocialAuthGuard } from './social-auth.guard';

describe('发布凭证与平台适配安全边界', () => {
  const config = { social: { enabled: true, activeKeyId: 'v1', encryptionKeys: { v1: Buffer.alloc(32, 1).toString('base64'), v2: Buffer.alloc(32, 2).toString('base64') }, platforms: {
    douyin: { enabled: true, clientId: 'app', clientSecret: 'secret', redirectUri: 'https://site.example/callback', scopes: ['user_info'] },
  } } } as unknown as AppConfig;
  const crypto = new SocialCryptoService(config);
  const redis = { get: jest.fn(), set: jest.fn() };
  const adapter = new SocialAdapterService(config, redis as any, crypto);
  afterEach(() => { jest.restoreAllMocks(); jest.resetAllMocks(); config.social!.activeKeyId = 'v1';
    delete config.social!.platforms!.douyin!.queryMode; delete config.social!.platforms!.douyin!.businessTokenSecret;
    config.social!.platforms!.douyin!.scopes = ['user_info'];
  });

  it('经营凭证签发、刷新、授权查询与新版视频数据遵循独立合同', async () => {
    Object.assign(config.social!.platforms!.douyin!, { queryMode: 'business', businessTokenSecret: 'business-secret', scopes: ['user_info', 'video.data.bind'] });
    const account = { platform: 'douyin', appId: 'app', openId: 'bound-owner' } as any;
    const http = jest.spyOn(axios, 'request');
    http.mockResolvedValueOnce({ data: { error_code: 0, data: { biz_token: 'bus_act.test', biz_expires_in: 2592000, biz_refresh_token: 'bus_rft.test', biz_refresh_expires_in: 3153600 } } });
    expect(await adapter.businessToken(account)).toMatchObject({ token: 'bus_act.test', expiresIn: 2592000 });
    expect(http.mock.calls[0][0]).toMatchObject({ url: 'https://open.douyin.com/oauth/business_token/', method: 'POST', data: { client_key: 'app', client_secret: 'business-secret', open_id: 'bound-owner', scope: 'video.data.bind' } });
    http.mockResolvedValueOnce({ data: { error_code: 0, data: ['video.data.bind'] } });
    expect(await adapter.businessScopes('bus_act.test')).toEqual(['video.data.bind']);
    expect(http.mock.calls[1][0]).toMatchObject({ url: 'https://open.douyin.com/oauth/business_scopes/', method: 'POST', headers: { 'access-token': 'bus_act.test' } });
    http.mockResolvedValueOnce({ data: { error_code: 0, data: { biz_token: 'bus_act.rotated', biz_expires_in: 2592000, biz_refresh_token: 'bus_rft.rotated' } } });
    expect(await adapter.businessToken(account, 'bus_rft.test')).toMatchObject({ token: 'bus_act.rotated', refreshToken: 'bus_rft.rotated' });
    expect(http.mock.calls[2][0]).toMatchObject({ url: 'https://open.douyin.com/oauth/refresh_biz_token/', data: { refresh_token: 'bus_rft.test', client_secret: 'business-secret' } });
    http.mockResolvedValueOnce({ data: { data: { list: [{ item_id: '@work', create_time: '1700000000', statistics: { play_count: 12, digg_count: 3 } }] } } });
    expect(await adapter.query(account, 'bus_act.rotated', '@work')).toMatchObject({ published: false, owned: true, metrics: { plays: 12, likes: 3, comments: null, shares: null } });
    expect(http.mock.calls[3][0]).toMatchObject({ url: 'https://open.douyin.com/api/douyin/v1/video/video_data/', params: { open_id: 'bound-owner' }, data: { item_ids: ['@work'] }, headers: { 'access-token': 'bus_act.rotated' } });
    await expect(adapter.query(account, 'act.ordinary', '@work')).rejects.toMatchObject({ code: 'BUSINESS_TOKEN_REQUIRED' });
    expect(http).toHaveBeenCalledTimes(4);
    http.mockResolvedValueOnce({ data: { biz_token: 'bus_act.flat', biz_expires_in: 2592000 } });
    expect(await adapter.businessToken(account)).toMatchObject({ token: 'bus_act.flat' });
  });
  it('经营关系撤销、网关错误和非法凭证都失败关闭，不泄漏平台原文', async () => {
    const http = jest.spyOn(axios, 'request');
    http.mockResolvedValueOnce({ data: { data: { error_code: 28001028, description: 'private-token' } } });
    await expect(adapter.businessScopes('bus_act.test')).rejects.toMatchObject({ kind: 'auth', code: 'PLATFORM_28001028' });
    http.mockResolvedValueOnce({ data: { data: { gw_error_code: 28001003, gw_description: 'private-token' } } });
    await expect(adapter.request('douyin', {})).rejects.toMatchObject({ kind: 'auth', message: '平台授权已失效，请重新授权' });
    await expect(adapter.businessScopes('act.ordinary')).rejects.toMatchObject({ code: 'BUSINESS_TOKEN_INVALID' });
    http.mockResolvedValueOnce({ data: { error_code: 0, data: {} } });
    await expect(adapter.businessScopes('bus_act.test')).rejects.toMatchObject({ code: 'BUSINESS_SCOPES_INVALID' });
  });

  it('任意凭证可解密但无法跨账号重放，密文被篡改时失败关闭', () => {
    fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 100 }), value => {
      const sealed = crypto.seal({ token: value }, 'account-a');
      expect(crypto.open(sealed, 'account-a')).toEqual({ token: value });
      expect(() => crypto.open(sealed, 'account-b')).toThrow();
      const parts = sealed.split('.'); parts[2] = Buffer.alloc(16).toString('base64');
      expect(() => crypto.open(parts.join('.'), 'account-a')).toThrow();
    }), { numRuns: 30 });
    const old = crypto.seal('old-token', 'account'); config.social!.activeKeyId = 'v2';
    expect(crypto.open(old, 'account')).toBe('old-token'); expect(crypto.seal('new-token', 'account')).toMatch(/^v2\./);
    expect(new SocialCryptoService({ social: {} } as AppConfig).ready).toBe(false);
  });
  it('创建超时与响应缺少作品 ID 都是结果未知，原始平台错误不会泄漏', async () => {
    jest.spyOn(axios, 'request').mockRejectedValueOnce(new Error('private-access-token'));
    await expect(adapter.publish({ platform: 'douyin', openId: 'owner' } as any, 'private-token', 'upload', '标题')).rejects.toMatchObject({ kind: 'unknown', code: 'RESULT_UNKNOWN' });
    jest.spyOn(axios, 'request').mockResolvedValueOnce({ data: { data: { error_code: 0 } } });
    await expect(adapter.publish({ platform: 'douyin', openId: 'owner' } as any, 'private-token', 'upload', '标题')).rejects.toMatchObject({ kind: 'unknown', code: 'PUBLISH_ID_MISSING' });
    jest.spyOn(axios, 'request').mockResolvedValueOnce({ data: { data: { error_code: 28001003, description: 'private-refresh-token' } } });
    await expect(adapter.request('douyin', {})).rejects.toMatchObject({ kind: 'auth', message: '平台授权已失效，请重新授权' });
  });
  it('快手核实只接受请求作品的返回结果', async () => {
    jest.spyOn(axios, 'request').mockResolvedValueOnce({ data: { result: 1, video_info: { photo_id: 'other', pending: false, like_count: 999 } } });
    expect(await adapter.query({ platform: 'kuaishou', appId: 'app' } as any, 'token', 'expected')).toMatchObject({ published: false, metrics: { likes: null } });
  });
  it('H5 使用 open ticket 签名，链接本身不代表发布完成', async () => {
    redis.get.mockResolvedValue(crypto.seal({ token: 'client-token', ticket: 'open-ticket' }, 'social:ticket:app'));
    jest.spyOn(axios, 'request').mockResolvedValueOnce({ data: { data: { error_code: 0, share_id: 'share-id' } } });
    const result = await adapter.h5Link([{ kind: 'image', url: 'https://media.example/file.png' }] as any, '标题');
    const url = new URL(result.url), p = url.searchParams;
    expect(p.get('signature')).toBe(createHash('md5').update(`nonce_str=${p.get('nonce_str')}&ticket=open-ticket&timestamp=${p.get('timestamp')}`).digest('hex'));
    expect(p.get('state')).toBe('share-id'); expect(p.get('image_path')).toBe('https://media.example/file.png');
  });
  it.each(['http://media.example/a', 'https://127.0.0.1/a', 'https://media.example:8443/a', 'https://unknown.example/a', 'https://user:pass@media.example/a'])( '拒绝不可信素材地址 %s', async url => {
    await expect(downloadSocialMedia(url, ['media.example', '127.0.0.1'], 1024)).rejects.toThrow();
  });
  it('Cookie 写操作校验 CSRF，空 Bearer 不能绕过；完整 Bearer 保留 API 调用方式', async () => {
    const guard = new SocialAuthGuard({ canActivate: async () => true } as any);
    const context = (headers: Record<string, string>) => ({ switchToHttp: () => ({ getRequest: () => ({ method: 'POST', headers }) }) }) as any;
    await expect(guard.canActivate(context({ cookie: 'portal_csrf_token=proof', authorization: 'Bearer ' }))).rejects.toThrow('请求校验失败');
    await expect(guard.canActivate(context({ cookie: 'portal_csrf_token=proof', 'x-csrf-token': 'wrong' }))).rejects.toThrow();
    await expect(guard.canActivate(context({ cookie: 'portal_csrf_token=proof', 'x-csrf-token': 'proof' }))).resolves.toBe(true);
    await expect(guard.canActivate(context({ authorization: 'Bearer valid-token' }))).resolves.toBe(true);
  });
});
