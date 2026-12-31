import { statfsSync } from "node:fs";

const LOW_BYTES = 5 * 1024 ** 3;

export interface DiskSpace {
  freeBytes: number;
  isLow: boolean;
}

/**
 * Room on the disk that holds `path`. `df` comes first because `statfs` reports many times too much for a folder that
 * Docker shares with a Mac. Null when nobody knows.
 */
export function diskSpace(path: string): DiskSpace | null {
  const { size, free } = askDf(path) ?? askStatfs(path) ?? { size: 0, free: 0 };
  return size > 0 ? { freeBytes: free, isLow: free < Math.min(LOW_BYTES, size / 10) } : null;
}

function askDf(path: string) {
  try {
    const { stdout } = Bun.spawnSync(["df", "-Pk", path]);
    const [, size, free] = stdout.toString().match(/\s(\d+)\s+\d+\s+(\d+)\s+\d+%/) ?? [];
    return size && free ? { size: Number(size) * 1024, free: Number(free) * 1024 } : null;
  } catch {
    return null; // Windows has no `df`.
  }
}

function askStatfs(path: string) {
  try {
    const { blocks, bavail, bsize } = statfsSync(path);
    return { size: blocks * bsize, free: bavail * bsize };
  } catch {
    return null;
  }
}
