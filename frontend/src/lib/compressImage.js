/**
 * Shrinks a photo in the browser before upload (gallery pictures are often several MB): at most
 * 1600 px on the long side, JPEG, under the server's 950 KB limit. PDFs and small files pass
 * through untouched.
 */
const MAX_SIDE = 1600
export const MAX_UPLOAD_BYTES = 950 * 1024

function toBlob(canvas, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

/**
 * Returns a Blob ready to upload, or throws an Error with a message for people.
 * `maxBytes` is the server's limit for this upload (950 KB for tickets, 4 MB in Messages).
 */
export async function prepareUpload(file, { maxBytes = MAX_UPLOAD_BYTES } = {}) {
  const limitText = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${Math.round(maxBytes / 1024)} KB`
  if (file.type === 'application/pdf') {
    if (file.size > maxBytes) throw new Error(`That PDF is too large (${limitText} at most). Send a photo of it instead.`)
    return file
  }
  if (!file.type.startsWith('image/')) throw new Error('Choose a photo or a PDF.')
  if (file.type === 'image/jpeg' && file.size <= Math.min(maxBytes, 300 * 1024)) return file

  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) throw new Error('That photo can’t be read. Try another one.')
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close?.()
  for (const quality of [0.8, 0.65, 0.5]) {
    const blob = await toBlob(canvas, quality)
    if (blob && blob.size <= maxBytes) return blob
  }
  throw new Error('That photo is too large even after shrinking it.')
}
