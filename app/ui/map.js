'use strict'
const mapCache = new Map(),
  imageCache = new Map()
let mapView = null,
  savedView = null,
  onlineTiles = true,
  showParkZones = true,
  showForests = true
const GSI_MAX_ZOOM = 18
const GSI_MIN_DETAIL = 9
const GSI_SOURCE = '<a href="https://maps.gsi.go.jp/development/ichiran.html">国土地理院</a>'

// Share the exact raster and XYZ addressing between the editing map and the printable annex.
function terrainTile(z, x, y, options = {}) {
  return api('terrainTile', { z, x, y, ...options })
}
function grayscaleRaster(ctx, width, height) {
  const pixels = ctx.getImageData(0, 0, width, height)
  const rgb = pixels.data
  for (let i = 0; i < rgb.length; i += 4) {
    const gray = Math.round(0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2])
    rgb[i] = rgb[i + 1] = rgb[i + 2] = gray
  }
  ctx.putImageData(pixels, 0, 0)
}
function terrainLayer() {
  // Use 2x samples on Retina while the official source offers a finer zoom level.
  const offset = window.devicePixelRatio >= 1.5 ? 1 : 0
  const StandardGrid = L.GridLayer.extend({
    createTile(coords, done) {
      const tile = document.createElement('canvas')
      tile.width = tile.height = 256
      tile.dataset.terrainState = 'pending'
      const z = coords.z + offset
      tile.dataset.sourceZoom = String(z)
      terrainTile(z, coords.x, coords.y)
        .catch(() => terrainTile(z, coords.x, coords.y, { savedOnly: true, allowParent: true }))
        .then(async (response) => {
          const image = await imgURL(response.image)
          const ctx = tile.getContext('2d')
          // A larger-scale request can use a crop from a coarser saved map while offline.
          const factor = 2 ** (z - (response.sourceZoom ?? z))
          const side = 256 / factor
          ctx.drawImage(image, (coords.x % factor) * side, (coords.y % factor) * side, side, side, 0, 0, 256, 256)
          grayscaleRaster(ctx, 256, 256)
          tile.dataset.terrainState = factor > 1 ? 'enlarged' : response.durable ? 'offline' : 'loaded'
          done(null, tile)
        })
        .catch((err) => {
          tile.dataset.terrainState = 'missing'
          done(err, tile)
        })
      return tile
    },
  })
  return new StandardGrid({
    tileSize: 256 / 2 ** offset,
    minZoom: GSI_MIN_DETAIL,
    maxZoom: GSI_MAX_ZOOM,
    minNativeZoom: GSI_MIN_DETAIL - offset,
    maxNativeZoom: GSI_MAX_ZOOM - offset,
    keepBuffer: 0,
    updateWhenIdle: true,
    updateWhenZooming: false,
    noWrap: true,
    attribution: GSI_SOURCE + '・標準地図',
  })
}
function getMap(id) {
  if (!mapCache.has(id)) {
    if (mapCache.size > 3) mapCache.delete(mapCache.keys().next().value)
    const task = api('map', { park: id }).catch((e) => {
      mapCache.delete(id)
      throw e
    })
    mapCache.set(id, task)
  }
  return mapCache.get(id)
}
function imgURL(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(Error('地図画像を読み取れません。'))
    img.src = src
  })
}
const lngLat = (ll) => [+ll.lng.toFixed(7), +ll.lat.toFixed(7)]
const ll = (p) => [p[1], p[0]]
function projection(bounds, width, height, pad = 30) {
  const merc = (y) => (Math.log(Math.tan(Math.PI / 4 + (y * Math.PI) / 360)) * 180) / Math.PI
  const [west, south, east, north] = bounds,
    cy = (merc(south) + merc(north)) / 2,
    cx = (west + east) / 2
  const scale = Math.min(
    (width - 2 * pad) / Math.max(east - west, 0.00005),
    (height - 2 * pad) / Math.max(merc(north) - merc(south), 0.00005),
  )
  return {
    xy: ([x, y]) => [(x - cx) * scale + width / 2, (cy - merc(y)) * scale + height / 2],
    scale,
    cy,
    cx,
  }
}
function paths(ctx, geometry, project) {
  const ps = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates]
  ctx.beginPath()
  for (const rings of ps)
    for (const ring of rings) {
      ring.forEach((p, i) => {
        const [x, y] = project(p)
        if (i) ctx.lineTo(x, y)
        else ctx.moveTo(x, y)
      })
      ctx.closePath()
    }
}
const siteNow = () => P?.sites.find((s) => s.id === activeSite)
function mapChoices() {
  const ids = new Set(P.parks)
  for (const forest of P.forests) {
    const id = forest.office || forest.id
    for (const r of catalog.offices || []) if (r.office_id === id) ids.add(r.park_id)
  }
  for (const s of P.sites) ids.add(s.context)
  return [...ids].filter((x) => getPark(x))
}
function freshSite(name, context) {
  return {
    id: uid(),
    name,
    context,
    boundaryMode: 'perimeter',
    points: [],
    hits: { zones: [], forests: [] },
    analysis: '',
    skip: [],
    office: {},
    photos: [],
    manualForests: [],
    subcompartment: '',
    notes: '',
  }
}
function previousMapSites(context) {
  return historyList.filter((r) => r.id !== P.id)
    .flatMap((r) => (r.project?.sites || []).filter((site) => site.context === context).reverse())
}
function updateMapExample(input, previous, fallback) {
  const text = previous || fallback
  input.dataset.example = text
  input.placeholder = previous ? text : '例　' + text
}
function addSite(at) {
  const anchor = Number.isFinite(at?.lat) && Number.isFinite(at?.lng) ? L.latLng(at) : null
  const previous = mapView
  const previousContext = previous?.parkmitContext
  const choices = mapChoices()
  if (!choices.length) throw Error('調査概要で対象地域を選んでください。')
  const name = h('input', { class: 'text', example: '調査地点1' })
  let ctx = previousContext || siteNow()?.context || choices[0]
  const used = new Set(P.sites.map((site) => norm(site.name)))
  let nextNumber = 1
  while (used.has(norm('調査地点' + nextNumber))) nextNumber++
  let accepted = ''
  name.addEventListener('input', (e) => {
    accepted = !e.isTrusted && name.value === name.dataset.example ? name.value : ''
  })
  const choosePark = (id) => {
    if (ctx !== id && accepted && name.value === accepted) {
      name.value = ''
      accepted = ''
    }
    ctx = id
    const suggestion = previousMapSites(ctx).find((s) => s.name?.trim() && !used.has(norm(s.name)))
    updateMapExample(name, suggestion?.name.trim(), '調査地点' + nextNumber)
  }
  choosePark(ctx)
  const submit = () => {
    if (!name.value.trim()) throw Error('調査地点名を入力してください。')
    const s = freshSite(name.value.trim(), ctx)
    let center = null,
      zoom = null
    if (ctx === previousContext && previous) {
      center = anchor || previous.getCenter()
      zoom = anchor || previous.getZoom() >= 14 ? GSI_MAX_ZOOM : previous.getZoom()
      if (anchor) s.points.push(lngLat(anchor))
    }
    if (cleanup) {
      cleanup()
      cleanup = null
    }
    mark(() => P.sites.push(s))
    activeSite = s.id
    savedView = center ? { ctx, site: s.id, center, zoom } : null
    closeModal()
    render()
  }
  modal(
    '調査地点を追加',
    [
      field(
        '国立公園・国定公園',
        select(
          ctx,
          choices.map((id) => [id, parkName(id)]),
          choosePark,
        ),
      ),
      field('地点名', name),
    ],
    [
      btn('キャンセル', closeModal),
      btn(anchor ? 'この位置から描く' : '地図に範囲を描く', submit, 'primary', 'pin'),
    ],
  )
  name.focus()
  name.onkeydown = run((e) => {
    if (plainEnter(e)) {
      e.preventDefault()
      submit()
    }
  })
}
const turn = (a, b, c) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

