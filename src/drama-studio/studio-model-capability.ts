import { MAAS_MODEL_CAPABILITIES } from '../common/constants/maas-model-capabilities';
import type { StudioModel } from './studio.types';

/** Exact upstream identity only. Public docs never replace the deployed request/pricing contract. */
export function maasModelCapability(config: { provider: string; model_id: string; params?: Record<string, any> }): StudioModel['capability'] {
  if (config.provider !== 'akool-maas') return undefined;
  const upstream = typeof config.params?.model?.default === 'string' ? config.params.model.default : config.model_id;
  const profile = MAAS_MODEL_CAPABILITIES.models[upstream];
  if (!profile) return undefined;
  return { ...profile, syncedAt: MAAS_MODEL_CAPABILITIES.syncedAt };
}
