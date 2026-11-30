// This script runs in a WKWebView in a QA-only build against an isolated local library.
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, label) => {
  for (let i = 0; i < 240; i++) {
    if (fn()) return
    await wait(75)
  }
  throw Error('Timed out: ' + label)
}
const assert = (v, t) => {
  if (!v) throw Error(t)
}
const log = (text) => api('testLog', { text })
try {
  await until(() => catalog.parks?.length, 'catalog')
  await log('catalog ready')
  // The south edge of 533945 is 35°40′N. The first survey is within 100 km
  // of that edge but over 100 km from the centre of the same mesh.
  for (const [latitude, included] of [[34.77, true], [34.75, false]]) {
    const nearby = await api('nearbyFernMeshes', {
      cells: ['533945'],
      points: [[139.68, latitude], [139.681, latitude], [139.68, latitude + 0.001]],
    })
    assert(nearby.includes('533945') === included, '100 km measured to the mesh boundary')
  }
  await wait(400)
  assert(getComputedStyle(document.body).fontFamily.startsWith('Arial'), 'Arial primary typeface')
  assert(
    document.querySelector('.project-table') && !document.querySelector('.hero'),
    'list-based project browser',
  )
  await api('testSnapshot')
  await newProject()
  const name = document.querySelector('dialog input')
  const enter = (el, extra = {}) =>
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...extra }),
    )
  enter(name, { isComposing: true })
  assert(!name.value && !P, 'Enter during Japanese composition')
  enter(name)
  assert(name.value.includes('年度_XXX国立公園_') && !P, 'Enter accepts generic project example')
  name.value = '2026年度_試験調査'
  enter(name)
  const purposeInput = () => document.querySelector('#page textarea[data-next-description]')
  await until(() => P?.title === '2026年度_試験調査' && route === 'overview' && purposeInput(), 'created project overview')
  enter(purposeInput())
  assert(
    P.info.purpose.startsWith('XXX国立公園における'),
    'example inserted and saved',
  )
  const testId = P.id
  await calendar()
  const dayBtns = document.querySelectorAll('.days button')
  dayBtns[1].click()
  document.querySelectorAll('.days button')[8].click()
  ;[...document.querySelectorAll('.modalfoot button')].at(-1).click()
  assert(P.info.start && P.info.end && P.info.start < P.info.end, 'calendar range')
  const parkBox = [...document.querySelectorAll('.result')].find((n) =>
    n.textContent.includes('西表石垣国立公園'),
  )
  parkBox.click()
  const o = catalog.offices.find((o) => o.office_name === '沖縄森林管理署' && o.role === 'forest_entry')
  const parkOffice = catalog.offices.find((o) => o.park_id === 'NP035' && o.jurisdiction === '西表島')
  mark(() => {
    P.info.purpose = '試験用の植物相調査'
    P.info.place = 'XXX県XXX市（調査地点A）'
    P.forests = [{ id: o.office_id, office: o.office_id, name: '試験国有林' }]
  })
  const surveyParks = P.parks
  for (const [park, minimum] of [['NP031', 328], ['NP035', 187]]) {
    P.parks = [park]
    await go('species')
    await loadTaxa()
    await browseFernDistribution()
    assert(document.querySelector('#fern-area').value === 'park|' + park, 'use whole park before drawing a site')
    const total = document.querySelectorAll('[data-fern-sci]').length
    assert(total >= minimum && total <= 713, park + ' candidates from bundled data')
    await log(park + ' whole park: ' + total + ' candidate taxa')
    closeModal()
  }
  P.parks = surveyParks
  await go('overview')
  await nextStep(0)
  await addSite()
  document.querySelector('dialog input').value = '試験地点A'
  ;[...document.querySelectorAll('.modalfoot button')].at(-1).click()
  await until(() => mapView && siteNow(), 'map')
  const points = [
    [123.84, 24.325],
    [123.878, 24.325],
    [123.878, 24.366],
    [123.84, 24.366],
  ]
  const placed = [points[0], points[2], points[1], [123.86, 24.345], points[3]]
  for (const p of placed) mapView.fire('click', { latlng: L.latLng(p[1], p[0]) })
  let site = siteNow()
  await until(() => site.analysis, 'full resolution polygon')
  assert(
    site.boundaryMode === 'perimeter' && site.points.length === 5 &&
      JSON.stringify(siteBoundary(site)) === JSON.stringify(points) &&
      site.analysis === JSON.stringify(points),
    'unordered and interior pins are retained and classified by the outer boundary',
  )
  const legacy = clone(P)
  delete legacy.sites[0].boundaryMode
  legacy.sites[0].points = [points[0], points[1], placed[3], points[2], points[3]]
  const legacySite = normalizeProject(legacy).sites[0]
  assert(JSON.stringify(siteBoundary(legacySite)) === JSON.stringify(legacy.sites[0].points) &&
    !siteShapeError(legacySite), 'older concave shapes retain their traced boundary')
  await log(
    'area hits: ' + JSON.stringify(site.hits.zones) + '; forest count ' + site.hits.forests.length,
  )
  assert(
    site.hits.zones.some((x) => x.zone_code === 'protection') &&
      site.hits.zones.some((x) => x.zone_code.startsWith('special_')) &&
      site.hits.forests.length,
    'both zones and forest',
  )
  mark(() => (site.office.NP035 = parkOffice.office_id))
  mapView.fitBounds(L.latLngBounds(site.points.map(ll)).pad(0.35))
  await wait(400)
  const mapMarker = Object.values(mapView._layers).find((l) => l instanceof L.Marker && l.dragging)
  mapMarker.setLatLng([24.326, 123.84])
  mapMarker.fire('dragend')
  await until(() => site.analysis, 'dragged geometry')
  assert(site.points[0][1] === 24.326, 'drag persisted')
  await flush()
  await api('testSnapshot', { map: true })
  const rowTarget = document.querySelector('tr[data-row]')
  rowTarget.dispatchEvent(
    new MouseEvent('contextmenu', { clientX: 290, clientY: 300, bubbles: true, cancelable: true }),
  )
  await until(() => !document.querySelector('#context').hidden, 'context menu')
  assert(
    !document.querySelector('#context').hidden &&
      document.querySelector('#context').textContent.includes('地点を複製'),
    'context actions',
  )
  const menuButtons = document.querySelectorAll('#context button')
  menuButtons[0].dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', bubbles: true}))
  assert(document.activeElement === menuButtons[1], 'context menu advances with the arrow keys')
  menuButtons[1].dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
  assert(document.querySelector('#context').hidden, 'Escape dismisses the context menu')
  await window.parkmitCommand('siteAction|' + site.id + '|copy')
  assert(!document.querySelector('#dialog').open && document.querySelector('#notice').textContent === 'コピーしました',
    'sidebar copy uses coordinates without opening another action')
  await window.parkmitCommand('siteAction|' + site.id + '|duplicate')
  const duplicateSite = siteNow()
  assert(duplicateSite.id !== site.id && P.sites.length === 2, 'sidebar duplicates the chosen site')
  await window.parkmitCommand('siteAction|' + duplicateSite.id + '|delete')
  assert(P.sites.length === 1 && siteNow().id === site.id, 'sidebar deletes only the chosen site')
  await nextStep(1)
  assert(document.querySelector('#dialog').textContent.includes('3通'), 'count before species')
  closeModal()
  await go('species')
  await loadTaxa()
  await importCSV(
    new File(
      ['\uFEFF種名,学名,注記\r\nマツバラン,,\r\n試験種,,\"この調査,のみ\"\r\nマツバラン,,\r\n'],
      '確認.csv',
      { type: 'text/csv' },
    ),
  )
  assert(P.species.length === 2 && P.species[1].note.includes(','), 'quoted CSV, deduplication')
  assert(designated(P.species[0], 'NP035'), 'designated plant')
  assert(isRare(catalog.rare[0]), 'rare catalog')
  const priorCount = P.species.length
  const originalList = JSON.stringify(P.species)
  document.querySelector('#browse-nearby-ferns').click()
  await until(() => document.querySelector('[data-fern-sci], #fern-import'), 'open specimen list')
  assert(!document.querySelector('#fern-import'), 'specimen data bundled on first launch')
  const index = await loadFernDistribution()
  assert(index.verified && index.records.length === 713 && index.cells.length === 4339 &&
    index.records.reduce((sum, record) => sum + record.all.length, 0) === 197898,
    'verified national taxon and mesh counts')
  // Independent counts from the original CSV within 100 km of these island coordinates.
  for (const [island, lon, lat, meshCount, taxonCount] of [
    ['Yakushima', 130.52, 30.35, 44, 328], ['Iriomote', 123.86, 24.34, 23, 187],
  ]) {
    const d = 0.0001
    const points = [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d]]
    const cells = new Set(await api('nearbyFernMeshes', { points, cells: index.cells }))
    const total = index.records.filter((r) => r.all.some((c) => cells.has(c))).length
    assert(cells.size === meshCount && total === taxonCount, island + ' specimen records')
    await log(island + ' reference site: ' + total + ' taxa in ' + cells.size + ' meshes')
  }
  assert(document.querySelectorAll('[data-fern-sci]').length === 187, 'Iriomote survey candidates')
  await wait(180)
  await api('testSnapshot', { distribution: true })
  const selectAll = document.querySelector('#fern-toggle-all')
  if (!selectAll.checked) selectAll.click()
  document.querySelector('#fern-add-selected').click()
  await until(() => P.species.length > priorCount && !document.querySelector('#dialog').open, 'add nearby ferns')
  assert(JSON.stringify(P.species.slice(0, priorCount)) === originalList, 'existing fern entries preserved')
  undo()
  assert(JSON.stringify(P.species) === originalList, 'one undo restores previous species list')
  site = siteNow()
  document.querySelector('#add-all-ferns').click()
  const bulkCount = P.species.length
  assert(bulkCount >= 736 && bulkCount <= priorCount + 736, '736 species bulk import')
  document.querySelector('#add-all-ferns').click()
  assert(P.species.length === bulkCount, 'duplicate bulk import')
  for (const key of ['name', 'match', 'scope']) {
    const header = document.querySelector('[data-species-sort=' + key + ']')
    const sortButton = header.querySelector('button')
    sortButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    assert(header.getAttribute('aria-sort') === 'ascending', 'single-click sort ' + key)
    sortButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }))
    sortButton.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
    assert(header.getAttribute('aria-sort') === 'ascending' && header.isConnected, 'double-click sorts once ' + key)
    sortButton.click()
    assert(header.getAttribute('aria-sort') === 'descending', 'button activation reverses sort ' + key)
  }
  undo()
  assert(P.species.length === priorCount, 'bulk import is one undo')
  site = siteNow()
  const projectPerson = {
    name: '調査 太郎',
    org: '試験研究室',
    address: '試験住所',
    phone: '000-0000-0000',
    email: 'sample@example.invalid',
    contact: '',
  }
  mark(() => {
    Object.assign(P.info, {
      habitat: '渓流沿いの植生を調査する。',
      quantity: '1種あたり1個体の葉を1枚採取する。',
      qualification: 'researcher',
      impact: '必要な量を少量にとどめ、個体群への影響を抑える。',
      research: '解析用の試料と証拠標本を得る。',
    })
    P.applicant = projectPerson
    P.contact = { ...projectPerson, name: '担当 花子' }
    P.samePerson = false
    P.collectors = [projectPerson]
    P.recipients[parkOffice.office_id] = { addressee: '試験環境事務所長' }
  })
  const picture = document.createElement('canvas')
  picture.width = 220
  picture.height = 100
  const pc = picture.getContext('2d')
  pc.fillStyle = '#416b54'
  pc.fillRect(0, 0, 220, 100)
  const photo = await api('photo', {
    name: '検証現地写真.png',
    data: picture.toDataURL('image/png').split(',')[1],
  })
  mark(() => {
    site.photos = [photo]
    P.tools = [{ ...photo, caption: '検証用器具' }]
  })
  const imported = P.species
  const unit = siteUnits(site).find((u) => u.kind === 'special')
  P.species = Array.from({ length: 70 }, (_, i) => ({
    ...newSpecies('試験植物' + (i + 1)),
    override: { NP035: i < 13 || i === 69 },
    scope: i === 69 ? [unit.key] : null,
  }))
  const areas = permits()
  const protection = areas.find((d) => d.kind === 'protection'),
    special = areas.find((d) => d.kind === 'special')
  assert(
    protection.plants.length === 69 &&
      protection.specified.length === 13 &&
      special.plants.length === 14,
    'protected and special form-specific species counts',
  )
  P.species = imported
  const priorSite = freshSite('旧地点', 'NP035')
  const migrated = [{ scope: [priorSite.id + '|NP035|special'] }]
  remapSpeciesSites(migrated, [priorSite], [site])
  assert(migrated[0].needsScope && migrated[0].scope.length === 0, 'unmatched imported site is flagged')
  const docPlan = permits()
  assert(
    docPlan.length === 3 &&
      docPlan.find((d) => d.kind === 'protection').plants.length === 2 &&
      docPlan.find((d) => d.kind === 'special').plants.length === 1,
    'counts per document',
  )
  await flush()
  const other = freshSite('別の窓口の地点B', 'NP035')
  const previousPlaceText = P.info.place
  const originalPermitPurpose = P.info.purpose
  P.sites.push(other)
  P.info.place = [site.name, other.name].join('、')
  P.info.purpose = '手動改行の前\u000b改行後の𠮷野\u0007川'
  const parkPermit = docPlan.find((d) => d.kind === 'protection')
  const testPlate = () => ({
    data: picture.toDataURL('image/png'), w: 220, h: 100, scale: 1000, source: '検証用地図',
  })
  const word = await JSZip.loadAsync(await buildWord(parkPermit, testPlate), { base64: true })
  const wordText = await word.file('word/document.xml').async('string')
  assert(
    wordText.includes(site.name) && !wordText.includes(other.name),
    'Word limits a bare list of places to this permit',
  )
  const wordXml = parseXML(wordText)
  const runs = [...wordXml.getElementsByTagNameNS('*', 't')].map((run) => run.textContent)
  assert(runs.includes('手動改行の前') && runs.includes('改行後の𠮷野川'), 'pasted Word breaks remain editable')
  P.info.place = '試験市（' + site.name + '・' + other.name + '）'
  const slidePermit = {
    ...parkPermit,
    sites: parkPermit.sites.map((s) => ({ ...s, name: s.name + '\u0007', notes: '現地の状況' })),
  }
  const slides = await JSZip.loadAsync(await buildSiteSlides(slidePermit, testPlate), { base64: true })
  const pages = slides.file(/^ppt\/slides\/slide\d+\.xml$/)
  const contents = await Promise.all(pages.map((f) => f.async('string')))
  const slideText = contents.join('')
  assert(
    slideText.includes('試験市（' + site.name + '）') && !slideText.includes(other.name),
    'PowerPoint shows the same permit-specific locality',
  )
  const slideRuns = contents.flatMap((xml) =>
    [...parseXML(xml).getElementsByTagNameNS('*', 't')].map((run) => run.textContent),
  )
  assert(slideRuns.includes('手動改行の前') && slideRuns.includes('改行後の𠮷野川'), 'pasted breaks survive in valid PowerPoint slides')
  const pasteWorkbook = await buildSpeciesExcel({
    ...parkPermit, plants: [{...parkPermit.plants[0], note: '𠮷野\u0007川'}],
  })
  const pasteArchive = await JSZip.loadAsync(pasteWorkbook, { base64: true })
  const pasteSheet = parseXML(await pasteArchive.file('xl/worksheets/sheet1.xml').async('string'))
  assert(pasteSheet.documentElement.textContent.includes('𠮷野_x0007_川'), 'Excel escapes controls after supplementary kanji')
  P.sites.pop()
  P.info.place = previousPlaceText
  P.info.purpose = originalPermitPurpose
  await go('output')
  assert(
    !document.querySelector('#page').textContent.includes('添付地図の背景'),
    'automatic map selection',
  )
  assert(printedAddressee('提出先長　殿 殿') === '提出先長　殿', 'one recipient suffix')
  await exportAll()
  await until(() => P.lastExport, 'Word batch')
  await log('export ' + P.lastExport.batch)
  const first = P.lastExport
  assert(
    first.files.length === 9 &&
      ['.docx', '.xlsx', '.pptx'].every(
        (ext) => first.files.filter((f) => f.file.endsWith(ext)).length === 3,
      ),
    'atomic Word, Excel, PowerPoint batch',
  )
  const mails = document.querySelectorAll('.mailtext')
  await until(() => document.querySelectorAll('.mailtext').length === 2, 'recipients')
  const firstOffice = first.files[0].office
  const mailFiles = first.files.filter((f) => f.office === firstOffice).map((f) => f.file)
  const draft = { projectID: P.id, batch: first.batch, files: mailFiles, to: 'qa@example.invalid', subject: '申請', body: '本文' }
  assert(await api('composeMail', draft) === 'attached', 'draft can attach the saved files for one office')
  let missingFileRejected = false
  try { await api('composeMail', { ...draft, files: ['存在しない資料.docx'] }) }
  catch { missingFileRejected = true }
  assert(missingFileRejected, 'draft rejects a missing attachment')
  assert(
    [...document.querySelectorAll('.mailtext')].some(
      (x) => x.value.includes('担当 花子') && x.value.includes('調査 太郎'),
    ),
    'different applicant and contact',
  )
  for (const code of ['100', '200', '300', '400', '500', '600', '700']) {
    const sample = { ...docPlan.find((d) => d.kind === 'forest'), bureau: code }
    const result = await JSZip.loadAsync(await buildWord(sample), { base64: true })
    const xml = await result.file('word/document.xml').async('string')
    assert(
      xml.includes('試験用の植物相調査') && xml.includes('☑') && !xml.includes('Hiragino Sans'),
      'regional Word template ' + code,
    )
    const original = await JSZip.loadAsync(await api('template', { kind: 'forest', bureau: code }), {
      base64: true,
    })
    assert(
      (await result.file('word/styles.xml').async('string')) ===
        (await original.file('word/styles.xml').async('string')),
      'original Word font styles ' + code,
    )
  }
  site.manualForests = []
  const set = uniqueOffices('forest_entry')
    .filter((f) => f.bureau_code === '600')
    .slice(0, 2)
  const originalForests = clone(P.forests)
  P.forests.push(...set.map((f) => ({ id: f.office_id, office: f.office_id, name: '' })))
  site.manualForests = set.map((f) => ({ office: f.office_id, compartments: '手入力1林班' }))
  assert(
    permits().some((d) => d.office === 'FA-REG-shikoku' && d.units.length === 2 && d.bureau === '600'),
    'cross-office Shikoku grouping',
  )
  site.manualForests = []
  P.forests = originalForests
  await api('testPDF', { batch: first.batch, file: first.files[0].file })
  await log('edited Word annex conversion')
  const originalID = P.id
  await newProject(P)
  document.querySelector('dialog input').value = '2027年度_継続試験'
  ;[...document.querySelectorAll('.modalfoot button')].at(-1).click()
  await until(() => P?.id !== originalID, 'duplicate')
  assert(
    P.sites[0].photos.length === 1 && P.info.start === '' && !P.lastExport,
    'duplicate resets and assets',
  )
  mark(() => (P.info.purpose = '継続調査'))
  await flush()
  undo()
  assert(P.info.purpose === '試験用の植物相調査', 'undo')
  await flush()
  await openProject('recent', { id: testId })
  assert(
    P.info.purpose === '試験用の植物相調査' &&
      P.sites[0].points[0][1] === 24.326 &&
      P.lastExport.files.length === 9,
    'reopen independent original',
  )
  await go('output')
  await until(() => document.querySelectorAll('.mailtext').length === 2, 'mail survives reopening')
  await go('collectors')
  assert(document.querySelector('#page').textContent.includes('試験研究室'), 'collectors step')
  await nextStep(3)
  assert(
    route === 'people' && document.querySelector('#page').textContent.includes('担当者'),
    'separate applicant step',
  )
  const baseline = P.info.purpose
  mark(() => (P.info.purpose = baseline + '追記'))
  await flush()
  const prior = await api('previous', { id: P.id })
  assert(prior.info.purpose === baseline, 'previous save exists')
  await window.parkmitCommand('restore')
  document.querySelector('.modalfoot .primary').click()
  assert(P.info.purpose === baseline, 'restore previous')
  await flush()
  const backup = await api('backup', { project: clone(P) })
  assert(backup.normalize('NFC').includes('バックアップ'), 'portable backup')
  await go('home')
  const recent = document.querySelector('.project-table tbody tr')
  recent.click()
  assert(recent.classList.contains('selected'), 'Finder row selection')
  await api('testSnapshot', { library: true })
  const sidebar = await api('testSidebar')
  assert(
    sidebar.title === P.title && sidebar.recent.includes(P.title),
    'active title and recently opened project are visible',
  )
  const copied = historyList.find((entry) => entry.id !== P.id)
  await confirmProjectTrash(copied.id)
  assert(
    document.querySelector('#dialog').textContent.includes(copied.title),
    'confirm target project before trash',
  )
  closeModal()
  assert(
    (await api('history')).some((r) => r.id === copied.id),
    'cancel preserves the folder',
  )
  await confirmProjectTrash(copied.id)
  document.querySelector('.modalfoot .primary').click()
  await until(
    () => !historyList.some((r) => r.id === copied.id),
    'trashed duplicate removed from history',
  )
  assert(P.id === originalID, 'active project still open')
  const previousPurpose = '河川沿いの植生を記録する。\n前年度の地点を再訪する。'
  const previousMethod = '前年度と同じ方法で葉片を採取する。'
  mark(() => {
    P.info.purpose = previousPurpose
    P.info.method = previousMethod
  })
  await flush()
  const previousPlace = P.info.place
  await newProject()
  const nextTitle = document.querySelector('#dialog input')
  nextTitle.value = '記述履歴の検証'
  enter(nextTitle)
  await until(() => P.title === '記述履歴の検証', 'fresh survey for saved descriptions')
  const fields = [...document.querySelectorAll('#page [data-next-description]')]
  const [purpose, place] = fields
  assert(!purpose.value && !P.info.purpose && purpose.placeholder === previousPurpose, 'saved multiline suggestion')
  assert(place.placeholder === previousPlace, 'last place suggested')
  purpose.focus()
  enter(purpose, { isComposing: true })
  assert(!P.info.purpose && document.activeElement === purpose, 'composition does not insert history')
  enter(purpose)
  assert(P.info.purpose === previousPurpose && document.activeElement === place, 'accept and advance')
  enter(place)
  assert(P.info.place === previousPlace, 'consecutive Enter accepts the next description')
  await go('species')
  const method = [...document.querySelectorAll('[data-next-description]')].find((n) => n.dataset.example === previousMethod)
  assert(method && !method.value && !P.info.method, 'prior custom method supersedes the stock example')
  enter(method)
  assert(P.info.method === previousMethod, 'explicitly accept the previous method')
  await flush()
  await openProject('recent', { id: P.id })
  assert(P.info.purpose === previousPurpose && P.info.place === previousPlace && P.info.method === previousMethod,
    'accepted descriptions round trip through the saved project')
  assert(!document.querySelector('#page').textContent.includes('カレンダーで範囲選択'), 'concise overview controls')
  const savedID = P.id
  const savedPurpose = P.info.purpose + '（追記）'
  mark(() => (P.info.purpose = savedPurpose))
  await window.parkmitCommand('close')
  assert(!P && route === 'home' && !undoStack.length && !redoStack.length, 'close clears the editor after saving')
  const search = document.querySelector('.project-search')
  assert(search && !search.closest('.list-tools').hidden, 'project search visible with recent surveys')
  search.value = '一致しないプロジェクト名'
  search.dispatchEvent(new Event('input'))
  assert(!document.querySelector('.project-table tbody tr'), 'recent project search filters rows')
  search.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
  assert(search.value === '' && document.querySelector('.project-table tbody tr') && !search.closest('.list-tools').hidden,
    'Escape restores project list and leaves search available')
  await openProject('recent', {id: savedID})
  assert(P.info.purpose === savedPurpose, 'close saved the last edit for reopening')
  await log('Saved multiline descriptions, IME, consecutive Enter, close and re-open passed')
  return 'PASS: offscreen Finder-style workspace, original seven regional forms, recovery, backup, creation, calendar, polygons, classification, selection, CSV, photos, recipients, three Word/Excel/PowerPoint sets, PDF, duplication, undo, reopen'
} catch (e) {
  await log('FAIL: ' + (e.stack || e))
  throw e
}
