import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import axios, { AxiosRequestConfig } from 'axios';
import FormData from 'form-data';
import { createHash, randomBytes } from 'crypto';
import { Agent } from 'https';
import { lookup } from 'dns';
import Redis from 'ioredis';
import { APP_CONFIG } from '../config/config.module';
import { AppConfig } from '../config/interfaces/config.interface';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { SocialAccount } from '../database/schemas/social.schema';
import { publicMediaAddress } from '../short-drama/drama-render.service';
import { SocialCryptoService } from './social-crypto.service';
import { BusinessGrant, grantScopes, MediaSnapshot, numberMetric, SocialError, SocialPlatform, TokenGrant } from './social.types';

export interface RemotePost { remoteId: string; remoteUrl?: string }
export interface RemoteObservation { published: boolean; owned?: boolean; message?: string; remoteUrl?: string; metrics: Record<string, number | null> }
export function platformFailure(platform: SocialPlatform, body: any): SocialError | undefined {
  const code = platform === 'douyin' ? Number(body?.err_no || body?.data?.error_code || body?.data?.gw_error_code || body?.extra?.error_code || body?.error_code || 0) : Number(body?.result);
  if (platform === 'douyin' ? code === 0 : code === 1) return;
  const auth = [28001003, 28001008, 28001028, 2190008, 10008, 10010, 100200102, 100200108, 100200109, 100200110, 100200111, 100200113].includes(code);
  const retryable = [2100004, 28001005, 28001006, 28003017, 100200500, 100100402].includes(code);
  return new SocialError(auth ? 'auth' : retryable ? 'retryable' : 'invalid', `PLATFORM_${Number.isFinite(code) ? code : 'INVALID_RESPONSE'}`,
    auth ? '平台授权已失效，请重新授权' : retryable ? '平台繁忙或配额不足，请稍后重试' : '平台拒绝请求，请检查应用权限、素材及参数');
}

