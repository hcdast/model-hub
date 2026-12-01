import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';

/** Studio writes must use explicit bearer authentication, never ambient access cookies. */
@Injectable()
export class StudioBearerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const authorization = context.switchToHttp().getRequest().headers.authorization;
    if (typeof authorization !== 'string' || !/^Bearer\s+\S+$/i.test(authorization)) throw new UnauthorizedException('需要门户 Bearer 登录凭证');
    return true;
  }
}
