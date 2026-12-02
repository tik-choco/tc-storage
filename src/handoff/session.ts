import { b64u, unb64u, type HandoffLink } from './handoffLink.js'
import { CHUNK_BYTES, FrameType as T, HandoffKeys, jsonBytes, MAX_FRAME, proofBytes, readJson, validateManifest, WINDOW_CHUNKS, type FileInfo, type Frame, type FrameCodec, type FrameKind } from './protocol.js'
import { Sha256 } from './sha256.js'

export interface HandoffTransport {
  join(room: string, message: (peer: string, bytes: Uint8Array) => void, peer: (id: string, connected: boolean) => void): Promise<void>
  send(peer: string, data: Uint8Array): Promise<void> | void
  leave(): void
}
export interface HandoffSource extends FileInfo {
  // Native File/Blob sources are always sliced, never read as a whole.
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> }
  checksum?: string
}
export const sourceFromFile = (file: File): HandoffSource => ({
  name: file.name, size: file.size, mime: file.type, slice: (start, end) => file.slice(start, end),
})
export interface HandoffSink {
  begin(file: number): Promise<void>
  write(file: number, bytes: Uint8Array<ArrayBuffer>): Promise<void>
  end(file: number): Promise<void>
  /** Publish only after ALL files have passed verification. */
  finish(signal?: AbortSignal): Promise<void>
  abort(): Promise<void>
}
export type Phase = 'connecting' | 'waiting' | 'confirm' | 'choosing' | 'sending' | 'receiving' | 'verifying' | 'done' | 'cancelled' | 'failed' | 'expired'
export interface HandoffState {
  phase: Phase
  files: FileInfo[]
  bytes: number
  total: number
  completedFiles: number
  error?: string
}
export interface SessionOptions {
  link: HandoffLink
  transport: HandoffTransport
  update: (state: HandoffState) => void
  idleMs?: number
  now?: () => number
}
export interface HandoffSession {
  finished: Promise<HandoffState>
  cancel(notify?: boolean): void
  accept(makeSink: (files: FileInfo[], signal: AbortSignal) => Promise<HandoffSink>, options?: { waitForSinkCleanup?: boolean }): Promise<void>
}
const randomToken = () => b64u(crypto.getRandomValues(new Uint8Array(32)))
const noBody = new Uint8Array()
const MAX_PEERS = 16
const MAX_QUEUE = WINDOW_CHUNKS * 4

/** All incoming frames are processed in order; writes and ACKs cannot race.
 * The sender emits at most one window before waiting for a cumulative ACK. */
export function startSender(options: SessionOptions, sources: HandoffSource[]): HandoffSession {
  return new Session(options, sources)
}
export function startReceiver(options: SessionOptions): HandoffSession {
  return new Session(options)
}

class Session implements HandoffSession {
  readonly finished: Promise<HandoffState>
  private resolve!: (state: HandoffState) => void
  private options: SessionOptions
  private sources?: HandoffSource[]
  private sender: boolean
  private state: HandoffState = { phase: 'connecting', files: [], bytes: 0, total: 0, completedFiles: 0 }
  private keys?: HandoffKeys
  private auth?: CryptoKey
  private bootstrapIn?: FrameCodec
  private bootstrapOut?: FrameCodec
  private inCodec?: FrameCodec
  private outCodec?: FrameCodec
  private challenges = new Map<string, string>()
  private peer?: string
  private sink?: HandoffSink
  private closed = false
  private sinkController = new AbortController()
  private pendingSink?: Promise<void>
  private timer?: ReturnType<typeof setTimeout>
  private queue: (() => Promise<void>)[] = []
  private draining = false
  private file = 0
  private chunk = 0
  private offset = 0
  private hash = new Sha256()
  private expectedAck?: number
  private waitingFileOk = false
  private waitingVerified = false
  private receiverVerified = false

