'use strict'

function offlineTerrainRanges(site, map, area, maxZoom) {
  let printRange
  if (area !== 'view') {
    if (!site?.points.length) throw Error('調査地点にピンを置いてください。')
    const { proj, w, height, pixelRatio } = plateFrame(site.points)
    const frame = plateTileRange(proj, w, height, pixelRatio)
    if (frame) {
      const { z, minX, maxX, minY, maxY } = frame
      printRange = { z, minX, maxX, minY, maxY }
    }
    if (area === 'print') return printRange ? [printRange] : []
  }
  let bounds
  if (area === 'site') {
    const [west, south, east, north] = boundsForPoints(site.points)
    const dLat = 250 / 111320
    const dLon = dLat / Math.cos((Math.max(Math.abs(south), Math.abs(north)) * Math.PI) / 180)
    bounds = [west - dLon, south - dLat, east + dLon, north + dLat]
  } else {
    const view = map.getBounds()
    bounds = [view.getWest(), view.getSouth(), view.getEast(), view.getNorth()]
  }
  const tileRow = (lat, n) => {
    const radians = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
    return ((1 - Math.asinh(Math.tan(radians)) / Math.PI) * n) / 2
  }
  const ranges = []
  for (let z = GSI_MIN_DETAIL; z <= maxZoom; z++) {
    const n = 2 ** z
    const tile = (value) => Math.max(0, Math.min(n - 1, Math.floor(value)))
    ranges.push({
      z,
      minX: tile(((bounds[0] + 180) * n) / 360),
      maxX: tile(((bounds[2] + 180) * n) / 360),
      minY: tile(tileRow(bounds[3], n)),
      maxY: tile(tileRow(bounds[1], n)),
    })
  }
  if (printRange) ranges.push(printRange)
  return ranges
}

function saveOfflineMap(site, map, refresh = () => {}) {
  if (!map) throw Error('地図を読み込んでいます。')
  const areas = [['view', '画面に表示している範囲']]
  if (site?.points.length) {
    areas.unshift(['site', '調査地点「' + site.name + '」'])
    areas.push(['print', '「' + site.name + '」の書類に載せる地図だけ'])
  }
  const area = select(areas[0][0], areas, checkCoverage)
  area.id = 'offline-map-area'
  const level = select('18', [
    ['18', '最も詳細（ズーム18）'],
    ['17', 'ズーム17'],
    ['16', 'ズーム16'],
    ['15', 'ズーム15'],
    ['14', 'ズーム14'],
  ], checkCoverage)
  level.id = 'offline-map-detail'
  const detailField = field('地図の細かさ', level)
  const description = hint('')
  const count = h('span', { class: 'sub', id: 'offline-map-count' })
  const bar = h('progress', { id: 'offline-map-progress', 'aria-label': '地図の保存状況', hidden: true })
  const status = h('p', { id: 'offline-map-status', role: 'status' })
  const save = btn('このMacに保存', start, 'primary')
  save.id = 'offline-map-save'
  const close = btn('閉じる', () => {
    stopped = true
    closeModal()
  })
  const dialog = modal('地図をオフラインで使う', [
    field('保存する範囲', area), description, detailField,
    status, bar, count,
  ], [close, save])
  let revision = 0, plan = null, saving = false, stopped = false
  const active = () => dialog.open && status.isConnected
  const number = (n) => n.toLocaleString('ja-JP')
  const showCount = (saved, total) => {
    bar.max = total || 1
    bar.value = saved
    count.textContent = number(total) + '枚中' + number(saved) + '枚を保存済み'
  }
  dialog.addEventListener('close', function onClose() {
    if (active()) return
    stopped = true
    dialog.removeEventListener('close', onClose)
  })
  async function checkCoverage() {
    const ticket = ++revision
    plan = null
    save.disabled = true
    save.hidden = false
    save.textContent = 'このMacに保存'
    status.textContent = '保存済みの地図を確認中…'
    count.textContent = ''
    bar.hidden = true
    description.textContent = area.value === 'site'
      ? 'ピンを囲む範囲と周囲250 m、申請書・別添資料に載せる地図を保存します。' : ''
    description.hidden = !description.textContent
    detailField.hidden = area.value === 'print'
    try {
      const ranges = offlineTerrainRanges(site, map, area.value, Number(level.value))
      if (!ranges.length) {
        status.textContent = 'この縮尺の書類には、同梱の公園概略図を使用します。'
        save.hidden = true
        return
      }
      const result = await api('offlineTerrainPlan', { ranges })
      if (!active() || ticket !== revision) return
      plan = result
      if (result.total > result.limit) {
        status.textContent = '一度に保存できるのは' + number(result.limit) +
          '枚までです。地図の細かさを下げるか、地図を拡大して「画面に表示している範囲」を分けて保存してください。'
        count.textContent = '選択中の範囲　' + number(result.total) + '枚'
      } else {
        showCount(result.saved, result.total)
        save.hidden = result.saved === result.total
        save.disabled = save.hidden
        status.textContent = save.hidden
          ? 'この範囲の地図はオフラインで使えます。'
          : 'ダウンロードの目安　約' + number(Math.max(1, Math.ceil(result.estimatedBytes / 1e6))) + ' MB'
      }
    } catch (e) {
      if (!active() || ticket !== revision) return
      status.textContent = e.message || String(e)
      save.textContent = 'もう一度確認'
      save.disabled = false
    }
  }
  async function start() {
    if (saving) return
    if (!plan) return checkCoverage()
    const { total, missing } = plan
    const previouslySaved = plan.saved
    let saved = previouslySaved, unavailable = 0, next = 0, error = ''
    saving = true
    stopped = false
    save.disabled = level.disabled = area.disabled = true
    close.textContent = '中断して閉じる'
    bar.hidden = false
    status.textContent = '地図を保存中…'
    async function worker() {
      while (!stopped && active() && !error && next < missing.length) {
        const [z, x, y] = missing[next++]
        try {
          const result = await api('saveOfflineTerrainTile', { z, x, y })
          if (result.unavailable) unavailable++
          else saved++
          if (active()) showCount(saved, total)
        } catch (e) {
          error = e.message || String(e)
        }
      }
    }
    try {
      await Promise.all([worker(), worker()])
      if (!active() || stopped) return
      await checkCoverage()
      if (!active()) return
      if (error || unavailable) {
        const reason = error || ('この縮尺の地図が配信されていない区画が' + number(unavailable) + '枚あります。')
        status.textContent = reason + '　取得できた地図は保存しました。'
        if (!save.hidden) save.textContent = '残りを再試行'
      }
    } finally {
      saving = false
      level.disabled = area.disabled = false
      close.textContent = '閉じる'
      if (saved > previouslySaved) refresh()
    }
  }
  checkCoverage()
}
