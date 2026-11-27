// scripts/test.sh runs this script in two separate offscreen processes with the network disabled.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const assert = (ok, label) => { if (!ok) throw Error(label) }
async function waitFor(test, label) {
  for (let i = 0; i < 300; i++) {
    if (test()) return
    await sleep(50)
  }
  throw Error(label + ': ' + (document.querySelector('#offline-map-status')?.textContent || ''))
}
const log = (text) => api('testLog', { text })
try {
  await waitFor(() => catalog.parks?.length, 'catalog')
  const original = (await api('history')).find((r) => r.title === '2026年度_試験調査')
  assert(original, 'main workflow survey exists')
  await openProject('recent', { id: original.id })
  const site = P.sites[0], lat = 24.345, lon = 123.86
  if (offlinePhase === 'prepare') {
    // Pick a small plot within both the protected area and a mapped forest compartment.
    mark(() => {
      site.points = [[lon - .0003, lat], [lon, lat + .0003], [lon + .0003, lat]]
      site.analysis = ''
      site.hits = { zones: [], forests: [] }
    })
    await refreshSites()
    await flush()
  }
  await go('map')
  await waitFor(() => mapView && !document.querySelector('#offline-map-open')?.disabled, 'map loaded')
  mapView.setView([lat, lon], 18)
  const ranges = offlineTerrainRanges(site, mapView, 'site', 18)
  const plan = () => api('offlineTerrainPlan', { ranges })
  const initial = await plan()
  const { total } = initial
  assert(total > 10 && total < 250 && total < initial.limit, 'bounded highest-detail map choice')
  document.querySelector('#offline-map-open').click()
  assert(document.querySelector('#offline-map-area').value === 'site' &&
    document.querySelector('#offline-map-detail').value === '18', 'default site and maximum detail')
  if (offlinePhase === 'prepare') {
    assert(initial.saved === 0 && initial.missing.length === total, 'temporary cache alone is not saved')
    await waitFor(() => !document.querySelector('#offline-map-save').disabled, 'save enabled')
    // Interrupt on the first successful write, while the small number of workers finish in flight.
    const bar = document.querySelector('#offline-map-progress')
    const observer = new MutationObserver(() => {
      if (bar.value <= 0) return
      observer.disconnect()
      document.querySelector('#dialog .modalfoot button').click()
    })
    observer.observe(bar, { attributes: true, attributeFilter: ['value'] })
    document.querySelector('#offline-map-save').click()
    await waitFor(() => !document.querySelector('#dialog').open, 'interrupt map saving')
    const partial = await plan()
    assert(partial.saved > 0 && partial.saved < total && partial.missing.length === total - partial.saved,
      'interruption retains completed tiles and enumerates the remaining work')
    document.querySelector('#offline-map-open').click()
    await waitFor(() => !document.querySelector('#offline-map-save').disabled, 'resume enabled')
    document.querySelector('#offline-map-save').click()
    await waitFor(() => document.querySelector('#offline-map-status')?.textContent.includes('オフラインで使えます'),
      'map saved')
    const done = await plan()
    assert(done.saved === total && done.missing.length === 0, 'site and print ranges fully saved')
    await log('Offline save: resumed after ' + partial.saved + ' tiles and completed ' + total)
    return 'PASS: offline preparation and resumption through the survey map UI'
  }

  assert(initial.saved === total && initial.missing.length === 0, 'permanent tiles survived cold launch')
  await waitFor(() => document.querySelector('#offline-map-status')?.textContent.includes('オフラインで使えます'),
    'coverage verified on restart')
  closeModal()
  await waitFor(() => {
    const box = document.querySelector('.mapframe').getBoundingClientRect()
    const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2
    return [...document.querySelectorAll('canvas[data-source-zoom="18"][data-terrain-state="offline"]')]
      .some((tile) => {
        const r = tile.getBoundingClientRect()
        return r.left <= cx && cx < r.right && r.top <= cy && cy < r.bottom &&
          tile.getContext('2d').getImageData(32, 32, 1, 1).data[0] === 38
      })
  }, 'exact Z18 tile painted at the centre of the map')
  const prior = P.lastExport.batch
  await go('output')
  await exportAll()
  assert(P.lastExport.batch !== prior && P.lastExport.overviewSites.length === 0,
    'cold offline export uses detailed map plates')
  assert(P.lastExport.files.some((f) => f.file.endsWith('.docx')) &&
    P.lastExport.files.some((f) => f.file.endsWith('.pptx')), 'Word and PowerPoint saved')
  return 'PASS: cold restart without transient tiles or network, exact Z18 display and offline Office export'
} catch (error) {
  await log('FAIL offline ' + offlinePhase + ': ' + error.message + '\n' + error.stack)
  throw error
}
