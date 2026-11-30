'use strict'

// This entry point runs in the MCP process's own offscreen page. Tool calls are serialized
// by the native transport. The active GUI's project, route and autosave are never involved.
function mcpPark(value) {
  return catalog.parks?.find((p) => [p.park_id, p.park_name].some((key) => norm(key) === norm(value)))
}
function mcpOfficeRow(row) {
  const { office_id, office_name, park_id, role, jurisdiction, parent_office, email, phone, source_url, verified_on } = row
  return { office_id, office_name, park_id, role, jurisdiction, parent_office, email, phone, source_url, verified_on }
}
async function mcpSearch({ kind, park, query = '', limit = 30, offset = 0 }) {
  const region = park ? mcpPark(park) : null
  if ((park && !region) || (!region && ['species', 'nearby_ferns'].includes(kind)))
    throw Error('search_catalogで公園を検索し、parkに公園IDまたは正式名称を指定してください。')
  const needle = norm(query)
  let rows, coverage
  if (kind === 'parks') {
    rows = (region ? [region] : catalog.parks).map(({ park_id, park_name, zone_vintage, official_url }) =>
      ({ park_id, park_name, zone_vintage, official_url }))
  } else if (kind === 'offices') {
    rows = catalog.offices.filter((o) => !region || o.park_id === region.park_id).map(mcpOfficeRow)
  } else if (kind === 'species') {
    const table = await api('species', { park: region.park_id })
    coverage = table.coverage
    rows = table.rows
  } else if (kind === 'nearby_ferns') {
    const distribution = await loadFernDistribution()
    if (!distribution) throw Error('シダ植物の標本分布データがありません。')
    const nearby = new Set(await api('nearbyFernMeshes', { park: region.park_id, cells: distribution.cells }))
    rows = []
    for (const record of distribution.records) {
      const meshCount = record.all.reduce((count, cell) => count + Number(nearby.has(cell)), 0)
      if (meshCount) rows.push({ name_ja: record.fern.name, scientific_name: record.fern.sci, meshCount })
    }
  } else throw Error('検索する資料の種類を確認してください。')
  const filtered = rows.filter((row) => Object.values(row).some((entry) => norm(entry).includes(needle)))
  const matches = filtered.slice(offset, offset + limit)
  return {
    matches, total: filtered.length, nextOffset: offset + matches.length < filtered.length ? offset + matches.length : null,
    ...(coverage ? { coverage } : {}), ...(region ? { park: region.park_id } : {}),
    ...(kind === 'nearby_ferns' ? { radiusKm: 100, source: 'https://doi.org/10.5061/dryad.4362p32' } : {}),
  }
}
function mcpValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
function mcpPerson(value = {}) {
  return Object.fromEntries(Object.keys(personFields).map((field) => [field, (value[field] || '').trim()]))
}
function mcpMergePerson(previous, supplied) {
  if (supplied?.name && norm(supplied.name) !== norm(previous?.name)) return mcpPerson(supplied)
  return mcpPerson({ ...previous, ...supplied })
}
function mcpJurisdiction(options, place, park) {
  const location = norm(place).replaceAll(norm(parkName(park)), '')
  // A road, an exclusion or a partial municipality cannot be decided from a place name.
  const named = options.filter((o) =>
    !/[（）()側部除以]/.test(o.jurisdiction) && o.jurisdiction.split(/\s+/u).some((word) =>
      /[都道府県市区町村郡島]$/u.test(word) && location.includes(norm(word))))
  if (named.length !== 1) return null
  for (const o of options.filter((o) => o !== named[0])) {
    const officePlace = o.office_name.replace(/(?:自然保護官事務所|管理官事務所|管理事務所)$/, '')
    if (officePlace !== o.office_name && location.includes(norm(officePlace))) return null
    if (o.jurisdiction.split(/[\s（(]/u).some((word) =>
        /[都道府県市区町村郡島]$/u.test(word) && location.includes(norm(word)))) return null
  }
  return named[0]
}
function mcpPhotoEntries(plan) {
  return [
    ...(plan.sites || []).map((input, i) => ({ field: 'sites[' + i + '].photos', inputs: input.photos || [], target: P.sites[i].photos })),
    { field: 'equipmentPhotos', inputs: plan.equipmentPhotos || [], target: P.tools },
  ]
}
async function mcpPhotos(plan, inspect, add) {
  for (const { field, inputs, target } of mcpPhotoEntries(plan)) {
    for (const [index, input] of inputs.entries()) {
      try {
        const result = await api('mcpPhoto', { path: input.path, inspect })
        if (!inspect) target.push({ key: result.key, caption: input.caption ?? result.caption })
      } catch (error) {
        if (!inspect) throw error
        add(field + '[' + index + '].path', error.message || String(error))
      }
    }
  }
}
async function mcpPeopleAndRecipients(plan, add) {
  let reused = {}
  if (plan.reusePeopleFrom) {
    try { reused = await api('mcpPeople', { project: plan.reusePeopleFrom }) }
    catch (error) { add('reusePeopleFrom', error.message || String(error)) }
  }
  P.applicant = mcpMergePerson(reused.applicant, plan.applicant)
  P.contact = mcpMergePerson(reused.contact, plan.contact)
  P.samePerson = plan.samePerson ?? (plan.contact ? false : reused.samePerson ?? false)
  if (P.samePerson && plan.contact && Object.entries(plan.contact).some(([k, v]) => v.trim() && v.trim() !== P.applicant[k]))
    add('contact', '担当者が申請者と異なる場合はsamePersonをfalseにしてください。')
  if (!plan.contact && plan.samePerson === undefined && reused.samePerson === undefined && P.applicant.name)
    add('samePerson', '申請名義人が連絡担当も兼ねるか、または別の担当者を指定してください。')
  P.collectors = (plan.collectors ?? reused.collectors ?? []).map(mcpPerson)
  P.collectors.forEach((p, i) => { if (!p.name) add('collectors[' + i + '].name', '採取者の氏名を指定してください。') })
  const recipients = new Map()
  for (const [i, input] of (plan.recipients || []).entries()) {
    const agency = office(input.office)
    if (!agency || recipients.has(agency.office_id)) {
      add('recipients[' + i + '].office', '提出先ごとに一つの窓口IDを指定してください。')
      continue
    }
    recipients.set(agency.office_id, input)
    const { office: id, ...details } = input
    P.recipients[id] = Object.fromEntries(Object.entries(details).map(([key, val]) => [key, val.trim()]))
  }
  return recipients
}
function mcpSpecies(plan, add) {
  const usedNames = new Set()
  for (const [i, input] of (plan.species || []).entries()) {
    const path = 'species[' + i + ']'
    const sp = newSpecies(input.name, input.sci, input.note)
    if (!sp.name || usedNames.has(norm(sp.name))) { add(path + '.name', '重複しない種名を指定してください。'); continue }
    usedNames.add(norm(sp.name))
    if (!sp.sci) {
      const match = fernChecklist.find((f) => norm(f.name) === norm(sp.name))
      if (match) sp.sci = match.sci
      else {
        const names = new Set(P.parks.flatMap((id) => matchTaxa(sp, id).map((r) => r.scientific_name)).filter(Boolean))
        if (names.size === 1) sp.sci = [...names][0]
      }
    }
    if (input.sites) {
      sp.scope = []
      for (const label of input.sites) {
        const s = P.sites.find((x) => norm(x.name) === norm(label))
        if (s) sp.scope.push(s.id + '|*')
        else add(path + '.sites', '対象種の採取地点名を計画中の地点に合わせてください。')
      }
    }
    for (const entry of input.confirmedDesignations || []) {
      const park = mcpPark(entry.park)
      if (!park || !P.parks.includes(park.park_id) || Object.hasOwn(sp.override, park.park_id))
        add(path + '.confirmedDesignations', '指定の確認結果には計画中の公園を一度ずつ指定してください。')
      else sp.override[park.park_id] = entry.designated
    }
    P.species.push(sp)
  }
  if (!P.species.length) add('species', '実際に採取を予定している対象種を指定してください。')
}
async function mcpSites(plan, selected, add, warnings, derived) {
  const siteReports = [], siteNames = new Set()
  const forestOffices = uniqueOffices('forest_entry')
  const targets = new Set(selected)
  for (const [i, input] of (plan.sites || []).entries()) {
    const path = 'sites[' + i + ']'
    const source = input.reuseBoundaryFrom
    let previous
    if (source) {
      if (input.points || input.boundaryMode) add(path + '.reuseBoundaryFrom', '過去の範囲を使うか、新しいピンを使うかを指定してください。')
      else {
        try { previous = await api('mcpBoundary', source) }
        catch (error) { add(path + '.reuseBoundaryFrom', error.message || String(error)) }
      }
    }
    const name = (input.name || source?.site || '').trim()
    if (!name || siteNames.has(norm(name))) add(path + '.name', '地点ごとに異なる名前を指定してください。')
    siteNames.add(norm(name))
    const specified = mcpPark(input.park || previous?.context)
    if (input.park && !specified) add(path + '.park', '公園名を照合できません。')
    const site = freshSite(name, specified?.park_id || '')
    site.points = previous?.points ?? input.points ?? []
    site.boundaryMode = previous ? previous.boundaryMode || 'ordered' : input.boundaryMode || 'perimeter'
    if (previous) (derived.boundaries ||= []).push({ site: name, from: source })
    site.notes = (input.notes || '').trim()
    site.subcompartment = (input.subcompartment || '').trim()
    P.sites.push(site)
    const report = { name, zones: [], forests: [], offices: [] }
    siteReports.push(report)
    if (!site.points.every(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) < 90)) {
      add(path + '.points', '座標は[経度, 緯度]の順で有効な数値を指定してください。')
      continue
    }
    const boundary = siteBoundary(site), problem = siteShapeError(site, boundary)
    if (problem) { add(path + '.points', problem); continue }
    // analyze() in the interactive map schedules autosave. Draft preparation only reads GIS.
    site.hits = await api('classify', { points: boundary })
    site.analysis = JSON.stringify(boundary)
    const parkIDs = [...new Set(site.hits.zones.map((z) => z.park_id))]
    const forestOnly = input.kinds?.length === 1 && input.kinds[0] === 'forest'
    const context = specified?.park_id || (parkIDs.length === 1 ? parkIDs[0] : selected.size === 1 ? [...selected][0] : '')
    site.context = context
    if (!context) add(path + '.park', '添付地図に使う公園を指定してください。')
    if (context && !parkIDs.includes(context) && !forestOnly)
      add(path + '.points', '調査範囲が指定公園の収録区域と重なりません。公園と範囲を確認してください。公園外の国有林だけを調査する場合はkindsにforestを指定できます。')
    if (forestOnly && context && !parkIDs.includes(context) && site.hits.forests.length) {
      const map = await getMap(context)
      const covered = new Set(map.forests.map((f) => f.properties.i))
      if (site.hits.forests.some((f) => !covered.has(f.rinban_id)))
        add(path + '.park', '指定公園の添付地図に収録されていない林班があります。調査範囲に対応する公園を指定してください。')
    }
    if (specified && selected.size && !selected.has(specified.park_id)) add(path + '.park', '地点と計画の対象公園が一致しません。')
    if (selected.size && !forestOnly && parkIDs.some((id) => !selected.has(id)))
      add(path + '.park', '調査範囲が計画にない公園にも重なっています。対象公園とピンを確認してください。')
    if (context) targets.add(context)
    for (const id of parkIDs) targets.add(id)
    report.zones = site.hits.zones
    const collectIn = new Set(input.kinds || ['forest','special','protection'])
    for (const id of parkIDs) {
      const options = catalog.offices.filter((o) => o.role === 'park_permits' && o.park_id === id)
      const specifiedOffice = id === context && input.parkOffice
      const location = name + (plan.sites.length === 1 ? ' ' + P.info.place : '')
      // Letter and email settings belong to an office. Only site-specific input or
      // the published jurisdiction determines which office receives this site's application.
      const chosen = specifiedOffice ? options.find((o) => o.office_id === specifiedOffice)
        : options.length === 1 ? options[0] : mcpJurisdiction(options, location, id)
      if (chosen) site.office[id] = chosen.office_id
      if (chosen && !specifiedOffice) (derived.offices ||= []).push({ site: name, park: id, office: chosen.office_id })
      if (specifiedOffice && !chosen) add(path + '.parkOffice', 'この公園の提出窓口IDを選んでください。')
      report.offices.push(...options.map((o) => ({
        ...mcpOfficeRow(o), suggestedAddressee: parkBureau(o.parent_office) ? parkBureau(o.parent_office) + '長' : '',
        selected: site.office[id] === o.office_id,
      })))
      for (const kind of ['special','protection']) if (!collectIn.has(kind)) site.skip.push(id + '|' + kind)
    }
    if (site.hits.zones.some((z) => z.zone_code === 'unclassified' || z.zone_code === 'marine')) {
      warnings.push(name + 'は地種区分未定または海域公園地区に重なります。この部分の申請は管轄窓口で確認してください。')
      if (!input.kinds) add(path + '.kinds', '区分未定または海域を含むため、陸域で採取する範囲・区分を確認してください。')
    }
    const forestIds = new Set()
    for (const f of site.hits.forests) {
      const agency = forestOffices.find((o) => o.office_code === f.office_code && o.bureau_code === f.bureau_code)
      if (!agency) {
        if (collectIn.has('forest')) add(path + '.points', '林班を所管する窓口を照合できません。')
        continue
      }
      report.forests.push({ rinban_id: f.rinban_id, label: forestLabel(f), office: agency.office_id })
      forestIds.add(agency.office_id)
    }
    report.forestCount = report.forests.length
    report.forests = report.forests.slice(0, 100)
    for (const id of forestIds) {
      if (collectIn.has('forest') && !P.forests.some((f) => f.office === id)) P.forests.push({ id, office: id, name: '' })
      if (!collectIn.has('forest')) site.skip.push('forest|' + id)
    }
    for (const kind of input.kinds || []) {
      const found = kind === 'forest' ? forestIds.size : site.hits.zones.some((z) => labelForZone(z.zone_code) === kind)
      if (!found) add(path + '.kinds', '指定した' + typeName(kind) + 'と調査範囲の重なりを確認できません。')
    }
  }
  P.parks = [...targets]
  return siteReports
}
async function mcpProject(plan) {
  const pending = [], warnings = [], derived = {}
  const add = (field, message) => pending.push({ field, message })
  P = blank((plan.title || '').trim())
  // The GUI's editable examples for method and related acts are not facts about this plan.
  P.info.method = P.info.related = ''
  for (const [key, val] of Object.entries(plan.info || {})) P.info[key] = val.trim()
  if (!plan.info?.fileDate) derived.fileDate = P.info.fileDate
  for (const key of ['start', 'end', 'fileDate']) {
    if (P.info[key] && !mcpValidDate(P.info[key])) add('info.' + key, '実在する日付を YYYY-MM-DD で指定してください。')
  }
  const selected = new Set()
  for (const [i, value] of (plan.parks || []).entries()) {
    const park = mcpPark(value)
    if (park) selected.add(park.park_id)
    else add('parks[' + i + ']', '公園名を照合できません。search_catalogで候補を確認してください。')
  }
  const recipients = await mcpPeopleAndRecipients(plan, add)
  const siteReports = await mcpSites(plan, selected, add, warnings, derived)
  if (!P.title && P.parks.length && mcpValidDate(P.info.start)) {
    const [year, month] = P.info.start.split('-').map(Number)
    P.title = (year - (month < 4 ? 1 : 0)) + '年度_' + parkName(P.parks[0]) + (P.parks.length > 1 ? 'ほか' : '') + '_植物採取調査'
    derived.title = P.title
  }
  if (!P.title || P.title.startsWith('.') || /[/:\u0000-\u001f\u007f]/.test(P.title) || new TextEncoder().encode(P.title).length > 240)
    add('title', '保存フォルダに使用できる調査名を指定してください。')
  if (!P.info.place && P.sites.length && P.sites.every((s) => s.name)) {
    P.info.place = P.sites.map((s) => s.name).join('、')
    derived.place = P.info.place
  }
  await loadTaxa()
  mcpSpecies(plan, add)
  if (!P.parks.length) add('parks', '対象の国立公園または公園周辺の調査範囲を指定してください。')
  const documents = permits()
  for (const [i, site] of P.sites.entries()) {
    if (site.analysis && !documents.some((d) => d.sites.includes(site)))
      add('sites[' + i + ']', 'この地点は収録区域の特別保護地区・特別地域・国有林の申請書に含まれません。採取範囲を確認してください。')
  }
  for (const d of documents) {
    if (!d.office || d.kind === 'forest' || recipient(d.office, d.kind).addressee) continue
    const bureau = parkBureau(office(d.office)?.parent_office)
    if (bureau) {
      const addressee = bureau + '長'
      P.recipients[d.office] = { ...P.recipients[d.office], addressee }
      if (!derived.addressees) derived.addressees = []
      derived.addressees.push({ office: d.office, addressee })
    }
  }
  if (documents.length && documents.every((d) => d.office)) {
    for (const id of recipients.keys()) {
      if (!documents.some((d) => d.office === id))
        add('recipients', office(id).office_name + 'は今回の調査範囲に対応する提出窓口に含まれていません。')
    }
  }
  for (const d of documents.filter((d) => d.kind === 'special')) {
    if (designationTables.get(d.park)?.coverage?.status !== 'listed' &&
        P.species.some((sp) => d.units.some((u) => speciesUsesUnit(sp, u)) && !Object.hasOwn(sp.override, d.park)))
      add('species.confirmedDesignations', parkName(d.park) + 'の指定植物表の収録を確認できません。該当する種は原典・窓口で照合してください。')
  }
  for (const [field, message] of issues(documents)) add(field, message)
  await mcpPhotos(plan, true, add)
  if (P.sites.some((_, i) => !plan.sites[i].photos?.length)) warnings.push('現地写真が未指定の地点は、添付資料に地図のみを掲載します。')
  if (P.species.some((sp) => isRare(sp))) warnings.push('国内希少野生動植物種との一致があります。指定対象と別途必要な手続を確認してください。')
  const unique = [...new Map(pending.map((p) => [p.field + '|' + p.message, p])).values()]
  return {
    documents,
    result: {
      ready: !unique.length, status: unique.length ? 'needs_input' : 'ready', issues: unique,
      derived, warnings: [...new Set(warnings)], sites: siteReports,
      sources: P.parks.map((id) => { const p = getPark(id); return { park: id, vintage: p.zone_vintage, officialURL: p.official_url } }),
      permits: documents.map((d) => ({ kind: d.kind, park: d.park, office: d.office, label: d.label, speciesCount: d.plants.length })),
    },
  }
}
window.permitkitMCP = async (name, args) => {
  if (!catalog.parks?.length) throw Error('公園データを読み込めません。データ同梱版のPermitKitを使用してください。')
  if (name === 'search_catalog') return mcpSearch(args)
  if (name !== 'export_application' && name !== 'prepare_application') throw Error('未対応のツールです。')
  try {
    const { documents, result } = await mcpProject(args.plan)
    if (name === 'prepare_application' || !result.ready) return result
    await mcpPhotos(args.plan, false)
    const signature = fingerprint()
    const { files, manifest, overviewSites } = await buildExportFiles(documents)
    const agencies = [...new Set(manifest.map((f) => f.office))]
    const emailDrafts = agencies.map((id) => ({ office: id, ...mailFor(id, manifest.filter((f) => f.office === id)) }))
    return await api('mcpExport', {
      project: P, files, manifest, signature, overviewSites,
      result: { ...result, status: 'exported', emailDrafts, overviewSites },
    })
  } finally {
    P = null
  }
}