@Injectable()
export class SocialAdapterService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(REDIS_CLIENT) private readonly redis: Redis, private readonly crypto: SocialCryptoService) {}
  settings(platform: SocialPlatform) {
    const cfg = this.config.social?.platforms?.[platform];
    if (!this.config.social?.enabled || !cfg?.enabled || !cfg.clientId || !cfg.clientSecret || !cfg.redirectUri || !this.crypto.ready) {
      throw new ServiceUnavailableException('平台应用尚未配置或启用');
    }
    return cfg as typeof cfg & { clientId: string; clientSecret: string; redirectUri: string };
  }
  async request(platform: SocialPlatform, config: AxiosRequestConfig, creating = false): Promise<any> {
    let body: any;
    try {
      const response = await axios.request({ timeout: 30000, maxRedirects: 0, maxBodyLength: 140 * 1024 * 1024, maxContentLength: 2 * 1024 * 1024, proxy: false, ...config });
      body = response.data;
    } catch {
      // 创建请求发出后无法证明失败，禁止由普通自动重试再创建作品。
      throw new SocialError(creating ? 'unknown' : 'retryable', creating ? 'RESULT_UNKNOWN' : 'NETWORK', creating ? '提交结果未知，请核实平台作品，系统不会自动重复发布' : '平台网络请求失败，请稍后重试');
    }
    if (!body || typeof body !== 'object' || (platform === 'douyin' && body.data === undefined && body.error_code === undefined && body.err_no === undefined && body.biz_token === undefined)) {
      throw new SocialError(creating ? 'unknown' : 'retryable', 'INVALID_RESPONSE', '平台返回了无法识别的结果');
    }
    const failure = platformFailure(platform, body);
    if (failure) throw failure;
    return platform === 'douyin' ? body.data ?? body : body;
  }
  authorizationUrl(platform: SocialPlatform, state: string): string {
    const cfg = this.settings(platform);
    const url = new URL(platform === 'douyin' ? 'https://open.douyin.com/platform/oauth/connect/' : 'https://open.kuaishou.com/oauth2/connect');
    url.search = new URLSearchParams({ [platform === 'douyin' ? 'client_key' : 'app_id']: cfg.clientId,
      scope: (cfg.scopes || ['user_info']).join(','), response_type: 'code', redirect_uri: cfg.redirectUri, state }).toString();
    return url.href;
  }
  async token(platform: SocialPlatform, value: string, refresh = false): Promise<TokenGrant> {
    const cfg = this.settings(platform);
    const params = { [platform === 'douyin' ? 'client_key' : 'app_id']: cfg.clientId,
      [platform === 'douyin' ? 'client_secret' : 'app_secret']: cfg.clientSecret,
      grant_type: refresh ? 'refresh_token' : 'authorization_code', [refresh ? 'refresh_token' : 'code']: value };
    const data = await this.request(platform, platform === 'douyin'
      ? { method: 'POST', url: `https://open.douyin.com/oauth/${refresh ? 'refresh_token' : 'access_token'}/`, data: new URLSearchParams(params).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
      : { method: 'GET', url: `https://open.kuaishou.com/oauth2/${refresh ? 'refresh_token' : 'access_token'}`, params });
    if (typeof data.access_token !== 'string' || !(Number(data.expires_in) > 0) || (!refresh && typeof data.open_id !== 'string')) throw new SocialError('auth', 'TOKEN_INVALID', '平台未返回有效授权凭证');
    return { accessToken: data.access_token, refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
      openId: data.open_id, expiresIn: Number(data.expires_in), refreshExpiresIn: Number(data.refresh_expires_in ?? data.refresh_token_expires_in) || undefined,
      scopes: grantScopes(data.scope ?? data.scopes) };
  }
  async profile(platform: SocialPlatform, grant: TokenGrant) {
    const cfg = this.settings(platform);
    const data = await this.request(platform, platform === 'douyin'
      ? { method: 'POST', url: 'https://open.douyin.com/oauth/userinfo/', data: { access_token: grant.accessToken, open_id: grant.openId } }
      : { method: 'GET', url: 'https://open.kuaishou.com/openapi/user_info', params: { access_token: grant.accessToken, app_id: cfg.clientId } });
    if (data.open_id && data.open_id !== grant.openId) throw new SocialError('auth', 'IDENTITY_MISMATCH', '平台账号身份不一致');
    const profile = platform === 'douyin' ? data : data.user_info;
    const nickname = profile?.nickname ?? profile?.name;
    if (typeof nickname !== 'string' || !nickname) throw new SocialError('auth', 'PROFILE_INVALID', '无法获取账号资料，请确认用户资料权限');
    const avatar = profile.avatar ?? profile.bigHead ?? profile.head;
    return { nickname: nickname.slice(0, 180), avatar: typeof avatar === 'string' && /^https:\/\//.test(avatar) ? avatar : undefined };
  }
  async upload(account: SocialAccount, token: string, media: MediaSnapshot, buffer: Buffer): Promise<string> {
    if (account.platform === 'douyin') {
      const form = new FormData(); form.append('video', buffer, { filename: 'video.mp4', contentType: media.mimeType });
      const result = await this.request('douyin', { method: 'POST', url: 'https://open.douyin.com/api/douyin/v1/video/upload_video/',
        params: { open_id: account.openId }, headers: { 'access-token': token, ...form.getHeaders() }, data: form, timeout: 180000 });
      const videoId = result.video?.video_id;
      if (typeof videoId !== 'string' || !videoId) throw new SocialError('invalid', 'UPLOAD_ID_MISSING', '平台未返回上传标识');
      return videoId;
    }
    const start = await this.request('kuaishou', { method: 'POST', url: 'https://open.kuaishou.com/openapi/photo/start_upload', params: { app_id: account.appId, access_token: token } });
    if (typeof start.upload_token !== 'string' || typeof start.endpoint !== 'string' || !/^[a-z\d.-]+\.(gifshow|kuaishou)\.com$/i.test(start.endpoint)) {
      throw new SocialError('invalid', 'UPLOAD_HOST_INVALID', '平台上传网关不在允许范围内');
    }
    const agent = new Agent({ lookup: ((host: string, options: { all?: boolean }, callback: any) => lookup(host, { all: true }, (err, records) => {
      if (err || !records.length || records.some(r => !publicMediaAddress(r.address))) return callback(new Error('非公网上传地址'));
      options?.all ? callback(null, [records[0]]) : callback(null, records[0].address, records[0].family);
    })) as any });
    // 分片请求均可重做；网关必须支持 HTTPS，不向明文 HTTP 降级。
    const size = 5 * 1024 * 1024, count = Math.ceil(buffer.length / size);
    for (let index = 0; index < count; index++) {
      await this.request('kuaishou', { method: 'POST', url: `https://${start.endpoint}/api/upload/fragment`, httpsAgent: agent,
        params: { upload_token: start.upload_token, fragment_id: index }, data: buffer.subarray(index * size, (index + 1) * size), headers: { 'Content-Type': 'application/octet-stream' }, timeout: 60000 });
    }
    await this.request('kuaishou', { method: 'POST', url: `https://${start.endpoint}/api/upload/complete`, httpsAgent: agent,
      params: { upload_token: start.upload_token, fragment_count: count } });
    return start.upload_token;
  }
  async publish(account: SocialAccount, token: string, uploadId: string, title: string, cover?: Buffer): Promise<RemotePost> {
    let data: any;
    if (account.platform === 'douyin') {
      data = await this.request('douyin', { method: 'POST', url: 'https://open.douyin.com/api/douyin/v1/video/create_video/',
        params: { open_id: account.openId }, headers: { 'access-token': token }, data: { video_id: uploadId, text: title } }, true);
    } else {
      if (!cover) throw new SocialError('invalid', 'COVER_REQUIRED', '快手发布必须选择 JPEG 封面');
      const form = new FormData(); form.append('cover', cover, { filename: 'cover.jpg', contentType: 'image/jpeg' }); form.append('caption', title);
      data = await this.request('kuaishou', { method: 'POST', url: 'https://open.kuaishou.com/openapi/photo/publish',
        params: { app_id: account.appId, access_token: token, upload_token: uploadId }, data: form, headers: form.getHeaders() }, true);
    }
    const remoteId = account.platform === 'douyin' ? data.item_id : data.video_info?.photo_id;
    if (typeof remoteId !== 'string' || !remoteId) throw new SocialError('unknown', 'PUBLISH_ID_MISSING', '平台已响应但未返回作品标识，请核实发布结果');
    return { remoteId };
  }
  async query(account: SocialAccount, token: string, remoteId: string): Promise<RemoteObservation> {
    const business = account.platform === 'douyin' && this.settings('douyin').queryMode === 'business';
    if (business && !token.startsWith('bus_act.')) throw new SocialError('auth', 'BUSINESS_TOKEN_REQUIRED', '经营数据查询必须使用独立经营凭证');
    const data = await this.request(account.platform, account.platform === 'douyin'
      ? { method: 'POST', url: `https://open.douyin.com/${business ? 'api/douyin/v1/video/video_data' : 'video/data'}/`, params: { open_id: account.openId }, headers: { 'access-token': token }, data: { item_ids: [remoteId] } }
      : { method: 'GET', url: 'https://open.kuaishou.com/openapi/photo/info', params: { app_id: account.appId, access_token: token, photo_id: remoteId } });
    const video = account.platform === 'douyin' ? data.list?.find((v: any) => v.item_id === remoteId)
      : data.video_info?.photo_id === remoteId ? data.video_info : undefined;
    const statistics = video?.statistics;
    // 新版经营接口已移除审核/可见性字段。拿到数据只证明账号下存在作品，不能据此宣称公开。
    return { published: account.platform === 'douyin' ? !business && !!video && Number(video.create_time) > 0 : video?.pending === false,
      owned: !!video, message: business && video ? '已同步经营数据；该接口未提供公开可见性证明，请在抖音核对作品状态' : undefined,
      remoteUrl: typeof video?.share_url === 'string' && /^https:\/\//.test(video.share_url) ? video.share_url : undefined,
      metrics: { plays: numberMetric(account.platform === 'douyin' ? statistics?.play_count : video?.view_count),
        likes: numberMetric(account.platform === 'douyin' ? statistics?.digg_count : video?.like_count),
        comments: numberMetric(account.platform === 'douyin' ? statistics?.comment_count : video?.comment_count), shares: numberMetric(statistics?.share_count) } };
  }
  async businessToken(account: SocialAccount, refreshToken?: string): Promise<BusinessGrant> {
    const cfg = this.settings('douyin');
    if (account.platform !== 'douyin' || account.appId !== cfg.clientId || cfg.queryMode !== 'business' || !cfg.businessTokenSecret || !cfg.scopes?.includes('video.data.bind')) {
      throw new SocialError('invalid', 'BUSINESS_NOT_CONFIGURED', '抖音经营数据权限或独立签发密钥尚未配置');
    }
    const result = await this.request('douyin', { method: 'POST', url: `https://open.douyin.com/oauth/${refreshToken ? 'refresh_biz_token' : 'business_token'}/`,
      headers: { 'Content-Type': 'application/json' }, data: { client_key: cfg.clientId, client_secret: cfg.businessTokenSecret,
        ...(refreshToken ? { refresh_token: refreshToken } : { open_id: account.openId, scope: 'video.data.bind' }) } });
    const expiresIn = Number(result.biz_expires_in), refreshExpiresIn = Number(result.biz_refresh_expires_in);
    if (typeof result.biz_token !== 'string' || !result.biz_token.startsWith('bus_act.') || !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresIn > 366 * 86400) {
      throw new SocialError('auth', 'BUSINESS_TOKEN_INVALID', '平台未返回有效经营凭证');
    }
    return { token: result.biz_token, expiresIn, refreshToken: typeof result.biz_refresh_token === 'string' && result.biz_refresh_token ? result.biz_refresh_token : undefined,
      refreshExpiresIn: Number.isFinite(refreshExpiresIn) && refreshExpiresIn > 0 && refreshExpiresIn <= 366 * 86400 ? refreshExpiresIn : undefined };
  }
  async businessScopes(token: string): Promise<string[]> {
    if (!token.startsWith('bus_act.')) throw new SocialError('auth', 'BUSINESS_TOKEN_INVALID', '经营凭证类型无效');
    const result = await this.request('douyin', { method: 'POST', url: 'https://open.douyin.com/oauth/business_scopes/', headers: { 'access-token': token, 'Content-Type': 'application/json' } });
    if (!Array.isArray(result) || result.some(scope => typeof scope !== 'string')) throw new SocialError('auth', 'BUSINESS_SCOPES_INVALID', '平台未返回有效经营授权范围');
    return result;
  }
  private async clientTicket(): Promise<{ token: string; ticket: string }> {
    const cfg = this.settings('douyin'); const key = `social:ticket:${cfg.clientId}`;
    const cached = await this.redis.get(key);
    if (cached) return this.crypto.open(cached, key);
    const token = await this.request('douyin', { method: 'POST', url: 'https://open.douyin.com/oauth/client_token/',
      data: new URLSearchParams({ client_key: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'client_credential' }).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (typeof token.access_token !== 'string') throw new SocialError('invalid', 'CLIENT_TOKEN', '无法获取应用凭证');
    const ticket = await this.request('douyin', { method: 'GET', url: 'https://open.douyin.com/open/getticket/', headers: { 'access-token': token.access_token } });
    if (typeof ticket.ticket !== 'string') throw new SocialError('invalid', 'OPEN_TICKET', '无法获取平台投稿签名票据');
    const value = { token: token.access_token, ticket: ticket.ticket };
    const ttl = Math.max(1, Math.min(Number(token.expires_in) || 60, Number(ticket.expires_in) || 60, 7200) - 300);
    await this.redis.set(key, this.crypto.seal(value, key), 'EX', ttl);
    return value;
  }
  async h5Link(media: MediaSnapshot[], title: string, shareId?: string) {
    const cfg = this.settings('douyin'); const ticket = await this.clientTicket();
    if (!shareId) {
      const response = await this.request('douyin', { method: 'POST', url: 'https://open.douyin.com/share-id/', params: { need_callback: true }, headers: { 'access-token': ticket.token } });
      if (typeof response.share_id !== 'string') throw new SocialError('invalid', 'SHARE_ID', '无法获取投稿追踪标识');
      shareId = response.share_id;
    }
    const nonce = randomBytes(16).toString('hex'), timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHash('md5').update(`nonce_str=${nonce}&ticket=${ticket.ticket}&timestamp=${timestamp}`).digest('hex');
    const params = new URLSearchParams({ share_type: 'h5', client_key: cfg.clientId, nonce_str: nonce, timestamp, signature, title, state: shareId! });
    if (media[0].kind === 'video') { params.set('video_path', media[0].url); params.set('share_to_publish', '1'); }
    else if (media.length > 1) params.set('image_list_path', JSON.stringify(media.map(m => m.url)));
    else params.set('image_path', media[0].url);
    return { url: `snssdk1128://openplatform/share?${params}`, shareId, expiresAt: new Date(Date.now() + 50 * 60000) };
  }
}
