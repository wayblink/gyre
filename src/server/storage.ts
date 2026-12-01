import fs from 'node:fs';
import path from 'node:path';
import { Client as MinioClient } from 'minio';
import { config } from './config.js';

export type StoredFile = {
  storageBackend: 'local' | 'minio';
  storedName: string;
  filePath: string;
};

export type SaveFileOptions = {
  prefix?: string;
  relativeFilePath?: string;
};

export type FileCategory = 'product' | 'source';

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

function normalizePathSegment(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

/** Only a genuinely absent object may be treated as missing; outages must fail the migration. */
export function isMissingObjectError(error: unknown): boolean {
  const err = error as { code?: string; statusCode?: number };
  return err.code === 'ENOENT' || err.code === 'NoSuchKey' || err.code === 'NotFound' || err.statusCode === 404;
}

class LocalStorage {
  init() {
    ensureDir(config.uploadDir);
    ensureDir(config.productFileDir);
  }

  async save(
    category: FileCategory,
    storedName: string,
    buffer: Buffer,
    options: SaveFileOptions = {},
  ): Promise<StoredFile> {
    const baseDir = category === 'product' ? config.productFileDir : config.uploadDir;
    const relativePath = options.relativeFilePath
      ? normalizePathSegment(options.relativeFilePath)
      : [options.prefix, storedName]
          .filter((value): value is string => Boolean(value))
          .map(normalizePathSegment)
          .join('/');
    const filePath = path.join(baseDir, relativePath);
    ensureDir(path.dirname(filePath));
    fs.writeFileSync(filePath, buffer);
    return {
      storageBackend: 'local',
      storedName,
      filePath,
    };
  }

  async read(filePath: string): Promise<Buffer> {
    return fs.readFileSync(filePath);
  }

  async remove(filePath: string): Promise<void> {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }

  async exists(filePath: string): Promise<boolean> {
    return fs.existsSync(filePath);
  }
}

class MinioStorage {
  private readonly client: MinioClient;

  constructor() {
    this.client = new MinioClient({
      endPoint: config.minioEndpoint,
      port: config.minioPort,
      useSSL: config.minioUseSSL,
      accessKey: config.minioAccessKey,
      secretKey: config.minioSecretKey,
    });
  }

  async init() {
    const exists = await this.client.bucketExists(config.minioBucket).catch(() => false);
    if (!exists) {
      await this.client.makeBucket(config.minioBucket);
    }
  }

  async save(
    category: FileCategory,
    storedName: string,
    buffer: Buffer,
    options: SaveFileOptions = {},
  ): Promise<StoredFile> {
    const relativePath = options.relativeFilePath
      ? normalizePathSegment(options.relativeFilePath)
      : [options.prefix, storedName]
          .filter((value): value is string => Boolean(value))
          .map(normalizePathSegment)
          .join('/');
    const objectName = `${category}/${relativePath}`;
    await this.client.putObject(config.minioBucket, objectName, buffer, buffer.length);
    return {
      storageBackend: 'minio',
      storedName,
      filePath: objectName,
    };
  }

  async read(filePath: string): Promise<Buffer> {
    const stream = await this.client.getObject(config.minioBucket, filePath);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  async remove(filePath: string): Promise<void> {
    await this.client.removeObject(config.minioBucket, filePath);
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await this.client.statObject(config.minioBucket, filePath);
      return true;
    } catch (error) {
      if (isMissingObjectError(error)) return false;
      // An unavailable object store is not the same as a missing file. Let the audit fail the boot
      // instead of reporting every object as missing and starting against an unverifiable library.
      throw error;
    }
  }
}

type StorageBackend = LocalStorage | MinioStorage;

class FileStorage {
  private readonly backend: StorageBackend;

  constructor() {
    this.backend = config.storageDriver === 'minio' ? new MinioStorage() : new LocalStorage();
  }

  async init() {
    await this.backend.init();
  }

  async save(
    category: FileCategory,
    storedName: string,
    buffer: Buffer,
    options: SaveFileOptions = {},
  ): Promise<StoredFile> {
    return this.backend.save(category, storedName, buffer, options);
  }

  async read(filePath: string): Promise<Buffer> {
    return this.backend.read(filePath);
  }

  async remove(filePath: string): Promise<void> {
    return this.backend.remove(filePath);
  }

  /**
   * Whether the object is still there. Used by the path audit, which runs on every container start:
   * downloading the whole library to prove readability would make each restart pay for the entire
   * catalogue, so existence is all it checks.
   */
  async exists(filePath: string): Promise<boolean> {
    return this.backend.exists(filePath);
  }
}

export const fileStorage = new FileStorage();
