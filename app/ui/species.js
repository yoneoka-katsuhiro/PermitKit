'use strict'
const speciesCache = new Map(),
  designationTables = new Map()
const taxonIndexes = new WeakMap()
const speciesCollator = new Intl.Collator('ja', { numeric: true })
let selectedSpecies = new Set(),
  speciesSort = { key: '', direction: 1 },
  lastSpecies = '',
  speciesFilter = ''
const splitAliases = (s) =>
  String(s || '')
    .split(/[|｜;；、]/)
    .map(norm)
    .filter(Boolean)
const taxaNames = (s) =>
  [norm(s.name_ja || s.name), norm(s.scientific_name || s.sci), ...splitAliases(s.aliases_ja)].filter(
    Boolean,
  )
function isRare(s) {
  const index = taxonIndex(catalog.rare)
  return !!index && taxaNames(s).some((name) => index.has(name))
}
function taxonIndex(rows) {
  if (!rows) return null
  if (taxonIndexes.has(rows)) return taxonIndexes.get(rows)
  const index = new Map()
  for (const row of rows) {
    for (const name of new Set(taxaNames(row))) {
      if (!index.has(name)) index.set(name, [])
      index.get(name).push(row)
    }
  }
  taxonIndexes.set(rows, index)
  return index
}
async function loadTaxa() {
  await Promise.all(
    P.parks.map(async (id) => {
      if (!speciesCache.has(id))
        speciesCache.set(
          id,
          api('species', { park: id }).catch((e) => {
            speciesCache.delete(id)
            throw e
          }),
        )
      designationTables.set(id, await speciesCache.get(id))
    }),
  )
}
function matchTaxa(s, id) {
  const index = taxonIndex(designationTables.get(id)?.rows)
  if (!index) return []
  const matches = new Set()
  for (const name of taxaNames(s)) {
    for (const row of index.get(name) || []) if (row.taxon_unit !== 'group') matches.add(row)
  }
  return [...matches]
}
function designated(s, id, matches = null) {
  if (Object.hasOwn(s.override || {}, id)) return s.override[id]
  return (matches || matchTaxa(s, id)).some(
    (r) =>
      !r.qualifier && (!r.listed_scope || r.listed_scope === '特別地域' || r.listed_scope === '全域'),
  )
}
function newSpecies(name, sci = '', note = '') {
  return { id: uid(), name: name.trim(), sci: sci.trim(), note: note.trim(), override: {}, scope: null }
}
function addUnique(items, matchScientific = false) {
  const seen = new Set(P.species.map((s) => norm(s.name)))
  const scientific = matchScientific && new Set(P.species.map((s) => norm(s.sci)).filter(Boolean))
  const added = items.filter((s) => {
    const name = norm(s.name),
      sci = norm(s.sci)
    if (!name || seen.has(name) || (scientific && sci && scientific.has(sci))) return false
    seen.add(name)
    if (scientific && sci) scientific.add(sci)
    return true
  })
  if (added.length)
    mark(() => {
      for (const species of added) P.species.push(species)
    })
  return added.length
}
function parseCSV(text) {
  const rows = []
  let row = [],
    field = '',
    quoted = false,
    closed = false
  text = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          quoted = false
          closed = true
        }
      } else field += ch
      continue
    }
    if (ch === '"') {
      if (field || closed) throw Error('CSVの引用符の位置を確認してください。')
      quoted = true
      continue
    }
    if (ch === ',') {
      row.push(field)
      field = ''
      closed = false
      continue
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      if (row.some((s) => s.trim())) rows.push(row)
      row = []
      field = ''
      closed = false
      continue
    }
    if (closed && ch.trim()) throw Error('CSVの引用符の後に余分な文字があります。')
    field += ch
  }
  if (quoted) throw Error('CSVの引用符が閉じていません。')
  row.push(field)
  if (row.some((s) => s.trim())) rows.push(row)
  return rows
}
async function importCSV(file) {
  if (!file) return
  const bytes = await file.arrayBuffer()
  let txt
  try {
    txt = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    txt = new TextDecoder('shift_jis').decode(bytes)
  }
  const rows = parseCSV(txt),
    hi = rows.findIndex((r) => r.some((c) => ['種名', '和名', 'name', 'name_ja'].includes(norm(c))))
  if (hi < 0) throw Error('「種名」列が見つかりません。画面のテンプレートを利用してください。')
  const headers = rows[hi].map(norm)
  const col = (keys) => headers.findIndex((v) => keys.includes(v)),
    n = col(['種名', '和名', 'name', 'name_ja']),
    sci = col(['学名', 'scientific_name']),
    note = col(['注記', '備考', 'note'])
  const items = rows
    .slice(hi + 1)
    .filter((r) => r[n]?.trim())
    .map((r) => newSpecies(r[n], r[sci] || '', r[note] || ''))
  if (!items.length) throw Error('取り込める種名がありません。')
  const count = addUnique(items)
  render()
  toast(count + '種を追加しました' + (items.length > count ? '（重複 ' + (items.length - count) + '行）' : ''))
}
function speciesEditor(s) {
  const name = h('input', { class: 'text', value: s?.name || '' }),
    sci = h('input', { class: 'text', value: s?.sci || '' }),
    note = h('input', { class: 'text', value: s?.note || '' })
  const rare = h('div', { class: 'chips', 'aria-live': 'polite' })
  name.oninput = sci.oninput = () => {
    const found = isRare({ name: name.value, sci: sci.value })
    name.classList.toggle('rare-name', found)
    rare.replaceChildren(...(found ? [chip('国内希少野生動植物種', 'rare')] : []))
    rare.hidden = !found
  }
  name.oninput()
  const overrides = { ...(s?.override || {}) }
  const bits = P.parks.map((id) =>
    field(
      parkName(id) + 'の指定植物',
      select(
        Object.hasOwn(overrides, id) ? String(overrides[id]) : 'auto',
        [
          ['auto', '指定種表と自動照合'],
          ['true', '指定植物として確認済み'],
          ['false', '指定対象外として確認済み'],
        ],
        (v) => {
          if (v === 'auto') delete overrides[id]
          else overrides[id] = v === 'true'
        },
      ),
    ),
  )
  const save = () => {
    if (!name.value.trim()) throw Error('種名を入力してください。')
    if (P.species.some((v) => v.id !== s?.id && norm(v.name) === norm(name.value)))
      throw Error('同じ種名が登録済みです。')
    const updated = {
      ...(s || newSpecies(name.value)),
      name: name.value.trim(),
      sci: sci.value.trim(),
      note: note.value.trim(),
      override: overrides,
    }
    mark(() => {
      if (s) P.species[P.species.indexOf(s)] = updated
      else P.species.push(updated)
    })
    closeModal()
    render()
  }
  modal(
    s ? '種の情報を編集' : '採取する種を追加',
    [
      field('和名', name),
      rare,
      field('学名（任意）', sci),
      field('種名に関する注記（任意）', note),
      ...bits,
    ],
    [btn('キャンセル', closeModal), btn(s ? '保存' : '追加', save, 'primary')],
  )
  name.focus()
}
async function browseDesignations() {
  if (!P.parks.length) throw Error('調査概要で国立公園を選択してください。')
  await loadTaxa()
  let id = P.parks[0]
  const chosen = new Map(),
    box = listbox(),
    count = hint(''),
    q = h('input', { class: 'text', type: 'search', placeholder: '和名・別名・学名・科名で検索' }),
    coverage = hint('')
  const commit = () => {
    let next = clone(P.species),
      n = 0
    for (const { r, park } of chosen.values()) {
      let sp = next.find((s) => norm(s.name) === norm(r.name_ja))
      if (!sp) {
        sp = newSpecies(r.name_ja, r.scientific_name || '')
        next.push(sp)
        n++
      }
      if (!r.qualifier && r.listed_scope === '特別地域') sp.override[park] = true
    }
    mark(() => (P.species = next))
    closeModal()
    render()
    toast(n + '種を追加しました')
  }
  function draw() {
    const data = designationTables.get(id)
    coverage.textContent =
      data?.coverage?.status === 'listed'
        ? ''
        : '指定種表の収録状況を確認してください。 ' + (data?.coverage?.note || '')
    box.replaceChildren()
    const hits = (data?.rows || []).filter((r) =>
      norm([r.name_ja, r.aliases_ja, r.scientific_name, r.family].join(' ')).includes(norm(q.value)),
    )
    for (const r of hits) {
      const key = id + '|' + r.name_ja + '|' + r.listed_scope + '|' + r.qualifier,
        group = r.taxon_unit === 'group'
      const inp = h('input', {
        type: 'checkbox',
        disabled: group,
        checked: chosen.has(key),
        onchange: (e) => {
          if (e.target.checked) chosen.set(key, { r, park: id })
          else chosen.delete(key)
          count.textContent = chosen.size + '件を選択'
        },
      })
      box.append(
        h(
          'label',
          { class: 'result' },
          inp,
          h(
            'span',
            { class: 'grow' },
            r.name_ja,
            h(
              'div',
              { class: 'sub' },
              [r.family, group ? '一括指定。対象種を手入力して指定を確認' : r.listed_scope, r.qualifier]
                .filter(Boolean)
                .join('　'),
            ),
          ),
          isRare(r) ? chip('国内希少', 'rare') : null,
        ),
      )
    }
    if (!hits.length) box.append(h('div', { class: 'empty' }, '一致する指定植物はありません。'))
    count.textContent = chosen.size + '件を選択'
  }
  q.oninput = draw
  draw()
  modal(
    '公園別の指定植物から追加',
    [
      select(
        id,
        P.parks.map((x) => [x, parkName(x)]),
        (v) => {
          id = v
          draw()
        },
      ),
      q,
      coverage,
      box,
      count,
    ],
    [btn('キャンセル', closeModal), btn('選択した種を追加', commit, 'primary')],
    true,
  )
  q.focus()
}
function speciesUsesUnit(species, unit) {
  const scope = species.scope
  if (scope == null || scope.includes(unit.key) || scope.includes(unit.site.id + '|*')) return true
  if (unit.kind !== 'forest') return scope.includes('park|' + unit.park)
  return unit.site.hits.zones.some((zone) => scope.includes('park|' + zone.park_id))
}
function collectionScopeLabel(species) {
  if (species.needsScope) return '採取地点を選び直す'
  if (species.scope == null) return 'すべての調査地点'
  const labels = []
  for (const key of species.scope) {
    const [id, kind, detail] = key.split('|')
    if (id === 'park') labels.push(parkName(kind))
    else {
      const site = P.sites.find((s) => s.id === id)
      if (!site) continue
      const region = kind === 'forest' ? office(detail)?.office_name || '国有林' : typeName(detail)
      labels.push(region ? site.name + '（' + region + '）' : site.name)
    }
  }
  return labels.length ? labels.join('、') : '採取地点なし'
}
function scopeDialog(items) {
  if (!items.length) throw Error('対象種を選んでください。')
  const units = P.sites.flatMap(siteUnits).filter((u) => !u.site.skip.includes(u.local))
  const single = items.length === 1 ? items[0] : null
  let all = single ? single.scope === null : true
  let changed = false
  const chosen = new Set(units.filter((u) => !single || speciesUsesUnit(single, u)).map((u) => u.key)),
    box = stack()
  function draw() {
    box.replaceChildren(
      ...units.map((u) => {
        const x = check(
          u.site.name +
            ' ／ ' +
            typeName(u.kind) +
            ' ／ ' +
            (u.kind === 'forest' ? office(u.office)?.office_name : parkName(u.park)),
          chosen.has(u.key),
          (v) => {
            changed = true
            if (v) chosen.add(u.key)
            else chosen.delete(u.key)
          },
        )
        x.querySelector('input').disabled = all
        return x
      }),
    )
  }
  draw()
  modal(
    '採取する地点・区分',
    [
      hint(items.length + '種に適用'),
      check('すべての対象地点・区分', all, (v) => {
        changed = true
        all = v
        draw()
      }),
      box,
    ],
    [
      btn('キャンセル', closeModal),
      btn(
        '適用',
        () => {
          if (single && !changed && !single.needsScope) {
            closeModal()
            return
          }
          mark(() =>
            items.forEach((s) => {
              s.scope = all ? null : [...chosen]
              delete s.needsScope
            }),
          )
          closeModal()
          render()
        },
        'primary',
      ),
    ],
  )
}
function speciesDetails(sp) {
  const rare = isRare(sp),
    badges = []
  if (rare) badges.push(['国内希少', 'rare'])
  for (const id of P.parks) {
    const matches = matchTaxa(sp, id)
    if (designated(sp, id, matches))
      badges.push([P.parks.length === 1 ? '指定植物' : parkName(id) + '指定', 'special'])
    else if (matches.length && !Object.hasOwn(sp.override || {}, id))
      badges.push(['指定範囲を確認', 'unknown'])
  }
  const scope = collectionScopeLabel(sp)
  return { rare, badges, match: badges.map(([label]) => label).join('　'), scope }
}
function renderSpecies(c) {
  c.append(
    panel(
      '',
      infoField('habitat', {
        area: true,
        placeholder: '例　調査地点は渓流沿いの林内で、林床にシダ植物が生育している。',
      }),
    ),
  )
  const file = h('input', { type: 'file', accept: '.csv,text/csv', hidden: true }),
    q = h('input', {
      class: 'text',
      type: 'search',
      value: speciesFilter,
      placeholder: '登録した種を検索',
      style: 'width:185px',
    }),
    list = h('div', { class: 'tablewrap' }),
    summary = h('span', { class: 'sub' }),
    pages = h('div', { class: 'row', hidden: true })
  const addFerns = h(
    'button',
    {
      type: 'button',
      id: 'add-all-ferns',
      title:
        'FernGreenList ver. 2.0 の736分類群。和名は日本産シダ植物インデックス（2025年1月24日版）に準拠。',
      onclick: () => {
        const items = fernChecklist.map(({ name, sci, note }) => newSpecies(name, sci, note))
        const added = addUnique(items, true)
        if (added) draw()
        toast(added + '種を追加しました（登録済み ' + (items.length - added) + '種）')
      },
    },
    'シダ植物全種（' + fernChecklist.length + '種）を追加',
  )
  const tablePanel = panel(
    '',
    h('div', { class: 'between' }, h('h2', {}, '採取（損傷）物の種類'), summary),
    row(
      btn('種を追加', () => speciesEditor(null), 'primary', 'plus'),
      h(
        'button',
        { id: 'browse-nearby-ferns', type: 'button', onclick: browseFernDistribution },
        '周囲100 kmのシダ植物を選ぶ…',
      ),
      btn('指定植物から選択', browseDesignations, '', 'leaf'),
      addFerns,
      btn('CSVを読み込む', () => file.click()),
      btn('CSVのひな形を保存', () => api('saveCSV', { text: '種名,学名,注記\r\n' }), 'quiet'),
    ),
    file,
    h('hr'),
    h(
      'div',
      { class: 'between' },
      q,
      btn(
        '選択した種の採取地点を変更',
        () => scopeDialog(P.species.filter((s) => selectedSpecies.has(s.id))),
        'quiet',
      ),
    ),
    list,
    pages,
  )
  file.onchange = run(() => importCSV(file.files[0]))
  tablePanel.ondragover = (e) => e.preventDefault()
  tablePanel.ondrop = run((e) => {
    e.preventDefault()
    return importCSV(e.dataTransfer.files[0])
  })
  let details = new WeakMap(),
    pageIndex = 0
  const pageSize = 75
  function detail(sp) {
    if (!details.has(sp)) details.set(sp, speciesDetails(sp))
    return details.get(sp)
  }
  function sortHeader(key, label) {
    const active = speciesSort.key === key
    const toggle = () => {
      speciesSort = { key, direction: active ? -speciesSort.direction : 1 }
      pageIndex = 0
      draw()
      list.querySelector('[data-species-sort="' + key + '"] button')?.focus({ preventScroll: true })
    }
    return h(
      'th',
      {
        scope: 'col',
        'data-species-sort': key,
        'aria-sort': active ? (speciesSort.direction > 0 ? 'ascending' : 'descending') : 'none',
        ondblclick: toggle,
      },
      h(
        'button',
        {
          type: 'button',
          class: 'quiet',
          title: 'ダブルクリックまたはEnter・スペースで並べ替え',
          'aria-label': label + 'で並べ替え',
          onclick: (e) => {
            if (e.detail === 0) toggle()
          },
          onkeydown: (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            if (!e.repeat) toggle()
          },
        },
        label,
        active ? (speciesSort.direction > 0 ? ' ↑' : ' ↓') : '',
      ),
    )
  }
  function draw() {
    const query = norm(speciesFilter)
    const hits = P.species.filter((s) => !query || norm(s.name + ' ' + s.sci).includes(query))
    const { key, direction } = speciesSort
    if (key)
      hits.sort((a, b) => {
        if (key !== 'name') {
          const x = detail(a)[key],
            y = detail(b)[key]
          const cmp = Number(!x) - Number(!y) || speciesCollator.compare(x, y)
          if (cmp) return direction * cmp
        }
        return direction * speciesCollator.compare(a.name, b.name)
      })
    const ids = new Set(P.species.map((s) => s.id))
    selectedSpecies = new Set([...selectedSpecies].filter((id) => ids.has(id)))
    const checkboxes = new Map()
    function updateSelection() {
      summary.textContent = P.species.length ? P.species.length + '種' +
        (selectedSpecies.size ? '（' + selectedSpecies.size + '種を選択中）' : '') : ''
      const count = hits.reduce((n, s) => n + Number(selectedSpecies.has(s.id)), 0)
      all.checked = hits.length > 0 && count === hits.length
      all.indeterminate = count > 0 && count < hits.length
      for (const [id, input] of checkboxes) input.checked = selectedSpecies.has(id)
    }
    const all = h('input', {
      type: 'checkbox',
      'aria-label': '検索結果の種をすべて選択',
      onchange: (e) => {
        hits.forEach((s) =>
          e.target.checked ? selectedSpecies.add(s.id) : selectedSpecies.delete(s.id),
        )
        updateSelection()
      },
    })
    const table = h(
        'table',
        {},
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', {}, all),
            sortHeader('name', '種名'),
            sortHeader('match', '照合結果'),
            sortHeader('scope', '採取範囲'),
          ),
        ),
      ),
      body = h('tbody')
    table.append(body)
    const pageCount = Math.ceil(hits.length / pageSize)
    pageIndex = Math.min(pageIndex, Math.max(0, pageCount - 1))
    const start = pageIndex * pageSize
    const visible = hits.slice(start, start + pageSize)
    for (const sp of visible) {
      const { rare, badges, scope } = detail(sp)
      const ops = () => {
        const picked = selectedSpecies.has(sp.id)
          ? P.species.filter((s) => selectedSpecies.has(s.id))
          : [sp]
        return [
          ['種名・指定を編集', () => speciesEditor(sp)],
          ['採取する地点・区分', () => scopeDialog(picked)],
          ['種名をコピー', () => copy(picked.map((s) => s.name).join('\n'))],
          [
            '選択した種を削除',
            () => {
              mark(() => (P.species = P.species.filter((s) => !picked.includes(s))))
              render()
            },
          ],
        ]
      }
      const cb = h('input', {
        type: 'checkbox',
        'aria-label': sp.name + 'を選択',
        checked: selectedSpecies.has(sp.id),
        onclick: (e) => {
          const val = e.target.checked
          let target = [sp]
          if (e.shiftKey && lastSpecies) {
            const i = hits.findIndex((x) => x.id === lastSpecies),
              j = hits.indexOf(sp)
            if (i >= 0) target = hits.slice(Math.min(i, j), Math.max(i, j) + 1)
          }
          for (const x of target) val ? selectedSpecies.add(x.id) : selectedSpecies.delete(x.id)
          lastSpecies = sp.id
          updateSelection()
        },
      })
      checkboxes.set(sp.id, cb)
      body.append(
        bindContext(
          h(
            'tr',
            { 'data-row': '', class: rare ? 'rareRow' : '', ondblclick: () => speciesEditor(sp) },
            h('td', {}, cb),
            h(
              'td',
              { class: 'speciesname' },
              btn(sp.name, () => speciesEditor(sp), 'quiet'),
              sp.note ? h('div', { class: 'sub' }, sp.note) : null,
            ),
            h(
              'td',
              {},
              h(
                'div',
                { class: 'chips' },
                badges.map(([label, style]) => chip(label, style)),
              ),
            ),
            h(
              'td',
              {},
              btn(scope, () => scopeDialog([sp]), 'quiet'),
            ),
          ),
          ops,
        ),
      )
    }
    updateSelection()
    pages.hidden = pageCount <= 1
    if (pageCount > 1) {
      const jump = (delta) => {
        pageIndex += delta
        draw()
        list.scrollIntoView({ block: 'start' })
        list.querySelector('th button')?.focus({ preventScroll: true })
      }
      pages.replaceChildren(
        h('button', { type: 'button', disabled: !pageIndex, onclick: () => jump(-1) }, '前のページ'),
        h(
          'span',
          { class: 'sub', 'aria-live': 'polite' },
          start + 1 + '–' + (start + visible.length) + ' / ' + hits.length + '種',
        ),
        h(
          'button',
          { type: 'button', disabled: pageIndex + 1 === pageCount, onclick: () => jump(1) },
          '次のページ',
        ),
      )
    }
    list.replaceChildren(
      hits.length
        ? table
        : h(
            'div',
            { class: 'empty' },
            P.species.length
              ? '一致する種はありません。'
              : '採取する種は未登録です。',
          ),
    )
  }
  q.oninput = () => {
    speciesFilter = q.value
    pageIndex = 0
    draw()
  }
  draw()
  if (P.parks.some((id) => !designationTables.has(id)))
    loadTaxa()
      .then(() => {
        if (list.isConnected) {
          details = new WeakMap()
          draw()
        }
      })
      .catch(report)
  c.append(tablePanel)
  c.append(
    panel(
      '',
      stack(
        infoField('quantity', { area: true, placeholder: '例　1種あたり5個体から葉1枚ずつ採取する。' }),
        infoField('method', { area: true, example: defaultMethod }),
      ),
    ),
  )
  const extra = h(
    'details',
    {},
    h('summary', {}, '別紙の研究計画・器具の写真'),
    stack(
      ...['selection', 'research', 'knowledge', 'disposal', 'publication'].map((k) =>
        infoField(k, { area: true }),
      ),
      photos(P, 'tools', '器具写真'),
    ),
  )
  c.append(
    panel('', extra),
    panel(
      '着手・完了の予定日',
      h(
        'div',
        { class: 'grid2' },
        field('着手', jpDate(P.info.start) + (P.info.start ? '（ただし、許可の日から）' : '未入力')),
        field('完了', jpDate(P.info.end) || '未入力'),
      ),
      btn('カレンダーで変更', calendar, 'quiet', 'calendar'),
    ),
  )
}