// Andrew's monotone chain returns the outer corners in a consistent order.
// Keep the separate pin list untouched so interior pins can still be moved or removed.
function siteBoundary(site, pins = site.points) {
  if (site.boundaryMode !== 'perimeter') return pins
  const sorted = [...pins].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const unique = sorted.filter((p, i) =>
    i === 0 || p[0] !== sorted[i - 1][0] || p[1] !== sorted[i - 1][1],
  )
  if (unique.length <= 2) return unique
  function half(points) {
    const chain = []
    for (const p of points) {
      while (chain.length >= 2 && turn(chain.at(-2), chain.at(-1), p) <= 0) chain.pop()
      chain.push(p)
    }
    chain.pop() // endpoints are shared by the upper and lower chains
    return chain
  }
  const lower = half(unique)
  return lower.concat(half(unique.reverse()))
}
function siteShapeError(site, boundary = siteBoundary(site)) {
  if (site.boundaryMode !== 'perimeter') return validShape(boundary)
  if (site.points.length < 3) return 'ピンを3つ以上置いてください。'
  if (boundary.length < 3) return '面積ができるように、直線から外れた位置にもピンを置いてください。'
  // Match the minimum area used by the native classification, including near-collinear pins.
  const origin = boundary[0]
  let twiceArea = 0
  for (let i = 2; i < boundary.length; ++i) twiceArea += turn(origin, boundary[i - 1], boundary[i])
  const squareMetres = twiceArea * 0.5 * 111320 * 110574 * Math.cos(origin[1] * Math.PI / 180)
  if (squareMetres <= 0.001) return '面積のある範囲を指定してください。'
  return ''
}
function validShape(pts) {
  if (pts.length < 3) return 'ピンを3つ以上置いてください。'
  const unique = new Set(pts.map((p) => p.join(',')))
  if (unique.size !== pts.length) return '同じ位置に複数のピンがあります。'
  const on = (a, b, c) =>
    Math.abs(turn(a, b, c)) < 1e-15 &&
    c[0] >= Math.min(a[0], b[0]) &&
    c[0] <= Math.max(a[0], b[0]) &&
    c[1] >= Math.min(a[1], b[1]) &&
    c[1] <= Math.max(a[1], b[1])
  const n = pts.length
  let area = 0
  for (let i = 0; i < n; i++) {
    const a = pts[i],
      b = pts[(i + 1) % n]
    area += (a[0] - pts[0][0]) * (b[1] - pts[0][1]) - (b[0] - pts[0][0]) * (a[1] - pts[0][1])
    for (let j = i + 2; j < n; j++) {
      if (!i && j === n - 1) continue
      const c = pts[j],
        d = pts[(j + 1) % n]
      if (
        (turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0) ||
        on(a, b, c) ||
        on(a, b, d) ||
        on(c, d, a) ||
        on(c, d, b)
      )
        return '辺が交差しています。ピンを動かして範囲を整えてください。'
    }
  }
  return Math.abs(area) < 1e-15 ? '面積のある範囲を指定してください。' : ''
}
async function analyze(s) {
  const boundary = siteBoundary(s)
  const label = JSON.stringify(boundary)
  if (s.analysis === label) return
  const problem = siteShapeError(s, boundary)
  if (problem) throw Error(s.name + '　' + problem)
  const hits = await api('classify', { points: clone(boundary) })
  if (P.sites.includes(s) && JSON.stringify(siteBoundary(s)) === label) {
    s.hits = hits
    s.analysis = label
    scheduleSave()
  }
}
async function refreshSites() {
  for (const s of P.sites) await analyze(s)
  if (!P.sites.length) throw Error('調査地点を追加してください。')
}
function siteUnits(s) {
  const out = [],
    seen = new Set()
  for (const z of s.hits?.zones || []) {
    if (!P.parks.includes(z.park_id)) continue
    const kind =
      z.zone_code === 'protection' ? 'protection' : z.zone_code.startsWith('special_') ? 'special' : null
    if (!kind) continue
    const base = z.park_id + '|' + kind
    if (seen.has(base)) continue
    seen.add(base)
    const options = (catalog.offices || []).filter(
      (x) => x.park_id === z.park_id && x.role === 'park_permits',
    )
    const recipient = s.office?.[z.park_id] || (options.length === 1 ? options[0].office_id : '')
    out.push({
      key: s.id + '|' + base,
      local: base,
      kind,
      park: z.park_id,
      office: recipient,
      options,
      site: s,
    })
  }
  for (const f of s.hits?.forests || []) {
    const o = uniqueOffices('forest_entry').find(
      (o) => o.bureau_code === f.bureau_code && o.office_code === f.office_code,
    )
    if (!o || !P.forests.some((x) => (x.office || x.id) === o.office_id) || seen.has(o.office_id))
      continue
    seen.add(o.office_id)
    const base = 'forest|' + o.office_id
    out.push({
      key: s.id + '|' + base,
      local: base,
      kind: 'forest',
      park: s.context,
      office: o.office_id,
      options: [o],
      site: s,
    })
  }
  for (const f of s.manualForests || []) {
    if (seen.has(f.office) || !P.forests.some((v) => (v.office || v.id) === f.office)) continue
    const o = office(f.office)
    if (!o) continue
    const base = 'forest|' + f.office
    seen.add(f.office)
    out.push({
      key: s.id + '|' + base,
      local: base,
      kind: 'forest',
      park: s.context,
      office: f.office,
      options: [o],
      site: s,
    })
  }
  return out
}
function manualForest(s) {
  const options = [...new Set(P.forests.map((f) => f.office || f.id))].map((id) => [
    id,
    office(id)?.office_name || id,
  ])
  if (!options.length) throw Error('調査概要で国有林または森林管理署を選んでください。')
  let agency = options[0][0]
  const example = 'XXX林班 XXX小班'
  const n = h('input', { class: 'text', example })
  const load = () => {
    n.value = (s.manualForests || []).find((f) => f.office === agency)?.compartments || ''
    const previous = previousMapSites(s.context)
      .filter((site) => site.name?.trim().normalize('NFC') === s.name.trim().normalize('NFC'))
      .flatMap((site) => site.manualForests || [])
      .find((forest) => forest.office === agency && forest.compartments?.trim())
    updateMapExample(n, previous?.compartments.trim(), example)
  }
  load()
  modal(
    '林班・小班を手入力',
    [
      field(
        '森林管理署',
        select(agency, options, (id) => {
          agency = id
          load()
        }),
      ),
      field('林班・小班', n),
      hint('登録した林班を削除するには、空欄で保存してください。'),
    ],
    [
      btn('キャンセル', closeModal),
      btn(
        '保存',
        () => {
          mark(() => {
            s.manualForests = (s.manualForests || []).filter((f) => f.office !== agency)
            if (n.value.trim()) s.manualForests.push({ office: agency, compartments: n.value.trim() })
          })
          closeModal()
          render()
        },
        'primary',
      ),
    ],
  )
}
const typeName = (k) => ({ protection: '特別保護地区', special: '特別地域', forest: '国有林' })[k]
const forestLabel = (f) =>
  (f.office_short || '') +
  ' ' +
  f.main_no +
  (f.branch_no && f.branch_no !== '0' ? '−' + f.branch_no : '') +
  '林班'
