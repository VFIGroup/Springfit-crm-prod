/**
 * Turns a chosen picture into a profile photo: the middle square, 320 × 320 px, JPEG (a few tens of
 * KB). Throws an Error with a message for people.
 */
const SIDE = 320

export async function squarePhoto(file) {
  if (!file?.type?.startsWith('image/')) throw new Error('Choose a picture (JPEG, PNG or similar).')
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) throw new Error('That picture can’t be read. Try another one.')
  const crop = Math.min(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = SIDE
  canvas.height = SIDE
  const context = canvas.getContext('2d')
  // Transparent pictures get a white background in the saved file (not a screen colour).
  context.fillStyle = 'white'
  context.fillRect(0, 0, SIDE, SIDE)
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, (bitmap.width - crop) / 2, (bitmap.height - crop) / 2, crop, crop, 0, 0, SIDE, SIDE)
  bitmap.close?.()
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86))
  if (!blob) throw new Error('That picture can’t be read. Try another one.')
  return blob
}
