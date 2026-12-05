import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const outputDirectory = process.argv[2]
if (!outputDirectory) {
  throw new Error('Usage: node docs/ops/email-marketing/render.mjs <output-directory>')
}

const readJson = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))
const catalog = await readJson('./campaigns.json')
const translations = { pt: await readJson('./locales/pt.json'), es: await readJson('./locales/es.json') }

// Brand (matches the app, the site's share image and the transactional emails).
const ASSET_ORIGIN = 'https://xtimator.com'
const LOGO_URL = ASSET_ORIGIN + '/email/xtimator-logo-white.png' // 668x128, shown at 146x28
const MARK_URL = ASSET_ORIGIN + '/email/xtimator-mark.png' // 96x96, shown at 22x22
const C = { navy: '#11182B', ink: '#11182B', body: '#3E4A5E', muted: '#6B7689', blue: '#3B6AEF', soft: '#7FA4F4', line: '#E3E8F0' }
const FONT = "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

// Xphere fills this token with the recipient's signed opt-out link (marketing sends).
const UNSUBSCRIBE_TOKEN = '{{unsubscribe_url}}'

const LOCALES = {
  en: {
    lang: 'en-US',
    folder: 'Xtimator · EN',
    campaigns: { lead: 'Getting started', activation: 'Your first estimate', share: 'Sharing estimates', upgrade: 'Plans', paid: 'Pro setup', return: 'Welcome back', editorial: 'Tips and news' },
    of: 'of',
    why: 'You’re receiving this because you subscribed to Xtimator tips and product news.',
    unsubscribe: 'Unsubscribe'
  },
  pt: {
    lang: 'pt-BR',
    folder: 'Xtimator · PT-BR',
    campaigns: translations.pt.campaigns,
    of: 'de',
    why: 'Você recebe este e-mail porque se inscreveu para receber dicas e novidades do Xtimator.',
    unsubscribe: 'Cancelar inscrição'
  },
  es: {
    lang: 'es-US',
    folder: 'Xtimator · ES',
    campaigns: translations.es.campaigns,
    of: 'de',
    why: 'Recibes este correo porque te suscribiste a consejos y novedades de Xtimator.',
    unsubscribe: 'Cancelar suscripción'
  }
}

const escapedCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeHtml = (value) => value.replace(/[&<>"']/g, (character) => escapedCharacters[character])

function trackedUrl(email, campaignId, locale) {
  const url = new URL(email.url)
  if (!['https://xtimator.com', 'https://docs.xtimator.com'].includes(url.origin)) {
    throw new Error('Unexpected CTA origin in ' + email.id)
  }
  url.searchParams.set('utm_source', 'xphere')
  url.searchParams.set('utm_medium', 'email')
  url.searchParams.set('utm_campaign', 'xtimator_' + campaignId)
  url.searchParams.set('utm_content', email.id + '_' + locale)
  return url.toString()
}

/**
 * The email body as one table-based fragment: the content of Xphere's single
 * raw-HTML block, rendered with frame "none". Inline styles only and only
 * tags, attributes and CSS that Xphere's sanitizer keeps: no <style>, media
 * queries, bgcolor, background-image or data: URIs. The layout is fluid, so
 * it needs no media queries on phones.
 */
function renderFragment(copy, ui, eyebrow, url) {
  const paragraphs = copy.body.map((paragraph) => (
    `<p style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:26px;color:${C.body};">${escapeHtml(paragraph)}</p>`
  )).join('\n')
  const callout = copy.callout
    ? `<p style="margin:4px 0 22px;padding:2px 0 2px 14px;border-left:3px solid ${C.blue};font-family:${FONT};font-size:15px;line-height:24px;color:${C.ink};">${escapeHtml(copy.callout)}</p>`
    : ''
  const stripe = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;"><tr>
  <td width="70%" style="border-top:4px solid ${C.blue};font-size:0;line-height:0;"></td>
  <td width="30%" style="border-top:4px solid ${C.soft};font-size:0;line-height:0;"></td>
</tr></table>`

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
<tr><td align="center" style="background-color:${C.navy};padding:0 24px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
    <tr><td style="padding:22px 0;"><img src="${LOGO_URL}" width="146" height="28" alt="Xtimator" style="display:block;width:146px;height:28px;border:0;"></td></tr>
  </table>
</td></tr>
<tr><td style="padding:0;">${stripe}</td></tr>
<tr><td align="center" style="padding:0 24px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
    <tr><td style="padding:36px 0 30px;">
      <p style="margin:0 0 10px;font-family:${FONT};font-size:12px;line-height:16px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${C.blue};">${escapeHtml(eyebrow)}</p>
      <h1 style="margin:0 0 18px;font-family:${FONT};font-size:28px;line-height:35px;font-weight:800;color:${C.ink};">${escapeHtml(copy.headline)}</h1>
      ${paragraphs}
      ${callout}
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 0;"><tr>
        <td style="background-color:${C.blue};border-radius:10px;">
          <a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:15px 26px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(copy.cta)} &rarr;</a>
        </td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:22px 0 34px;border-top:1px solid ${C.line};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
        <td valign="middle" style="padding:0 10px 0 0;"><img src="${MARK_URL}" width="22" height="22" alt="" style="display:block;width:22px;height:22px;border:0;"></td>
        <td valign="middle" style="font-family:${FONT};font-size:14px;line-height:20px;font-weight:700;color:${C.ink};">Xtimator</td>
      </tr></table>
      <p style="margin:12px 0 0;font-family:${FONT};font-size:12px;line-height:19px;color:${C.muted};">${escapeHtml(ui.why)}<br>
        <a href="${UNSUBSCRIBE_TOKEN}" style="color:${C.muted};text-decoration:underline;">${escapeHtml(ui.unsubscribe)}</a></p>
    </td></tr>
  </table>
</td></tr>
</table>`
}

function renderPreviewDocument(copy, ui, fragment) {
  return `<!doctype html>
<html lang="${ui.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(copy.subject)}</title>
</head>
<body style="margin:0;padding:0;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(copy.preheader)}</div>
${fragment.replace(UNSUBSCRIBE_TOKEN, '#')}
</body>
</html>
`
}

function renderPlainText(copy, ui, url) {
  return [
    copy.headline,
    ...copy.body,
    ...(copy.callout ? [copy.callout] : []),
    copy.cta + ': ' + url,
    ['Xtimator', ui.why, ui.unsubscribe + ': ' + UNSUBSCRIBE_TOKEN].join('\n')
  ].join('\n\n') + '\n'
}

function localizedCopy(email, locale) {
  if (locale === 'en') return email
  const copy = translations[locale].emails[email.id]
  if (!copy) throw new Error(`Missing ${locale} copy for ${email.id}`)
  if (copy.body.length !== email.body.length || Boolean(copy.callout) !== Boolean(email.callout)) {
    throw new Error(`The ${locale} copy for ${email.id} does not match the English structure`)
  }
  return copy
}

const templates = []
const subjects = Object.fromEntries(Object.keys(LOCALES).map((locale) => [locale, new Set()]))
const ids = new Set()

const campaigns = catalog.campaigns.map((campaign) => {
  let previousDay = 0
  return {
    ...campaign,
    emails: campaign.emails.map((email, index) => {
      if (!email.id.startsWith(campaign.id + '-') || !/^[a-z]+-\d{2}$/.test(email.id) || ids.has(email.id)) {
        throw new Error('Duplicate or invalid email ID: ' + email.id)
      }
      ids.add(email.id)
      const scheduled = campaign.id !== 'editorial'
      if (scheduled && (!Number.isInteger(email.day) || email.day < previousDay)) {
        throw new Error('Invalid cadence for ' + email.id)
      }
      if (!scheduled && email.day !== undefined) {
        throw new Error('Editorial sends require a scheduled issue: ' + email.id)
      }
      const delayHours = scheduled ? (email.day - previousDay) * 24 : null
      previousDay = email.day

      const versions = {}
      for (const [locale, ui] of Object.entries(LOCALES)) {
        const copy = localizedCopy(email, locale)
        if (subjects[locale].has(copy.subject)) throw new Error(`Duplicate ${locale} subject: ${copy.subject}`)
        if (copy.subject.length > 68 || copy.preheader.length > 100 || copy.body.length === 0) {
          throw new Error(`Review ${locale} inbox copy for ${email.id}`)
        }
        subjects[locale].add(copy.subject)
        const label = ui.campaigns[campaign.id]
        if (!label) throw new Error(`Missing ${locale} label for campaign ${campaign.id}`)
        const eyebrow = scheduled ? `${label} · ${index + 1} ${ui.of} ${campaign.emails.length}` : label
        const url = trackedUrl(email, campaign.id, locale)
        const fragment = renderFragment(copy, ui, eyebrow, url)
        const xphereTemplateId = locale === 'en' ? email.xphereTemplateId : translations[locale].emails[email.id].xphereTemplateId ?? null
        const version = {
          locale: ui.lang,
          xphereTemplateId,
          name: `XTIMATOR • ${locale.toUpperCase()} • ${email.id.toUpperCase()} • ${copy.subject}`,
          folder: ui.folder,
          subject: copy.subject,
          preheader: copy.preheader,
          trackedUrl: url,
          document: {
            frame: 'none',
            lang: ui.lang,
            backgroundColor: 'transparent',
            contentWidth: 600,
            fontFamily: FONT,
            sections: [{
              id: 'xtimator-email',
              layout: 1,
              backgroundColor: 'transparent',
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              columns: [[{ id: 'xtimator-body', blockType: 'html', content: fragment }]]
            }]
          },
          htmlBody: renderPreviewDocument(copy, ui, fragment),
          plainBody: renderPlainText(copy, ui, url)
        }
        versions[locale] = version
        templates.push({ emailId: email.id, campaignId: campaign.id, ...version })
      }
      return { id: email.id, day: email.day, delayHours, versions }
    })
  }
})

const previewData = JSON.stringify(templates.map((template) => ({
  key: template.emailId + '.' + template.locale,
  emailId: template.emailId,
  locale: template.locale,
  subject: template.subject,
  preheader: template.preheader
}))).replaceAll('<', '\\u003c')
const emailOptions = catalog.campaigns.map((campaign) => `
    <optgroup label="${escapeHtml(campaign.name)}">${campaign.emails.map((email) => `
      <option value="${email.id}">${email.day === undefined ? '' : 'Day ' + email.day + ' · '}${escapeHtml(email.subject)}</option>`).join('')}
    </optgroup>`).join('')
const localeOptions = Object.values(LOCALES).map((ui) => `<option value="${ui.lang}">${ui.lang}</option>`).join('')

const index = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Xtimator email previews</title>
<style>
  *{box-sizing:border-box}body{margin:0;background:#f3f5f9;color:#11182b;font:16px/1.5 system-ui,sans-serif}
  main{max-width:1180px;margin:32px auto;padding:0 18px}h1{font-size:clamp(26px,4vw,36px);letter-spacing:-.03em;margin:0 0 18px}
  .pickers{display:grid;grid-template-columns:1fr 160px;gap:12px}label{display:block;font-weight:650;margin-bottom:6px}
  select{width:100%;font:inherit;padding:10px 12px;background:#fff;border:1px solid #aab9d2;border-radius:8px}
  .details{margin:14px 0;padding:14px 16px;background:#fff;border:1px solid #dfe5ef;border-radius:10px}p{margin:0 0 4px}
  .links{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:10px}a{color:#2445aa}
  .frames{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap}.frame span{display:block;font-size:13px;font-weight:650;margin-bottom:6px}
  iframe{border:1px solid #dfe5ef;border-radius:12px;background:#fff}#desktop{width:760px;height:860px;max-width:100%}#mobile{width:375px;height:860px}
</style></head>
<body><main>
  <h1>Xtimator email previews</h1>
  <div class="pickers">
    <div><label for="email">Campaign email</label><select id="email">${emailOptions}</select></div>
    <div><label for="locale">Language</label><select id="locale">${localeOptions}</select></div>
  </div>
  <section class="details" aria-label="Inbox preview">
    <p><strong>Subject</strong> <span id="subject"></span></p>
    <p><strong>Preheader</strong> <span id="preheader"></span></p>
    <div class="links"><a id="html" download>HTML source</a><a id="text" download>Plain text</a><a href="xphere-templates.json" download>Xphere templates</a></div>
  </section>
  <div class="frames">
    <div class="frame"><span>Desktop</span><iframe id="desktop" title="Desktop preview" sandbox></iframe></div>
    <div class="frame"><span>Phone · 375 px</span><iframe id="mobile" title="Phone preview" sandbox></iframe></div>
  </div>
</main>
<script>
  const emails = ${previewData}
  const emailPicker = document.getElementById('email')
  const localePicker = document.getElementById('locale')
  function updatePreview() {
    const email = emails.find(item => item.emailId === emailPicker.value && item.locale === localePicker.value) ?? emails[0]
    const file = email.locale + '/' + email.emailId
    document.getElementById('subject').textContent = email.subject
    document.getElementById('preheader').textContent = email.preheader
    document.getElementById('desktop').src = file + '.html'
    document.getElementById('mobile').src = file + '.html'
    document.getElementById('html').href = file + '.html'
    document.getElementById('text').href = file + '.txt'
  }
  emailPicker.addEventListener('change', updatePreview)
  localePicker.addEventListener('change', updatePreview)
  updatePreview()
</script></body></html>
`

await Promise.all(Object.values(LOCALES).map((ui) => mkdir(join(outputDirectory, ui.lang), { recursive: true })))
await Promise.all([
  ...templates.flatMap((template) => [
    writeFile(join(outputDirectory, template.locale, template.emailId + '.html'), template.htmlBody),
    writeFile(join(outputDirectory, template.locale, template.emailId + '.txt'), template.plainBody)
  ]),
  writeFile(join(outputDirectory, 'index.html'), index),
  writeFile(join(outputDirectory, 'xphere-templates.json'), JSON.stringify({
    status: 'draft',
    unsubscribeToken: UNSUBSCRIBE_TOKEN,
    templates: templates.map(({ htmlBody, ...template }) => template),
    campaigns
  }, null, 2) + '\n')
])

console.log(`Rendered ${templates.length} templates (${ids.size} emails × ${Object.keys(LOCALES).length} languages) across ${campaigns.length} campaigns.`)
