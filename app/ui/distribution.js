'use strict'

// Standard regional second-level mesh: 5 minutes latitude by 7.5 minutes longitude.
function fernMeshBounds(code) {
  const s = String(code)
  const south = (Number(s.slice(0, 2)) * 2) / 3 + Number(s[4]) / 12
  const west = 100 + Number(s.slice(2, 4)) + Number(s[5]) / 8
  return [
    [south, west],
    [south + 1 / 12, west + 1 / 8],
  ]
}

let distributionTask
function distributionIndex(data) {
  if (!data) return null
  if (data.version !== 1 || !data.taxa) throw Error('シダ植物の標本メッシュ資料を読み込めません。')
  const cells = new Set(),
    records = []
  for (const fern of fernChecklist) {
    if (!data.taxa[fern.sci]?.length) continue
    const all = data.taxa[fern.sci].map(String)
    for (const code of all) cells.add(code)
    records.push({ fern, all })
  }
  if (!records.length) throw Error('現在の種リストに対応する標本メッシュがありません。')
  return { records, cells: [...cells], verified: data.source?.originalFileVerified !== false }
}
function loadFernDistribution() {
  if (!distributionTask) {
    distributionTask = api('fernDistribution')
      .then(distributionIndex)
      .then((result) => {
        if (!result) distributionTask = null
        return result
      })
      .catch((error) => {
        distributionTask = null
        throw error
      })
  }
  return distributionTask
}

function fernSearchAreas() {
  const represented = new Set(),
    areas = []
  for (const site of P.sites) {
    const boundary = siteBoundary(site)
    if (siteShapeError(site, boundary)) continue
    represented.add(site.context)
    if (site.analysis === JSON.stringify(boundary)) {
      for (const zone of site.hits.zones) represented.add(zone.park_id)
    }
    areas.push({ key: site.id + '|*', label: site.name, points: boundary })
  }
  for (const park of P.parks) {
    if (!represented.has(park)) areas.push({ key: 'park|' + park, label: parkName(park) + '全域', park })
  }
  return areas
}

// The offline coastline is a Web Mercator crop of public-domain Natural Earth 1:10m Land v5.1.1.
// https://www.naturalearthdata.com/downloads/10m-physical-vectors/10m-land/
function fernRecordMap(node) {
  const map = L.map(node, { minZoom: 3, maxZoom: 12, zoomSnap: 0.25 })
  map.attributionControl.setPrefix(false)
  L.imageOverlay(
    'fern-map-land.png',
    [
      [18, 119],
      [49, 156],
    ],
    {
      pane: 'tilePane',
      attribution:
        '<a href="https://www.naturalearthdata.com/downloads/10m-physical-vectors/10m-land/">Natural Earth</a>',
      interactive: false,
    },
  ).addTo(map)
  L.control.scale({ imperial: false, maxWidth: 80 }).addTo(map)
  const cells = L.layerGroup().addTo(map),
    outlines = L.layerGroup().addTo(map)
  let nationwideBounds = null,
    bounds = null,
    revision = 0
  function fit(nationwide = false) {
    const view = nationwide ? nationwideBounds : bounds
    if (view) map.fitBounds(view, { padding: [6, 6], animate: false })
  }
  function areas(list) {
    const current = ++revision
    outlines.clearLayers()
    const nearbyBounds = L.latLngBounds([])
    for (const area of list) {
      let bbox
      const line = { color: '#151515', weight: 2, fill: false, interactive: false }
      if (area.points) {
        bbox = L.latLngBounds(area.points.map(ll))
        L.polygon(area.points.map(ll), line).addTo(outlines)
        L.circleMarker(bbox.getCenter(), { ...line, radius: 3, weight: 1.5 }).addTo(outlines)
      } else {
        const park = getPark(area.park)
        bbox = L.latLngBounds([
          [park.min_lat, park.min_lon],
          [park.max_lat, park.max_lon],
        ])
        getMap(area.park)
          .then((data) => {
            if (current === revision && node.isConnected)
              L.geoJSON(data.zones, { style: line, interactive: false }).addTo(outlines)
          })
          .catch(() => {
            /* The specimen grid remains available when the park overview is missing. */
          })
      }
      // Fit the viewport, not the inclusion test. Distances are evaluated on the native side.
      const dy = 100 / 110.5
      const dx = 100 / (111 * Math.cos(((bbox.getNorth() + dy) * Math.PI) / 180))
      nearbyBounds.extend([bbox.getSouth() - dy, bbox.getWest() - dx])
      nearbyBounds.extend([bbox.getNorth() + dy, bbox.getEast() + dx])
    }
    bounds = nearbyBounds
    if (bounds.isValid()) fit()
  }
  function species(record) {
    cells.clearLayers()
    nationwideBounds = L.latLngBounds([
      [23.4, 122.5],
      [46.2, 146.3],
    ])
    if (!record) return
    const local = [],
      distant = []
    for (const code of record.all) {
      const [sw, ne] = fernMeshBounds(code)
      nationwideBounds.extend(sw)
      nationwideBounds.extend(ne)
      const group = record.near.has(code) ? local : distant
      group.push([[sw, [ne[0], sw[1]], ne, [sw[0], ne[1]]]])
    }
    // Batch the thousands of cells of widespread taxa into two SVG paths.
    for (const [polygons, near] of [
      [distant, false],
      [local, true],
    ]) {
      if (!polygons.length) continue
      L.polygon(polygons, {
        color: near ? '#343434' : '#858585',
        weight: 0.55,
        fillColor: near ? '#454545' : '#888888',
        fillOpacity: near ? 0.6 : 0.29,
        interactive: false,
      }).addTo(cells)
    }
    outlines.eachLayer((layer) => layer.bringToFront())
  }
  return {
    areas,
    species,
    fit,
    remove() {
      ++revision
      map.remove()
    },
  }
}

