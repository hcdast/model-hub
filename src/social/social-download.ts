import { get } from 'https';
import { lookup } from 'dns';
import { isIP } from 'net';
import { publicMediaAddress } from '../short-drama/drama-render.service';

/** 每次跳转都检查存储域名，并将实际连接固定到已验证的公网地址。 */
export async function downloadSocialMedia(raw: string, hosts: string[], maxBytes: number, deadline = Date.now() + 60000, redirects = 0): Promise<Buffer> {
  const url = new URL(raw), address = url.hostname.replace(/[\[\]]/g, '');
  if (deadline <= Date.now() || redirects > 3 || url.protocol !== 'https:' || url.username || url.password || !['', '443'].includes(url.port) ||
    !hosts.includes(url.hostname) || isIP(address) && !publicMediaAddress(address)) throw new Error('素材地址不符合下载要求');
  return new Promise((resolve, reject) => {
    const request = get(url, { timeout: 30000, lookup: ((host: string, options: { all?: boolean }, callback: any) => {
      lookup(host, { all: true }, (error, addresses) => {
        if (error || !addresses.length || addresses.some(a => !publicMediaAddress(a.address))) return callback(new Error('素材地址必须解析为公网地址'));
        options?.all ? callback(null, [addresses[0]]) : callback(null, addresses[0].address, addresses[0].family);
      });
    }) as any }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode || 0) && response.headers.location) {
        response.resume();
        downloadSocialMedia(new URL(response.headers.location, url).href, hosts, maxBytes, deadline, redirects + 1).then(resolve, reject); return;
      }
      if (response.statusCode !== 200 || Number(response.headers['content-length']) > maxBytes) { response.resume(); reject(new Error('素材下载失败或超过大小限制')); return; }
      const chunks: Buffer[] = []; let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size > maxBytes) request.destroy(new Error('素材超过大小限制')); else chunks.push(chunk); });
      response.on('end', () => resolve(Buffer.concat(chunks))); response.on('error', reject);
      response.on('aborted', () => reject(new Error('素材下载中断')));
    });
    const timer = setTimeout(() => request.destroy(new Error('素材下载超时')), Math.max(1, deadline - Date.now()));
    request.once('close', () => clearTimeout(timer));
    request.on('timeout', () => request.destroy(new Error('素材下载超时'))); request.on('error', reject);
  });
}
