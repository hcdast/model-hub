import { MAAS_MODEL_CAPABILITIES } from '../common/constants/maas-model-capabilities';
import { maasModelCapability } from './studio-model-capability';

describe('Studio public MaaS documentation matching', () => {
  const id = Object.keys(MAAS_MODEL_CAPABILITIES.models)[0];
  it('uses the exact configured upstream identity, including aliases with a model default', () => {
    const config = { provider: 'akool-maas', model_id: 'local-alias', params: { model: { default: id } } };
    const before = JSON.stringify(config);
    expect(maasModelCapability(config)).toMatchObject({ modelId: id, syncedAt: MAAS_MODEL_CAPABILITIES.syncedAt });
    expect(maasModelCapability({ provider: 'akool-maas', model_id: id })?.modelId).toBe(id);
    expect(JSON.stringify(config)).toBe(before);
  });
  it('does not infer capabilities for other providers or unknown aliases', () => {
    expect(maasModelCapability({ provider: 'other', model_id: id })).toBeUndefined();
    expect(maasModelCapability({ provider: 'akool-maas', model_id: 'unknown' })).toBeUndefined();
  });
});
