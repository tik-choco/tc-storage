type Detector = { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> }
type DetectorClass = { new(options: { formats: string[] }): Detector; getSupportedFormats?(): Promise<string[]> }

/** Start a single scan loop; the returned cleanup also covers a late camera permission grant. */
export function scanQr(video: HTMLVideoElement, found: (value: string) => void, failed: () => void): () => void {
  let stopped = false
  let stream: MediaStream | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    stopped = true
    window.removeEventListener('pagehide', stop)
    clearTimeout(timer)
    stream?.getTracks().forEach(track => track.stop())
    video.srcObject = null
  }
  window.addEventListener('pagehide', stop)
  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      if (stopped) { stop(); return }
      video.srcObject = stream
      await video.play()
      if (stopped) return
      const Native = (globalThis as typeof globalThis & { BarcodeDetector?: DetectorClass }).BarcodeDetector
      let detector: Detector | undefined
      try {
        if (Native && (!Native.getSupportedFormats || (await Native.getSupportedFormats()).includes('qr_code'))) detector = new Native({ formats: ['qr_code'] })
      } catch { /* Use jsQR below. */ }
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      let decode: typeof import('jsqr').default | undefined
      const tick = async () => {
        if (stopped) return
        let value: string | undefined
        if (video.readyState >= 2 && video.videoWidth) {
          if (detector) {
            try { value = (await detector.detect(video))[0]?.rawValue } catch { detector = undefined }
          }
          if (!detector && ctx) {
            decode ??= (await import('jsqr')).default
            if (stopped) return
            const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight))
            canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale)
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
            const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
            value = decode(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' })?.data
          }
        }
        if (stopped) return
        if (value) { stop(); found(value); return }
        timer = setTimeout(() => void tick().catch(onError), 150)
      }
      await tick()
    } catch { onError() }
  })()
  function onError() { if (!stopped) { stop(); failed() } }
  return stop
}

