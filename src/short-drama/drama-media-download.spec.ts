import * as http from 'http';
import { EventEmitter } from 'events';
import { downloadDramaMedia } from './drama-render.service';

describe('Short drama media download limits', () => {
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
