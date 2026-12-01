import { Body, Controller, Get, Patch, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminJwtGuard } from './guards/admin-jwt.guard';
import { PermissionGuard } from './guards/permission.guard';
import { RequirePermissions } from './decorators/require-permissions.decorator';
import { SocialAccountsService } from '../social/social-accounts.service';
import { SocialPublishingService } from '../social/social-publishing.service';
import { SocialControlDto, SocialListDto } from '../social/dto/social.dto';
import { SocialOperationsService } from '../social/social-operations.service';

@ApiTags('管理后台 - 发布中心')
@ApiBearerAuth('AdminJwt')
@Controller('api/v1/admin/social')
@UseGuards(AdminJwtGuard, PermissionGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class AdminSocialController {
  constructor(private readonly accounts: SocialAccountsService, private readonly publishing: SocialPublishingService, private readonly operations: SocialOperationsService) {}
  @Get('readiness') @RequirePermissions('social:read') @ApiOperation({ summary: '只读检查发布环境、灰度范围、监控和平台验收缺口' })
  readiness() { return this.operations.readiness(); }
  @Get() @RequirePermissions('social:read') @ApiOperation({ summary: '查看平台配置状态、队列和发布记录' })
  list(@Query() input: SocialListDto) { return this.publishing.operations(input.page, input.pageSize); }
  @Patch('controls') @RequirePermissions('social:update') @ApiOperation({ summary: '暂停或恢复平台、账号或用户发布' })
  control(@Body() input: SocialControlDto) { return this.accounts.control(input.key, input.paused); }
}
