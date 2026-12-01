import { ArgumentsHost, Body, Catch, Controller, ExceptionFilter, Get, Param, Post, Query, Req, Res, UploadedFile, UseFilters, UseGuards, UseInterceptors, UsePipes, ValidationPipe } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, MaxLength, Min, Max, IsBoolean } from 'class-validator';
import { Type } from 'class-transformer';
import { Request, Response } from 'express';
import { PortalJwtGuard } from '../portal-auth/guards/portal-jwt.guard';
import { StudioDomainError } from './studio.domain';
import { StudioCommand, StudioSettings } from './studio.types';
import { StudioService } from './studio.service';
import { StudioGateway } from './studio.gateway';
import { StudioRenderService } from './studio.render';
import { StudioBearerGuard } from './studio.guard';

class CreateDto { @IsString() @MaxLength(120) title = '未命名短剧'; @IsObject() settings: Partial<StudioSettings> = {} }
class DraftDto extends CreateDto { @IsString() @MaxLength(300000) source!: string }
class RevisionDto { @Type(() => Number) @IsInt() @Min(0) revision!: number }
class CommandsDto extends RevisionDto { @IsArray() @ArrayMaxSize(80) commands!: StudioCommand[] }
class QuoteDto { @IsArray() @ArrayMaxSize(12) @IsUUID('4', { each: true }) nodeIds!: string[]; @IsString() @MaxLength(24) configId!: string; @IsObject() parameters: Record<string, unknown> = {} }
class TextQuoteDto { @IsOptional() @IsUUID() planningId?: string; @IsIn(['idea', 'agent', 'analysis']) mode!: 'idea' | 'agent' | 'analysis'; @IsString() @MaxLength(24) configId!: string; @IsString() @MaxLength(300000) request!: string; @IsObject() settings: Partial<StudioSettings> = {}; @IsOptional() @IsUUID() projectId?: string; @IsOptional() @IsUUID() episodeId?: string; @IsArray() @ArrayMaxSize(50) @IsUUID('4', { each: true }) selected: string[] = []; @IsObject() parameters: Record<string, unknown> = {} }
class AdoptDto extends RevisionDto { @IsUUID() nodeId!: string; @IsUUID() candidateId!: string; @IsBoolean() acceptStale = false }
class AgentDto { @IsUUID() episodeId!: string; @IsArray() @ArrayMaxSize(50) @IsUUID('4', { each: true }) selected: string[] = []; @IsString() @MaxLength(300000) request!: string }
class PlanDto { @IsUUID() planId!: string }
class ApplyDraftDto extends RevisionDto { @IsUUID() draftId!: string }
class ExportDto extends RevisionDto { @IsUUID() episodeId!: string; @IsUUID() requestId!: string; @IsIn(['preview', 'final']) mode: 'preview' | 'final' = 'final' }
class UploadDto extends RevisionDto { @IsUUID() nodeId!: string }
class VoicesQueryDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(1000) page = 1;
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @IsIn(['Male', 'Female']) gender?: string;
  @IsOptional() @IsIn(['Young', 'Middle', 'Elderly']) age?: string;
  @IsOptional() @IsString() @MaxLength(100) style?: string;
  @IsOptional() @IsString() @MaxLength(100) scenario?: string;
}
type PortalRequest = Request & { portalUser: { sub: string } };
const ok = (data: unknown) => ({ code: 0, message: 'Success', data });
@Catch(StudioDomainError)
class StudioErrorFilter implements ExceptionFilter { catch(error: StudioDomainError, host: ArgumentsHost) { host.switchToHttp().getResponse<Response>().status(400).json({ code: 'STUDIO_VALIDATION', message: error.message }); } }
@Controller('v1/drama-studio')
@UseGuards(StudioBearerGuard, PortalJwtGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
@UseFilters(new StudioErrorFilter())
export class StudioController {
  constructor(private readonly studio: StudioService, private readonly gateway: StudioGateway, private readonly render: StudioRenderService) {}
  @Get('models') async models(@Req() r: PortalRequest, @Query('types') types?: string) { return ok(await this.gateway.catalog(r.portalUser.sub, types === undefined ? undefined : types.split(','))); }
  @Get('models/:configId/voices') async voices(@Req() r: PortalRequest, @Param('configId') configId: string, @Query() query: VoicesQueryDto) { const { page, ...filters } = query; return ok(await this.gateway.voices(r.portalUser.sub, configId, page, filters)); }
  @Get('capabilities') async capabilities() { return ok(await this.render.capabilities()); }
  @Get('lip-sync-status') async repairStatus(@Req() r: PortalRequest) { return ok(await this.gateway.repairStatus(r.portalUser.sub)); }
  @Get('projects') async list(@Req() r: PortalRequest) { return ok(await this.studio.list(r.portalUser.sub)); }
  @Post('projects') async create(@Req() r: PortalRequest, @Body() b: CreateDto) { return ok(await this.studio.create(r.portalUser.sub, b.title, b.settings)); }
  @Post('drafts') async draft(@Req() r: PortalRequest, @Body() b: DraftDto) { return ok(await this.studio.draft(r.portalUser.sub, b.source, b.settings, b.title)); }
  @Post('drafts/:id/project') async fromDraft(@Req() r: PortalRequest, @Param('id') id: string) { return ok(await this.studio.createFromDraft(r.portalUser.sub, id)); }
  @Post('text-quotes') async textQuote(@Req() r: PortalRequest, @Body() b: TextQuoteDto) { return ok(await this.studio.textQuote(r.portalUser.sub, b.configId, b.mode, b.request, b.settings, b.projectId, b.episodeId, b.selected, b.parameters, b.planningId)); }
  @Post('quotes/:id/confirm') async confirm(@Req() r: PortalRequest, @Param('id') id: string) { return ok(await this.studio.confirm(r.portalUser.sub, id)); }
  @Get('quotes/:id') async result(@Req() r: PortalRequest, @Param('id') id: string) { return ok(await this.studio.quoteResult(r.portalUser.sub, id)); }
  @Get('projects/:id') async get(@Req() r: PortalRequest, @Param('id') id: string) { return ok(await this.studio.get(r.portalUser.sub, id)); }
  @Post('projects/:id/commands') async commands(@Req() r: PortalRequest, @Param('id') id: string, @Body() b: CommandsDto) { return ok(await this.studio.commands(r.portalUser.sub, id, b.revision, b.commands)); }
  @Post('projects/:id/quotes') async quote(@Req() r: PortalRequest, @Param('id') id: string, @Body() b: QuoteDto) { return ok(await this.studio.quote(r.portalUser.sub, id, b.nodeIds, b.configId, b.parameters)); }
  @Post('projects/:id/adopt') async adopt(@Req() r: PortalRequest, @Param('id') id: string, @Body() b: AdoptDto) { return ok(await this.studio.adopt(r.portalUser.sub, id, b.revision, b.nodeId, b.candidateId, b.acceptStale)); }
  @Post('projects/:id/candidates/:candidateId/cancel') async cancel(@Req() r: PortalRequest, @Param('id') id: string, @Param('candidateId') candidateId: string) { return ok(await this.studio.cancel(r.portalUser.sub, id, candidateId)); }
  @Post('projects/:id/candidates/:candidateId/archive') async archive(@Req() r: PortalRequest, @Param('id') id: string, @Param('candidateId') candidateId: string) { return ok(await this.studio.archiveCandidate(r.portalUser.sub, id, candidateId)); }
  @Get('projects/:id/candidates/:candidateId/media') async media(@Req() r: PortalRequest, @Param('id') id: string, @Param('candidateId') candidateId: string, @Res() response: Response) { const result = await this.studio.media(r.portalUser.sub, id, candidateId); response.set({ 'Content-Type': result.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }).send(result.buffer); }
  @Post('projects/:id/upload') @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 60 * 1024 * 1024 } })) async upload(@Req() r: PortalRequest, @Param('id') id: string, @Body() b: UploadDto, @UploadedFile() file: { buffer: Buffer; mimetype: string; originalname: string }) { return ok(await this.studio.upload(r.portalUser.sub, id, b.revision, b.nodeId, file)); }
  @Post('projects/:id/agent') async agent(@Req() r: PortalRequest, @Param('id') id: string, @Body() b: AgentDto) { return ok(await this.studio.agent(r.portalUser.sub, id, b.episodeId, b.selected, b.request)); }
  @Post('projects/:id/agent/apply') async apply(@Req() r: PortalRequest, @Param('id') id: string, @Body() b: PlanDto) { return ok(await this.studio.executeAgent(r.portalUser.sub, id, b.planId)); }
  @Post('projects/:id/episodes/:episodeId/parse') async parse(@Req() r: PortalRequest, @Param('id') id: string, @Param('episodeId') episodeId: string) { return ok(await this.studio.parseEpisode(r.portalUser.sub, id, episodeId)); }
  @Post('projects/:id/episodes/:episodeId/draft') async applyDraft(@Req() r: PortalRequest, @Param('id') id: string, @Param('episodeId') episodeId: string, @Body() b: ApplyDraftDto) { return ok(await this.studio.applyEpisodeDraft(r.portalUser.sub, id, episodeId, b.revision, b.draftId)); }
  @Post('projects/:id/exports') async startExport(@Req() r: PortalRequest, @Param('id') id: string, @Body() b: ExportDto) { return ok(await this.render.start(r.portalUser.sub, id, b.episodeId, b.revision, b.requestId, b.mode)); }
  @Get('projects/:id/exports') async exports(@Req() r: PortalRequest, @Param('id') id: string) { return ok(await this.render.list(r.portalUser.sub, id)); }
}
