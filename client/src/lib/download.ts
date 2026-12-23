// Cross-platform browser + Android WebView file download helper.
//
// Inside Android WebView, `URL.createObjectURL(blob)` + immediate `revokeObjectURL`
// races with Chromium's asynchronous `DownloadListener`, causing exports and backups
// to fail silently and lose their filename. When the Android bridge is present we
// hand the Blob bytes directly to SAF `ACTION_CREATE_DOCUMENT`.
export async function saveBlobFile(blob: Blob, filename: string): Promise<void> {
  const android = (window as Window & {
    __FREEAPI_ANDROID__?: {
      saveBase64Download?: (name: string, base64Data: string, mimeType?: string) => void
    }
  }).__FREEAPI_ANDROID__

  if (android && typeof android.saveBase64Download === 'function') {
    const base64 = await blobToBase64(blob)
    if (base64) {
      android.saveBase64Download(filename, base64, blob.type || undefined)
      return
    }
  }

  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Delay revocation slightly so asynchronous download listeners finish reading.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : ''
      const idx = res.indexOf('base64,')
      resolve(idx === -1 ? '' : res.slice(idx + 7))
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read export blob'))
    reader.readAsDataURL(blob)
  })
}
