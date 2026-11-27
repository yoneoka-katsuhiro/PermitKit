'use strict'
function boundsForPoints(points) {
  return [
    Math.min(...points.map((p) => p[0])),
    Math.min(...points.map((p) => p[1])),
    Math.max(...points.map((p) => p[0])),
    Math.max(...points.map((p) => p[1])),
  ]
}
function plateFrame(points, overview = false) {
  const bounds = boundsForPoints(points),
    lat = (bounds[1] + bounds[3]) / 2,
    cos = Math.cos((lat * Math.PI) / 180)
  const w = 1250,
    height = 555,
    metresPerLon = 111320 * cos,
    cx = (bounds[0] + bounds[2]) / 2
  const siteWidth = Math.max(
    (bounds[2] - bounds[0]) * metresPerLon * 1.32,
    (((bounds[3] - bounds[1]) * 111320 * w) / height) * 1.4,
  )
  const groundWidth = Math.max(overview ? 3950 : 525, siteWidth)
  const halfX = groundWidth / metresPerLon / 2
  const halfY = (groundWidth * height) / w / 111320 / 2
  const proj = projection([cx - halfX, lat - halfY, cx + halfX, lat + halfY], w, height, 0)
  return { w, height, pixelRatio: 1.5, groundWidth, proj }
}
async function plate(site, kind) {
  const d = await getMap(site.context)
  const frame = plateFrame(site.points)
  const { w, height, pixelRatio } = frame
  let { groundWidth, proj } = frame
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * pixelRatio)
  canvas.height = Math.round(height * pixelRatio)
  const ctx = canvas.getContext('2d')
  ctx.scale(canvas.width / w, canvas.height / height)
  ctx.fillStyle = '#ededed'
  ctx.fillRect(0, 0, w, height)
  const requested = plateTileRange(proj, w, height, pixelRatio)
  let sourceZoom = 0
  if (requested) {
    // At most two levels of enlargement keep roads and contour lines legible on a printed page.
    const minZoom = Math.max(GSI_MIN_DETAIL, requested.z - 2)
    for (let z = requested.z; z >= minZoom; z--) {
      const range = z === requested.z ? requested : plateTileRange(proj, w, height, pixelRatio, z)
      if (await drawTileRange(ctx, range, z !== requested.z)) {
        sourceZoom = z
        break
      }
    }
  }
  if (!sourceZoom) {
    // The bundled image is a park-wide overview. Give it appropriate context at its native scale.
    const overview = plateFrame(site.points, true)
    groundWidth = overview.groundWidth
    proj = overview.proj
    const im = await imgURL(d.image)
    const [sw, ne] = d.basemap
    const a = proj.xy([sw[1], ne[0]])
    const b = proj.xy([ne[1], sw[0]])
    ctx.drawImage(im, a[0], a[1], b[0] - a[0], b[1] - a[1])
  }
  const xy = proj.xy
  grayscaleRaster(ctx, canvas.width, canvas.height)
  const features = kind === 'forest' ? d.forests : d.zones
  for (const f of features) {
    paths(ctx, f.geometry, xy)
    if (kind !== 'forest') {
      ctx.fillStyle = (colors[f.properties.z] || '#888888') + '38'
      ctx.fill('evenodd')
    }
    ctx.strokeStyle = kind === 'forest' ? '#656565' : colors[f.properties.z] || '#777777'
    ctx.lineWidth = 1.7
    ctx.stroke()
  }
  paths(ctx, { type: 'Polygon', coordinates: [siteBoundary(site)] }, xy)
  ctx.fillStyle = '#ffffff25'
  ctx.fill()
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 8
  ctx.stroke()
  ctx.strokeStyle = '#222222'
  ctx.lineWidth = 4
  ctx.stroke()
  ctx.font = 'bold 19px Arial, sans-serif'
  for (const p of site.points) {
    const [x, y] = xy(p)
    ctx.beginPath()
    ctx.arc(x, y, 4, 0, 2 * Math.PI)
    ctx.fillStyle = '#222222'
    ctx.fill()
  }
  if (kind === 'forest') {
    const found = new Set(site.hits.forests.map((f) => f.rinban_id)),
      done = new Set()
    for (const f of d.forests) {
      const id = f.properties.i
      if (!found.has(id) || done.has(id)) continue
      const rings = f.geometry.type === 'Polygon' ? f.geometry.coordinates : f.geometry.coordinates[0]
      const box = boundsForPoints(rings[0])
      const [x, y] = xy([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])
      if (x < 25 || x > w - 30 || y < 30 || y > height - 25) continue
      done.add(id)
      const name =
        f.properties.m + (f.properties.b && f.properties.b !== '0' ? '−' + f.properties.b : '')
      ctx.fillStyle = '#323232'
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 5
      ctx.strokeText(name, x, y)
      ctx.fillText(name, x, y)
    }
  }
  ctx.fillStyle = '#fffffff0'
  ctx.fillRect(12, height - 49, 340, 37)
  const rounding = 10 ** Math.floor(Math.log10((groundWidth * 190) / w))
  const m = Math.max(...[1, 2, 5].map((v) => v * rounding).filter((v) => v <= (groundWidth * 245) / w))
  const len = (m / groundWidth) * w
  ctx.strokeStyle = '#333333'
  ctx.lineWidth = 3
  ctx.beginPath()
  ctx.moveTo(23, height - 30)
  ctx.lineTo(23, height - 21)
  ctx.lineTo(23 + len, height - 21)
  ctx.lineTo(23 + len, height - 30)
  ctx.stroke()
  ctx.fillStyle = '#333333'
  ctx.font = '18px Arial, sans-serif'
  ctx.fillText(m >= 1000 ? m / 1000 + ' km' : m + ' m', 35 + len, height - 21)
  ctx.fillStyle = '#fffffff0'
  ctx.fillRect(w - 60, 12, 47, 64)
  ctx.fillStyle = '#222222'
  ctx.font = 'bold 17px Arial, sans-serif'
  ctx.fillText('N', w - 43, 34)
  ctx.beginPath()
  ctx.moveTo(w - 37, 38)
  ctx.lineTo(w - 45, 67)
  ctx.lineTo(w - 37, 59)
  ctx.lineTo(w - 29, 67)
  ctx.fill()
  return {
    data: canvas.toDataURL('image/png'),
    w,
    h: height,
    overview: !sourceZoom,
    source: sourceZoom
      ? '背景：国土地理院「標準地図」をグレースケール化' +
        (sourceZoom < requested.z ? '（保存済みのズーム' + sourceZoom + 'を拡大）' : '')
      : '背景：' + (d.overviewCredit || '国土地理院「淡色地図」を用いた概略図'),
    scale: Math.round(groundWidth / 0.158 / 100) * 100,
  }
}
function plateTileRange(p, width, height, pixelRatio, maxZoom = GSI_MAX_ZOOM) {
  // Use the next native zoom at or above the requested print resolution, up to GSI's Z18.
  const z = Math.min(maxZoom, Math.ceil(Math.log2((p.scale * 360 * pixelRatio) / 256)))
  if (z < GSI_MIN_DETAIL) return null
  const n = 2 ** z
  const tileSize = (p.scale * 360) / n
  const left = ((p.cx + 180) / 360) * n - width / (2 * tileSize)
  const top = ((180 - p.cy) / 360) * n - height / (2 * tileSize)
  return { z, left, top, tileSize, minX: Math.floor(left), maxX: Math.ceil(left + width / tileSize) - 1,
    minY: Math.floor(top), maxY: Math.ceil(top + height / tileSize) - 1 }
}
async function drawTileRange(ctx, range, savedOnly) {
  const { z, left, top, tileSize } = range
  const tiles = []
  for (let y = range.minY; y <= range.maxY; y++) {
    for (let x = range.minX; x <= range.maxX; x++) {
      tiles.push({ x, y })
    }
  }
  let next = 0
  let complete = true
  async function load() {
    while (complete && next < tiles.length) {
      const tile = tiles[next++]
      try {
        const response = await terrainTile(z, tile.x, tile.y, { savedOnly })
        tile.image = await imgURL(response.image)
      } catch {
        complete = false
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, tiles.length) }, load))
  if (!complete) return false
  // Commit a single source only after every visible tile has been decoded.
  for (const { x, y, image } of tiles)
    ctx.drawImage(image, (x - left) * tileSize, (y - top) * tileSize, tileSize + 0.25, tileSize + 0.25)
  return true
}
const nsWord = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const nsRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships'
const nsTypes = 'http://schemas.openxmlformats.org/package/2006/content-types'
const parseXML = (t) => {
  const doc = new DOMParser().parseFromString(t, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length)
    throw Error('WordテンプレートのXMLを読み取れません。')
  return doc
}
const serialize = (d) => new XMLSerializer().serializeToString(d)
const direct = (el, name) => Array.from(el.children).filter((c) => c.localName === name)
function places(d) {
  const suffix = d.sites.map((s) => s.name).join('・')
  const place = P.info.place.trim()
  const trailing = place.match(/[（(]([^()（）]*)[）)]$/)
  if (trailing) {
    const names = new Set(P.sites.map((s) => norm(s.name)))
    const entries = trailing[1].split(/[・、,，／/]/).map(norm)
    if (entries.every((n) => names.has(n)))
      return place.slice(0, trailing.index).trim() + '（' + suffix + '）'
    return place + '　調査地点　' + suffix
  }
  return place + '（' + suffix + '）'
}
function personLine(p) {
  return [p.org, p.name, p.phone, p.email].filter(Boolean).join('　')
}
async function buildWord(d, getPlate = plate) {
  const zip = await JSZip.loadAsync(
    await api('template', { kind: d.kind, bureau: d.bureau || office(d.office)?.bureau_code || '' }),
    { base64: true },
  )
  const file = 'word/document.xml',
    relFile = 'word/_rels/document.xml.rels'
  const doc = parseXML(await zip.file(file).async('string')),
    rels = parseXML(await zip.file(relFile).async('string')),
    types = parseXML(await zip.file('[Content_Types].xml').async('string'))
  const root = doc.documentElement,
    W = root.lookupNamespaceURI('w'),
    strict = W !== nsWord
  const R = root.lookupNamespaceURI('r'),
    WP = root.lookupNamespaceURI('wp'),
    A = strict
      ? 'http://purl.oclc.org/ooxml/drawingml/main'
      : 'http://schemas.openxmlformats.org/drawingml/2006/main',
    PIC = strict
      ? 'http://purl.oclc.org/ooxml/drawingml/picture'
      : 'http://schemas.openxmlformats.org/drawingml/2006/picture'
  const body = direct(root, 'body')[0],
    sect = direct(body, 'sectPr').at(-1),
    base = [...body.children],
    info = P.info,
    rec = recipient(d.office, d.kind),
    a = P.applicant
  const we = (tag, attrs = {}) => {
    const e = doc.createElementNS(W, 'w:' + tag)
    for (const [k, v] of Object.entries(attrs)) e.setAttributeNS(W, 'w:' + k, String(v))
    return e
  }
  function runText(text, props = null) {
    const r = we('r')
    if (props) r.append(props)
    String(text || '')
      .split('\n')
      .forEach((line, i) => {
        if (i) r.append(we('br'))
        const t = we('t')
        t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
        t.textContent = line
        r.append(t)
      })
    return r
  }
  // Use the formatting of the field's text run, without copying formatting of spacer runs.
  function setPara(p, text, sample) {
    const runs = direct(p, 'r')
    const old = sample || runs.find((r) => r.textContent.trim()) || runs[0]
    const props = old ? direct(old, 'rPr')[0] : direct(direct(p, 'pPr')[0] || p, 'rPr')[0]
    for (const r of runs) r.remove()
    p.append(runText(text, props?.cloneNode(true)))
  }
  function setCell(tc, text) {
    const ps = direct(tc, 'p')
    const p = ps[0]
    setPara(p, text)
    // Completed Iriomote forms use left-aligned 10 pt answers on 17 pt lines.
    // Only the answer cells change. The official labels, grid and borders stay intact.
    const props = direct(p, 'pPr')[0]
    const align = direct(props, 'jc')[0]
    align.setAttributeNS(W, 'w:val', 'start')
    const spacing = direct(props, 'spacing')[0] || we('spacing')
    spacing.setAttributeNS(W, 'w:line', strict ? '17pt' : '340')
    spacing.setAttributeNS(W, 'w:lineRule', 'exact')
    props.insertBefore(spacing, align)
    const run = direct(p, 'r')[0]
    const rp = direct(run, 'rPr')[0] || we('rPr')
    if (!rp.parentNode) run.prepend(rp)
    const size = direct(rp, 'sz')[0] || we('sz')
    size.setAttributeNS(W, 'w:val', '20')
    if (!size.parentNode) rp.append(size)
    ps.slice(1).forEach((extra) => extra.remove())
  }
  function para(text, style = 'body') {
    const p = we('p'),
      props = we('pPr'),
      rp = we('rPr')
    const heading = style === 'h' || style === 'title'
    if (heading) props.append(we('keepNext'))
    if (style === 'title') props.append(we('pageBreakBefore'))
    props.append(
      we('snapToGrid', { val: 0 }),
      we('spacing', {
        before: style === 'h' ? 115 : 0,
        after: style === 'caption' ? 70 : 60,
        line: 250,
        lineRule: 'auto',
      }),
    )
    p.append(props)
    // The appendix inherits the form's Japanese and Latin font settings.
    if (heading) rp.append(we('b'))
    if (style === 'title') rp.append(we('sz', { val: 26 }))
    if (style === 'caption') rp.append(we('sz', { val: 18 }))
    p.append(runText(text, rp))
    return p
  }
  const append = (e) => body.insertBefore(e, sect)
  const names = P.collectors.length ? P.collectors.map(personLine).join('\n') : personLine(a)
  if (d.kind !== 'forest') {
    const region = typeName(d.kind),
      article = d.kind === 'protection' ? '21' : '20'
    setPara(base[1], region + '内高山植物等（木竹以外の植物）の採取（損傷）許可申請書')
    // The completed reference uses a single centered title line.
    base[2].remove()
    setPara(
      base[4],
      '　自然公園法第' +
        article +
        '条第３項の規定により、' +
        parkName(d.park) +
        'の' +
        region +
        '内における植物の採取（損傷）の許可を受けたく、次のとおり申請します。',
    )
    setPara(base[6], jpDate(info.fileDate))
    // Align the applicant block with a paragraph indent so longer addresses wrap correctly.
    const applicantStyle = direct(base[8], 'r').at(-1)
    for (const [p, value] of [
      [base[8], '申請者　' + a.address],
      [base[9], [a.org, a.name].filter(Boolean).join('　')],
    ]) {
      const props = direct(p, 'pPr')[0]
      const indent = we('ind', { start: strict ? '150pt' : 3000 })
      props.insertBefore(indent, direct(props, 'rPr')[0] || null)
      setPara(p, value, applicantStyle)
    }
    setPara(base[11], '　' + printedAddressee(rec.addressee))
    const notes = [
      info.otherPermits && '他法令の手続き　' + info.otherPermits,
      info.owner && '土地所有関係　' + info.owner,
      info.previous && '過去の許可　' + info.previous,
      '採取者　' + (P.collectors.length ? P.collectors.map((x) => x.name).join('、') : a.name),
      '連絡先　' + personLine(activeContact()),
    ]
      .filter(Boolean)
      .join('\n')
    const values = [
      info.purpose,
      places(d),
      info.habitat,
      speciesLine(d),
      info.quantity,
      info.method,
      info.related,
      jpDate(info.start) + '（ただし、許可の日から）',
      jpDate(info.end),
      notes,
    ]
    direct(base[13], 'tr')
      .slice(0, 10)
      .forEach((tr, i) => setCell(direct(tr, 'tc').at(-1), values[i]))
  } else {
    const ps = Array.from(body.getElementsByTagNameNS(W, 'p'))
    if (!ps[16]?.textContent.includes('採取場所')) throw Error('国有林様式の入力欄を読み取れません。')
    setPara(ps[2], jpDate(info.fileDate))
    setPara(ps[4], '　' + printedAddressee(rec.addressee))
    setPara(ps[6], '申請者住所　' + a.address)
    setPara(ps[7], '氏名（名称）　' + [a.org, a.name].filter(Boolean).join('　'))
    setPara(ps[8], '連絡先　' + personLine(activeContact()))
    const agencies = new Set(d.units.map((u) => u.office))
    function compartments(s) {
      const siteAgencies = d.units
        .filter((u) => u.site === s)
        .map((u) => office(u.office))
        .filter(Boolean)
      const auto = s.hits.forests
        .filter((f) =>
          siteAgencies.some((o) => o.office_code === f.office_code && o.bureau_code === f.bureau_code),
        )
        .map(forestLabel)
      const manual = (s.manualForests || [])
        .filter((f) => agencies.has(f.office))
        .map((f) => (office(f.office)?.office_name || '') + '　' + f.compartments)
      return [...new Set([...auto, ...manual])].join('、')
    }
    const forests = P.forests.filter((f) => agencies.has(f.office || f.id) && f.name).map((f) => f.name)
    setPara(
      ps[17],
      [
        places(d),
        ...forests,
        ...d.sites.map(
          (s) => s.name + '　' + compartments(s) + (s.subcompartment ? '　' + s.subcompartment : ''),
        ),
      ].join('\n'),
    )
    setPara(ps[19], info.purpose)
    setPara(ps[21], speciesLine(d))
    setPara(ps[23], info.quantity + '\n' + info.impact)
    setPara(ps[24], '５　採取期間　自　' + jpDate(info.start) + '　至　' + jpDate(info.end))
    ;['staff', 'student', 'researcher'].forEach((k, i) => {
      if (k === info.qualification) setPara(ps[26 + i], ps[26 + i].textContent.replace('□', '☑'))
    })
  }
  // Remove empty tail paragraphs while retaining the instructions supplied with each official form.
  while (
    sect.previousElementSibling?.localName === 'p' &&
    !sect.previousElementSibling.textContent.trim() &&
    !sect.previousElementSibling.getElementsByTagNameNS(W, 'drawing').length
  )
    sect.previousElementSibling.remove()
  let pictureID = 0
  async function picture(data, width = 6.22, maxH = 3.4, sz = null) {
    const im = sz || (await imgURL(data)),
      w = im.w || im.naturalWidth,
      h = im.h || im.naturalHeight,
      inch = Math.min(width / w, maxH / h),
      cx = Math.round(w * inch * 914400),
      cy = Math.round(h * inch * 914400)
    const ext = data.startsWith('data:image/png') ? 'png' : 'jpeg',
      num = ++pictureID,
      id = 'parkmitImage' + num,
      filename = 'parkmit-' + num + '.' + ext
    zip.file('word/media/' + filename, data.split(',')[1], { base64: true })
    const rel = rels.createElementNS(nsRelationships, 'Relationship')
    rel.setAttribute('Id', id)
    rel.setAttribute('Type', R + '/image')
    rel.setAttribute('Target', 'media/' + filename)
    rels.documentElement.append(rel)
    if (![...types.documentElement.children].some((x) => x.getAttribute('Extension') === ext)) {
      const t = types.createElementNS(nsTypes, 'Default')
      t.setAttribute('Extension', ext)
      t.setAttribute('ContentType', 'image/' + ext)
      types.documentElement.append(t)
    }
    const xml = `<w:p xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:pPr><w:keepNext/><w:snapToGrid w:val="0"/><w:spacing w:after="35" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${1000 + num}" name="図 ${num}"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${num}" name="${filename}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
    append(doc.importNode(parseXML(xml).documentElement, true))
  }
  append(para('調査計画・添付図面', 'title'))
  append(para(P.title, 'h'))
  append(
    para(
      [typeName(d.kind), rec.name, jpDate(info.start) + ' ～ ' + jpDate(info.end)]
        .filter(Boolean)
        .join('　／　'),
    ),
  )
  for (const [i, s] of d.sites.entries()) {
    append(para('調査地点 ' + (i + 1) + '　' + s.name, i ? 'title' : 'h'))
    if (s.notes) append(para(s.notes))
    for (const kind of ['park', 'forest']) {
      const img = await getPlate(s, kind)
      await picture(img.data, 6.22, 2.8, img)
      const detail =
        kind === 'park'
          ? '赤＝特別保護地区　黄＝特別地域　青＝普通地域'
          : '灰線＝林班界　' + s.hits.forests.map(forestLabel).join('、')
      append(
        para(
          (kind === 'park' ? '国立公園の地種区分図' : '国有林の林班図') +
            '　黒枠＝調査範囲　' +
            detail +
            '　約1:' +
            img.scale.toLocaleString('ja-JP') +
            '　' +
            img.source +
            '　' +
            (kind === 'park' ? '区域：公園地種区分資料' : '林班：国土数値情報（2024年）'),
          'caption',
        ),
      )
    }
    for (const p of s.photos) {
      await picture(await photoSrc(p.key), 4.7, 3)
      append(para(p.caption || s.name, 'caption'))
    }
  }
  for (const k of ['selection', 'research', 'knowledge', 'disposal', 'publication'])
    if (info[k]) {
      append(para(infoNames[k], 'h'))
      append(para(info[k]))
    }
  if (P.tools.length) {
    append(para('採取に使用する道具', 'h'))
    for (const p of P.tools) {
      await picture(await photoSrc(p.key), 4.3, 2.8)
      append(para(p.caption || '使用器具', 'caption'))
    }
  }
  if (d.kind === 'forest') {
    append(para('採取者名簿', 'h'))
    append(para(names))
  }
  append(para('採取予定種一覧', 'title'))
  append(para(speciesLine(d)))
  const table = we('tbl'),
    pr = we('tblPr'),
    border = we('tblBorders')
  for (const edge of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'])
    border.append(we(edge, { val: 'single', sz: 5, color: 'A4A4A4' }))
  pr.append(we('tblW', { w: 8750, type: 'dxa' }), border, we('tblLayout', { type: 'fixed' }))
  table.append(pr)
  const widths = [800, 5100, 2850],
    grid = we('tblGrid')
  widths.forEach((w) => grid.append(we('gridCol', { w })))
  table.append(grid)
  function tableRow(values, header = false) {
    const tr = we('tr'),
      trp = we('trPr')
    trp.append(we('cantSplit'))
    if (header) trp.append(we('tblHeader'))
    tr.append(trp)
    values.forEach((v, i) => {
      const tc = we('tc'),
        props = we('tcPr')
      props.append(we('tcW', { w: widths[i], type: 'dxa' }))
      if (header) props.append(we('shd', { fill: 'EBEBEB' }))
      tc.append(props, para(v))
      tr.append(tc)
    })
    table.append(tr)
  }
  const relevant =
    d.kind === 'forest'
      ? [
          ...new Set(
            d.sites
              .flatMap((s) => s.hits.zones.map((z) => z.park_id))
              .filter((id) => P.parks.includes(id)),
          ),
        ]
      : [d.park]
  tableRow(
    ['No.', '種名', relevant.length === 1 ? parkName(relevant[0]) + 'の指定植物' : '公園の指定植物'],
    true,
  )
  d.plants.forEach((s, i) => {
    const names = relevant.filter((id) => designated(s, id))
    tableRow([
      String(i + 1),
      s.name + (s.note ? '（' + s.note + '）' : ''),
      relevant.length <= 1 ? (names.length ? '＋' : '') : names.map(parkName).join('、'),
    ])
  })
  append(table)
  zip.file(file, serialize(doc))
  zip.file(relFile, serialize(rels))
  zip.file('[Content_Types].xml', serialize(types))
  return zip.generateAsync({ type: 'base64', compression: 'DEFLATE', compressionOptions: { level: 5 } })
}
