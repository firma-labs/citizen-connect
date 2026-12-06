import { promises as fs } from "node:fs";
import path from "node:path";
import { BlobError, del, get, put } from "@vercel/blob";
import type { PageBlob } from "./types";

// Where page images live when the records are in PostgreSQL: the image is never
// in the database, only its key (grievance_pages.storage_key). Local files on a
// developer machine, the project's private Vercel Blob store on Vercel; the
// same keys work on any S3-compatible store later.
//
// Keys are "<workspace id>/pages/<token>/<page>", so everything of one office
// sits under one prefix (docs/database-schema.md §9).

export interface ObjectFiles {
  readonly name: string;
  put(key: string, page: PageBlob): Promise<void>;
  get(key: string): Promise<PageBlob | null>;
  remove(keys: string[]): Promise<void>;
}

const ROOT = path.resolve(/*turbopackIgnore: true*/ process.cwd(), process.env.LOCAL_DATA_DIR ?? ".data", "objects");
/** A key never leaves the folder: only the characters keys are made of, no "..". */
const fileOf = (key: string) => path.join(ROOT, ...key.split("/").map((part) => part.replace(/[^A-Za-z0-9-]/g, "_")));

const localObjects: ObjectFiles = {
  name: "local files",
  async put(key, page) {
    const file = fileOf(key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, page.bytes);
    await fs.writeFile(`${file}.type`, page.contentType);
  },
  async get(key) {
    const file = fileOf(key);
    try {
      const [bytes, contentType] = await Promise.all([fs.readFile(file), fs.readFile(`${file}.type`, "utf8").catch(() => "image/jpeg")]);
      return { bytes: new Uint8Array(bytes), contentType };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  },
  async remove(keys) {
    await Promise.all(keys.flatMap((key) => [fs.rm(fileOf(key), { force: true }), fs.rm(`${fileOf(key)}.type`, { force: true })]));
  },
};

const blobObjects: ObjectFiles = {
  name: "vercel blob",
  async put(key, page) {
    await put(key, Buffer.from(page.bytes), {
      access: "private",
      contentType: page.contentType,
      addRandomSuffix: false,
      allowOverwrite: true, // rescans replace pages
      cacheControlMaxAge: 60,
    });
  },
  async get(key) {
    try {
      const r = await get(key, { access: "private", useCache: false });
      if (!r || r.statusCode !== 200 || !r.stream) return null;
      return { bytes: new Uint8Array(await new Response(r.stream).arrayBuffer()), contentType: r.blob.contentType ?? "image/jpeg" };
    } catch (e) {
      if (e instanceof BlobError && /not ?found/i.test(e.message)) return null;
      throw e;
    }
  },
  async remove(keys) {
    if (keys.length) await del(keys);
  },
};

/** Vercel Blob on Vercel, local files anywhere else. OBJECT_STORE=local|blob overrides. */
export function getObjectFiles(): ObjectFiles {
  const choice = process.env.OBJECT_STORE ?? (process.env.VERCEL ? "blob" : "local");
  return choice === "blob" ? blobObjects : localObjects;
}
