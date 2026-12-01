import { WorkflowPolicyService } from './workflow-policy.service';
import { getRolePermissions } from '../portal-auth/role-permissions.config';
jest.mock('../portal-auth/role-permissions.config', () => ({ getRolePermissions: jest.fn() }));

describe('Studio catalog account permissions', () => {
  it('loads the account once and preserves wildcard restrictions for all models', async () => {
    const find = jest.fn(async () => ({ role: 'test' }));
    const policy = new WorkflowPolicyService({} as any, {} as any, {} as any);
    (policy as any).findPortalUser = find;
    (getRolePermissions as jest.Mock).mockReturnValue({ models: { allowedModels: ['allowed/*', 'exact'] } });
    expect(await policy.filterAllowedModels('owner', ['allowed/image', 'denied/image', 'exact'])).toEqual(['allowed/image', 'exact']);
    expect(find).toHaveBeenCalledTimes(1);
  });
});
