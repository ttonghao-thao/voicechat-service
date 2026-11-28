import { loadToolConfig, validTimeZone } from '../integration/config.mjs'
import { createBusinessTools, toolNames } from '../integration/tools/index.mjs'

try {
  const [name, ownerId, raw, timeZone = ''] = process.argv.slice(2)
  if (!toolNames.includes(name) || !ownerId || !raw) {
    throw new Error('Usage: npm run probe:tools -- TOOL OWNER JSON [TIMEZONE]')
  }
  const args = JSON.parse(raw)
  const result = await createBusinessTools(loadToolConfig()).execute(name, args, {
    ownerId, signal: AbortSignal.timeout(120000), timeZone: validTimeZone(timeZone),
    locale: 'zh-CN', originalTask: args.query, publicSearch: name === 'web_search',
  })
  console.log(JSON.stringify({ tool: name, ok: result.ok, status: result.status, sources: result.sources.length, errorCode: result.errorCode }))
  if (!result.ok) process.exitCode = 1
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
