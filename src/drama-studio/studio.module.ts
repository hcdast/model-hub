import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BullModule } from '@nestjs/bull';
import { DatabaseModule } from '../database/database.module';
import { TaskModule } from '../task/task.module';
import { ProviderModule } from '../provider/provider.module';
import { PortalAuthModule } from '../portal-auth/portal-auth.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { StudioProjectRecord, StudioProjectSchema, StudioRecord, StudioRecordSchema } from './studio.schema';
import { StudioService } from './studio.service';
import { StudioGateway } from './studio.gateway';
import { StudioController } from './studio.controller';
import { StudioRenderService } from './studio.render';
import { StudioBearerGuard } from './studio.guard';
import { AccountPoolModule } from '../provider/account-pool/account-pool.module';
import { StudioReferenceService } from './studio-reference.service';
import { StudioArchiveService } from './studio-archive.service';
@Module({ imports: [DatabaseModule, TaskModule, ProviderModule, PortalAuthModule, WorkflowModule, AccountPoolModule,
  MongooseModule.forFeature([{ name: StudioProjectRecord.name, schema: StudioProjectSchema }, { name: StudioRecord.name, schema: StudioRecordSchema }]),
  BullModule.registerQueue({ name: 'drama-studio-render' }, { name: 'drama-studio-archive' })], controllers: [StudioController], providers: [StudioService, StudioGateway, StudioReferenceService, StudioArchiveService, StudioRenderService, StudioBearerGuard] })
export class DramaStudioModule {}
