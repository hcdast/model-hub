import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo, Socket } from 'net';
import { AppConfig, WorkflowAssetMinioConfig } from '../../config/interfaces/config.interface';
import { S3WorkflowAssetStorageService } from '../s3-workflow-asset-storage.service';
import { WORKFLOW_ASSET_MAX_BYTES } from '../../common/storage/asset-storage-limits';
import { buildAssetStorageKey } from '../../common/storage/asset-storage-path';

const accessName = 'WORKFLOW_ASSET_MINIO_ACCESS_KEY_ID';
const secretName = 'WORKFLOW_ASSET_MINIO_SECRET_ACCESS_KEY';
const capsuleAccessName = 'WORKFLOW_ASSET_DATACAPSULE_ACCESS_KEY_ID';
const capsuleSecretName = 'WORKFLOW_ASSET_DATACAPSULE_SECRET_ACCESS_KEY';
const credentialNames = [accessName, secretName, capsuleAccessName, capsuleSecretName];
const providers = ['minio', 'datacapsule', 'qiniu'] as const;
const ownerKey = createHash('sha256').update('private-owner').digest('hex');
const context = () => ({ assetId: randomUUID(), ownerKey, fileExt: 'txt', contentType: 'text/plain' });
const valid: WorkflowAssetMinioConfig = {
  endPoint: '127.0.0.1', port: 9000, useSSL: false, bucket: 'modelhub', region: 'us-east-1',
  accessKeyId: 'test-access-key', secretAccessKey: 'test-secret-key',
  publicBaseUrl: 'https://cdn.example.com/modelhub/', allowInsecureHttp: true, uploadTimeoutMs: 1000,
};
const create = (minio: unknown = valid) => new S3WorkflowAssetStorageService({ workflowAssetStorage: { provider: 'minio', minio } } as AppConfig);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('S3WorkflowAssetStorageService configuration', () => {
  it('signs only matching stored objects for HTTPS model reads without changing the public URL', async () => {
    const service = create({ ...valid, endPoint: 's3.example.com', port: 443, useSSL: true });
    const c = context(), publicUrl = `https://cdn.example.com/modelhub/${buildAssetStorageKey(undefined, c)}`;
    const signed = new URL(await service.modelInputUrl(c, publicUrl));
    expect(signed.protocol).toBe('https:'); expect(signed.hostname).toBe('s3.example.com');
    expect(signed.searchParams.get('X-Amz-Expires')).toBe('7200');
    expect(await service.modelInputUrl(c, 'https://other.example/file')).toBe('https://other.example/file');
    expect(await create().modelInputUrl(c, publicUrl)).toBe(publicUrl);
  });
  const saved = credentialNames.map(name => process.env[name]);
  afterEach(() => {
    credentialNames.forEach((name, index) => {
      if (saved[index] === undefined) delete process.env[name]; else process.env[name] = saved[index];
    });
  });

  it('does not require MinIO configuration or secrets for the legacy provider', () => {
    expect(new S3WorkflowAssetStorageService({} as AppConfig).enabled).toBe(false);
    expect(new S3WorkflowAssetStorageService({ workflowAssetStorage: { provider: 'storagesvc', minio: null } } as unknown as AppConfig).enabled).toBe(false);
  });
  it.each([null, {}, { provider: 'unknown' }])('rejects explicit invalid providers: %j', value => {
    expect(() => new S3WorkflowAssetStorageService({ workflowAssetStorage: value } as AppConfig)).toThrow('workflowAssetStorage.provider');
  });
  it('requires configuration and nonblank credentials only when enabled', () => {
    expect(() => create(null)).toThrow('workflowAssetStorage.minio');
    expect(create().enabled).toBe(true);
  });
  it.each(providers)('only reads the selected %s configuration and credentials', provider => {
    const storage = { provider, [provider]: valid };
    for (const inactive of providers.filter(value => value !== provider)) {
      Object.defineProperty(storage, inactive, { get: () => { throw new Error('Inactive configuration was read'); } });
    }
    const service = new S3WorkflowAssetStorageService({ workflowAssetStorage: storage } as unknown as AppConfig);
    expect(service.enabled).toBe(true);
    expect(service.provider).toBe(provider);
  });
  it.each(providers)('does not fall back from %s to another provider configuration or credentials', provider => {
    for (const inactive of providers.filter(value => value !== provider)) {
      expect(() => new S3WorkflowAssetStorageService({ workflowAssetStorage: { provider, [inactive]: valid } } as unknown as AppConfig))
        .toThrow(`workflowAssetStorage.${provider}`);
      for (const field of ['accessKeyId', 'secretAccessKey']) {
        expect(() => new S3WorkflowAssetStorageService({ workflowAssetStorage: {
          provider, [inactive]: valid, [provider]: { ...valid, [field]: undefined },
        } } as unknown as AppConfig)).toThrow(`workflowAssetStorage.${provider}.${field}`);
      }
    }
  });
  it.each(providers)('does not use legacy environment credentials for %s', provider => {
    credentialNames.forEach(name => { process.env[name] = 'legacy-env-value'; });
    for (const field of ['accessKeyId', 'secretAccessKey']) {
      expect(() => new S3WorkflowAssetStorageService({ workflowAssetStorage: {
        provider, [provider]: { ...valid, [field]: undefined },
      } } as unknown as AppConfig)).toThrow(`workflowAssetStorage.${provider}.${field}`);
    }
  });
  it.each(['datacapsule', 'qiniu'] as const)('identifies invalid %s fields without reporting secrets', provider => {
    expect(() => new S3WorkflowAssetStorageService({ workflowAssetStorage: {
      provider, [provider]: { ...valid, endPoint: 'https://secret.invalid' },
    } } as unknown as AppConfig)).toThrow(new Error(`Invalid workflowAssetStorage.${provider}.endPoint`));
  });
  it.each([
    ['endPoint', 'http://secret.example.com'], ['endPoint', 'host:9000'], ['endPoint', 'a/path'], ['endPoint', ''],
    ['port', '9000'], ['port', 0], ['port', 65536], ['port', 1.5], ['useSSL', 'false'],
    ['bucket', 'UPPER'], ['bucket', 'ab'], ['bucket', 'a..b'], ['bucket', '127.0.0.1'],
    ['region', ''], ['region', 'with space'], ['pathPrefix', '../private'], ['pathPrefix', 'a//b'],
    ['accessKeyId', undefined], ['accessKeyId', null], ['accessKeyId', ''], ['accessKeyId', '  '], ['accessKeyId', 123],
    ['secretAccessKey', undefined], ['secretAccessKey', null], ['secretAccessKey', ''], ['secretAccessKey', '  '], ['secretAccessKey', 123],
    ['pathPrefix', '/assets'], ['pathPrefix', 'a\\b'], ['pathPrefix', 'a/%2f'], ['pathPrefix', ''],
    ['uploadTimeoutMs', 999], ['uploadTimeoutMs', 300001], ['uploadTimeoutMs', '1000'],
    ['uploadTimeoutMs', null], ['pathPrefix', null],
    ['publicBaseUrl', 'https://localhost/'], ['publicBaseUrl', 'https://127.0.0.1/'],
    ['publicBaseUrl', 'https://192.168.1.1/'], ['publicBaseUrl', 'https://host.local/'],
    ['publicBaseUrl', 'ftp://secret.example.com'], ['publicBaseUrl', 'https://user:secret@example.com'],
    ['publicBaseUrl', 'https://example.com/?token=secret'], ['publicBaseUrl', 'https://example.com/#secret'],
    ['publicBaseUrl', 'https://example.com/%2e%2e/private'], ['publicBaseUrl', 'https://example.com/a%2fb'],
    ['publicBaseUrl', 'https://example.com/a\\b'], ['allowInsecureHttp', 'true'],
  ])('rejects invalid %s without echoing its value', (field, value) => {
    expect(() => create({ ...valid, [field]: value })).toThrow(`workflowAssetStorage.minio.${field}`);
  });
  it('requires explicit HTTP permission for upload and public reads independently', () => {
    expect(() => create({ ...valid, allowInsecureHttp: undefined })).toThrow('allowInsecureHttp');
    expect(() => create({ ...valid, useSSL: true, publicBaseUrl: 'http://cdn.example.com', allowInsecureHttp: false })).toThrow('allowInsecureHttp');
    expect(create({ ...valid, useSSL: true, allowInsecureHttp: undefined }).enabled).toBe(true);
  });
  it.each(providers)('explains the HTTP boundary for %s without exposing configuration values', provider => {
    const build = (patch: Partial<WorkflowAssetMinioConfig>) => new S3WorkflowAssetStorageService({ workflowAssetStorage: {
      provider, [provider]: { ...valid, useSSL: true, allowInsecureHttp: undefined, publicBaseUrl: 'http://private-cdn.example.com', ...patch },
    } } as unknown as AppConfig);
    let message = '';
    try { build({}); } catch (error) { message = (error as Error).message; }
    expect(message).toContain(`Invalid workflowAssetStorage.${provider}.allowInsecureHttp`);
    expect(message).toContain('publicBaseUrl uses HTTP');
    expect(message).toContain('valid certificate');
    expect(message).toContain('Upload useSSL does not control publicBaseUrl');
    expect(message).not.toMatch(/private-cdn|test-access-key|test-secret-key|useSSL=false/);
    expect(() => build({ useSSL: false, publicBaseUrl: 'https://cdn.example.com' })).toThrow('useSSL=false');
    expect(build({ allowInsecureHttp: true }).enabled).toBe(true);
  });
});

