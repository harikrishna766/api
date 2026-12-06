/* eslint-disable no-console */
import fs from 'fs';
import path from 'path';
import { inspect } from 'util';
import { config } from '../config/environment';

type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';
type LogFile = 'info' | 'error';

/**
 * Daily log files in `config.log.dir`:
 *   error-YYYY-MM-DD.log  ERROR lines
 *   info-YYYY-MM-DD.log   INFO and WARN lines
 * DEBUG (e.g. SQL in development) goes to the console only.
 * Files older than `config.log.retentionDays` days are deleted on startup and then every hour.
 */
const LOG_FILE_PATTERN = /^(info|error)-(\d{4})-(\d{2})-(\d{2})\.log$/;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

const pad = (n: number): string => n.toString().padStart(2, '0');

/** Server-local calendar date, so a "day" matches the server's clock. */
const dateStamp = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const formatMeta = (meta: unknown): string => {
  if (meta instanceof Error) return meta.stack ?? `${meta.name}: ${meta.message}`;
  if (typeof meta === 'string') return meta;
  return inspect(meta, { depth: 5, breakLength: Infinity, colors: false });
};

let dirReady = false;
let fileWriteFailed = false;

const ensureDir = (): void => {
  if (dirReady) return;
  fs.mkdirSync(config.log.dir, { recursive: true });
  dirReady = true;
};

/**
 * Synchronous append: a line logged right before `process.exit()` (crash, failed startup)
 * still reaches the disk. Log volume here is low, so the blocking cost is negligible.
 */
const writeToFile = (file: LogFile, line: string): void => {
  if (!config.log.toFile) return;
  try {
    ensureDir();
    fs.appendFileSync(path.join(config.log.dir, `${file}-${dateStamp(new Date())}.log`), `${line}\n`);
    fileWriteFailed = false;
  } catch (error) {
    dirReady = false; // the folder may have been removed; recreate it on the next write
    if (!fileWriteFailed) {
      fileWriteFailed = true; // report once, not on every line
      console.error(`[logger] Could not write to log file in ${config.log.dir}`, error);
    }
  }
};

/** Deletes info/error log files whose date is older than the retention window (today counts as day 1). */
export const cleanupOldLogs = (now = new Date()): void => {
  if (!config.log.toFile) return;
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (config.log.retentionDays - 1));
  let entries: string[];
  try {
    entries = fs.readdirSync(config.log.dir);
  } catch {
    return; // folder not created yet: nothing to clean
  }
  for (const name of entries) {
    const match = LOG_FILE_PATTERN.exec(name);
    if (!match) continue;
    const fileDate = new Date(Number(match[2]), Number(match[3]) - 1, Number(match[4]));
    if (fileDate >= cutoff) continue;
    try {
      fs.unlinkSync(path.join(config.log.dir, name));
      write('INFO', `Deleted old log file ${name}`);
    } catch (error) {
      console.error(`[logger] Could not delete old log file ${name}`, error);
    }
  }
};

const write = (level: LogLevel, message: string, meta?: unknown): void => {
  const line = `[${new Date().toISOString()}] [${level}] ${message}`;
  const out = level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log;
  if (meta === undefined) out(line);
  else out(line, meta);

  if (level === 'DEBUG') return;
  const fileLine = meta === undefined ? line : `${line} ${formatMeta(meta)}`;
  writeToFile(level === 'ERROR' ? 'error' : 'info', fileLine);
};

export const logger = {
  info: (message: string, meta?: unknown): void => write('INFO', message, meta),
  warn: (message: string, meta?: unknown): void => write('WARN', message, meta),
  error: (message: string, meta?: unknown): void => write('ERROR', message, meta),
  debug: (message: string, meta?: unknown): void => {
    if (!config.isProduction) write('DEBUG', message, meta);
  },
};

if (config.log.toFile) {
  cleanupOldLogs();
  // unref(): the timer never keeps the process alive (e.g. `npm run migrate` still exits).
  setInterval(() => cleanupOldLogs(), CLEANUP_INTERVAL_MS).unref();
}
