import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const build = resolve(root, '.build')
const target = resolve(build, 'qwen')
const upstream = 'https://github.com/QwenAudio/qwen-audio-agent.git'
const commit = 'e43cf3f3a4c9c89c2f3cc211fe26ebf27a171da5'
const patches = [resolve(root, 'patches/qwen-host.patch')]
const fingerprint = [commit, ...patches.map(path => createHash('sha256').update(readFileSync(path)).digest('hex'))].join('\n')
const stamp = resolve(target, '.voicechat-source')
if (existsSync(stamp) && readFileSync(stamp, 'utf8') === fingerprint) process.exit(0)

mkdirSync(build, { recursive: true })
const temporary = mkdtempSync(resolve(build, 'qwen-source-'))
const git = (...args) => execFileSync('git', args, { cwd: temporary, stdio: 'inherit' })
try {
  git('init', '--quiet')
  git('remote', 'add', 'upstream', upstream)
  git('fetch', '--quiet', '--depth=1', 'upstream', commit)
  git('checkout', '--quiet', '--detach', commit)
  git('apply', '--check', ...patches)
  git('apply', ...patches)
  writeFileSync(resolve(temporary, '.voicechat-source'), fingerprint)
  rmSync(target, { recursive: true, force: true })
  renameSync(temporary, target)
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
