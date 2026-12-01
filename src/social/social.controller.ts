import { BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, RawBodyRequest, Req, Res, UnauthorizedException, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { createHash, timingSafeEqual } from 'crypto';
import { PortalUserId } from '../portal-auth/decorators/portal-user.decorator';
import { SocialAccountsService } from './social-accounts.service';
import { SocialPublishingService } from './social-publishing.service';
import { SocialAuthorizationDto, SocialConfirmDto, SocialDraftDto, SocialListDto, SocialPreflightDto, SocialRemarkDto, SocialResolveDto, SocialUpdateDto } from './dto/social.dto';
import { SOCIAL_PLATFORMS, SocialPlatform } from './social.types';
import { SocialAuthGuard } from './social-auth.guard';

export function socialPlatform(value: string): SocialPlatform {
  if (!SOCIAL_PLATFORMS.includes(value as SocialPlatform)) throw new BadRequestException('不支持的平台');
  return value as SocialPlatform;
}
@ApiTags('发布中心')
@ApiBearerAuth()
@Controller('v1/social')
@UseGuards(SocialAuthGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class SocialController {
  constructor(private readonly accounts: SocialAccountsService, private readonly publishing: SocialPublishingService) {}
  @Get('platforms') @ApiOperation({ summary: '查询平台可用能力' }) platforms() { return this.accounts.platforms(); }
  @Get('accounts') @ApiOperation({ summary: '查询已绑定账号' }) listAccounts(@PortalUserId() owner: string) { return this.accounts.list(owner); }
  @Post('accounts/:platform/authorizations') @ApiOperation({ summary: '发起平台账号授权' })
  async authorize(@PortalUserId() owner: string, @Param('platform') platform: string, @Body() input: SocialAuthorizationDto, @Res({ passthrough: true }) response: Response) {
    const result = await this.accounts.begin(owner, socialPlatform(platform), input.accountId);
    response.cookie(`social_oauth_${result.state}`, result.binding, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600000, path: '/' });
    return { url: result.url };
  }
  @Patch('accounts/:id') updateAccount(@PortalUserId() owner: string, @Param('id') id: string, @Body() input: SocialRemarkDto) { return this.accounts.update(owner, id, input.remark); }
  @Post('accounts/:id/business-connection') connectBusiness(@PortalUserId() owner: string, @Param('id') id: string) { return this.accounts.connectBusiness(owner, id); }
  @Delete('accounts/:id') unbind(@PortalUserId() owner: string, @Param('id') id: string) { return this.accounts.unbind(owner, id); }
  @Post('posts') draft(@PortalUserId() owner: string, @Body() input: SocialDraftDto) { return this.publishing.draft(owner, input.content, input.targets); }
  @Get('posts') list(@PortalUserId() owner: string, @Query() input: SocialListDto) { return this.publishing.list(owner, input.page, input.pageSize); }
  @Get('posts/:id') get(@PortalUserId() owner: string, @Param('id') id: string) { return this.publishing.get(owner, id); }
  @Patch('posts/:id') update(@PortalUserId() owner: string, @Param('id') id: string, @Body() input: SocialUpdateDto) { return this.publishing.update(owner, id, input.revision, input.content, input.targets); }
  @Post('posts/:id/preflight') preflight(@PortalUserId() owner: string, @Param('id') id: string, @Body() input: SocialPreflightDto) { return this.publishing.preflight(owner, id, input.revision, input.targets); }
  @Post('posts/:id/confirm') confirm(@PortalUserId() owner: string, @Param('id') id: string, @Body() input: SocialConfirmDto, @Headers('idempotency-key') key: string) { return this.publishing.confirm(owner, id, input.revision, input.targets, key || ''); }
  @Post('targets/:id/cancel') cancel(@PortalUserId() owner: string, @Param('id') id: string) { return this.publishing.cancel(owner, id); }
  @Post('targets/:id/retry') retry(@PortalUserId() owner: string, @Param('id') id: string) { return this.publishing.retry(owner, id); }
  @Post('targets/:id/resync') resync(@PortalUserId() owner: string, @Param('id') id: string) { return this.publishing.resync(owner, id); }
  @Post('targets/:id/platform-link') link(@PortalUserId() owner: string, @Param('id') id: string) { return this.publishing.link(owner, id); }
  @Post('targets/:id/resolve') resolve(@PortalUserId() owner: string, @Param('id') id: string, @Body() input: SocialResolveDto) { return this.publishing.resolve(owner, id, input.remoteId); }
  @Get('targets/:id/details') details(@PortalUserId() owner: string, @Param('id') id: string) { return this.publishing.details(owner, id); }
  @Get('analytics') analytics(@PortalUserId() owner: string, @Query() input: SocialListDto) { return this.publishing.analytics(owner, input.page, input.pageSize); }
}

@ApiTags('平台回调')
@Controller('v1/social')
export class SocialCallbackController {
  constructor(private readonly accounts: SocialAccountsService, private readonly publishing: SocialPublishingService) {}
  @Get('oauth/:platform/callback')
  async callback(@Param('platform') rawPlatform: string, @Query('state') state: unknown, @Query('code') code: unknown, @Query('error') error: unknown,
    @Req() request: Request, @Res() response: Response) {
    const platform = socialPlatform(rawPlatform);
    const origin = this.accounts.publicUrl();
    const validState = typeof state === 'string' && /^[\w-]{43}$/.test(state);
    const cookieName = validState ? `social_oauth_${state}` : '';
    const cookie = cookieName ? (request.headers.cookie || '').split(';').map(p => p.trim()).find(p => p.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1) : undefined;
    if (cookieName) response.clearCookie(cookieName, { path: '/', secure: true, sameSite: 'lax' });
    try {
      await this.accounts.callback(platform, validState ? state as string : '', cookie, typeof code === 'string' ? code : '', typeof error === 'string' ? error : undefined);
      response.redirect(`${origin}/social?tab=accounts&binding=success`);
    } catch { response.redirect(`${origin}/social?tab=accounts&binding=failed`); }
  }
  @Post('webhooks/douyin') @HttpCode(200)
  async douyin(@Req() request: RawBodyRequest<Request>, @Res() response: Response) {
    const cfg = this.accounts.adapter.settings('douyin');
    const raw = request.rawBody;
    const signature = request.headers['x-douyin-signature'];
    if (!raw || raw.length > 256 * 1024 || typeof signature !== 'string' || !/^[a-f\d]{40}$/i.test(signature)) throw new UnauthorizedException('平台事件签名无效');
    const expected = createHash('sha1').update(cfg.webhookSecret || cfg.clientSecret).update(raw).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) throw new UnauthorizedException('平台事件签名无效');
    const body = request.body;
    if (!body || body.client_key !== cfg.clientId) throw new UnauthorizedException('平台应用不匹配');
    if (body.event === 'verify_webhook') { response.json({ challenge: body.content?.challenge }); return; }
    if (body.event === 'create_video' && typeof body.from_user_id === 'string' && typeof body.content?.share_id === 'string' && typeof body.content.item_id === 'string') {
      const target = await this.publishing.targets.findOne({ platform: 'douyin', shareId: body.content.share_id, status: 'awaiting_confirmation', cancelled: false }).lean();
      if (target) {
        const account = await this.accounts.accounts.findOne({ id: target.accountId, openId: body.from_user_id, appId: cfg.clientId, authVersion: target.authVersion, status: 'active' }).lean();
        if (account) await this.publishing.targets.updateOne({ id: target.id, status: 'awaiting_confirmation', shareId: body.content.share_id, cancelled: false },
          { $set: { status: 'processing', remoteId: body.content.item_id, nextRunAt: new Date(), errorMessage: '' } });
      }
    }
    // 状态条件天然去重；不采信回调声明的公开状态，由查询接口再次核实。
    response.json({ success: true });
  }
}
