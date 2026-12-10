const emptyPcm = Object.freeze({ voiced: false, nonZero: false, durationMs: 0 })

export function pcmActivity(audio, sampleRate) {
  if (typeof audio !== 'string' || !sampleRate || audio.length > sampleRate * 8
    || audio.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(audio)) return emptyPcm
  const pcm = Buffer.from(audio, 'base64')
  if (!pcm.length || pcm.length % 2) return emptyPcm
  const samples = pcm.length / 2
  let sum = 0
  let peak = 0
  for (let offset = 0; offset + 1 < pcm.length; offset += 4) {
    const sample = pcm.readInt16LE(offset)
    sum += sample * sample
    peak = Math.max(peak, Math.abs(sample))
  }
  return {
    voiced: peak >= 500 && sum / Math.ceil(samples / 2) >= 180 ** 2,
    nonZero: peak !== 0 || pcm.some(byte => byte !== 0),
    durationMs: samples * 1000 / sampleRate,
  }
}
