import * as http from 'http';
import * as dns from 'dns';
import { EventEmitter } from 'events';
import { downloadDramaMedia } from './drama-render.service';

describe('Short drama media download limits', () => {
  it.each([[403, '拒绝访问'], [404, '不存在或链接已过期'], [429, '请求过于频繁'], [503, '暂时不可用']])('reports HTTP %s without misdiagnosing permissions as expiry', async (status, reason) => {
    const get = jest.spyOn(http, 'get').mockImplementation(((_url: URL, _options: unknown, callback: (response: any) => void) => {
      const request = new EventEmitter() as any;
      queueMicrotask(() => { callback({ statusCode: status, resume: () => {}, headers: {} }); request.emit('close'); });
      return request;
    }) as any);
    try {
      await expect(downloadDramaMedia('http://8.8.8.8/video?token=private')).rejects.toThrow(`${reason}`);
      await expect(downloadDramaMedia('http://8.8.8.8/video?token=private')).rejects.toThrow(`HTTP ${status}`);
    } finally { get.mockRestore(); }
  });
  it('pins all public fallback addresses and rejects a mixed private DNS answer', async () => {
    const addresses = [{ address: '8.8.8.8', family: 4 }, { address: '1.1.1.1', family: 4 }];
    const lookup = jest.spyOn(dns, 'lookup').mockImplementation(((_host: string, _options: unknown, callback: any) => callback(null, addresses)) as any);
    const get = jest.spyOn(http, 'get').mockImplementation(((_url: URL, options: any, callback: any) => {
      const request = new EventEmitter() as any;
      request.destroy = (error: Error) => { request.emit('error', error); request.emit('close'); };
      queueMicrotask(() => options.lookup('media.example', { all: true }, (error: Error, resolved: any) => {
        if (error) { request.destroy(error); return; }
        expect(resolved).toEqual(addresses);
        const response = new EventEmitter() as any; response.statusCode = 200; response.headers = {};
        callback(response); response.emit('data', Buffer.from('ok')); response.emit('end'); request.emit('close');
      }));
      return request;
    }) as any);
    try {
      await expect(downloadDramaMedia('http://media.example/video')).resolves.toEqual(Buffer.from('ok'));
      addresses.push({ address: '127.0.0.1', family: 4 });
      await expect(downloadDramaMedia('http://media.example/video')).rejects.toThrow('公网地址');
    } finally { get.mockRestore(); lookup.mockRestore(); }
  });
  it('preserves the selected size limit across redirects and aborts oversized responses', async () => {
    const get = jest.spyOn(http, 'get').mockImplementation(((url: URL, _options: unknown, callback: (response: any) => void) => {
      const request = new EventEmitter() as any;
      request.destroy = (error: Error) => { request.emit('error', error); request.emit('close'); };
      queueMicrotask(() => {
        const response = new EventEmitter() as any;
        response.resume = () => {};
        response.statusCode = url.pathname === '/redirect' ? 302 : 200;
        response.headers = { location: '/media' };
        callback(response);
        if (response.statusCode === 200) response.emit('data', Buffer.alloc(1536));
        response.emit('end'); request.emit('close');
      });
      return request;
    }) as any);
    try {
      await expect(downloadDramaMedia('http://8.8.8.8/redirect', 0, Date.now() + 1000, 1024)).rejects.toThrow('下载限制');
      expect(get).toHaveBeenCalledTimes(2);
      const accepted = await downloadDramaMedia('http://8.8.8.8/redirect', 0, Date.now() + 1000, 2048);
      expect(accepted.length).toBe(1536);
      const ordinary = await downloadDramaMedia('http://8.8.8.8/media');
      expect(ordinary.length).toBe(1536);
    } finally { get.mockRestore(); }
  });
});
