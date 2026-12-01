import { modelCover } from './model-cover';
import { maasModelCovers } from '../constants/maas-model-covers';
import { pickModelConfig } from './model-contract';

describe('Model card covers', () => {
  it('uses a configured card cover independently of the publisher icon', () => {
    const config = { model_id: 'kling-4-0/image-to-video', cover_url: '/covers/custom.webp', icon: 'https://cdn.example.com/kling-logo.webp' };
    expect(modelCover(config)).toBe('/covers/custom.webp');
    expect(pickModelConfig(config).cover_url).toBe(config.cover_url);
  });

  it('matches the actual upstream endpoint before the public alias', () => {
    expect(modelCover({ model_id: 'akool/video', params: { model: { default: 'alibaba/wan-3.0/video' } } })).toBe(maasModelCovers['alibaba/wan-3.0/video']);
    expect(modelCover({ model_id: 'wan-3-0-prime/image-to-video', params: { model: { default: 'alibaba/wan-3.0-prime/video' } } })).toBe(maasModelCovers['alibaba/wan-3.0-prime/video']);
  });

  it('supports known normalized IDs without inventing URLs', () => {
    expect(modelCover({ model_id: 'kling-4-0/reference-to-video' })).toBe(maasModelCovers['kwaivgi/kling-v4.0/reference-to-video']);
    expect(modelCover({ model_id: 'seedance-2-5/reference-to-video' })).toBe(maasModelCovers['doubao/seedance-2-5/reference-to-video']);
    expect(modelCover({ model_id: 'nano-banana-pro/edit/image-to-image' })).toBe(maasModelCovers['google/nano-banana-pro/edit']);
    expect(modelCover({ model_id: 'nano-banana-2-1/image-to-image' })).toBe(maasModelCovers['google/nano-banana-2.1/edit']);
    expect(modelCover({ model_id: 'MiniMax-Hailuo-2.3/image-to-video' })).toBe(maasModelCovers['minimax/hailuo-2.3/image-to-video']);
    expect(modelCover({ model_id: 'unknown/model' })).toBeUndefined();
    expect(modelCover({ model_id: '__proto__' })).toBeUndefined();
  });

  it('ignores invalid cover schemes and retains the known model cover', () => {
    expect(modelCover({ model_id: 'google/veo3.1/text-to-video', cover_url: 'javascript:alert(1)' })).toBe(maasModelCovers['google/veo3.1/text-to-video']);
  });
});
