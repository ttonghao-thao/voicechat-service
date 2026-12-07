import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const root = resolve(process.argv[2] || 'state/voice-evaluation')
const model = process.env.VOICE_EVAL_WHISPER_MODEL
if (!model || !existsSync(model)) throw new Error('Set VOICE_EVAL_WHISPER_MODEL to a multilingual whisper.cpp model')
const includeReceived = process.argv.includes('--received')
const selected = new Set(process.argv.slice(3).filter(argument => argument !== '--received'))
const cli = process.env.VOICE_EVAL_WHISPER_CLI || 'whisper-cli'
for (const name of readdirSync(root)) {
  if (selected.size && !selected.has(name)) continue
  const dir = join(root, name)
  const scenario = join(dir, 'case.json')
  if (!existsSync(scenario)) continue
  const record = JSON.parse(readFileSync(scenario))
  const monitorPath = join(dir, 'monitor.json')
  const nativeAudio = existsSync(monitorPath) ? JSON.parse(readFileSync(monitorPath)).nativeAudio || [] : []
  const targets = [
    ...(record.inputs || []).map(input => input.file),
    ...(record.playback || []).filter(track => track.activeBlocks).map(track => track.file),
    ...(includeReceived ? (record.inbound || []).map(track => track.file) : []),
    ...(includeReceived ? nativeAudio.map(track => track.file) : []),
  ]
  for (const file of targets) {
    const stem = basename(file, '.wav')
    const prefix = join(dir, stem + '-whisper')
    if (existsSync(prefix + '.json')) continue
    const args = ['-nostdin', '-loglevel', 'error', '-y', '-i', join(dir, file)]
    let offsetSeconds = 0
    if (stem.startsWith('playback-')) {
      const track = record.playback.find(track => track.file === file)
      const blocks = JSON.parse(readFileSync(join(dir, stem + '-timeline.json')))
      const first = blocks.findIndex(block => block.active)
      const last = blocks.findLastIndex(block => block.active)
      offsetSeconds = Math.max(0, first * track.blockMs / 1000 - 0.3)
      args.push('-ss', String(offsetSeconds),
        '-t', String((last + 1) * track.blockMs / 1000 + 0.45 - offsetSeconds))
    }
    const normalized = join(dir, stem + '-asr.wav')
    execFileSync('ffmpeg', [...args, '-ac', '1', '-ar', '16000', normalized])
    execFileSync(cli, ['--model', model, '--language', 'zh', '--no-prints',
      '--output-json', '--output-file', prefix, normalized], { stdio: 'ignore' })
    writeFileSync(prefix + '-alignment.json', JSON.stringify({ offsetSeconds }, null, 2) + '\n')
    console.log(name + '/' + file)
  }
}
