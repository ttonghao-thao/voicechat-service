import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addDays, calendarDate, currentDateTimeOnly, startOfDay, timeContext, validDate, validTimeZone } from '../integration/time.mjs'

test('trusted time keeps the input anchor while sampling the running clock in an IANA timezone', () => {
  let now = new Date('2026-12-31T15:59:59Z')
  const request = { clock: { now: () => now }, requestReceivedAt: now.valueOf(), timeZone: 'Asia/Shanghai', timeZoneSource: 'browser' }
  assert.equal(timeContext(request).local_date, '2026-12-31')
  now = new Date('2026-12-31T16:30:00Z')
  const sampled = timeContext(request)
  assert.equal(sampled.request_received_at_utc, '2026-12-31T15:59:59.000Z')
  assert.equal(sampled.now_local, '2027-01-01T00:30:00+08:00')
  assert.equal(sampled.weekday, 'Friday')
  assert.equal(sampled.timezone_source, 'browser')
  assert.equal(timeContext({ now, timeZone: 'invalid' }).local_date, null)
  assert.equal(validTimeZone('+08:00'), null)
})

test('calendar arithmetic handles leap dates, year boundaries and both DST day lengths', () => {
  assert.ok(validDate('2028-02-29'))
  assert.equal(validDate('2026-02-29'), false)
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.equal(calendarDate(Date.parse('2026-12-31T23:45Z'), 'Asia/Shanghai'), '2027-01-01')
  const dayLength = (date, zone) => (startOfDay(addDays(date, 1), zone) - startOfDay(date, zone)) / 3_600_000
  assert.equal(dayLength('2026-03-29', 'Europe/London'), 23)
  assert.equal(dayLength('2026-10-25', 'Europe/London'), 25)
})

test('native time paraphrases include IANA timezone IDs without swallowing mixed tasks', () => {
  assert.ok(currentDateTimeOnly('查询当前准确时刻，时区 Asia/Shanghai'))
  assert.ok(currentDateTimeOnly('查询当前北京时间'))
  assert.ok(currentDateTimeOnly('请查询伦敦现在的日期和星期几。'))
  assert.ok(currentDateTimeOnly('请查询伦敦现在的日期和。和星期几？'))
  assert.equal(currentDateTimeOnly('现在几点，顺便查北京明天的天气。'), false)
  assert.equal(currentDateTimeOnly('现在的日期和。和星期几，并查天气？'), false)
})
