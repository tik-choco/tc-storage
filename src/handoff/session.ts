import { b64u, unb64u, type HandoffLink } from './handoffLink.js'
import { CHUNK_BYTES, chunkRange, FrameType as T, HandoffKeys, jsonBytes, LEGACY_WINDOW_CHUNKS, LinkInterruptedError, MAX_FRAME, proofBytes, readJson, RESUMABLE_ACK_CHUNKS, RESUMABLE_WINDOW_CHUNKS, validateManifest, WINDOW_CHUNKS, type FileInfo, type Frame, type FrameCodec, type FrameKind } from './protocol.js'
import { Sha256 } from './sha256.js'

export interface HandoffTransport {
  join(room: string, message: (peer: string, bytes: Uint8Array) => void, peer: (id: string, connected: boolean) => void): Promise<void>
  send(peer: string, data: Uint8Array): Promise<void> | void
  leave(): void
}
export interface HandoffSource extends FileInfo {
  // Native File/Blob sources are always sliced (at most one window), never read as a whole.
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
export type Phase = 'connecting' | 'waiting' | 'confirm' | 'choosing' | 'sending' | 'receiving' | 'reconnecting' | 'verifying' | 'done' | 'cancelled' | 'failed' | 'expired'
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
  /** How long both pages keep a disconnected transfer open for resumption. */
  reconnectMs?: number
  /** Interval between the sender's reconnection challenges. */
  retryMs?: number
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
const MAX_QUEUE = RESUMABLE_WINDOW_CHUNKS * 2
const READ_BYTES = RESUMABLE_WINDOW_CHUNKS * CHUNK_BYTES
// Give up when this many consecutive connections made no progress.
const MAX_STALLS = 4

/** All incoming frames are processed in order; writes and ACKs cannot race.
 * The sender never has more than one window of unacknowledged chunks. With a
 * protocol 2 peer, a lost connection suspends the session: the same peer proves
 * itself again, new channel keys are derived, and the receiver's last written
 * chunk decides where to continue. Only pages that stay open can resume. */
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
  private acked = 0
  private block?: { file: number; start: number; bytes: Uint8Array<ArrayBuffer> }
  private checkpoints: { chunk: number; hash: Sha256 }[] = [{ chunk: 0, hash: new Sha256() }]
  private resumable = false
  private resumeToken = ''
  private lastPeer?: string
  private activePhase: Phase = 'sending'
  private retry?: ReturnType<typeof setInterval>
  private answered = new Set<string>()
  private progressMark = ''
  private stalls = 0
  private busyOnDisk = false
  private droppedWhileFinishing = false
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
  private idle() {
    if (!this.resumable) { this.arm(this.options.idleMs ?? 30_000); return }
    clearTimeout(this.timer)
    if (!this.closed) this.timer = setTimeout(() => {
      this.enqueue(() => this.suspend(new Error('Transfer timed out')), true)
    }, this.options.idleMs ?? 30_000)
  }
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
        if (this.closed || (this.lastPeer && peer !== this.lastPeer) || bytes.length > MAX_FRAME) return
        if (this.sender && !this.peer && !this.challenges.has(peer)) return
        const copy = new Uint8Array(bytes)
        this.enqueue(() => this.receive(peer, copy))
      },
      (id, connected) => {
        if (this.closed) return
        if (!connected) {
          this.challenges.delete(id)
          if (id === this.peer) {
            if (this.resumable) {
              // Frames that already arrived are written first, then the session suspends.
              if (this.busyOnDisk) this.droppedWhileFinishing = true
              const codec = this.inCodec
              this.enqueue(async () => { if (this.inCodec === codec) await this.suspend(new Error('Peer disconnected')) }, true)
            } else if (this.receiverVerified) void this.stop('done')
            else void this.stop('failed', new Error('Peer disconnected'))
          }
        } else if (this.lastPeer) {
          if (this.sender && !this.peer && id === this.lastPeer) this.enqueue(() => this.rechallenge(), true)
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
  /** Stop using the current channel but keep the sources, sink, hash and position. */
  private async suspend(reason: Error) {
    if (this.closed || this.state.phase === 'reconnecting') return
    if (!this.resumable) { await this.stop('failed', reason, true); return }
    if (this.receiverVerified && !this.droppedWhileFinishing) { await this.stop('done'); return }
    this.droppedWhileFinishing = false
    if (this.sender) {
      // The receiver may answer several queued challenges after a long disk flush, so only
      // the sender counts connections without progress.
      const mark = [this.file, this.acked, this.waitingFileOk, this.waitingVerified].join(':')
      this.stalls = mark === this.progressMark ? this.stalls + 1 : 0
      this.progressMark = mark
      if (this.stalls >= MAX_STALLS) { await this.stop('failed', reason, true); return }
    }
    this.activePhase = this.state.phase
    this.peer = undefined; this.inCodec = this.outCodec = undefined
    this.emit({ phase: 'reconnecting' })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.stop('failed', reason, true), this.options.reconnectMs ?? 10 * 60_000)
    if (this.sender) {
      clearInterval(this.retry)
      this.retry = setInterval(() => this.enqueue(() => this.rechallenge(), true), this.options.retryMs ?? 5000)
      await this.rechallenge()
    }
  }
  private async rechallenge() {
    if (this.closed || this.state.phase !== 'reconnecting') return
    const peer = this.lastPeer!, challenge = randomToken()
    // A previous attempt may have lost its ACCEPT. Start over with a new challenge.
    this.peer = undefined; this.inCodec = this.outCodec = undefined
    this.challenges.set(peer, challenge)
    try { await this.options.transport.send(peer, await this.bootstrapOut!.seal(T.Challenge, jsonBytes(challenge))) }
    catch { /* Not connected yet; the retry timer or a connect event tries again. */ }
  }
  private resumed() {
    clearInterval(this.retry); this.retry = undefined
    this.emit({ phase: this.activePhase })
    this.idle()
  }
  private dropBootstrap() { this.bootstrapIn = this.bootstrapOut = undefined; this.keys = undefined; this.auth = undefined }
  private enqueue(task: () => Promise<void>, control = false) {
    if (this.closed) return
    if (!control && this.queue.length >= MAX_QUEUE) {
      if (this.peer) void this.stop('failed', new Error('Receive window exceeded'), true)
      return
    }
    this.queue.push(task)
    if (this.draining) return
    this.draining = true
    void (async () => {
      try {
        while (!this.closed && this.queue.length) {
          try { await this.queue.shift()!() }
          catch (error) {
            if (!this.resumable || !(error instanceof LinkInterruptedError)) throw error
            await this.suspend(error)
          }
        }
      } catch (error) { await this.stop('failed', error, true) }
      finally { this.draining = false }
    })()
  }
  private async send(peer: string, codec: FrameCodec, type: FrameKind, body = noBody, file = 0, chunk = 0) {
    const bytes = await codec.seal(type, body, file, chunk)
    if (this.closed) return
    try { await this.options.transport.send(peer, bytes) }
    catch (error) { throw new LinkInterruptedError(error instanceof Error ? error.message : String(error), { cause: error }) }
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
    this.peer = this.lastPeer = peer; this.inCodec = input; this.outCodec = output
    this.challenges.clear()
    if (this.state.phase !== 'reconnecting') this.confirmTimeout()
  }
  private async receive(peer: string, bytes: Uint8Array) {
    if (this.closed || (this.lastPeer && this.lastPeer !== peer)) return
    // The sender may notice an interruption first; its fresh challenge reopens the channel.
    const reopened = !this.sender && this.resumable && bytes[1] === T.Challenge
    if (!this.peer || reopened) {
      // Invalid / unauthenticated messages never affect the session or its timer.
      let frame: Frame
      try { frame = await this.bootstrapIn!.open(bytes) } catch { return }
      if (this.closed) return
      if (!this.sender && frame.type === T.Challenge) {
        let challenge: string
        try {
          challenge = readJson(frame.body) as string
          if (typeof challenge !== 'string' || unb64u(challenge).length !== 32 || this.answered.has(challenge)) return
        } catch { return }
        this.answered.add(challenge)
        if (this.lastPeer) {
          if (!this.resumable) return
          // Still being asked for a resume means VERIFIED never arrived.
          this.droppedWhileFinishing = this.receiverVerified
          await this.suspend(new Error('Peer disconnected'))
          if (this.closed) return
        }
        const nonce = randomToken()
        const proof = b64u(new Uint8Array(await crypto.subtle.sign('HMAC', this.auth!, proofBytes(challenge, nonce + this.resumeToken))))
        if (this.closed) return
        // Bind before sending AUTH, so an immediate MANIFEST is handled with channel keys.
        const boot = this.bootstrapOut!
        await this.bind(peer, challenge, nonce)
        if (this.closed) return
        await this.send(peer, boot, T.Auth, jsonBytes({ nonce, proof }))
        if ((this.options.link.p ?? 1) < 2) this.dropBootstrap()
        // The receiver owns the position: everything before it was accepted by its sink.
        if (this.state.phase === 'reconnecting') { this.resumed(); await this.sendAccept() }
      } else if (this.sender && frame.type === T.Auth) {
        const challenge = this.challenges.get(peer)
        if (!challenge) return
        let nonce: string
        try {
          const payload = readJson(frame.body) as { nonce: string; proof: string }
          nonce = payload.nonce
          if (unb64u(nonce).length !== 32 || !await crypto.subtle.verify('HMAC', this.auth!, unb64u(payload.proof), proofBytes(challenge, nonce + this.resumeToken))) return
        } catch { return }
        if (this.closed || this.challenges.get(peer) !== challenge) return
        await this.bind(peer, challenge, nonce)
        if (this.closed) return
        if (this.state.phase === 'reconnecting') return // Wait for ACCEPT with the resume position.
        this.emit({ phase: 'confirm' })
        await this.sendFrame(T.Manifest, jsonBytes(this.state.files))
      } else if (this.state.phase === 'reconnecting' && frame.type === T.Cancel) await this.stop('cancelled')
      return
    }
    // After authentication the selected peer must follow the protocol exactly.
    // A duplicate bootstrap frame may arrive from discovery; ignore only bootstrap types.
    if (bytes[1] === T.Challenge || bytes[1] === T.Auth) return
    const frame = this.resumable ? await this.inCodec!.openResumable(bytes) : await this.inCodec!.open(bytes)
    if (this.closed || !frame) return
    if (frame.type === T.Cancel) { await this.stop('cancelled'); return }
    if (this.sender) await this.senderFrame(frame)
    else await this.receiverFrame(frame)
  }
  private async senderFrame(frame: Frame) {
    if (frame.type === T.Accept && this.state.phase === 'confirm') {
      const accept = this.readAccept(frame)
      if (accept) { this.resumable = true; this.resumeToken = accept.token }
      else this.dropBootstrap()
      this.emit({ phase: 'sending' }); this.idle()
      await this.pump()
    } else if (frame.type === T.Accept && this.state.phase === 'reconnecting') {
      const accept = this.readAccept(frame)
      if (!accept || accept.token !== this.resumeToken) throw new Error('Invalid resume request')
      await this.rewind(accept.file, accept.chunk)
      if (this.closed) return
      this.resumed()
      await this.pump()
    } else if (frame.type === T.Ack && frame.file === this.file && frame.chunk === this.acked && this.resumable && !frame.body.length) {
      this.idle() // Keepalive while the receiver flushes to disk.
    } else if (frame.type === T.Ack && frame.file === this.file && frame.chunk > this.acked && frame.chunk <= this.chunk && !frame.body.length) {
      const checkpoint = this.checkpoints.find(item => item.chunk === frame.chunk)
      if (!checkpoint) throw new Error('Unexpected receiver frame')
      this.acked = frame.chunk
      this.checkpoints = this.checkpoints.filter(item => item.chunk >= frame.chunk)
      this.emitAcked()
      this.idle()
      await this.pump()
    } else if (frame.type === T.FileOk && this.waitingFileOk && frame.file === this.file && frame.chunk === this.chunk && !frame.body.length) {
      this.nextFile()
      this.emit({ completedFiles: this.file })
      this.idle()
      await this.pump()
    } else if (frame.type === T.Verified && this.waitingVerified && !frame.body.length) {
      await this.stop('done')
    } else throw new Error('Unexpected receiver frame')
  }
  private nextFile() {
    this.waitingFileOk = false; this.file++
    this.chunk = this.acked = this.offset = 0; this.hash = new Sha256()
    this.checkpoints = [{ chunk: 0, hash: new Sha256() }]
  }
  private emitAcked() {
    const before = this.state.files.slice(0, this.file).reduce((sum, f) => sum + f.size, 0)
    const size = this.state.files[this.file]?.size ?? 0
    this.emit({ bytes: before + chunkRange(size, this.acked).start })
  }
  private readAccept(frame: Frame): { token: string; file: number; chunk: number } | undefined {
    if (!frame.body.length) return // Protocol 1 receiver.
    const value = readJson(frame.body) as { p?: unknown; token?: unknown }
    if (!value || value.p !== 2 || typeof value.token !== 'string' || unb64u(value.token).length !== 32) throw new Error('Invalid accept frame')
    return { token: value.token, file: frame.file, chunk: frame.chunk }
  }
  private sendAccept() {
    return this.sendFrame(T.Accept, this.resumable ? jsonBytes({ p: 2, token: this.resumeToken }) : noBody, this.file, this.chunk)
  }
  /** Move to the receiver's position. It can only lie between the last ACK and the last sent chunk. */
  private async rewind(file: number, chunk: number) {
    if (file === this.file + 1 && chunk === 0 && this.waitingFileOk) {
      this.nextFile()
      this.emit({ completedFiles: this.file })
    } else if (file !== this.file || chunk < this.acked || chunk > this.chunk) throw new Error('Invalid resume position')
    this.waitingFileOk = this.waitingVerified = false
    const source = this.sources![this.file]
    const base = this.checkpoints[0], hash = base.hash.clone()
    for (let index = base.chunk; source && index < chunk; index++) {
      hash.update(await this.readChunk(source, index))
      if (this.closed) return
    }
    this.hash = hash
    this.chunk = this.acked = chunk
    this.offset = source ? chunkRange(source.size, chunk).start : 0
    this.checkpoints = [{ chunk, hash: hash.clone() }]
    this.emitAcked()
  }
  private async readChunk(source: HandoffSource, chunk: number) {
    const { start, end } = chunkRange(source.size, chunk)
    // One Blob per 15 KiB frame makes renderer memory grow with the file size, because the
    // small wrappers are collected late. Read one window-sized block and cut frames from it.
    if (this.block?.file !== this.file || start < this.block.start || end > this.block.start + this.block.bytes.length) {
      this.block = undefined
      const stop = Math.min(source.size, start + READ_BYTES)
      const bytes = new Uint8Array(await source.slice(start, stop).arrayBuffer())
      if (!this.closed && bytes.length !== stop - start) throw new Error('Source size changed')
      this.block = { file: this.file, start, bytes }
    }
    return this.block.bytes.subarray(start - this.block.start, end - this.block.start)
  }
  // Earlier protocol 2 senders reject ACKs between their 16-chunk checkpoints.
  // New senders advertise 8 and also retain every 16th checkpoint for older receivers.
  private get ackEvery() {
    if (!this.resumable) return WINDOW_CHUNKS
    return this.options.link.ack ?? RESUMABLE_ACK_CHUNKS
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
    const window = this.resumable ? RESUMABLE_WINDOW_CHUNKS : LEGACY_WINDOW_CHUNKS
    const ackEvery = this.ackEvery
    if (this.offset === source.size && this.acked === this.chunk) {
      const digest = this.hash.clone().digestHex()
      if (source.checksum && source.checksum !== digest) throw new Error('Source checksum mismatch')
      this.waitingFileOk = true
      await this.sendFrame(T.FileEnd, jsonBytes(digest), this.file, this.chunk)
      return
    }
    while (this.chunk - this.acked < window && this.offset < source.size) {
      const bytes = await this.readChunk(source, this.chunk)
      if (this.closed) return
      this.hash.update(bytes)
      this.offset += bytes.length
      const chunk = this.chunk++
      if (this.chunk % ackEvery === 0 || this.offset === source.size) this.checkpoints.push({ chunk: this.chunk, hash: this.hash.clone() })
      await this.sendFrame(T.Data, bytes, this.file, chunk)
      if (this.closed) return
    }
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
      if ((this.options.link.p ?? 1) >= 2) { this.resumable = true; this.resumeToken = randomToken() }
      this.emit({ phase: 'receiving' })
      this.idle()
      await this.sendAccept()
    } catch (error) {
      this.pendingSink = undefined
      if (!this.closed) await this.stop(error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed', error, true)
    }
  }
  /** Flushing or committing a large file can outlast the sender's idle timeout. */
  private async onDisk(file: number, chunk: number, task: () => Promise<void>) {
    if (!this.resumable) return task()
    clearTimeout(this.timer)
    this.busyOnDisk = true
    const timer = setInterval(() => void this.sendFrame(T.Ack, noBody, file, chunk).catch(() => {}), (this.options.idleMs ?? 30_000) / 3)
    try { await task() } finally { clearInterval(timer); this.busyOnDisk = false }
    if (!this.closed) this.idle()
  }
  private async receiverFrame(frame: Frame) {
    if (frame.type === T.Manifest && this.state.phase === 'waiting') {
      const files = validateManifest(readJson(frame.body))
      this.emit({ phase: 'confirm', files, total: files.reduce((n, f) => n + f.size, 0) })
      this.confirmTimeout()
      return
    }
    if (this.receiverVerified && this.resumable && frame.type === T.Done) { await this.sendVerified(); return }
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
      if (this.chunk % this.ackEvery === 0 || this.offset === info.size) await this.sendFrame(T.Ack, noBody, this.file, this.chunk)
    } else if (frame.type === T.FileEnd && info && frame.file === this.file && frame.chunk === this.chunk && this.offset === info.size) {
      if (readJson(frame.body) !== this.hash.clone().digestHex()) throw new Error('File checksum mismatch')
      this.idle()
      await this.onDisk(this.file, this.chunk, () => this.sink!.end(this.file))
      if (this.closed) return
      const file = this.file++, chunk = this.chunk
      this.emit({ completedFiles: this.file })
      this.chunk = 0; this.offset = 0; this.hash = new Sha256()
      if (this.file < this.state.files.length) await this.sink!.begin(this.file)
      if (!this.closed) await this.sendFrame(T.FileOk, noBody, file, chunk)
    } else if (frame.type === T.Done && this.file === this.state.files.length && !frame.body.length) {
      this.emit({ phase: 'verifying' })
      this.idle()
      await this.onDisk(this.file, 0, () => this.sink!.finish())
      if (this.closed) return
      this.receiverVerified = true
      await this.sendVerified()
    } else throw new Error('Unexpected sender frame')
  }
  private async sendVerified() {
    await this.sendFrame(T.Verified)
    // Mist queues sends asynchronously. Sender leaves after receiving VERIFIED;
    // allow the queued notification to drain rather than closing immediately.
    clearTimeout(this.timer)
    if (!this.closed) this.timer = setTimeout(() => void this.stop('done'), (this.options.idleMs ?? 30_000) * (this.resumable ? 3 : 1))
  }
  cancel(notify = true) { void this.stop(this.receiverVerified ? 'done' : 'cancelled', undefined, notify && !this.receiverVerified) }
  private async stop(phase: 'done' | 'cancelled' | 'failed' | 'expired', error?: unknown, notify = false) {
    if (this.closed) return
    this.closed = true
    this.sinkController.abort()
    clearTimeout(this.timer); clearInterval(this.retry)
    this.queue = []; this.challenges.clear(); this.checkpoints = []; this.resumeToken = ''; this.block = undefined
    // While reconnecting there is no channel, but the peer still accepts a link-key CANCEL.
    const peer = this.peer ?? this.lastPeer, codec = this.outCodec ?? this.bootstrapOut, sink = this.sink, pendingSink = this.pendingSink
    this.peer = this.lastPeer = undefined; this.sink = undefined; this.sources = undefined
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