describe.each(providers)('%s real SDK transport', provider => {
  const create = (config: WorkflowAssetMinioConfig = valid) => new S3WorkflowAssetStorageService({ workflowAssetStorage: {
    provider,
    minio: config,
    datacapsule: { ...config, accessKeyId: 'capsule-access-key', secretAccessKey: 'capsule-secret-key' },
    qiniu: { ...config, accessKeyId: 'qiniu-access-key', secretAccessKey: 'qiniu-secret-key' },
  } } as AppConfig);
  let server: Server;
  let sockets: Set<Socket>;
  let port: number;
  let handler: (req: IncomingMessage, res: ServerResponse) => void;
  let logError: jest.SpyInstance;
  beforeEach(async () => {
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    sockets = new Set();
    handler = (_req, res) => { res.writeHead(200, { ETag: '"etag"' }); res.end(); };
    server = createServer((req, res) => handler(req, res));
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    logError.mockRestore();
    sockets.forEach(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });

  it('uploads a >20 MiB render over the real SDK transport without relaxing ordinary uploads', async () => {
    const requests: Array<{ size: number; mime?: string; path?: string }> = [];
    handler = (req, res) => {
      let size = 0;
      req.on('data', chunk => { size += chunk.length; });
      req.on('end', () => { requests.push({ size, mime: req.headers['content-type'], path: req.url }); res.writeHead(200, { ETag: '"render-etag"' }); res.end(); });
    };
    const service = create({ ...valid, port, uploadTimeoutMs: 10000 });
    const buffer = Buffer.alloc(WORKFLOW_ASSET_MAX_BYTES + 1); buffer.write('ftyp', 4, 'ascii');
    const render = { ...context(), purpose: 'drama-render' as const, contentType: 'video/mp4', fileExt: 'mp4' };
    await expect(service.upload(buffer, { ...render, purpose: 'drama-upload' })).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.upload(buffer, { ...render, contentType: 'image/png', fileExt: 'png' })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(requests).toHaveLength(0);
    await expect(service.upload(buffer, render)).resolves.toContain('/short-drama/renders/video/');
    expect(requests).toEqual([{ size: buffer.length, mime: 'video/mp4', path: expect.stringContaining('/short-drama/renders/video/') }]);
  });

  it('writes exact bytes, length and MIME with isolated hashed keys and stable URLs', async () => {
    const requests: { method?: string; path?: string; headers: IncomingMessage['headers']; body: Buffer }[] = [];
    handler = (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        requests.push({ method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
        res.writeHead(200, { ETag: '"etag"' }); res.end();
      });
    };
    const region = provider === 'qiniu' ? 'cn-east-1' : valid.region;
    const service = create({ ...valid, port, region, pathPrefix: 'workflow-assets/nested', publicBaseUrl: 'https://cdn.example.com/素材///' });
    const body = Buffer.from('你好\u0000\xff');
    const first = context();
    const second = { ...context(), ownerKey: createHash('sha256').update('second-owner').digest('hex') };
    const urls = await Promise.all([service.upload(body, first), service.upload(body, second)]);
    expect(new Set(urls).size).toBe(2);
    for (const [index, item] of [first, second].entries()) {
      const key = `modelhub/workflow-assets/nested/workflow/uploads/text/${item.ownerKey}/${item.assetId}.txt`;
      expect(urls[index]).toBe(`https://cdn.example.com/%E7%B4%A0%E6%9D%90/${key}`);
      const request = requests.find(value => value.path === `/modelhub/${key}`)!;
      expect(request.method).toBe('PUT');
      expect(request.headers['content-length']).toBe(String(body.length));
      expect(request.headers['content-type']).toBe('text/plain');
      const accessKey = { minio: 'test-access-key', datacapsule: 'capsule-access-key', qiniu: 'qiniu-access-key' }[provider];
      expect(request.headers.authorization).toContain(`Credential=${accessKey}/`);
      expect(request.headers.authorization).toContain(`/${region}/s3/aws4_request`);
      expect(request.body).toEqual(body);
      expect(request.path).not.toContain('private-owner');
    }
    expect(requests).toHaveLength(2);
    service.logMetadataFailure(first);
    expect(logError.mock.calls).toEqual([[{
      category: 'metadata_failure', assetId: first.assetId,
      objectKey: `modelhub/workflow-assets/nested/workflow/uploads/text/${first.ownerKey}/${first.assetId}.txt`,
    }]]);
    expect(JSON.stringify(logError.mock.calls)).not.toMatch(/private-owner|test-secret-key|test-access-key|capsule-secret-key|capsule-access-key|qiniu-secret-key|qiniu-access-key|Authorization/);
  });

  it('discovers region only when omitted and writes without bucket mutation', async () => {
    const methods: string[] = [];
    handler = (req, res) => {
      methods.push(`${req.method} ${req.url}`);
      if (req.method === 'GET') res.end('<LocationConstraint>eu-west-1</LocationConstraint>');
      else { res.writeHead(200, { ETag: '"etag"' }); res.end(); }
    };
    await create({ ...valid, port, region: undefined }).upload(Buffer.from('hello'), context());
    expect(methods).toHaveLength(2);
    expect(methods[0]).toBe('GET /modelhub?location');
    expect(methods[1]).toMatch(/^PUT \/modelhub\/modelhub\/workflow\/uploads\/text\//);
  });

  it.each([undefined, 'workflow-assets', 'modelhub'])('keeps new uploads under modelhub for prefix %s', async pathPrefix => {
    const paths: string[] = [];
    handler = (req, res) => { paths.push(req.url!); req.resume(); res.writeHead(200, { ETag: '"etag"' }); res.end(); };
    const service = create({ ...valid, port, pathPrefix, publicBaseUrl: 'https://cdn.example.com' });
    const item = context();
    const key = `modelhub/workflow/uploads/text/${item.ownerKey}/${item.assetId}.txt`;
    await expect(service.upload(Buffer.from('hello'), item)).resolves.toBe(`https://cdn.example.com/${key}`);
    expect(paths).toEqual([`/modelhub/${key}`]);
  });

  it.each([
    ['output-text', 'workflow/outputs', 'application/json', 'text', 'json'],
    ['drama-upload', 'short-drama/uploads', 'image/png', 'image', 'png'],
    ['drama-archive', 'short-drama/archives', 'audio/mpeg', 'audio', 'mp3'],
    ['drama-render', 'short-drama/renders', 'video/mp4', 'video', 'mp4'],
  ] as const)('writes %s into its feature and media folder and logs the same key', async (purpose, folder, contentType, kind, fileExt) => {
    const paths: string[] = [];
    handler = (req, res) => { paths.push(req.url!); req.resume(); res.writeHead(200, { ETag: '"etag"' }); res.end(); };
    const service = create({ ...valid, port, publicBaseUrl: 'https://cdn.example.com' });
    const item = { ...context(), purpose, contentType, fileExt };
    const key = `modelhub/${folder}/${kind}/${item.ownerKey}/${item.assetId}.${fileExt}`;
    await expect(service.upload(Buffer.from('media'), item)).resolves.toBe(`https://cdn.example.com/${key}`);
    expect(paths).toEqual([`/modelhub/${key}`]);
    service.logMetadataFailure(item);
    expect(logError).toHaveBeenCalledWith({ category: 'metadata_failure', assetId: item.assetId, objectKey: key });
  });

  it.each([403, 404, 503])('sanitizes HTTP %i and does not retry or write/delete other objects', async status => {
    let calls = 0;
    handler = (_req, res) => {
      calls++;
      res.writeHead(status, { 'Content-Type': 'application/xml' });
      res.end('<Error><Code>AccessDenied</Code><Message>test-secret-key test-access-key capsule-secret-key capsule-access-key qiniu-secret-key qiniu-access-key Authorization secret-token</Message></Error>');
    };
    const item = context();
    const failure = await create({ ...valid, port }).upload(Buffer.from('hello'), item).catch(error => error);
    expect(failure).toBeInstanceOf(ServiceUnavailableException);
    expect(failure.getStatus()).toBe(503);
    expect(JSON.stringify(failure)).not.toMatch(/test-secret-key|test-access-key|capsule-secret-key|capsule-access-key|qiniu-secret-key|qiniu-access-key|secret-token|Authorization/);
    expect(failure.message).toBe('Workflow asset storage unavailable');
    expect(logError.mock.calls).toEqual([[{ category: 'storage_failure', assetId: item.assetId }]]);
    expect(JSON.stringify(logError.mock.calls)).not.toMatch(/test-secret-key|test-access-key|capsule-secret-key|capsule-access-key|qiniu-secret-key|qiniu-access-key|secret-token|Authorization/);
    await sleep(1100);
    expect(calls).toBe(1);
  });

  it('aborts a stalled response while a concurrent upload on the same client succeeds', async () => {
    const slow = context();
    let closed!: () => void;
    let received!: () => void;
    const responseClosed = new Promise<void>(resolve => { closed = resolve; });
    const responseReceived = new Promise<void>(resolve => { received = resolve; });
    let calls = 0;
    handler = (req, res) => {
      calls++;
      req.resume();
      if (req.url!.includes(slow.assetId)) {
        res.writeHead(200, { ETag: '"etag"' }); res.write('unfinished');
        res.on('close', closed); received();
      } else { res.writeHead(200, { ETag: '"etag"' }); res.end(); }
    };
    const service = create({ ...valid, port });
    const failure = service.upload(Buffer.from('slow'), slow).catch(error => error);
    await responseReceived;
    await expect(service.upload(Buffer.from('fast'), context())).resolves.toMatch(/^https:\/\//);
    expect(await failure).toBeInstanceOf(ServiceUnavailableException);
    expect(logError.mock.calls).toEqual([[{ category: 'timeout', assetId: slow.assetId }]]);
    await responseClosed;
    await sleep(100);
    expect(calls).toBe(2);
  });

  it('aborts stalled region discovery without sending a PUT after deadline', async () => {
    let calls = 0;
    let closed!: () => void;
    const socketClosed = new Promise<void>(resolve => { closed = resolve; });
    handler = (req, _res) => { calls++; req.socket.once('close', closed); };
    const item = context();
    const failure = await create({ ...valid, port, region: undefined }).upload(Buffer.from('hello'), item).catch(error => error);
    expect(failure).toBeInstanceOf(ServiceUnavailableException);
    expect(failure.message).toBe('Workflow asset storage unavailable');
    expect(logError.mock.calls).toEqual([[{ category: 'timeout', assetId: item.assetId }]]);
    await socketClosed;
    await sleep(100);
    expect(calls).toBe(1);
  });

  it('rejects unsafe keys before any request', async () => {
    let calls = 0;
    handler = (_req, res) => { calls++; res.end(); };
    const service = create({ ...valid, port });
    for (const patch of [{ assetId: '../escape' }, { ownerKey: 'raw-owner' }, { fileExt: '../txt' }, { contentType: 'text/plain\r\nsecret' }, { purpose: '../escape' as any }, { purpose: 'toString' as any }]) {
      await expect(service.upload(Buffer.from('hello'), { ...context(), ...patch })).rejects.toBeInstanceOf(ServiceUnavailableException);
      if (!('contentType' in patch)) service.logMetadataFailure({ ...context(), ...patch });
    }
    expect(calls).toBe(0);
    expect(logError).not.toHaveBeenCalled();
  });
});
