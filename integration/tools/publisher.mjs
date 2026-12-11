import { DomUtils, parseDocument } from 'htmlparser2'
import { SafeUrlFetcher } from 'qwen-audio-agent/safe-url-fetcher'
import { validDate } from '../time.mjs'

const openPage = new SafeUrlFetcher({ timeoutMs: 2000, maxBytes: 1024 * 1024, maxRedirects: 2 })
const publicationKeys = new Set([
  'article:published_time', 'datepublished', 'pubdate', 'publishdate', 'publish_date', 'publish_time', 'publication_date', 'dc.date.issued',
])
const isoDateTime = /^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/iu
const localDate = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:日)?(?:[T ](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)?$/u
const publishedLabel = /(?:发布日期|发布时间|刊发日期|刊发时间|\bpublished(?:\s+on)?)\s*[:：]?\s*(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)/giu
const hiddenElements = new Set(['script', 'style', 'noscript', 'nav', 'footer', 'aside', 'template'])

function publicationValue(value) {
  if (typeof value !== 'string' || value.length > 80) return null
  const text = value.normalize('NFKC').trim()
  if (isoDateTime.test(text) && validDate(text.slice(0, 10))) {
    const stamp = Date.parse(text.replace(' ', 'T'))
    return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null
  }
  const parts = text.match(localDate)
  if (!parts) return null
  const [, year, month, day] = parts
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  return validDate(date) ? date : null
}

function pageIdentity(value, url) {
  if (typeof value !== 'string') return null
  const parsed = URL.parse(value, url)
  if (!parsed) return null
  return parsed.origin + parsed.pathname.replace(/\/$/u, '') + parsed.search
}

function structuredArticles(document, identities, url) {
  const articles = []
  for (const script of DomUtils.getElementsByTagName('script', document.children)) {
    if (script.attribs.type?.toLowerCase() !== 'application/ld+json') continue
    const text = DomUtils.textContent(script).trim()
    if (!text || text.length > 128 * 1024) continue
    let data
    try { data = JSON.parse(text) } catch { continue }
    const nodes = Array.isArray(data) ? data.slice(0, 100) : [data]
    for (let index = 0; index < nodes.length && index < 100; index++) {
      const node = nodes[index]
      if (!node || typeof node !== 'object') continue
      if (Array.isArray(node['@graph'])) nodes.push(...node['@graph'].slice(0, 100))
      if (node.mainEntity && typeof node.mainEntity === 'object') nodes.push(node.mainEntity)
      const types = [node['@type']].flat()
      if (!types.some(type => typeof type === 'string' && /(?:^|\/)(?:[A-Za-z]*NewsArticle|Article|BlogPosting)$/u.test(type))) continue
      const identity = node.url || node.mainEntityOfPage?.['@id'] || node.mainEntityOfPage
      if (typeof identity === 'string' && !identities.has(pageIdentity(identity, url))) continue
      articles.push(node)
    }
  }
  return articles
}

function visiblePublicationDates(document) {
  const [article] = DomUtils.getElementsByTagName('article', document.children)
  const [body] = DomUtils.getElementsByTagName('body', document.children)
  const nodes = [...(article || body)?.children || []].reverse()
  let text = ''
  while (nodes.length && text.length < 2500) {
    const node = nodes.pop()
    if (node.type === 'text') text += ' ' + node.data.slice(0, 2500 - text.length)
    else if (node.children && !hiddenElements.has(node.name) && node.attribs?.hidden === undefined
      && node.attribs?.['aria-hidden'] !== 'true') nodes.push(...[...node.children].reverse())
  }
  return [...text.matchAll(publishedLabel)].map(match => match[1])
}

function eastmoneyArticleDate(document, url) {
  const { hostname, pathname } = new URL(url)
  if (hostname !== 'finance.eastmoney.com' || !/^\/a\/\d+\.html$/u.test(pathname)) return
  const header = DomUtils.findOne(node => node.attribs?.id === 'topbox', document.children)
  if (!header) return
  const info = DomUtils.findOne(node => node.attribs?.class?.split(/\s+/u).includes('infos'), header.children)
  if (!info) return
  const lines = info.children.filter(node => node.type === 'tag').map(node => DomUtils.textContent(node).trim())
  return /^来源\s*[:：]\s*\S/u.test(lines[1] || '') ? publicationValue(lines[0]) : undefined
}

export function extractPublisherMetadata(html, url) {
  const { hostname, pathname } = new URL(url)
  // The newspaper's dated layout is a table of contents for a whole
  // edition. Its publication date does not identify an individual story.
  if (hostname === 'zqb.cyol.com' && /^\/pc\/layout\/\d{6}\/\d{2}\/node_\d+\.html$/u.test(pathname)) {
    return { dates: [], article: false }
  }
  const document = parseDocument(html)
  const [head] = DomUtils.getElementsByTagName('head', document.children)
  const meta = DomUtils.getElementsByTagName('meta', head?.children || [])
  const key = node => (node.attribs.property || node.attribs.name || node.attribs.itemprop || '').toLowerCase()
  const metaValue = (...keys) => meta.find(node => keys.includes(key(node)))?.attribs.content
  const canonical = DomUtils.getElementsByTagName('link', head?.children || [])
    .find(node => node.attribs.rel?.toLowerCase() === 'canonical')?.attribs.href
  const identities = new Set([url, canonical, metaValue('og:url')].map(value => pageIdentity(value, url)).filter(Boolean))
  const articles = structuredArticles(document, identities, url)
  const times = DomUtils.getElementsByTagName('time', document.children)
    .filter(node => node.attribs.itemprop?.toLowerCase() === 'datepublished')
  const values = [
    ...meta.filter(node => publicationKeys.has(key(node))).map(node => node.attribs.content),
    ...articles.map(article => article.datePublished),
    ...times.map(node => node.attribs.datetime || DomUtils.textContent(node)),
    ...visiblePublicationDates(document),
    eastmoneyArticleDate(document, url),
  ]
  return {
    dates: [...new Set(values.map(publicationValue).filter(Boolean))],
    title: articles.find(article => typeof article.headline === 'string')?.headline || metaValue('og:title', 'articletitle'),
    publisher: metaValue('og:site_name', 'sitename') || articles.find(article => typeof article.publisher?.name === 'string')?.publisher.name
      || (['www.sohu.com', 'm.sohu.com'].includes(hostname) && /^\/a\/\d+_\d+\/?$/u.test(pathname) ? '搜狐' : undefined),
  }
}

export async function readPublisher(url, { signal }) {
  const page = await openPage.fetch(url, { signal, rawHtml: true })
  return { url: page.url, ...extractPublisherMetadata(page.content, page.url) }
}
