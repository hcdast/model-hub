import { createHash } from 'crypto';

/** Process-local, owner-scoped LRU of bytes that already passed the public media downloader. */
export class StudioMediaCache {
  private readonly entries = new Map<string, { bytes: Buffer; expiresAt: number }>();
  private size = 0;
  constructor(private readonly maxBytes = 256 * 1024 * 1024, private readonly ttlMs = 30 * 60 * 1000) {}
  async read(ownerId: string, url: string, download: (url: string) => Promise<Buffer>): Promise<Buffer> {
    const now = Date.now();
    for (const [key, value] of this.entries) if (value.expiresAt <= now) this.remove(key);
    const key = createHash('sha256').update(JSON.stringify([ownerId, url])).digest('hex');
    const cached = this.entries.get(key);
    if (cached) { this.entries.delete(key); this.entries.set(key, cached); return cached.bytes; }
    const bytes = await download(url);
    if (bytes.length <= this.maxBytes) {
      while (this.size + bytes.length > this.maxBytes) this.remove(this.entries.keys().next().value!);
      this.entries.set(key, { bytes, expiresAt: Date.now() + this.ttlMs }); this.size += bytes.length;
    }
    return bytes;
  }
  private remove(key: string) { const value = this.entries.get(key); if (value) { this.size -= value.bytes.length; this.entries.delete(key); } }
}
