import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { WorkflowRun, WorkflowRunDocument } from '../database/schemas/workflow-run.schema';
import { Workflow, WorkflowDocument } from '../database/schemas/workflow.schema';
import { ShortDramaCandidate, ShortDramaProject } from '../short-drama/drama.schema';
import { SocialPublishTarget } from '../database/schemas/social.schema';

const terminalStatuses = ['succeeded', 'failed', 'cancelled'];
const unreadExpression = {
  $lt: [{ $ifNull: ['$notificationReadAt', new Date(0)] }, '$completedAt'],
};

/** Read persisted execution results so notifications survive process restarts and missed events. */
@Injectable()
export class PortalNotificationService {
  constructor(
    @InjectModel(WorkflowRun.name) private readonly runs: Model<WorkflowRunDocument>,
    @InjectModel(Workflow.name) private readonly workflows: Model<WorkflowDocument>,
    @Optional() @InjectModel(ShortDramaCandidate.name) private readonly drama?: Model<ShortDramaCandidate>,
    @Optional() @InjectModel(ShortDramaProject.name) private readonly projects?: Model<ShortDramaProject>,
    @Optional() @InjectModel(SocialPublishTarget.name) private readonly social?: Model<SocialPublishTarget>,
  ) {}

  private filter(userId: string, unreadOnly = false): FilterQuery<WorkflowRunDocument> {
    return {
      triggerId: userId,
      status: { $in: terminalStatuses },
      completedAt: { $type: 'date' },
      ...(unreadOnly ? { $expr: unreadExpression } : {}),
    };
  }

  async unreadCount(userId: string): Promise<number> {
    const [runs, drama, social] = await Promise.all([
      this.runs.countDocuments(this.filter(userId, true)).exec(),
      this.drama ? this.drama.countDocuments(this.dramaFilter(userId, true)).exec() : 0,
      this.social ? this.social.countDocuments(this.socialFilter(userId, true)).exec() : 0,
    ]);
    return runs + drama + social;
  }
  private socialFilter(ownerId: string, unreadOnly = false) { return { ownerId, status: { $in: ['published', 'unknown', 'needs_auth', 'failed', 'missed', 'awaiting_confirmation'] }, ...(unreadOnly ? { notificationRead: false } : {}) }; }
  private dramaFilter(ownerId: string, unreadOnly = false) { return { ownerId, status: { $in: ['succeeded', 'failed'] }, completedAt: { $type: 'date' }, ...(unreadOnly ? { $expr: unreadExpression } : {}) }; }

  async list(userId: string, page: number, pageSize: number, unreadOnly = false) {
    const filter = this.filter(userId, unreadOnly);
    const dramaFilter = this.dramaFilter(userId, unreadOnly);
    const [runs, workflowTotal, unreadCount, results, dramaTotal, social, socialTotal] = await Promise.all([
      this.runs.find(filter)
        .select('runId workflowId status completedAt notificationReadAt')
        .sort({ completedAt: -1, runId: 1 }).limit(page * pageSize).lean().exec(),
      this.runs.countDocuments(filter).exec(),
      this.unreadCount(userId),
      this.drama && this.projects ? this.drama.find(dramaFilter).select('id projectId kind status completedAt notificationReadAt').sort({ completedAt: -1, id: 1 }).limit(page * pageSize).lean() : [],
      this.drama && this.projects ? this.drama.countDocuments(dramaFilter) : 0,
      this.social ? this.social.find(this.socialFilter(userId, unreadOnly)).select('id title status notificationAt notificationRead').sort({ notificationAt: -1, id: 1 }).limit(page * pageSize).lean() : [],
      this.social ? this.social.countDocuments(this.socialFilter(userId, unreadOnly)) : 0,
    ]);
    // Resolve names only for the final page, not every preceding page in both sources.
    const pageResults = [
      ...runs.map(run => ({ id: run.runId, resourceId: run.workflowId, type: 'workflow_run' as const, status: run.status, createdAt: run.completedAt, read: !!run.notificationReadAt && run.notificationReadAt >= run.completedAt! })),
      ...results.map(result => ({ id: result.id, resourceId: result.projectId, type: 'drama_result' as const, status: result.status, createdAt: result.completedAt, read: !!result.notificationReadAt && result.notificationReadAt >= result.completedAt! })),
      ...social.map(result => ({ id: result.id, resourceId: result.title, type: 'social_publish' as const, status: result.status === 'published' ? 'succeeded' : 'failed', createdAt: result.notificationAt, read: result.notificationRead })),
    ].sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0) || a.id.localeCompare(b.id))
      .slice((page - 1) * pageSize, page * pageSize);
    const workflowIds = [...new Set(pageResults.filter(item => item.type === 'workflow_run').map(item => item.resourceId).filter(id => /^[a-f\d]{24}$/i.test(id)))];
    const projectIds = [...new Set(pageResults.filter(item => item.type === 'drama_result').map(item => item.resourceId))];
    // Only owned, still-existing works get a navigation link.
    const [workflows, projects] = await Promise.all([
      workflowIds.length ? this.workflows.find({
        _id: { $in: workflowIds },
        creatorId: userId,
      }).select('_id name').lean().exec() : [],
      projectIds.length && this.projects ? this.projects.find({ ownerId: userId, id: { $in: projectIds } }).select('id plan.title').lean() : [],
    ]);
    const names = new Map(workflows.map(workflow => [String(workflow._id), workflow.name]));
    const titles = new Map(projects.map(project => [project.id, project.plan.title]));
    const items = pageResults.map(({ resourceId, ...item }) => {
      if (item.type === 'social_publish') return { ...item, workflowName: resourceId, href: '/social?tab=posts' };
      const catalog = item.type === 'workflow_run' ? names : titles;
      return { ...item, workflowName: catalog.get(resourceId) ?? null, href: catalog.has(resourceId) ? `${item.type === 'workflow_run' ? '/workflows' : '/short-dramas'}/${resourceId}` : null };
    });
    return { items, total: workflowTotal + dramaTotal + socialTotal, page, pageSize, unreadCount };
  }

  async markRead(userId: string, runId: string) {
    // Snapshot the completion, not wall time: a subsequent retry's result becomes unread.
    const result = await this.runs.updateOne(
      { ...this.filter(userId), runId },
      [{ $set: { notificationReadAt: '$completedAt' } }],
    ).exec();
    if (!result.matchedCount) {
      const matched = await this.drama?.updateOne({ ...this.dramaFilter(userId), id: runId }, [{ $set: { notificationReadAt: '$completedAt' } }]);
      if (!matched?.matchedCount) {
        const social = await this.social?.updateOne({ ...this.socialFilter(userId), id: runId }, { $set: { notificationRead: true } });
        if (!social?.matchedCount) throw new NotFoundException('Notification not found');
      }
    }
    return { count: await this.unreadCount(userId) };
  }

  async markAllRead(userId: string) {
    const filter = this.filter(userId, true);
    filter.completedAt = { $type: 'date', $lte: new Date() };
    const result = await this.runs.updateMany(filter,
      [{ $set: { notificationReadAt: '$completedAt' } }],
    ).exec();
    const drama = await this.drama?.updateMany({ ...this.dramaFilter(userId, true), completedAt: { $type: 'date', $lte: new Date() } }, [{ $set: { notificationReadAt: '$completedAt' } }]);
    const social = await this.social?.updateMany(this.socialFilter(userId, true), { $set: { notificationRead: true } });
    return { modifiedCount: result.modifiedCount + (drama?.modifiedCount || 0) + (social?.modifiedCount || 0), count: await this.unreadCount(userId) };
  }
}
