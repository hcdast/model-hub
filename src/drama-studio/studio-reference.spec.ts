import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { probeMedia } from '../metadata/media-input-validator.service';
import { referenceSize, StudioReferenceService } from './studio-reference.service';
import { studioFfmpeg } from './studio-media-tools';

describe('Studio reference image adaptation', () => {
  it('pads short final dubbing with silence without speeding up or cutting speech', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'studio-audio-test-'));
    try {
      const input = join(dir, 'voice.wav'); execFileSync(studioFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', input], { windowsHide: true });
      const upload = jest.fn(async (_owner, file) => { await fs.writeFile(join(dir, 'aligned.wav'), file.buffer); return { url: 'https://assets.example/aligned.wav' }; });
      const service = new StudioReferenceService({ upload, modelInputUrl: async (_owner: string, url: string) => url } as any); (service as any).download = async () => fs.readFile(input);
      await service.prepareAudio('owner', 'https://assets.example/voice', 5, { kind: 'audio', duration: { min: 3, max: 30 } });
      expect(await probeMedia(join(dir, 'aligned.wav'))).toMatchObject({ kind: 'audio', duration: 5 });
      await service.prepareAudio('owner', 'https://assets.example/voice', 5, { kind: 'audio', duration: { min: 3, max: 30 } }); expect(upload).toHaveBeenCalledTimes(1);
      await expect(service.prepareAudio('owner', 'https://assets.example/voice', .5)).rejects.toThrow('目标时长无效');
      await expect(service.prepareAudio('owner', 'https://assets.example/voice', 5, { kind: 'audio', accept: ['audio/mpeg'] })).rejects.toThrow('WAV');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  it('fits a generated 2400px portrait into the next model without cropping or enlargement', () => {
    expect(referenceSize(1200, 2400, { kind: 'image', resolution: { min: 256, max: 2048 } })).toEqual({ width: 1024, height: 2048 });
    expect(referenceSize(512, 768, { kind: 'image', resolution: { max: 2048 } })).toEqual({ width: 512, height: 768 });
  });
  it('respects separate bounds and exclusive limits', () => {
    expect(referenceSize(2400, 1200, { kind: 'image', width: { max: 1000 }, height: { max: 800 } })).toEqual({ width: 1000, height: 500 });
    expect(referenceSize(2000, 2000, { kind: 'image', resolution: { max: 1024, exclusive: true } })).toEqual({ width: 1023, height: 1023 });
  });
  it('rejects incompatible minimum dimensions and aspect ratios instead of cropping', () => {
    expect(() => referenceSize(2400, 100, { kind: 'image', resolution: { min: 256, max: 2048 } })).toThrow('短边');
    expect(() => referenceSize(1200, 2400, { kind: 'image', aspectRatio: { min: .8 }, resolution: { max: 2048 } })).toThrow('宽高比');
  });
  it('creates one correctly sized copy, reuses it for the same owner, and keeps the original URL', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'studio-reference-test-'));
    try {
      const source = join(dir, 'source.png');
      execFileSync(studioFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=1200x2400', '-frames:v', '1', source], { windowsHide: true });
      const buffer = await fs.readFile(source);
      const upload = jest.fn(async (_owner: string, file: { buffer: Buffer }) => { await fs.writeFile(join(dir, 'adapted.png'), file.buffer); return { url: 'https://assets.example/adapted.png' }; });
      const service = new StudioReferenceService({ upload, modelInputUrl: async (_owner: string, url: string) => url } as any);
      const download = jest.fn(async () => buffer); (service as any).download = download;
      const url = 'https://assets.example/original.png', media = { kind: 'image' as const, resolution: { max: 2048 } };
      expect(await Promise.all([service.prepare('owner', url, media), service.prepare('owner', url, media)])).toEqual(['https://assets.example/adapted.png', 'https://assets.example/adapted.png']);
      expect(download).toHaveBeenCalledTimes(1); expect(upload).toHaveBeenCalledTimes(1);
      expect(await probeMedia(join(dir, 'adapted.png'))).toEqual(expect.objectContaining({ kind: 'image', width: 1024, height: 2048 }));
      expect(await service.prepare('owner', url)).toBe(url);
      await service.prepare('another-owner', url, media); expect(upload).toHaveBeenCalledTimes(2);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  it('does not cache a failed source read or disclose its URL', async () => {
    const service = new StudioReferenceService({ modelInputUrl: async (_owner: string, url: string) => url } as any);
    const download = jest.fn(async () => { throw new Error('private signed URL'); }); (service as any).download = download;
    for (let i = 0; i < 2; i++) await expect(service.prepare('owner', 'https://assets.example/source', { kind: 'image', resolution: { max: 2048 } })).rejects.toThrow('参考图适配失败');
    expect(download).toHaveBeenCalledTimes(2);
  });
  it('resolves the authenticated owner read URL before downloading a stored reference', async () => {
    const modelInputUrl = jest.fn(async () => 'https://origin.example/short-lived-read');
    const service = new StudioReferenceService({ modelInputUrl } as any);
    const download = jest.fn(async () => { throw new Error('unavailable'); }); (service as any).download = download;
    await expect(service.prepare('alice', 'https://cdn.example/stored', { kind: 'image', resolution: { max: 2048 } })).rejects.toThrow('参考图适配失败');
    expect(modelInputUrl).toHaveBeenCalledWith('alice', 'https://cdn.example/stored');
    expect(download).toHaveBeenCalledWith('https://origin.example/short-lived-read');
  });
  it('reduces large opaque references when JPEG is accepted and preserves alpha when it is present', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'studio-reference-codec-'));
    try {
      const source = join(dir, 'noise.png');
      execFileSync(studioFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'nullsrc=s=1200x1200,geq=lum=random(1)*255:cb=128:cr=128', '-pix_fmt', 'rgb24', '-frames:v', '1', source], { windowsHide: true });
      const buffer = await fs.readFile(source); expect(buffer.length).toBeGreaterThan(512 * 1024);
      let uploaded: any;
      const service = new StudioReferenceService({ modelInputUrl: async (_owner: string, url: string) => url, upload: async (_owner: string, file: any) => { uploaded = file; await fs.writeFile(join(dir, 'result'), file.buffer); return { url: 'https://assets.example/copy' }; } } as any);
      (service as any).download = async () => buffer;
      const media = { kind: 'image' as const, resolution: { max: 2048 }, accept: ['image/jpeg', 'image/png'] };
      await service.prepare('owner', 'https://assets.example/noise', media);
      expect(uploaded.mimetype).toBe('image/jpeg'); expect(uploaded.buffer.length).toBeLessThan(buffer.length);
      expect(await probeMedia(join(dir, 'result'))).toEqual(expect.objectContaining({ mime: 'image/jpeg', width: 1200, height: 1200 }));
      expect(await service.prepare('owner', 'https://assets.example/png-only', { ...media, accept: ['image/png'] })).toBe('https://assets.example/png-only');
      execFileSync(studioFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red@0.5:s=2400x1200,format=rgba', '-frames:v', '1', join(dir, 'alpha.png')], { windowsHide: true });
      (service as any).download = async () => fs.readFile(join(dir, 'alpha.png'));
      await service.prepare('owner', 'https://assets.example/alpha', media);
      expect(uploaded.mimetype).toBe('image/png'); expect(uploaded.buffer[25]).toBe(6);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});
