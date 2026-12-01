import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { Request } from 'express';
import { PortalJwtGuard } from '../portal-auth/guards/portal-jwt.guard';

@Injectable()
export class SocialAuthGuard implements CanActivate {
  constructor(private readonly portal: PortalJwtGuard) {}
  async canActivate(context: ExecutionContext) {
    await this.portal.canActivate(context);
    const request = context.switchToHttp().getRequest<Request>();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !/^Bearer \S+$/.test(request.headers.authorization || '')) {
      const cookie = (request.headers.cookie || '').split(';').map(p => p.trim()).find(p => p.startsWith('portal_csrf_token='))?.slice(18);
      const header = request.headers['x-csrf-token'];
      if (!cookie || typeof header !== 'string' || Buffer.byteLength(cookie) !== Buffer.byteLength(header) || !timingSafeEqual(Buffer.from(cookie), Buffer.from(header))) throw new ForbiddenException('请求校验失败，请刷新后重试');
    }
    return true;
  }
}
