// Installed only in the Playwright browser context. The portal uses its normal
// acquisition, worklet, WebSocket, jitter buffer, and playback scheduling.
export function instrumentBrowserAudio({ inject }) {
  const Context = window.AudioContext
  if (!Context || !navigator.mediaDevices) return
  const nativeConnect = AudioNode.prototype.connect
  const injectedContexts = new WeakSet()
  const output = new Map()
  const acquisitions = []
  const clears = []
  const sources = []
  const destinationSources = new WeakSet()
  let recordPlayback = true
  const epoch = () => performance.timeOrigin + performance.now()
  let microphone

  window.WebSocket = class extends window.WebSocket {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', ({ data }) => {
        if (typeof data !== 'string' || !data.includes('playback.clear')) return
        try {
          const event = JSON.parse(data)
          if (event.type === 'playback.clear' && event.interruptId) clears.push({ id: event.interruptId, at: epoch() })
        } catch { /* A non-Gateway socket message has no playback evidence. */ }
      })
    }
  }

  const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = async constraints => {
    const device = await acquire(constraints)
    if (!constraints.audio || constraints.video || !inject) return device
    device.getTracks().forEach(track => track.stop())
    const context = new Context()
    injectedContexts.add(context)
    await context.resume()
    const destination = context.createMediaStreamDestination()
    const silence = context.createConstantSource()
    silence.offset.value = 0
    silence.connect(destination)
    silence.start()
    microphone = { context, destination }
    acquisitions.push({ context, track: destination.stream.getAudioTracks()[0] })
    return destination.stream
  }

  // Observe the mixed signal at the nodes connected to the browser's audio
  // destination. The tap emits silence into the original output graph.
  AudioNode.prototype.connect = function (destination, ...ports) {
    const connected = nativeConnect.call(this, destination, ...ports)
    const context = this.context
    if (destination !== context.destination || injectedContexts.has(context)) return connected
    if (this instanceof AudioBufferSourceNode) destinationSources.add(this)
    if (!output.has(context)) {
      const tap = context.createScriptProcessor(2048, 1, 1)
      const state = { rate: context.sampleRate, chunks: [], lastSignalAt: null, tap }
      output.set(context, state)
      tap.onaudioprocess = event => {
        const channel = event.inputBuffer.getChannelData(0)
        const start = epoch() - 1000 * channel.length / state.rate
        const pcm = new Int16Array(channel.length)
        let active = false
        for (let i = 0; i < channel.length; i++) {
          const sample = channel[i]
          active ||= Math.abs(sample) > 0.005
          pcm[i] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)))
        }
        if (active) state.lastSignalAt = start
        if (!recordPlayback) return
        const bytes = new Uint8Array(pcm.buffer)
        state.chunks.push({ at: start, active, pcm: btoa(String.fromCharCode(...bytes)) })
      }
      nativeConnect.call(tap, destination)
    }
    nativeConnect.call(this, output.get(context).tap, ports[0] ?? 0, 0)
    return connected
  }

  const startSource = AudioBufferSourceNode.prototype.start
  const stopSource = AudioBufferSourceNode.prototype.stop
  const sourceRecords = new WeakMap()
  AudioBufferSourceNode.prototype.start = function (...args) {
    const result = startSource.apply(this, args)
    if (destinationSources.has(this)) {
      const at = epoch()
      const audioStart = Math.max(this.context.currentTime, args[0] || 0)
      const leadMs = (audioStart - this.context.currentTime) * 1000
      const durationMs = (this.buffer?.duration || 0) * 1000
      const record = { at, startAt: at + leadMs, durationMs, leadMs, sampleRate: this.buffer?.sampleRate }
      sources.push(record)
      sourceRecords.set(this, record)
      this.addEventListener('ended', () => { record.endedAt = epoch() }, { once: true })
    }
    return result
  }
  AudioBufferSourceNode.prototype.stop = function (...args) {
    const result = stopSource.apply(this, args)
    const record = sourceRecords.get(this)
    if (record) record.stopAt = epoch() + Math.max(0, (args[0] || 0) - this.context.currentTime) * 1000
    return result
  }

  window.voiceEvaluation = {
    recordPlayback(enabled) { recordPlayback = enabled },
    playbackClears() { return [...clears] },
    playbackSources() { return [...sources] },
    async inject(wav) {
      if (!microphone || microphone.destination.stream.getAudioTracks()[0].readyState !== 'live') {
        throw new Error('Injected browser microphone is inactive')
      }
      const { context, destination } = microphone
      const bytes = Uint8Array.from(atob(wav), byte => byte.charCodeAt(0))
      const audio = await context.decodeAudioData(bytes.buffer)
      const source = context.createBufferSource()
      source.buffer = audio
      source.connect(destination)
      const lead = 0.07
      const start = epoch() + lead * 1000
      source.start(context.currentTime + lead)
      return { start, end: start + audio.duration * 1000, duration: audio.duration }
    },
    stats() {
      const states = [...output.values()]
      return {
        lastSignalAt: Math.max(0, ...states.map(state => state.lastSignalAt || 0)),
        activeTracks: acquisitions.filter(({ track }) => track.readyState === 'live').length,
      }
    },
    drain() {
      return [...output.values()].map(state => ({ rate: state.rate, chunks: state.chunks.splice(0) }))
    },
    preview(after) {
      for (const state of output.values()) {
        const window = state.chunks.filter(chunk => chunk.at >= after)
        const first = window.findIndex(chunk => chunk.active)
        const last = window.findLastIndex(chunk => chunk.active)
        if (first >= 0) return { rate: state.rate, chunks: window.slice(Math.max(0, first - 6), last + 8) }
      }
      return null
    },
    async close() {
      await Promise.all(acquisitions.map(async ({ context, track }) => {
        track.stop()
        if (context.state !== 'closed') await context.close()
      }))
    },
  }
}
