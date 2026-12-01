export interface MaasModelCapability {
  modelId: string; name: string; description: string; taskType: string; tags: string[]; sourceUrl: string;
  parameters: { key: string; label: string; type: string; description: string; required: boolean; min?: number; max?: number; max_length?: number; max_files?: number; max_items?: number; options?: (string | number | boolean | null)[] }[];
}
export interface MaasCapabilitySnapshot { sourceUrl: string; syncedAt: string; models: Record<string, MaasModelCapability> }
