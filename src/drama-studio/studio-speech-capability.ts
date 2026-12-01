/** Configured capability must be semantic: an arbitrary audio input can also be a soundtrack. */
export function speechDriveCapability(c: { model_id?: string; provider?: string; params?: Record<string, any>; tags?: any[] }) {
  if (c.tags?.some(t => t === 'studio:speech-drive' || t?.value === 'studio:speech-drive')) return true;
  // Verified protocol adapters, not a blanket inference from audio_url existence.
  return c.provider === 'akool-maas' && /^wan-2-[56]\/image-to-video$/.test(c.model_id || '');
}

export function lipSyncRepairCapability(c: { params?: Record<string, any>; tags?: any[] }) {
  return !!c.tags?.some(t => t === 'studio:lip-sync' || t?.value === 'studio:lip-sync') && c.params?.video_url?.media?.kind === 'video' && c.params?.audio_url?.media?.kind === 'audio';
}
