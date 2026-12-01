import { maasModelCovers } from '../constants/maas-model-covers';

// Public model IDs may omit the publisher and normalize version punctuation.
// Resolve only unique matches; never infer a cover URL for an unknown model.
const normalize = (id: string) => id.toLowerCase().replace(/\./g, '-').replace(/(^|\/)kling-v(?=\d)/g, '$1kling-').replace(/(^|\/)seedream-v(?=\d)/g, '$1seedream-');
const exact = new Map(Object.entries(maasModelCovers));
const aliases = new Map<string, string | null>();
for (const [id, cover] of Object.entries(maasModelCovers)) {
  const names = [id, ...(id.split('/').length > 2 ? [id.slice(id.indexOf('/') + 1), id.replace('/', '-')] : [])];
  for (const name of names) {
    const variants = [name];
    if (/\/(edit|image-edit|image-to-image)$/.test(name)) variants.push(name.replace(/\/(edit|image-edit|image-to-image)$/, '/image-to-image'), `${name}/image-to-image`);
    for (const key of variants.map(normalize)) {
      aliases.set(key, aliases.has(key) && aliases.get(key) !== cover ? null : cover);
    }
  }
}

export function modelCover(model: { model_id: string; cover_url?: string; params?: Record<string, any> }): string | undefined {
  if (typeof model.cover_url === 'string' && /^(https?:\/\/|\/(?!\/))/.test(model.cover_url.trim())) return model.cover_url.trim();
  const upstream = model.params?.model?.default;
  for (const id of [upstream, model.model_id]) {
    if (typeof id !== 'string') continue;
    const key = id.trim().replace(/^maas\//, '');
    const cover = exact.get(key) || aliases.get(normalize(key));
    if (cover) return cover;
  }
  return undefined;
}
