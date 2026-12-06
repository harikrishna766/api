import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { config } from '../config/environment';

export interface SaveFileInput {
  buffer: Buffer;
  /** Sub-folder / key prefix, e.g. "logos". */
  folder: string;
  /** Without the dot, e.g. "png". */
  extension: string;
  contentType: string;
}

export interface StoredFile {
  /** Storage key saved in the DB, e.g. "logos/<uuid>.png". Becomes the S3 object key later. */
  key: string;
  url: string;
}

/** Storage abstraction: swap LocalFileStorage for an S3 implementation without touching callers. */
export interface FileStorage {
  save(input: SaveFileInput): Promise<StoredFile>;
  delete(key: string): Promise<void>;
  getUrl(key: string): string;
}

const SAFE_SEGMENT = /^[a-z0-9_-]+$/i;

class LocalFileStorage implements FileStorage {
  constructor(
    private readonly rootDir: string,
    private readonly publicBaseUrl: string,
  ) {}

  async save({ buffer, folder, extension }: SaveFileInput): Promise<StoredFile> {
    if (!SAFE_SEGMENT.test(folder) || !SAFE_SEGMENT.test(extension)) {
      throw new Error('Invalid storage folder or extension');
    }
    const key = `${folder}/${randomUUID()}.${extension.toLowerCase()}`;
    const target = this.resolve(key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, buffer, { flag: 'wx' });
    return { key, url: this.getUrl(key) };
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.resolve(key), { force: true });
  }

  getUrl(key: string): string {
    return `${this.publicBaseUrl}/uploads/${key}`;
  }

  private resolve(key: string): string {
    const target = path.resolve(this.rootDir, key);
    if (!target.startsWith(this.rootDir + path.sep)) throw new Error('Invalid storage key');
    return target;
  }
}

export const fileStorage: FileStorage = new LocalFileStorage(config.upload.dir, config.upload.publicBaseUrl);
