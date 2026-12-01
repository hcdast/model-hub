import { StudioGateway } from './studio.gateway';

describe('Studio model availability', () => {
  function fixture() {
    const configs = ['one', 'two'].map(id => ({ _id: id, model_id: id, model_name: id, model_type: 'textGenerate', provider: 'fixture', params: {} }));
    const models = { find: jest.fn(() => ({ sort: () => ({ lean: async () => configs }) })), findOne: jest.fn(() => ({ lean: async () => configs[0] })) };
    const providers = { hasAdapter: jest.fn(() => true) };
    const runtime = { getResolved: jest.fn(async () => ({ enabled: true })) };
    const policy = { filterAllowedModels: jest.fn(async (_owner: string, ids: string[]) => ids), assertNodesAllowed: jest.fn(async () => undefined) };
    const accounts = { refreshPool: jest.fn(async () => undefined), getActiveAccounts: jest.fn(() => [{}]) };
    const references = { prepare: jest.fn(async (_owner: string, url: string) => url), prepareAudio: jest.fn(async () => 'https://assets.example/aligned.wav') };
    const openapi = { voices: jest.fn(async () => ({ items: [], hasMore: false })) };
    const gateway = new StudioGateway(models as any, providers as any, runtime as any, policy as any, {} as any, {} as any, accounts as any, references as any, openapi as any);
    return { gateway, providers, runtime, policy, models, accounts, configs, references, openapi };
  }
  it('checks model access before listing OpenAPI voices and forwards supported filters', async () => {
    const f = fixture();
    await f.gateway.voices('owner', '012345678901234567890123', 2, { name: '旁白', gender: 'Female' });
    expect(f.models.findOne).toHaveBeenCalledWith(expect.objectContaining({ model_type: 'tts', provider: 'akool-openapi', disabled: { $ne: true } }));
    expect(f.openapi.voices).toHaveBeenCalledWith(2, 20, { name: '旁白', gender: 'Female' });
    f.openapi.voices.mockClear(); f.policy.assertNodesAllowed.mockRejectedValue(new Error('Access denied'));
    await expect(f.gateway.voices('owner', '012345678901234567890123')).rejects.toThrow('Access denied');
    expect(f.openapi.voices).not.toHaveBeenCalled();
    await expect(f.gateway.voices('owner', 'invalid')).rejects.toThrow('有效配音模型');
    f.models.findOne.mockReturnValueOnce({ lean: async () => undefined } as any);
    await expect(f.gateway.voices('owner', '012345678901234567890123')).rejects.toThrow('对应配音模型');
  });
  it('reports usable repair channels and preserves infrastructure failures', async () => {
    const f=fixture(); Object.assign(f.configs[0],{tags:['studio:lip-sync'],params:{video_url:{media:{kind:'video'}},audio_url:{media:{kind:'audio'}}}});
    f.models.find.mockReturnValue({lean:async()=>f.configs} as any);
    expect(await f.gateway.repairStatus('owner')).toMatchObject({configured:true,models:['one']});
    f.accounts.getActiveAccounts.mockReturnValue([]);
    expect(await f.gateway.repairStatus('owner')).toMatchObject({configured:false,models:[]});
    f.runtime.getResolved.mockRejectedValue(new Error('runtime unavailable'));
    await expect(f.gateway.repairStatus('owner')).rejects.toThrow('runtime unavailable');
  });
  it('binds aligned dubbing and selects the next supported duration', async () => {
    const f = fixture(); Object.assign(f.configs[0], { model_type: 'imageToVideo', tags: ['studio:speech-drive'], params: { prompt: { type: 'string', required: true }, image: { type: 'string' }, duration: { type: 'number', enum: [5, 10, 15] }, generate_audio: { type: 'boolean' }, audio_url: { type: 'string', media: { kind: 'audio' } } }, unit_price_map: { default: { unit_credit: 1 } } });
    const requests = [{ prompt: '按音频说话', duration: 7, references: ['https://assets.example/frame.jpg'], audioReference: 'https://assets.example/voice.mp3' }];
    const result = await f.gateway.prepare('owner', '012345678901234567890123', 'video', requests);
    expect(result.items[0].input).toMatchObject({ duration: 10, generate_audio: true, audio_url: 'https://assets.example/aligned.wav', image: 'https://assets.example/frame.jpg' });
    expect(f.references.prepareAudio).toHaveBeenCalledWith('owner', 'https://assets.example/voice.mp3', 10, { kind: 'audio' });
    await expect(f.gateway.prepare('owner', '012345678901234567890123', 'video', requests, { generate_audio: false })).rejects.toThrow('开启声音');
    await expect(f.gateway.prepare('owner', '012345678901234567890123', 'video', requests, { audio_url: 'other' })).rejects.toThrow('勿同时手填');
    delete (f.configs[0].params as any).audio_url;
    await expect(f.gateway.prepare('owner', '012345678901234567890123', 'video', requests)).rejects.toThrow('未开放驱动音频');
  });
  it('returns usable text models and resolves each provider once', async () => {
    const f = fixture();
    expect(await f.gateway.catalog('owner')).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'textGenerate', available: true })]));
    expect(f.runtime.getResolved).toHaveBeenCalledTimes(1);
    expect(f.policy.filterAllowedModels).toHaveBeenCalledTimes(1);
    expect(f.policy.assertNodesAllowed).not.toHaveBeenCalled();
    expect(f.accounts.refreshPool).toHaveBeenCalledTimes(1);
  });
  it('reports disabled and unregistered providers without making them selectable', async () => {
    const f = fixture(); f.runtime.getResolved.mockResolvedValue({ enabled: false });
    expect(await f.gateway.catalog('owner')).toEqual(expect.arrayContaining([expect.objectContaining({ available: false, unavailableReason: expect.stringContaining('已停用') })]));
    f.providers.hasAdapter.mockReturnValue(false);
    expect(await f.gateway.catalog('owner')).toEqual(expect.arrayContaining([expect.objectContaining({ available: false, unavailableReason: expect.stringContaining('尚未接入') })]));
  });
  it('does not disclose models denied by account policy', async () => {
    const f = fixture(); f.policy.filterAllowedModels.mockResolvedValue([]);
    expect(await f.gateway.catalog('owner')).toEqual([]);
    expect(f.runtime.getResolved).not.toHaveBeenCalled();
  });
  it('continues to reject paid execution when a visible provider is disabled', async () => {
    const f = fixture(); f.runtime.getResolved.mockResolvedValue({ enabled: false });
    await expect(f.gateway.prepare('owner', '012345678901234567890123', 'text', [{ prompt: '故事' }])).rejects.toThrow('模型供应商未配置或已停用');
  });
  it('propagates infrastructure errors instead of treating them as an empty catalog', async () => {
    const f = fixture(); f.runtime.getResolved.mockRejectedValue(new Error('catalog unavailable'));
    await expect(f.gateway.catalog('owner')).rejects.toThrow('catalog unavailable');
  });
  it('queries only requested types and rejects unknown capabilities', async () => {
    const f = fixture(); await f.gateway.catalog('owner', ['tts']);
    expect(f.models.find).toHaveBeenCalledWith(expect.objectContaining({ model_type: { $in: ['tts'] } }));
    await expect(f.gateway.catalog('owner', ['unknown'])).rejects.toThrow('不支持的模型类型');
  });
  it('does not offer or quote a provider without an active authentication account', async () => {
    const f = fixture(); f.accounts.getActiveAccounts.mockReturnValue([]);
    expect(await f.gateway.catalog('owner')).toEqual(expect.arrayContaining([expect.objectContaining({ available: false, unavailableReason: expect.stringContaining('认证账号') })]));
    await expect(f.gateway.prepare('owner', '012345678901234567890123', 'text', [{ prompt: '故事' }])).rejects.toThrow('认证账号');
  });
});
