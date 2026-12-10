import { BlobPreconditionFailedError, get, put } from '@vercel/blob'
import { createHandler, type Store } from '../src/lib/applicationsHandler.js'

// Vercel Function at /api/applications. Lists are kept in a private Vercel Blob store (not readable from the web),
// one JSON file per sync key hash. Writes are conditional on the file's ETag, so two devices saving at once can't
// overwrite each other. (Relative imports end in .js because this project is an ES module.)

declare const process: { env: Record<string, string | undefined> }

const blobs: Store = {
  async read(id) {
    const found = await get(`applications/${id}.json`, { access: 'private', useCache: false })
    if (!found || found.statusCode !== 200) return null
    return { data: JSON.parse(await new Response(found.stream).text()) as unknown, version: found.blob.etag }
  },
  async write(id, data, version) {
    try {
      await put(`applications/${id}.json`, JSON.stringify(data), {
        access: 'private',
        contentType: 'application/json',
        // new list: only if none exists yet; otherwise only if the saved one is still the version we read
        ...(version ? { ifMatch: version } : { allowOverwrite: false }),
      })
      return true
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) return false
      // A first write fails when another device created the list a moment earlier. The SDK has no error class for
      // "already exists", so look instead: if the list is there now, we lost the race and the caller retries.
      if (!version && (await blobs.read(id))) return false
      throw error
    }
  },
}

// A Blob store connected to the project provides one of these (see the README).
const configured = Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID)
const handle = createHandler(configured ? blobs : null)

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      return await handle(request)
    } catch {
      return new Response(JSON.stringify({ error: 'Could not reach storage' }), {
        status: 502,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      })
    }
  },
}
