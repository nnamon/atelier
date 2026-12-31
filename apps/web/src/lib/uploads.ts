import { toast } from "../components/ui.js";
import { errorMessage } from "./format.js";

/** Files dragged in from the desktop, as opposed to text or an in-page drag. */
export const hasFiles = (e: { dataTransfer: DataTransfer | null }): boolean => Boolean(e.dataTransfer?.types.includes("Files"));

/** A file, and where it was in the folder it came with. */
export interface LocalFile {
  path: string;
  file: File;
}

export const localFiles = (files: Iterable<File>): LocalFile[] => [...files].map((file) => ({ path: file.name, file }));

const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/;

/** What was dropped, including all that is in a folder. */
export async function droppedFiles(data: DataTransfer): Promise<LocalFile[]> {
  // Once this has waited for anything, the event no longer has them.
  const files = localFiles(data.files);
  const entries = [...data.items].flatMap((item) => item.webkitGetAsEntry?.() ?? []);
  if (!entries.some((entry) => entry.isDirectory)) return files;

  const found: LocalFile[] = [];
  const collect = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      if (!JUNK.test(entry.fullPath)) found.push({ path: entry.fullPath.slice(1), file });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const next = () => new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    // It hands them out a hundred at a time.
    for (let some = await next(); some.length > 0; some = await next()) for (const each of some) await collect(each);
  };
  for (const entry of entries) await collect(entry);
  return found;
}

/** Uploads files one after the other. Says which ones could not be, and returns what became of the others. */
export async function uploadAll<T>(files: LocalFile[], upload: (file: File, path: string) => Promise<T>): Promise<T[]> {
  const done: T[] = [];
  for (const { path, file } of files) {
    try {
      done.push(await upload(file, path));
    } catch (err) {
      const message = errorMessage(err, "upload failed");
      toast(message.startsWith(path) ? message : `${path}: ${message}`, { error: true });
    }
  }
  return done;
}
