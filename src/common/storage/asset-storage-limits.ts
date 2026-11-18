import type { AssetStorageContext } from './asset-storage-path';

export const WORKFLOW_ASSET_MAX_BYTES = 20 * 1024 * 1024;
export const DRAMA_RENDER_MAX_BYTES = 200 * 1024 * 1024;

/** Only server-generated MP4 exports use the larger limit. */
export function assetStorageMaxBytes(context: Pick<AssetStorageContext, 'purpose' | 'contentType'>): number {
  return context?.purpose === 'drama-render' && context.contentType === 'video/mp4'
    ? DRAMA_RENDER_MAX_BYTES : WORKFLOW_ASSET_MAX_BYTES;
}
