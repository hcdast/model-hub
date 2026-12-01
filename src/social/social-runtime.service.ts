import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { SocialPublishingService } from './social-publishing.service';
import { SocialAccountsService } from './social-accounts.service';
import { SocialOperationsService } from './social-operations.service';

@Processor('social-publish')
export class SocialProcessor {
  constructor(private readonly publishing: SocialPublishingService) {}
  @Process({ name: 'execute', concurrency: 1 }) execute(job: Job<{ id: string }>) { return this.publishing.execute(job.data.id); }
}
@Injectable()
export class SocialScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly logger = new Logger(SocialScheduler.name);
  constructor(private readonly publishing: SocialPublishingService, private readonly accounts: SocialAccountsService, private readonly operations: SocialOperationsService) {}
  onModuleInit() { this.timer = setInterval(() => void this.tick(), 15000); this.timer.unref(); void this.tick(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  async tick() {
    if (this.running || !this.accounts.config.social?.enabled) return;
    this.running = true;
    try {
      await this.accounts.lock('scheduler', async () => {
        await this.publishing.dispatch();
        const soon = await this.accounts.accounts.find({ status: 'active', expiresAt: { $lte: new Date(Date.now() + 300000) } }).limit(10).lean();
        for (const account of soon) {
          try { await this.accounts.accessToken(account); } catch { /* 失败在账号状态和发布记录中体现，不输出凭证。 */ }
        }
        await this.operations.schedulerSucceeded();
      });
    } catch { this.logger.warn('发布调度暂未完成，将在下一周期补偿'); }
    finally { this.running = false; }
  }
}
