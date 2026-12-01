import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { APP_CONFIG } from '../config/config.module';
import { AppConfig } from '../config/interfaces/config.interface';

@Injectable()
export class SocialCryptoService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}
  get ready(): boolean { try { this.key(this.config.social?.activeKeyId || ''); return true; } catch { return false; } }
  private key(id: string): Buffer {
    const raw = this.config.social?.encryptionKeys?.[id];
    if (!id || !raw || !/^[A-Za-z0-9_-]+$/.test(id)) throw new ServiceUnavailableException('平台凭证加密密钥未配置');
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32 || key.toString('base64') !== raw) throw new ServiceUnavailableException('平台凭证加密密钥必须为 32 字节 Base64');
    return key;
  }
  seal(value: unknown, context: string): string {
    const id = this.config.social?.activeKeyId || '';
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(id), iv);
    cipher.setAAD(Buffer.from(context));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return [id, iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join('.');
  }
  open<T>(value: string, context: string): T {
    try {
      const [id, iv, tag, body, extra] = value.split('.');
      if (!body || extra) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', this.key(id), Buffer.from(iv, 'base64'));
      decipher.setAAD(Buffer.from(context)); decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8')) as T;
    } catch { throw new ServiceUnavailableException('平台凭证无法解密，请检查密钥版本或重新授权'); }
  }
}
