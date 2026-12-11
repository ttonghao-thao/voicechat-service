import { calendarDate, spokenCount, spokenCountPattern } from '../time.mjs'

const literal = text => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
const separator = '[，,。.!！：:\\s]+'
const temperature = `(?<negative>零下|负|-)?(?<whole>${spokenCountPattern})`
  + `(?:(?:点|\\.)(?<fraction>[0-9零一二两三四五六七八九]{1,3}))?(?:摄氏度|°C|度)`
  + `(?<spokenFraction>[0-9零一二两三四五六七八九]{1,3})?`
const qualifier = '(?:大概|大约|大致|约|差不多)'
const digit = value => /^\d$/u.test(value) ? value : String(spokenCount(value))

export function matchesCurrentWeatherCaption(facts, caption, now) {
  if (!facts || facts.temperature.unit !== '°C' || calendarDate(now, facts.timezone) !== facts.date) return false
  const city = facts.place.split('，')[0].normalize('NFKC')
  const condition = facts.condition.normalize('NFKC')
  const prefix = `(?:(?:我查一下|查到了|我查到了|好的|好)${separator})*`
  const timing = '(?:今天|今日|目前|现在|当前|此刻)?'
  const statement = new RegExp(`^${prefix}${literal(city)}(?:市)?${timing}(?:的?天气)?[，,:：\\s]*(?:是|为|有)?${literal(condition)}(?:天)?`
    + `${separator}${timing}(?:实况)?(?:气温|温度)(?:是|为|在)?${qualifier}?${temperature}`
    + '(?:左右|上下|(?<excess>多|出头))?(?=$|[，,。.!！；;\\s])', 'u')
  const text = caption.normalize('NFKC').trim()
  const match = text.match(statement)
  if (!match || /(?:温度|气温|最高|最低|零下|摄氏|华氏|[0-9零一二三四五六七八九]度|天气|晴|雾|雨|雪|多云|阴天)/u
    .test(text.slice(match[0].length))) return false
  const { whole, fraction, spokenFraction, negative, excess } = match.groups
  if (fraction && spokenFraction) return false
  const decimals = [...(fraction || spokenFraction || '')].map(digit).join('')
  const value = (spokenCount(whole) + Number(`0.${decimals || '0'}`)) * (negative ? -1 : 1)
  const expected = facts.temperature.value
  if (excess) {
    const remainder = (expected - value) * (negative ? -1 : 1)
    return !decimals && remainder > 0 && remainder < 1
  }
  return value === Number(expected.toFixed(decimals.length))
}
