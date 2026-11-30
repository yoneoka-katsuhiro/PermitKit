'use strict'

// Editable 4:3 attachment, matching the supplied field-survey annex.
async function buildSiteSlides(d, getPlate = plate) {
  const deck = new PptxGenJS()
  const size = { w: 10, h: 7.5 }
  const margin = 0.55,
    bodyWidth = size.w - 2 * margin
  deck.defineLayout({ name: '調査別紙', width: size.w, height: size.h })
  deck.layout = '調査別紙'
  deck.author = officeDocumentText([P.applicant.org, P.applicant.name].filter(Boolean).join(' '))
  deck.subject = officeDocumentText(d.label)
  deck.title = officeDocumentText(P.title + '　調査計画・添付図面')
  deck.theme = { headFontFace: 'Arial', bodyFontFace: 'Arial', lang: 'ja-JP' }

  function text(slide, value, position, options = {}) {
    if (!value) return
    // One string lets PowerPoint keep Japanese text and Western digits in the same paragraph.
    slide.addText(officeDocumentText(value), {
      ...position,
      fontFace: 'Arial',
      lang: 'ja-JP',
      fontSize: 16,
      color: '202020',
      margin: 0,
      valign: 'top',
      fit: 'shrink',
      align: 'left',
      ...options,
    })
  }
  function page(title) {
    const slide = deck.addSlide()
    slide.background = { color: 'FFFFFF' }
    text(
      slide,
      title,
      { x: margin, y: 0.38, w: bodyWidth, h: 0.57 },
      { fontSize: 22, bold: true, objectName: '見出し' },
    )
    return slide
  }
  // Account for Japanese glyph widths as well as paragraph breaks. Long annotations become
  // further slides instead of disappearing below the fixed page or shrinking to unreadable type.
  const measure = document.createElement('canvas').getContext('2d')
  function paragraphs(value, width, font, linesPerPage) {
    measure.font = font + 'px Arial, "Hiragino Sans", sans-serif'
    const max = width * 72 * 0.94,
      lines = []
    for (const para of officeDocumentText(value).split('\n')) {
      let line = '',
        used = 0
      for (const ch of para) {
        const width = measure.measureText(ch).width
        if (line && used + width > max) {
          lines.push(line)
          line = ''
          used = 0
        }
        line += ch
        used += width
      }
      lines.push(line)
    }
    const parts = []
    for (let i = 0; i < lines.length; i += linesPerPage)
      parts.push(lines.slice(i, i + linesPerPage).join('\n'))
    return parts
  }
  function section(name, value) {
    if (!value?.trim()) return
    paragraphs(value.trim(), bodyWidth, 16, 17).forEach((part, i) => {
      const slide = page(name + (i ? '（続き）' : ''))
      text(
        slide,
        part,
        { x: margin, y: 1.13, w: bodyWidth, h: 5.88 },
        { fontSize: 16, objectName: officeDocumentText(name) },
      )
    })
  }
  function fitted(w, h, x, y, bw, bh) {
    const factor = Math.min(bw / w, bh / h),
      width = w * factor,
      height = h * factor
    return { x: x + (bw - width) / 2, y: y + (bh - height) / 2, w: width, h: height }
  }
  const cover = deck.addSlide()
  cover.background = { color: 'FFFFFF' }
  text(
    cover,
    d.label + '　別紙',
    { x: 0.65, y: 1.6, w: 8.7, h: 0.55 },
    { align: 'center', fontSize: 17 },
  )
  text(
    cover,
    P.title,
    { x: 0.65, y: 2.46, w: 8.7, h: 1.21 },
    { align: 'center', fontSize: 25, bold: true, valign: 'mid', objectName: '調査名' },
  )
  const contact = activeContact()
  const people = [
    ['申請者', [P.applicant.org, P.applicant.name].filter(Boolean).join('　')],
    ['担当者', [contact.org, contact.name].filter(Boolean).join('　')],
    ['調査期間', [jpDate(P.info.start), jpDate(P.info.end)].filter(Boolean).join(' ～ ')],
  ]
    .filter(([, val]) => val)
    .map(([k, val]) => k + '　' + val)
  people.forEach((person, i) =>
    text(cover, person, { x: 1.0, y: 4.35 + 0.4 * i, w: 8, h: 0.38 }, { align: 'center', fontSize: 15 }),
  )

  async function photoPage(image, title, caption) {
    const data = await photoSrc(image.key)
    const bitmap = await imgURL(data)
    const slide = page(title)
    slide.addImage({
      data,
      ...fitted(bitmap.naturalWidth, bitmap.naturalHeight, margin, 1.1, bodyWidth, 4.9),
      objectName: '写真',
      altText: officeDocumentText(caption || title),
    })
    const parts = paragraphs(caption || '', bodyWidth, 13, 4)
    text(
      slide,
      parts[0],
      { x: margin, y: 6.14, w: bodyWidth, h: 1.02 },
      { fontSize: 13, objectName: '写真の説明' },
    )
    if (parts.length > 1) section(title + '　写真の説明', parts.slice(1).join('\n'))
  }

  for (const [index, site] of d.sites.entries()) {
    const label = '採取地' + (index + 1) + '　' + site.name
    const zoneNames = [
      ...new Set(
        site.hits.zones.map((z) => parkName(z.park_id) + ' ' + (zones[z.zone_code] || z.zone_code)),
      ),
    ]
    const localForests = Array.from(
      new Set([
        ...site.hits.forests.map(forestLabel),
        ...(site.manualForests || []).map((f) => f.compartments),
        ...(site.subcompartment ? [site.subcompartment] : []),
      ]),
    )
    for (const kind of ['park', 'forest']) {
      const img = await getPlate(site, kind)
      const mapName = kind === 'park' ? '公園の地種区分図' : '国有林の林班図'
      const slide = page(label + '　' + mapName)
      slide.addImage({
        data: img.data,
        ...fitted(img.w, img.h, margin, 1.02, bodyWidth, 4.3),
        objectName: mapName,
        altText: officeDocumentText(site.name + 'の' + mapName),
      })
      const legend =
        kind === 'park'
          ? '黒枠：調査範囲　赤：特別保護地区　黄：特別地域　青：普通地域'
          : '黒枠：調査範囲　灰線：林班界'
      text(
        slide,
        legend,
        { x: margin, y: 5.44, w: bodyWidth, h: 0.31 },
        { fontSize: 13, objectName: '凡例' },
      )
      const mention = kind === 'park' ? zoneNames.join('、') : localForests.join('、')
      const parts = paragraphs(mention, bodyWidth, 13, 4)
      text(
        slide,
        parts[0],
        { x: margin, y: 5.91, w: bodyWidth, h: 1.0 },
        { fontSize: 13, objectName: '地種区分・林班' },
      )
      text(
        slide,
        img.source +
          '　' +
          (kind === 'park' ? '区域：公園地種区分資料' : '林班：国土数値情報（2024年）'),
        { x: margin, y: 7.01, w: bodyWidth, h: 0.26 },
        { fontSize: 10, color: '555555', objectName: '出典' },
      )
      if (parts.length > 1)
        section(
          label + '　' + (kind === 'park' ? '地種区分' : '林班') + '（続き）',
          parts.slice(1).join('\n'),
        )
    }
    section(label + '　現地の状況', site.notes)
    for (const [i, photo] of site.photos.entries())
      await photoPage(photo, label + '　現地写真' + (i + 1), photo.caption)
  }

  section(
    '調査概要',
    [
      ['調査目的', P.info.purpose],
      ['場所', applicationPlace(d)],
      ['行為地及びその付近の状況', P.info.habitat],
    ]
      .filter(([, v]) => v?.trim())
      .map(([label, v]) => label + '\n' + v)
      .join('\n\n'),
  )
  for (const key of ['selection', 'research', 'knowledge', 'disposal', 'publication'])
    section(infoNames[key], P.info[key])
  section(
    '採取する数量と方法',
    [
      ['数量', P.info.quantity],
      ['方法', P.info.method],
      ['必要量の理由と植生への影響', P.info.impact],
    ]
      .filter(([, v]) => v?.trim())
      .map(([label, v]) => label + '\n' + v)
      .join('\n\n'),
  )
  for (const [i, image] of P.tools.entries())
    await photoPage(image, '採取に使用する道具 ' + (i + 1), image.caption)
  // PptxGenJS assigns the same typeface to Latin and East Asian glyphs. Override only the
  // East Asian font on the generated text, leaving the original paragraph structure intact.
  const archive = await JSZip.loadAsync(await deck.write({ outputType: 'arraybuffer' }))
  for (const file of archive.file(/^ppt\/slides\/slide\d+\.xml$/)) {
    const xml = await file.async('string')
    archive.file(file.name, xml.replaceAll('<a:ea typeface="Arial"', '<a:ea typeface="Hiragino Sans"'))
  }
  return archive.generateAsync({ type: 'base64', compression: 'DEFLATE' })
}
