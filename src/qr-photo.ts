import type { Attachment } from './model'

const formats = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const

export function qrPhotoUrl(attachment?: Attachment) {
  if (!attachment || !Object.hasOwn(formats, attachment.type)) return undefined
  const prefix = 'data:' + attachment.type + ';base64,'
  return typeof attachment.data === 'string' && attachment.data.length <= 2_100_000 && attachment.data.startsWith(prefix)
    ? attachment.data : undefined
}

export function qrDownloadName(attachment: Attachment) {
  const format = formats[attachment.type as keyof typeof formats] || 'png'
  return 'TourWallet-UPI-QR.' + format
}

function asAttachment(photo: Blob, name: string): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ name, type: photo.type, data: String(reader.result) })
    reader.onerror = () => reject(new Error('Could not read this QR photo.'))
    reader.readAsDataURL(photo)
  })
}

export async function readQrPhoto(file: File) {
  if (file.size > 20_000_000) throw new Error('Choose a QR image under 20 MB.')
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp'].includes(file.type)) {
    throw new Error('Choose a PNG, JPEG, WebP, GIF, AVIF or BMP QR image.')
  }
  const url = URL.createObjectURL(file)
  const image = new Image()
  try {
    image.src = url
    try { await image.decode() }
    catch { throw new Error('This image could not be opened. Try a PNG or JPEG screenshot of your UPI QR.') }
    if (image.naturalWidth * image.naturalHeight > 60_000_000) throw new Error('Choose a smaller screenshot of your UPI QR.')
    if (file.size <= 780_000 && Object.hasOwn(formats, file.type)) return asAttachment(file, file.name)
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Could not prepare this QR photo.')
    for (const maxSide of [1600, 1280, 960]) {
      const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const photo = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9))
      if (photo && photo.size <= 780_000) return asAttachment(photo, 'UPI-QR.jpg')
    }
    throw new Error('This QR photo is too large. Try cropping around the code or taking a screenshot.')
  } finally {
    URL.revokeObjectURL(url)
  }
}
