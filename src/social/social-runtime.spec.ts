import { SocialScheduler } from './social-runtime.service';

describe('发布调度成功心跳', () => {
  const dispatch = jest.fn(), accessToken = jest.fn(), heartbeat = jest.fn();
  const accounts = { config: { social: { enabled: true } }, lock: async (_key: string, fn: () => Promise<unknown>) => fn(),
    accounts: { find: () => ({ limit: () => ({ lean: async () => [{ id: 'fixture' }] }) }) }, accessToken };
  let scheduler: SocialScheduler;
  beforeEach(() => {
    jest.resetAllMocks(); accounts.config.social.enabled = true;
    scheduler = new SocialScheduler({ dispatch } as any, accounts as any, { schedulerSucceeded: heartbeat } as any);
    jest.spyOn((scheduler as any).logger, 'warn').mockImplementation(() => undefined);
  });
  it('凭证刷新失败由账号状态反映，完成调度仍可报告成功心跳', async () => {
    accessToken.mockRejectedValue(new Error('fixture')); await scheduler.tick();
    expect(dispatch).toHaveBeenCalledTimes(1); expect(heartbeat).toHaveBeenCalledTimes(1);
  });
  it('投递失败或功能关闭不能伪造成功心跳', async () => {
    dispatch.mockRejectedValue(new Error('fixture')); await scheduler.tick(); expect(heartbeat).not.toHaveBeenCalled();
    accounts.config.social.enabled = false; await scheduler.tick(); expect(dispatch).toHaveBeenCalledTimes(1);
  });
});