  constructor(options: SessionOptions, sources?: HandoffSource[]) {
    this.options = { ...options, link: { ...options.link } }
    this.sources = sources?.slice()
    this.sender = sources !== undefined
    this.finished = new Promise(resolve => { this.resolve = resolve })
    void this.initialize().catch(error => this.stop('failed', error))
  }
  private emit(patch: Partial<HandoffState>) {
    this.state = { ...this.state, ...patch }
    this.options.update(this.state)
  }
  private get now() { return (this.options.now ?? Date.now)() }
  private arm(ms: number, expiry = false) {
    clearTimeout(this.timer)
    if (!this.closed) this.timer = setTimeout(() => void this.stop(expiry ? 'expired' : 'failed', expiry ? undefined : new Error('Transfer timed out'), true), Math.max(0, ms))
  }
  private idle() { this.arm(this.options.idleMs ?? 30_000) }
  private confirmTimeout() { this.arm(5 * 60_000) }
  private async initialize() {
    this.emit({ phase: 'connecting' })
    if (this.sources) {
      const files = validateManifest(this.sources.map(({ name, size, mime }) => ({ name, size, mime })))
      this.emit({ files, total: files.reduce((n, p) => n + p.size, 0) })
    }
    if (this.options.link.exp <= this.now) { await this.stop('expired'); return }
    this.arm(this.options.link.exp - this.now, true)
    const keys = await HandoffKeys.create(this.options.link.key, this.options.link.room)
    if (this.closed) return
    // The raw link key is no longer needed by the session.
    this.options.link.key = ''
    const [auth, bootstrapIn, bootstrapOut] = await Promise.all([
      keys.authKey(), keys.codec(this.sender ? 'receiver' : 'sender'), keys.codec(this.sender ? 'sender' : 'receiver'),
    ])
    if (this.closed) return
    this.keys = keys; this.auth = auth; this.bootstrapIn = bootstrapIn; this.bootstrapOut = bootstrapOut
    this.emit({ phase: 'waiting' })
    await this.options.transport.join(this.options.link.room,
      (peer, bytes) => {
        if (this.closed || (this.peer && peer !== this.peer) || bytes.length > MAX_FRAME) return
        if (this.sender && !this.peer && !this.challenges.has(peer)) return
        const copy = new Uint8Array(bytes)
        this.enqueue(() => this.receive(peer, copy))
      },
      (id, connected) => {
        if (this.closed) return
        if (!connected) {
          this.challenges.delete(id)
          if (id === this.peer) {
            if (this.receiverVerified) void this.stop('done')
            else void this.stop('failed', new Error('Peer disconnected'))
          }
        } else if (this.sender && !this.peer && !this.challenges.has(id) && this.challenges.size < MAX_PEERS) {
          const challenge = randomToken()
          this.challenges.set(id, challenge)
          this.enqueue(async () => {
            if (!this.peer && this.challenges.get(id) === challenge) {
              try { await this.send(id, this.bootstrapOut!, T.Challenge, jsonBytes(challenge)) }
              catch { this.challenges.delete(id) } // A disappearing unauthenticated peer is harmless.
            }
          })
        }
      })
  }
  private enqueue(task: () => Promise<void>) {
    if (this.closed) return
    if (this.queue.length >= MAX_QUEUE) {
      if (this.peer) void this.stop('failed', new Error('Receive window exceeded'), true)
      return
    }
    this.queue.push(task)
    if (this.draining) return
    this.draining = true
    void (async () => {
      try {
        while (!this.closed && this.queue.length) await this.queue.shift()!()
      } catch (error) { await this.stop('failed', error, true) }
      finally { this.draining = false }
    })()
  }
  private async send(peer: string, codec: FrameCodec, type: FrameKind, body = noBody, file = 0, chunk = 0) {
    const bytes = await codec.seal(type, body, file, chunk)
    if (!this.closed) await this.options.transport.send(peer, bytes)
  }
  private sendFrame(type: FrameKind, body = noBody, file = 0, chunk = 0) {
    return this.send(this.peer!, this.outCodec!, type, body, file, chunk)
  }
  private async bind(peer: string, challenge: string, nonce: string) {
    const context = challenge + '/' + nonce
    const [input, output] = await Promise.all([
      this.keys!.codec(this.sender ? 'receiver' : 'sender', context),
      this.keys!.codec(this.sender ? 'sender' : 'receiver', context),
    ])
    if (this.closed) return
    this.peer = peer; this.inCodec = input; this.outCodec = output
    this.keys = undefined; this.auth = undefined
    this.challenges.clear()
    this.confirmTimeout()
  }
  private async receive(peer: string, bytes: Uint8Array) {
    if (this.closed || (this.peer && this.peer !== peer)) return
    if (!this.peer) {
      // Invalid / unauthenticated messages never affect the session or its timer.
      let frame: Frame
      try { frame = await this.bootstrapIn!.open(bytes) } catch { return }
      if (this.closed) return
      if (!this.sender && frame.type === T.Challenge) {
        let challenge: string
        try {
          challenge = readJson(frame.body) as string
          if (typeof challenge !== 'string' || unb64u(challenge).length !== 32) return
        } catch { return }
        const nonce = randomToken()
        const proof = b64u(new Uint8Array(await crypto.subtle.sign('HMAC', this.auth!, proofBytes(challenge, nonce))))
        if (this.closed) return
        // Bind before sending AUTH, so an immediate MANIFEST is handled with channel keys.
        const boot = this.bootstrapOut!
        await this.bind(peer, challenge, nonce)
        if (this.closed) return
        await this.send(peer, boot, T.Auth, jsonBytes({ nonce, proof }))
        this.bootstrapIn = this.bootstrapOut = undefined
      } else if (this.sender && frame.type === T.Auth) {
        const challenge = this.challenges.get(peer)
        if (!challenge) return
        let nonce: string
        try {
          const payload = readJson(frame.body) as { nonce: string; proof: string }
          nonce = payload.nonce
          if (unb64u(nonce).length !== 32 || !await crypto.subtle.verify('HMAC', this.auth!, unb64u(payload.proof), proofBytes(challenge, nonce))) return
        } catch { return }
        if (this.closed || this.challenges.get(peer) !== challenge) return
        await this.bind(peer, challenge, nonce)
        if (this.closed) return
        this.bootstrapIn = this.bootstrapOut = undefined
        this.emit({ phase: 'confirm' })
        await this.sendFrame(T.Manifest, jsonBytes(this.state.files))
      }
      return
    }
    // After authentication the selected peer must follow the protocol exactly.
    // A duplicate bootstrap frame may arrive from discovery; ignore only bootstrap types.
    if (bytes[1] === T.Challenge || bytes[1] === T.Auth) return
    const frame = await this.inCodec!.open(bytes)
    if (this.closed) return
    if (frame.type === T.Cancel) { await this.stop('cancelled'); return }
    if (this.sender) await this.senderFrame(frame)
    else await this.receiverFrame(frame)
  }
  private async senderFrame(frame: Frame) {
    if (frame.type === T.Accept && this.state.phase === 'confirm') {
      this.emit({ phase: 'sending' }); this.idle()
      await this.pump()
    } else if (frame.type === T.Ack && this.expectedAck !== undefined && frame.file === this.file && frame.chunk === this.expectedAck && !frame.body.length) {
      this.expectedAck = undefined
      this.emit({ bytes: this.state.files.slice(0, this.file).reduce((sum, f) => sum + f.size, 0) + this.offset })
      this.idle()
      await this.pump()
    } else if (frame.type === T.FileOk && this.waitingFileOk && frame.file === this.file && frame.chunk === this.chunk && !frame.body.length) {
      this.waitingFileOk = false; this.file++; this.chunk = 0; this.offset = 0; this.hash = new Sha256()
      this.emit({ completedFiles: this.file })
      this.idle()
      await this.pump()
    } else if (frame.type === T.Verified && this.waitingVerified && !frame.body.length) {
      await this.stop('done')
    } else throw new Error('Unexpected receiver frame')
  }
  private async pump() {
    if (this.closed) return
    const source = this.sources![this.file]
    if (!source) {
      this.waitingVerified = true
      this.emit({ phase: 'verifying' })
      await this.sendFrame(T.Done)
      return
    }
    if (this.offset === source.size) {
      const digest = this.hash.digestHex()
      if (source.checksum && source.checksum !== digest) throw new Error('Source checksum mismatch')
      this.waitingFileOk = true
      await this.sendFrame(T.FileEnd, jsonBytes(digest), this.file, this.chunk)
      return
    }
    for (let i = 0; i < WINDOW_CHUNKS && this.offset < source.size; i++) {
      const end = Math.min(source.size, this.offset + CHUNK_BYTES)
      const bytes = new Uint8Array(await source.slice(this.offset, end).arrayBuffer())
      if (this.closed) return
      if (bytes.length !== end - this.offset) throw new Error('Source size changed')
      this.hash.update(bytes)
      await this.sendFrame(T.Data, bytes, this.file, this.chunk++)
      if (this.closed) return
      this.offset = end
    }
    this.expectedAck = this.chunk
  }
  async accept(makeSink: (files: FileInfo[], signal: AbortSignal) => Promise<HandoffSink>, options?: { waitForSinkCleanup?: boolean }) {
    if (this.sender || this.closed || this.state.phase !== 'confirm') return
    this.emit({ phase: 'choosing' })
    try {
      // Invoke the picker synchronously inside the trusted click. Non-interactive
      // sinks can be awaited during teardown; native picker prompts cannot.
      const acquire = (async () => {
        const sink = await makeSink(this.state.files, this.sinkController.signal)
        if (this.closed) { await sink.abort(); return }
        this.sink = sink
      })()
      if (options?.waitForSinkCleanup) this.pendingSink = acquire
      await acquire
      this.pendingSink = undefined
      if (this.closed || !this.sink) return
      await this.sink.begin(0)
      if (this.closed) return
      this.emit({ phase: 'receiving' })
      this.idle()
      await this.sendFrame(T.Accept)
    } catch (error) {
      this.pendingSink = undefined
      if (!this.closed) await this.stop(error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed', error, true)
    }
  }
  private async receiverFrame(frame: Frame) {
    if (frame.type === T.Manifest && this.state.phase === 'waiting') {
      const files = validateManifest(readJson(frame.body))
      this.emit({ phase: 'confirm', files, total: files.reduce((n, f) => n + f.size, 0) })
      this.confirmTimeout()
      return
    }
    if (this.state.phase !== 'receiving') throw new Error('Unexpected sender frame')
    const info = this.state.files[this.file]
    if (frame.type === T.Data && info && frame.file === this.file && frame.chunk === this.chunk) {
      if (!frame.body.length || frame.body.length !== Math.min(CHUNK_BYTES, info.size - this.offset)) throw new Error('Unexpected chunk size')
      this.idle()
      await this.sink!.write(this.file, frame.body)
      if (this.closed) return
      this.hash.update(frame.body)
      this.offset += frame.body.length; this.chunk++
      this.emit({ bytes: this.state.bytes + frame.body.length })
      if (this.chunk % WINDOW_CHUNKS === 0 || this.offset === info.size) await this.sendFrame(T.Ack, noBody, this.file, this.chunk)
    } else if (frame.type === T.FileEnd && info && frame.file === this.file && frame.chunk === this.chunk && this.offset === info.size) {
      if (readJson(frame.body) !== this.hash.digestHex()) throw new Error('File checksum mismatch')
      this.idle()
      await this.sink!.end(this.file)
      if (this.closed) return
      const file = this.file++, chunk = this.chunk
      this.emit({ completedFiles: this.file })
      this.chunk = 0; this.offset = 0; this.hash = new Sha256()
      if (this.file < this.state.files.length) await this.sink!.begin(this.file)
      if (!this.closed) await this.sendFrame(T.FileOk, noBody, file, chunk)
    } else if (frame.type === T.Done && this.file === this.state.files.length && !frame.body.length) {
      this.emit({ phase: 'verifying' })
      this.idle()
      await this.sink!.finish()
      if (this.closed) return
      this.receiverVerified = true
      await this.sendFrame(T.Verified)
      // Mist queues sends asynchronously. Sender leaves after receiving VERIFIED;
      // allow the queued notification to drain rather than closing immediately.
      clearTimeout(this.timer)
      if (!this.closed) this.timer = setTimeout(() => void this.stop('done'), this.options.idleMs ?? 30_000)
    } else throw new Error('Unexpected sender frame')
  }
  cancel(notify = true) { void this.stop(this.receiverVerified ? 'done' : 'cancelled', undefined, notify && !this.receiverVerified) }
  private async stop(phase: 'done' | 'cancelled' | 'failed' | 'expired', error?: unknown, notify = false) {
    if (this.closed) return
    this.closed = true
    this.sinkController.abort()
    clearTimeout(this.timer)
    this.queue = []; this.challenges.clear()
    const peer = this.peer, codec = this.outCodec, sink = this.sink, pendingSink = this.pendingSink
    this.peer = undefined; this.sink = undefined; this.sources = undefined
    this.keys = undefined; this.auth = undefined; this.bootstrapIn = this.bootstrapOut = this.inCodec = this.outCodec = undefined
    this.options.link.key = ''; this.hash = new Sha256()
    // Abort the sink immediately, before the best-effort peer notification.
    const cleanup = sink && phase !== 'done' ? sink.abort().then(() => undefined, e => e) : undefined
    // Cancellation is best effort. Disconnect is also a terminal signal.
    if (notify && peer && codec) {
      let timeout: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          (async () => {
            await this.options.transport.send(peer, await codec.seal(T.Cancel))
            // The native API enqueues sends; briefly allow the queue to drain.
            await new Promise(resolve => setTimeout(resolve, 100))
          })(),
          new Promise<void>(resolve => { timeout = setTimeout(resolve, 250) }),
        ])
      } catch { /* already disconnected */ }
      finally { clearTimeout(timeout) }
    }
    try { this.options.transport.leave() } catch { /* already left */ }
    const cleanupError = await cleanup
    error ??= cleanupError
    if (pendingSink) {
      try { await pendingSink } catch (cleanupError) { error ??= cleanupError }
    }
    this.emit({ phase, error: error instanceof Error ? error.message : error === undefined ? undefined : String(error) })
    this.resolve(this.state)
  }
}