async function browseFernDistribution() {
  const project = P,
    areas = fernSearchAreas()
  if (!areas.length) throw Error('調査概要で国立公園を選ぶか、地図に調査範囲を描いてください。')
  const active = () => dialog.open && box.isConnected && P === project
  const sourceNote = warning('読み込んだCSVは、公開されたESM2.csvとの一致を確認できていません。')
  sourceNote.hidden = true
  const replaceFile = btn('ESM2.csvを選び直す…', () => readSource(replaceFile), 'quiet')
  replaceFile.id = 'fern-replace-source'
  sourceNote.append(' ', replaceFile)
  const query = h('input', {
    class: 'text',
    type: 'search',
    placeholder: '和名・学名で検索',
    'aria-label': '候補の種を検索',
  })
  const box = h('div', { class: 'fern-list', 'aria-label': '標本記録のあるシダ植物' })
  const master = h('input', { id: 'fern-toggle-all', type: 'checkbox' })
  const count = h('span', { class: 'sub', role: 'status' })
  const title = h('strong', { id: 'fern-map-title' }, '分布図')
  const mapNode = h('div', {
    class: 'fern-map',
    'aria-label': '標本が採集された約10 kmメッシュの分布図',
  })
  const detail = h('span', { class: 'sub', role: 'status' })
  const pick = btn('選んだ種を追加', commit, 'primary')
  pick.id = 'fern-add-selected'
  pick.disabled = true
  const areaItems = areas.map((a) => [a.key, a.label])
  if (areas.length > 1) areaItems.unshift(['all', 'すべての調査範囲'])
  const areaSelect = select(areaItems[0][0], areaItems, changeArea)
  areaSelect.id = 'fern-area'
  const dialog = modal(
    '周囲100 kmのシダ植物を選ぶ',
    [
      field('検索の基準にする地点・公園', areaSelect),
      hint('約10 km四方の標本記録を使います。公園外の記録も含みます。'),
      h(
        'div',
        { class: 'fern-distribution' },
        h(
          'div',
          { class: 'fern-candidates' },
          query,
          h(
            'div',
            { class: 'between' },
            h('label', { class: 'check' }, master, '表示中の種をすべて選ぶ'),
            count,
          ),
          box,
        ),
        h(
          'div',
          { class: 'fern-preview' },
          title,
          mapNode,
          row(
            btn('調査範囲の周辺', () => chart.fit(), 'quiet'),
            btn('全国', () => chart.fit(true), 'quiet'),
          ),
          detail,
          h(
            'span',
            { class: 'sub' },
            '濃い区画は100 km以内の記録、薄い区画はそれ以外の記録。黒枠は調査範囲。',
          ),
        ),
      ),
      sourceNote,
      h(
        'a',
        { class: 'fern-source', href: 'https://doi.org/10.5061/dryad.4362p32' },
        '標本資料　Ebihara・Nitta（2019）, Dryad ESM2',
      ),
    ],
    [btn('閉じる', closeModal), pick],
    true,
  )
  const chart = fernRecordMap(mapNode)
  function dispose() {
    if (active()) return
    dialog.removeEventListener('close', dispose)
    chart.remove()
  }
  dialog.addEventListener('close', dispose)
  const lookup = new Map()
  let candidates = [],
    shown = [],
    selected = new Set(),
    current = null,
    pass = 0
  const usedNames = new Set(P.species.map((s) => norm(s.name)))
  const usedScientific = new Set(P.species.map((s) => norm(s.sci)).filter(Boolean))

  function mapRecord(record) {
    current = record
    title.textContent = record ? record.fern.name + 'の分布' : '分布図'
    detail.textContent = record
      ? '周囲100 kmに' + record.near.size + '区画　／　全国に' + record.all.length + '区画'
      : ''
    chart.species(record)
    for (const el of box.querySelectorAll('[data-fern-sci]')) {
      const on = el.dataset.fernSci === record?.fern.sci
      el.classList.toggle('active', on)
      el.querySelector('button').setAttribute('aria-pressed', String(on))
    }
  }
  function updateSelection() {
    const enabled = shown.filter((r) => !r.exists)
    const n = enabled.filter((r) => selected.has(r.fern.sci)).length
    master.checked = !!n && n === enabled.length
    master.indeterminate = !!n && n < enabled.length
    master.disabled = !enabled.length
    count.textContent = shown.length + '種'
    pick.textContent = selected.size ? '選んだ' + selected.size + '種を追加' : '選んだ種を追加'
    pick.disabled = !selected.size
  }
  function draw() {
    const q = norm(query.value)
    shown = candidates.filter(({ fern }) => !q || norm(fern.name + ' ' + fern.sci).includes(q))
    const frag = document.createDocumentFragment()
    for (const entry of shown) {
      const { fern, exists } = entry
      const cb = h('input', {
        type: 'checkbox',
        checked: selected.has(fern.sci),
        disabled: exists,
        'aria-label': fern.name + 'を追加',
        onchange: () => {
          if (cb.checked) selected.add(fern.sci)
          else selected.delete(fern.sci)
          updateSelection()
        },
      })
      const label = h(
        'button',
        { type: 'button', class: 'quiet', title: fern.sci, onclick: () => mapRecord(entry) },
        fern.name,
      )
      frag.append(
        h(
          'div',
          { class: 'fern-row', 'data-fern-sci': fern.sci },
          cb,
          label,
          h('span', { class: 'sub' }, exists ? '登録済み' : entry.near.size + '区画'),
        ),
      )
    }
    if (!shown.length)
      frag.append(
        h(
          'p',
          { class: 'empty' },
          q ? '一致する種がありません。' : 'この範囲の標本メッシュはありません。',
        ),
      )
    box.replaceChildren(frag)
    mapRecord(shown.includes(current) ? current : shown[0] || null)
    updateSelection()
  }
  async function readSource(button) {
    button.disabled = true
    try {
      const data = await api('importFernDistribution')
      if (!data) return
      distributionTask = Promise.resolve(distributionIndex(data))
      lookup.clear()
      if (active()) await changeArea()
    } finally {
      button.disabled = false
    }
  }
  async function changeArea() {
    const request = ++pass
    const targets = areaSelect.value === 'all' ? areas : areas.filter((a) => a.key === areaSelect.value)
    candidates = []
    shown = []
    selected = new Set()
    box.replaceChildren(hint('周囲100 kmの標本記録を調べています…'))
    query.disabled = true
    mapRecord(null)
    updateSelection()
    chart.areas(targets)
    try {
      const index = await loadFernDistribution()
      if (!active() || pass !== request) return
      if (!index) {
        const load = btn('ESM2.csvを選ぶ…', () => readSource(load))
        load.id = 'fern-import'
        box.replaceChildren(
          h(
            'div',
            { class: 'fern-import' },
            h('strong', {}, '標本分布データを読み込む'),
            hint(
              'DryadからESM2.csvをダウンロードし、このMacに読み込んでください。次回からはオフラインで使えます。',
            ),
            h(
              'a',
              { href: 'https://datadryad.org/downloads/file_stream/167433' },
              'DryadからESM2.csvをダウンロード（13.98 MB）',
            ),
            load,
          ),
        )
        return
      }
      sourceNote.hidden = index.verified
      const matches = []
      for (const area of targets) {
        if (!active() || pass !== request) return
        if (!lookup.has(area.key)) {
          const payload = area.park ? { park: area.park } : { points: area.points }
          lookup.set(
            area.key,
            api('nearbyFernMeshes', { ...payload, cells: index.cells })
              .then((codes) => new Set(codes.map(String)))
              .catch((e) => {
                lookup.delete(area.key)
                throw e
              }),
          )
        }
        matches.push([area.key, await lookup.get(area.key)])
      }
      if (!active() || pass !== request) return
      for (const record of index.records) {
        const near = new Set(),
          scope = []
        for (const [key, set] of matches) {
          const here = record.all.filter((cell) => set.has(cell))
          if (here.length) {
            scope.push(key)
            for (const cell of here) near.add(cell)
          }
        }
        if (!scope.length) continue
        const exists = usedNames.has(norm(record.fern.name)) || usedScientific.has(norm(record.fern.sci))
        candidates.push({ ...record, near, scope, exists })
      }
      candidates.sort((a, b) => speciesCollator.compare(a.fern.name, b.fern.name))
      query.disabled = false
      draw()
    } catch (e) {
      if (active() && pass === request) {
        box.replaceChildren(warning(e.message || String(e)), btn('再試行', changeArea))
      }
    }
  }
  function commit() {
    if (!active() || !selected.size) return
    const items = candidates
      .filter((v) => selected.has(v.fern.sci))
      .map(({ fern, scope }) => ({
        ...newSpecies(fern.name, fern.sci, fern.note),
        scope: [...scope],
      }))
    const n = addUnique(items, true)
    closeModal()
    render()
    toast(n + '種を追加しました')
  }
  query.oninput = draw
  master.onchange = () => {
    for (const r of shown)
      if (!r.exists) {
        if (master.checked) selected.add(r.fern.sci)
        else selected.delete(r.fern.sci)
      }
    for (const el of box.querySelectorAll('[data-fern-sci]'))
      el.querySelector('input').checked = selected.has(el.dataset.fernSci)
    updateSelection()
  }
  await changeArea()
}