function setActive(s) {
  if (cleanup) {
    cleanup()
    cleanup = null
  }
  activeSite = s.id
  savedView = null
  render()
  $('#page').scrollTop = 0
}
function siteOps(s) {
  const rename = () => {
    const n = h('input', { class: 'text', value: s.name })
    modal(
      '地点名を変更',
      [field('地点名', n)],
      [
        btn('キャンセル', closeModal),
        btn(
          '変更',
          () => {
            if (!n.value.trim()) throw Error('地点名を入力してください。')
            mark(() => (s.name = n.value.trim()))
            closeModal()
            render()
          },
          'primary',
        ),
      ],
    )
    n.select()
  }
  // The third element names the action for the sidebar menu (siteAction|<id>|<key>).
  return [
    ['地図で編集', () => setActive(s), 'edit'],
    ['地点名を変更…', rename, 'rename'],
    [
      '地点を複製',
      () => {
        const x = clone(s)
        x.id = uid()
        x.name += '（複製）'
        mark(() => {
          P.sites.push(x)
          for (const plant of P.species)
            if (Array.isArray(plant.scope)) {
              const keys = plant.scope.filter((key) => key.startsWith(s.id + '|'))
              plant.scope.push(...keys.map((key) => x.id + key.slice(s.id.length)))
            }
        })
        setActive(x)
      },
      'duplicate',
    ],
    ['地図をオフライン保存…', () => saveOfflineMap(s, mapView, () => mapView?.fire('parkmit-tiles-saved')), 'offline'],
    ['座標をコピー', () => copy(s.points.map((p) => ll(p).join(', ')).join('\n')), 'copy'],
    [
      '地点を削除',
      () => {
        mark(() => {
          P.sites = P.sites.filter((x) => x.id !== s.id)
          for (const plant of P.species)
            if (Array.isArray(plant.scope))
              plant.scope = plant.scope.filter((key) => !key.startsWith(s.id + '|'))
        })
        activeSite = P.sites[0]?.id || ''
        render()
        toast('「' + s.name + '」を削除しました（⌘Zで元に戻せます）')
      },
      'delete',
    ],
  ]
}
function renderMap(c) {
  const choices = mapChoices()
  if (!choices.length) {
    c.append(
      panel(
        '対象地域を選んでください',
        btn('調査概要へ', () => go('overview')),
      ),
    )
    return
  }
  if (!siteNow()) activeSite = P.sites[0]?.id || ''
  const s = siteNow(),
    ctx = s?.context || choices[0],
    title = s ? s.name : '調査範囲の地図',
    mp = h('div', { class: 'mapframe drawing', 'aria-label': '調査範囲を編集する地図' }),
    count = h('span', { class: 'hint' }),
    legend = h(
      'div',
      { class: 'legend' },
      chip('特別保護地区', 'protection'),
      chip('特別地域', 'special'),
      chip('普通地域', 'ordinary'),
      chip('国有林・林班', 'forest'),
    )
  const status = h('div', { class: 'stack' }),
    locations = panel('調査地点一覧'),
    foot = h('div', { class: 'between' }, legend, count)
  const holder = panel(
    '',
    h(
      'div',
      { class: 'between' },
      h(
        'div',
        { class: 'map-title' },
        h('strong', {}, title),
        h('span', { class: 'sub' }, parkName(ctx)),
      ),
      btn('調査地点を追加', addSite, 'primary', 'plus'),
    ),
    mp,
    foot,
    s && row(field(
      'ピンの結び方',
      select(s.boundaryMode || 'ordered', [
        ['perimeter', '外側のピンを結ぶ'],
        ['ordered', '置いた順に結ぶ'],
      ], (mode) => editPoints(() => (s.boundaryMode = mode))),
    )),
  )
  c.append(holder, locations, status)
  let map,
    live = true,
    markers,
    polys,
    timer,
    seq = 0,
    forest,
    zonesLayer,
    tiles,
    base
  function vertices() {
    if (!map || !markers) return
    markers.clearLayers()
    polys.clearLayers()
    let activeOutline
    for (const site of P.sites.filter((x) => x.context === ctx && x.points.length)) {
      const active = site.id === activeSite,
        poly = (site.points.length >= 3 ? L.polygon : L.polyline)(siteBoundary(site).map(ll), {
          color: active ? '#252525' : '#707070',
          weight: active ? 3 : 2,
          dashArray: active ? null : '5 3',
          fillColor: '#ffffff',
          fillOpacity: 0.08,
          interactive: false,
        })
      poly.addTo(polys)
      if (active) activeOutline = poly
    }
    if (s)
      s.points.forEach((p, i) => {
        const m = L.marker(ll(p), {
          draggable: true,
          keyboard: true,
          autoPan: true,
          title: 'ピン（緯度 ' + p[1] + '、経度 ' + p[0] + '）',
          icon: L.divIcon({
            className: 'pin',
            html: '',
            iconSize: [15, 15],
            iconAnchor: [7.5, 7.5],
          }),
        }).addTo(markers)
        m.on('drag', () => {
          const draft = [...s.points]
          draft[i] = lngLat(m.getLatLng())
          activeOutline?.setLatLngs(siteBoundary(s, draft).map(ll))
        })
        m.on('dragend', () => {
          editPoints(() => (s.points[i] = lngLat(m.getLatLng())))
        })
        const actions = () => {
          const menu = [
            ['座標をコピー', () => copy(ll(s.points[i]).join(', '))],
            ['座標を編集', () => coords(i)],
          ]
          const boundary = siteBoundary(s)
          const corner = boundary.indexOf(s.points[i])
          if (corner >= 0 && boundary.length > 1) {
            const a = boundary[corner], b = boundary[(corner + 1) % boundary.length]
            menu.push(['隣の頂点との間にピンを追加', () => {
              editPoints(() => s.points.splice(i + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]))
            }])
          }
          return [...menu, ...reverseAction(), ['このピンを削除', () => editPoints(() => s.points.splice(i, 1))]]
        }
        m.on('contextmenu', (e) => context(e.originalEvent, actions()))
        m.on('click', (e) => {
          L.DomEvent.stopPropagation(e)
          coords(i)
        })
        if (m.getElement()) bindContext(m.getElement(), actions)
      })
    count.textContent = s?.points.length
      ? s.points.length + '個のピン'
      : s ? '地図をクリックしてピンを置く' : '地図をクリックして調査地点を追加'
  }
  function reverseAction() {
    return s?.points.length > 1 && s.boundaryMode !== 'perimeter'
      ? [['頂点の順序を逆にする', () => editPoints(() => s.points.reverse())]]
      : []
  }
  function editPoints(fn) {
    if (!s) return
    mark(() => {
      fn()
      if (s.analysis !== JSON.stringify(siteBoundary(s))) {
        s.analysis = ''
        s.hits = { zones: [], forests: [] }
      }
    })
    vertices()
    drawList()
    details()
    clearTimeout(timer)
    const ticket = ++seq
    if (!s.analysis && !siteShapeError(s))
      timer = setTimeout(async () => {
        try {
          await analyze(s)
          if (live && ticket === seq) {
            drawList()
            details()
          }
        } catch (e) {
          if (live) report(e)
        }
      }, 180)
  }
  function coords(i = -1) {
    if (!s) return addSite()
    const old = s.points[i],
      v = h('input', { class: 'text', value: old ? ll(old).join(', ') : '', placeholder: '緯度, 経度' })
    modal(
      i < 0 ? '座標からピンを追加' : 'ピンの座標を編集',
      [field('緯度、経度（十進数）', v)],
      [
        btn('キャンセル', closeModal),
        btn(
          '保存',
          () => {
            const a = v.value
              .trim()
              .split(/[\s,，、]+/)
              .map(Number)
            if (
              a.length !== 2 ||
              a.some((x) => !Number.isFinite(x)) ||
              Math.abs(a[0]) >= 85 ||
              Math.abs(a[1]) > 180
            )
              throw Error('緯度、経度の順に数値を入力してください。')
            editPoints(() => {
              if (i < 0) s.points.push([a[1], a[0]])
              else s.points[i] = [a[1], a[0]]
            })
            map?.setView(a, GSI_MAX_ZOOM)
            closeModal()
          },
          'primary',
        ),
      ],
    )
    v.focus()
  }
  function drawList() {
    const t = h(
        'table',
        {},
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ['地点名', '保護区分・林班', ''].map((v) => h('th', {}, v)),
          ),
        ),
      ),
      body = h('tbody')
    t.append(body)
    for (const site of P.sites) {
      const hits = site.hits || { zones: [], forests: [] }
      const cells = h(
        'div',
        { class: 'chips' },
        [...new Set(hits.zones.map((z) => z.zone_code))].map((z) =>
          chip(zones[z] || z, labelForZone(z)),
        ),
        hits.forests.length ? chip(hits.forests.length + ' 林班', 'forest') : null,
      )
      if (site.manualForests?.length) cells.append(chip('林班（手入力）', 'forest'))
      if (!cells.childNodes.length)
        cells.append(
          h(
            'span',
            { class: 'sub' },
            site.points.length < 3 ? '作図中' : site.analysis ? '収録されている区域の外' : '判定待ち',
          ),
        )
      const tr = h(
        'tr',
        {
          'data-row': '',
          class: site.id === activeSite ? 'selected' : '',
          ondblclick: () => siteOps(site).find((op) => op[2] === 'rename')[1](),
        },
        h('td', {}, site.name),
        h('td', {}, cells),
        h(
          'td',
          {},
          btn('地図で編集', () => setActive(site), 'quiet', 'edit'),
        ),
      )
      body.append(bindContext(tr, () => siteOps(site)))
    }
    locations.replaceChildren(
      h('h2', {}, '調査地点一覧'),
      P.sites.length
        ? h('div', { class: 'tablewrap' }, t)
        : hint('調査地点はまだありません。'),
    )
  }
  function details() {
    status.replaceChildren()
    if (!s) return
    const units = siteUnits(s),
      items = stack()
    const prob = siteShapeError(s)
    if (prob) items.append(hint(prob))
    else if (!s.analysis) items.append(hint('調査範囲に含まれる公園の区域と林班を確認しています…'))
    else if (!units.length)
      items.append(
        warning(
          'この範囲には、調査概要で選んだ公園の許可対象地区・国有林の林班がありません。',
        ),
      )
    const shown = new Set()
    for (const u of units) {
      items.append(
        check(
          (u.kind === 'forest' ? office(u.office)?.office_name : parkName(u.park)) +
            ' · ' +
            typeName(u.kind) +
            'で採取する',
          !s.skip.includes(u.local),
          (v) => mark(() => (s.skip = v ? s.skip.filter((k) => k !== u.local) : [...s.skip, u.local])),
        ),
      )
      if (u.kind !== 'forest' && !shown.has(u.park) && u.options.length > 1) {
        shown.add(u.park)
        items.append(
          field(
            'この地点の提出窓口',
            select(
              s.office[u.park] || '',
              [
                ['', '提出窓口を選択'],
                ...u.options.map((o) => [o.office_id, o.office_name + '　' + o.jurisdiction]),
              ],
              (v) => mark(() => (s.office[u.park] = v)),
            ),
          ),
        )
      }
    }
    if (s.hits.forests.length)
      items.append(
        hint(s.hits.forests.map(forestLabel).join('、')),
        field('国有林名・小班などの補足', inputFor(s, 'subcompartment', { group: s.id + 'sub' })),
      )
    if (P.forests.length)
      items.append(
        btn('林班・小班を手入力…', () => manualForest(s), 'quiet'),
        ...(s.manualForests || []).map((f) =>
          hint((office(f.office)?.office_name || '') + '　' + f.compartments + '（手入力）'),
        ),
      )
    status.append(
      panel(s.name + 'の申請範囲', items),
      panel(
        '地点の写真・説明',
        field('範囲の説明', inputFor(s, 'notes', { area: true, group: s.id + 'notes' })),
        photos(s, 'photos', '現地写真'),
      ),
    )
  }
  drawList()
  details()
  const tileStatus = h('span', { class: 'sub', 'data-terrain-status': '', role: 'status' })
  const retryTiles = btn('地図を再読み込み', () => tiles?.redraw(), 'quiet small')
  retryTiles.hidden = true
  let statusTimer = 0
  function updateTerrainStatus() {
    clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
      if (!live || !map) return
      const z = map.getZoom()
      const visible = mp.getBoundingClientRect()
      const desired = Math.min(GSI_MAX_ZOOM, z + (window.devicePixelRatio >= 1.5 ? 1 : 0))
      const states = [...(tiles?.getContainer()?.querySelectorAll('canvas.leaflet-tile') || [])]
        .filter((tile) => {
          if (+tile.dataset.sourceZoom !== desired) return false
          const box = tile.getBoundingClientRect()
          return (
            box.left < visible.right &&
            box.right > visible.left &&
            box.top < visible.bottom &&
            box.bottom > visible.top
          )
        })
        .map((tile) => tile.dataset.terrainState)
      let label = ''
      if (onlineTiles && z >= GSI_MIN_DETAIL) {
        if (states.includes('missing')) label = '詳細地図を読み込めない範囲は概略図で表示しています。'
        else if (states.includes('enlarged')) label = '保存済みの地図を拡大表示しています。'
        else if (!states.length || states.includes('pending')) label = '詳細地図を読み込み中…'
        else if (states.every((state) => state === 'offline')) label = '保存済みの詳細地図'
      }
      tileStatus.textContent = label
      retryTiles.hidden = !(onlineTiles && z >= GSI_MIN_DETAIL && (states.includes('missing') || states.includes('enlarged')))
    }, 40)
  }
  const buttons = row(
    btn('座標からピンを追加', () => coords(), 'quiet', 'pin'),
    btn(
      '公園全体',
      () => {
        if (base)
          map.fitBounds([
            [base.bounds[1], base.bounds[0]],
            [base.bounds[3], base.bounds[2]],
          ])
      },
      'quiet',
    ),
    btn('最大まで拡大', () => map?.setZoom(GSI_MAX_ZOOM), 'quiet'),
    check('公園の保護区分', showParkZones, (v) => {
      showParkZones = v
      if (zonesLayer && map) {
        if (v) {
          zonesLayer.addTo(map)
          zonesLayer.bringToBack()
        } else map.removeLayer(zonesLayer)
      }
    }),
    check('林班界', showForests, (v) => {
      showForests = v
      if (forest && map) {
        if (v) forest.addTo(map)
        else map.removeLayer(forest)
      }
    }),
    check('国土地理院の標準地図', onlineTiles, (v) => {
      onlineTiles = v
      if (map && tiles) {
        if (v) tiles.addTo(map)
        else map.removeLayer(tiles)
        updateTerrainStatus()
      }
    }),
  )
  const offlineButton = btn('地図をオフライン保存…', () => saveOfflineMap(s, map, () => {
    if (live) tiles?.redraw()
  }))
  offlineButton.id = 'offline-map-open'
  offlineButton.disabled = true
  holder.append(buttons, row(offlineButton, tileStatus, retryTiles))

  const area = getPark(ctx)
  if (area)
    holder.append(
      h(
        'details',
        {},
        h('summary', {}, '区域図の出典・収録範囲'),
        hint(area.zone_vintage || ''),
        hint(
          '林班の収録範囲は公園内とその周辺約1 kmです（2024年4月時点）。',
        ),
        area.official_url ? h('a', { href: area.official_url }, '公園の公式資料を開く') : null,
      ),
    )
  cleanup = () => {
    live = false
    clearTimeout(timer)
    clearTimeout(statusTimer)
    if (map) {
      savedView = { ctx, site: s?.id, center: map.getCenter(), zoom: map.getZoom() }
      map.remove()
    }
    mapView = null
  }
  getMap(ctx)
    .then((d) => {
      if (!live) return
      base = d
      map = L.map(mp, {
        zoomAnimation: false,
        fadeAnimation: false,
        preferCanvas: true,
        zoomSnap: 1,
        maxZoom: GSI_MAX_ZOOM,
        minZoom: 5,
        doubleClickZoom: false,
        attributionControl: true,
      })
      mapView = map
      offlineButton.disabled = false
      map.parkmitContext = ctx
      map.attributionControl.setPrefix(false)
      // The overview must sit below the tile pane even when loading is slow or partly offline.
      map.createPane('parkOverview').style.zIndex = '180'
      L.imageOverlay(d.image, d.basemap, {
        interactive: false,
        pane: 'parkOverview',
        attribution: d.overviewCredit ? h('span', {}, d.overviewCredit).innerHTML : GSI_SOURCE + '・概略図',
      }).addTo(map)
      tiles = terrainLayer().on('tileload tileerror load tileunload', updateTerrainStatus)
      if (onlineTiles) tiles.addTo(map)
      zonesLayer = L.geoJSON(d.zones, {
        interactive: false,
        style: (f) => ({ color: colors[f.properties.z] || '#888', weight: 1, fillOpacity: 0.21 }),
      })
      if (showParkZones) zonesLayer.addTo(map)
      forest = L.geoJSON(d.forests, {
        interactive: false,
        style: { color: '#555555', weight: 1.0, opacity: 0.65, fill: false },
      })
      if (showForests) forest.addTo(map)
      polys = L.layerGroup().addTo(map)
      markers = L.layerGroup().addTo(map)
      L.control.scale({ imperial: false }).addTo(map)
      if (savedView?.ctx === ctx && savedView.site === s?.id)
        map.setView(savedView.center, savedView.zoom)
      else if (s?.points.length)
        map.fitBounds(L.latLngBounds(s.points.map(ll)).pad(0.25), { maxZoom: GSI_MAX_ZOOM })
      else
        map.fitBounds(
          [
            [d.bounds[1], d.bounds[0]],
            [d.bounds[3], d.bounds[2]],
          ],
          { padding: [8, 8] },
        )
      map.on('zoomend moveend', updateTerrainStatus)
      map.on('parkmit-tiles-saved', () => tiles?.redraw())
      updateTerrainStatus()
      map.on('click', (e) => {
        if (!s) return addSite(e.latlng)
        const first = !s.points.length
        editPoints(() => s.points.push(lngLat(e.latlng)))
        if (first) map.setView(e.latlng, GSI_MAX_ZOOM)
      })
      map.on('contextmenu', (e) =>
        context(e.originalEvent, [
          [
            'この位置にピンを追加',
            () => {
              if (!s) return addSite(e.latlng)
              const first = !s.points.length
              editPoints(() => s.points.push(lngLat(e.latlng)))
              if (first) map.setView(e.latlng, GSI_MAX_ZOOM)
            },
          ],
          ['この位置の座標をコピー', () => copy(ll(lngLat(e.latlng)).join(', '))],
          ['ここを最大まで拡大', () => map.setView(e.latlng, GSI_MAX_ZOOM)],
          ...reverseAction(),
          ['ここに調査地点を追加', () => addSite(e.latlng)],
        ]),
      )
      vertices()
      if (s?.points.length >= 3 && !s.analysis && !siteShapeError(s))
        analyze(s)
          .then(() => {
            if (live) {
              drawList()
              details()
            }
          })
          .catch(report)
    })
    .catch((e) => {
      if (live) mp.replaceChildren(warning(e.message || String(e)))
    })
}
function readBase64(file) {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result).split(',')[1])
    r.onerror = () => rej(Error('ファイルを読み取れません。'))
    r.readAsDataURL(file)
  })
}
function photoSrc(k) {
  if (!imageCache.has(k))
    imageCache.set(
      k,
      api('image', { key: k }).catch((e) => {
        imageCache.delete(k)
        throw e
      }),
    )
  return imageCache.get(k)
}
function photos(owner, key, label) {
  const wrap = h('div', { class: 'photoDrop' }),
    list = h('div')
  const files = h('input', { type: 'file', accept: 'image/*,.heic,.heif', multiple: true, hidden: true })
  async function load(items) {
    const added = []
    for (const f of items) added.push(await api('photo', { name: f.name, data: await readBase64(f) }))
    if (added.length) {
      mark(() => owner[key].push(...added))
      draw()
      toast(added.length + '枚の写真を登録しました')
    }
  }
  files.onchange = run(() => load(files.files))
  wrap.ondragover = (e) => e.preventDefault()
  wrap.ondrop = run((e) => {
    e.preventDefault()
    return load(e.dataTransfer.files)
  })
  function draw() {
    list.replaceChildren()
    owner[key].forEach((p, i) => {
      const img = h('img', { alt: p.caption })
      photoSrc(p.key)
        .then((v) => (img.src = v))
        .catch(() => (img.alt = '画像を再登録してください'))
      list.append(
        h(
          'div',
          { class: 'photoRow' },
          img,
          h('div', { class: 'grow' }, field('写真の説明', inputFor(p, 'caption', { group: p.key }))),
          btn(
            '削除',
            () => {
              mark(() => owner[key].splice(i, 1))
              draw()
            },
            'quiet danger',
          ),
        ),
      )
    })
  }
  draw()
  wrap.append(
    files,
    row(
      btn(label + 'を追加', () => files.click(), '', 'plus'),
      h('span', { class: 'sub' }, '写真をここにドロップ'),
    ),
    list,
  )
  return wrap
}
