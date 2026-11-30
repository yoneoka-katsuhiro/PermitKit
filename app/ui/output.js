'use strict'
function permits() {
  const groups = new Map()
  const units = P.sites.flatMap((s) => siteUnits(s).filter((u) => !s.skip.includes(u.local)))
  const shikoku = new Set(
    units
      .filter((u) => u.kind === 'forest' && office(u.office)?.bureau_code === '600')
      .map((u) => u.office),
  )
  for (const u of units) {
    const s = u.site,
      regional = shikoku.size > 1 && shikoku.has(u.office)
    const destination = regional ? 'FA-REG-shikoku' : u.office
    const key = [u.kind, u.kind === 'forest' ? '' : u.park, destination || '?'].join(':')
    if (!groups.has(key))
      groups.set(key, {
        key,
        kind: u.kind,
        park: u.park,
        office: destination,
        bureau: u.kind === 'forest' ? office(u.office)?.bureau_code : '',
        units: [],
        sites: [],
        label:
          u.kind === 'forest'
            ? (office(destination)?.office_name || '国有林') + ' 高山植物等採取申請書'
            : parkName(u.park) + ' ' + typeName(u.kind) + ' 採取許可申請書',
      })
    const p = groups.get(key)
    p.units.push(u)
    if (!p.sites.includes(s)) p.sites.push(s)
  }
  const sorted = [...groups.values()].sort(
    (a, b) =>
      ['protection', 'special', 'forest'].indexOf(a.kind) -
        ['protection', 'special', 'forest'].indexOf(b.kind) || a.label.localeCompare(b.label, 'ja'),
  )
  for (const [i, d] of sorted.entries()) {
    d.plants = P.species.filter(
      (sp) =>
        d.units.some((u) => speciesUsesUnit(sp, u)) &&
        (d.kind !== 'special' || designated(sp, d.park)),
    )
    d.specified = d.plants.filter((sp) => designated(sp, d.park))
    d.file = String(i + 1).padStart(2, '0') + '_' + d.label.replace(/[\\/:*?"<>|]/g, '_') + '.docx'
  }
  return sorted
}
function addresseeName(value) {
  return String(value || '')
    .replace(/(?:[\s　]*殿)+[\s　]*$/u, '')
    .trim()
}
function printedAddressee(value) {
  const name = addresseeName(value)
  return name ? name + '　殿' : ''
}
function parkBureau(parent) {
  if (parent?.endsWith('環境局')) return parent
  return (
    {
      釧路自然環境事務所: '北海道環境局',
      信越自然環境事務所: '中部環境局',
      南アルプス自然保護官事務所: '関東環境局',
      四国事務所: '中国四国環境局',
      沖縄奄美自然環境事務所: '九州環境局',
    }[parent] || ''
  )
}
function recipient(id, kind) {
  const o = office(id) || {},
    saved = P.recipients[id] || {}
  return {
    name: o.office_name || '',
    email: o.email || '',
    person: '',
    addressee: kind === 'forest' ? (o.office_name ? o.office_name + '長' : '') : '',
    ...saved,
  }
}
// Match unpaired UTF-16 surrogates without splitting supplementary Japanese characters.
const officeEscapedCharacters =
  /[\u0000-\u0008\u000b-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g

// Pasted Word text may contain manual line and page breaks. Both must become legal XML.
function officeDocumentText(value) {
  return String(value ?? '')
    .replace(/\r\n?|[\u000b\u000c]/g, '\n')
    .replace(officeEscapedCharacters, '')
}
function applicationPlace(permit) {
  const place = P.info.place.trim()
  const names = P.sites.map((site) => site.name)
  const subset = permit.sites.map((site) => site.name).join('・')
  const known = new Set(names.map(norm))
  const entries = (value) => value.split(/[・、,，／/]/u).map(norm)
  const siteList = entries(place)
  // The planning workflow can derive the entire place field by joining the site names.
  if (!place || norm(place) === norm(subset) || norm(place) === norm(names.join('、')) ||
      (siteList.length > 1 && siteList.every((name) => known.has(name)))) return subset
  const trailing = place.match(/[（(]([^()（）]*)[）)]$/)
  if (trailing) {
    if (entries(trailing[1]).every((name) => known.has(name))) {
      const locality = place.slice(0, trailing.index).trim()
      return locality ? locality + '（' + subset + '）' : subset
    }
    return place + '　調査地点　' + subset
  }
  return place + '（' + subset + '）'
}
function speciesLine(d) {
  return d.kind === 'special'
    ? '指定植物' + d.plants.length + '種（詳細は、別紙の種リストを参照）。'
    : '全' +
        d.plants.length +
        '種（詳細は、別紙の種リストを参照）。' +
        (d.kind === 'protection'
          ? parkName(d.park) + 'における指定植物' + d.specified.length + '種を含む。'
          : '')
}
function issues(plan) {
  const list = [],
    add = (step, t) => list.push([step, t])
  const i = P.info
  if (!i.start || !i.end || i.start > i.end) add('overview', '調査期間の開始・終了日を確認')
  if (!i.purpose.trim() || !i.place.trim()) add('overview', '調査目的と場所を入力')
  if (!i.fileDate) add('output', '申請日を入力')
  if (!P.sites.length) add('map', '調査地点を追加')
  for (const s of P.sites) {
    const boundary = siteBoundary(s)
    if (siteShapeError(s, boundary) || s.analysis !== JSON.stringify(boundary))
      add('map', s.name + 'の範囲を確定')
  }
  for (const plant of P.species)
    if (plant.needsScope) add('species', plant.name + 'の採取地点・区分を選び直す')
  for (const d of plan.filter((item) => item.kind === 'special')) {
    for (const plant of P.species) {
      if (!d.units.some((u) => speciesUsesUnit(plant, u))) continue
      if (
        !Object.hasOwn(plant.override || {}, d.park) &&
        matchTaxa(plant, d.park).length &&
        !designated(plant, d.park)
      )
        add('species', plant.name + 'の指定範囲を原典と照合し、種の編集画面で登録')
    }
  }
  if (!plan.length) add('map', '該当する申請区分・林班を選択')
  for (const d of plan) {
    if (!d.office) add('map', typeName(d.kind) + 'の提出窓口を地点で選択')
    if (d.office && !addresseeName(recipient(d.office, d.kind).addressee))
      add('output', (office(d.office)?.office_name || '提出先') + 'に提出する申請書の宛名を入力')
    if (!d.plants.length)
      add('species', typeName(d.kind) + 'の対象種を選択（対象がない場合は地点の採取チェックを外す）')
  }
  if (!i.habitat.trim() || !i.quantity.trim() || !i.method.trim())
    add('species', '行為地の状況・採取数量・方法を入力')
  if (plan.some((d) => d.kind === 'forest') && (!i.qualification || !i.impact.trim()))
    add('output', '国有林の採取者資格と必要量の理由・植生への影響を入力')
  if (!P.collectors.length) add('collectors', '採取者を名簿に追加')
  if (!P.applicant.name.trim() || !P.applicant.address.trim())
    add('people', '申請名義人の氏名と住所を入力')
  if (
    !activeContact().name.trim() ||
    ![activeContact().phone, activeContact().email].some((v) => v?.trim())
  )
    add('people', '担当者の氏名と、電話番号かメールアドレスを入力')
  return [...new Map(list.map((x) => [x.join('|'), x])).values()]
}
function fingerprint() {
  const { lastExport, mail, ...data } = P
  const raw = JSON.stringify(data, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
  let hash = 2166136261
  for (let i = 0; i < raw.length; i++) hash = Math.imul(hash ^ raw.charCodeAt(i), 16777619)
  return raw.length + '-' + (hash >>> 0)
}
function renderOutput(c) {
  const container = stack()
  c.append(container)
  loadTaxa()
    .then(() => {
      if (container.isConnected) drawOutput(container)
    })
    .catch(report)
}
function drawOutput(c) {
  const plan = permits(),
    info = P.info,
    delivery = panel('申請日と提出先', field('申請日', inputFor(info, 'fileDate', { type: 'date' })))
  const used = new Set()
  for (const d of plan) {
    if (!d.office || used.has(d.office)) continue
    used.add(d.office)
    const r = recipient(d.office, d.kind),
      o = office(d.office) || {}
    const fromHistory = historyList.filter((x) => x.id !== P.id && x.project.recipients?.[d.office])
    const bureau = parkBureau(o.parent_office)
    const f = (label, k, fallback = '') => {
      const prior = fromHistory.map((x) => x.project.recipients[d.office][k]).find((v) => v?.trim())
      const example = prior || fallback
      return field(
        label,
        h('input', {
          class: 'text',
          value: r[k],
          placeholder: example,
          example,
          'data-next-description': true,
          oninput: (e) => {
            const value = e.target.value
            mark(() => {
              P.recipients[d.office] = { ...recipient(d.office, d.kind), [k]: value }
            }, d.office + k)
          },
        }),
      )
    }
    const reuse = fromHistory.length
      ? btn(
          '過去の提出先を使う',
          () =>
            chooseHistory(
              '提出先の履歴',
              fromHistory.map((x) => ({
                key: x.id,
                text: x.title,
                sub: x.project.recipients[d.office].addressee,
                value: x.project.recipients[d.office],
              })),
              (v) => {
                mark(() => (P.recipients[d.office] = clone(v)))
                drawOutput(c)
              },
            ),
          'quiet',
          'clock',
        )
      : null
    delivery.append(
      h('hr'),
      h('div', { class: 'between' }, h('h3', {}, o.office_name || '窓口'), reuse),
      h(
        'div',
        { class: 'grid2' },
        f('申請書の宛名（役職名）', 'addressee', d.kind === 'forest'
          ? (o.office_name ? o.office_name + '長' : '') : (bureau ? bureau + '長' : '')),
        f('提出先のメールアドレス', 'email'),
        f('メールの宛先部署', 'name'),
        f('提出先の担当者名（任意）', 'person'),
      ),
    )
  }
  const planRows = plan.map((d) =>
    h(
      'div',
      { class: 'result' },
      icon('file'),
      h(
        'div',
        { class: 'grow' },
        h('strong', {}, d.label),
        h(
          'div',
          { class: 'sub' },
          d.sites.map((s) => s.name).join('、') +
            '　／　' +
            (office(d.office)?.office_name || '提出窓口を選択'),
        ),
      ),
      btn(d.plants.length + '種', () => go('species'), 'quiet'),
    ),
  )
  const preview = panel(
    '申請書 ' + plan.length + '通',
    ...planRows,
    plan.length
      ? hint('各申請の保存書類　申請書（Word）・種リスト（Excel）・地図と写真（PowerPoint）')
      : btn('調査地点を指定', () => go('map')),
  )
  c.replaceChildren(preview, delivery)
  if (plan.some((d) => d.kind === 'forest')) {
    const opts = [
      ['', '資格を選択'],
      ['staff', '学校において植物を研究する職員'],
      ['student', '大学の学生で植物学を修習する者'],
      ['researcher', '植物学を専門に研究する者'],
    ]
    c.append(
      panel(
        '国有林での採取',
        stack(
          field(
            '採取者の資格区分',
            select(info.qualification, opts, (v) => mark(() => (info.qualification = v))),
          ),
          infoField('impact', { area: true }),
        ),
      ),
    )
  }
  c.append(
    panel(
      '',
      h(
        'details',
        {},
        h('summary', {}, '備考・その他の手続き'),
        stack(
          ...['otherPermits', 'owner', 'previous'].map((k) => infoField(k, { area: true })),
          info.related?.trim() && info.related.trim() !== '該当しない。'
            ? field('関連行為の概要', inputFor(info, 'related')) : null,
        ),
      ),
    ),
  )
  if (P.lastExport) {
    const last = P.lastExport,
      fresh = last.signature === fingerprint()
    c.append(
      panel(
        '出力した書類',
        last.overviewSites?.length
          ? hint('地形図を取得できず、概略図を使用した地点　' + last.overviewSites.join('、'))
          : null,
        ...last.files.map((item) => {
          const file = { batch: last.batch, file: item.file }
          return h(
            'div',
            { class: 'result' },
            icon('file'),
            h('span', { class: 'grow' }, item.file),
            item.file.endsWith('.docx')
              ? btn(
                  '地図・写真・種リストをPDFに保存…',
                  async () => {
                    if (await api('pdf', file)) toast('別添資料のPDFを保存しました')
                  },
                  'quiet',
                )
              : null,
            btn('開く', () => api('openExport', file), 'quiet'),
          )
        }),
        row(btn('保存フォルダを開く', () => api('reveal', { batch: last.batch }), '', 'folder')),
        last.files.some((f) => f.file.endsWith('.xlsx'))
          ? null
          : hint(
              '別紙はWordの末尾にあります。ExcelとPowerPointは再出力で作成できます。',
            ),
        fresh
          ? null
          : warning(
              '出力後に内容が変わりました。書類とメール文面を更新するには、もう一度保存してください。',
            ),
      ),
    )
    if (fresh) {
      const emails = h('div', { id: 'current-mails' })
      c.append(emails)
      renderMail(emails, last)
    }
  }
}
function mailFor(id, items) {
  const r = recipient(id, items[0].kind),
    a = P.applicant,
    b = activeContact(),
    forest = items.every((x) => x.kind === 'forest')
  const areas = [...new Set(items.map((x) => typeName(x.kind)))].join('・')
  const subject = (forest ? '【高山植物等採取申請】' : '【採取許可申請】') + P.title
  const request = forest ? '国有林における高山植物等の採取' : areas + 'における植物の採取'
  const body = [
    r.name,
    r.person ? r.person + ' 様' : 'ご担当者様',
    '',
    'お世話になっております。' + [b.org, b.name].filter(Boolean).join('の') + 'と申します。',
    '',
    P.title +
      'について、' +
      (P.samePerson ? '' : [a.org, a.name].filter(Boolean).join(' ') + 'を申請者として、') +
      request +
      'の申請書類をお送りします。',
    '調査期間は' +
      jpDate(P.info.start) +
      'から' +
      jpDate(P.info.end) +
      'までの予定です。着手は許可の日以降といたします。',
    '',
    '【添付書類】',
    ...items.map((x) => x.file),
    '',
    'ご確認のほど、よろしくお願いいたします。',
    'ご不明な点や修正が必要な箇所がございましたら、私までご連絡ください。',
    '',
    ...[b.name, b.org, b.phone, b.email].filter(Boolean),
  ].join('\n')
  return { subject, body, email: r.email }
}
function renderMail(c, last) {
  const projectID = P.id
  const groups = new Map()
  for (const f of last.files) {
    if (!groups.has(f.office)) groups.set(f.office, [])
    groups.get(f.office).push(f)
  }
  for (const [id, items] of groups) {
    const base = mailFor(id, items),
      over = P.mail[id]?.batch === last.batch ? P.mail[id] : {}
    const subject = h('input', { class: 'text', value: over.subject ?? base.subject }),
      body = h('textarea', { class: 'text mailtext', rows: '8', value: over.body ?? base.body })
    const store = () =>
      mark(
        () => (P.mail[id] = { batch: last.batch, subject: subject.value, body: body.value }),
        'mail' + id,
      )
    subject.oninput = body.oninput = store
    const compose = async () => {
      const result = await api('composeMail', {
        projectID,
        batch: last.batch,
        files: items.map((f) => f.file),
        to: base.email,
        subject: subject.value,
        body: body.value,
      })
      if (result === 'draft')
        toast('Finderで選択した書類をメールの下書きに添付してください。')
    }
    c.append(
      panel(
        'メール文面 · ' + recipient(id, items[0].kind).name,
        stack(
          row(
            h('span', {}, base.email || '宛先アドレス未登録'),
            btn(
              '宛先をコピー',
              () => (base.email ? copy(base.email) : toast('上の窓口欄で宛先を登録してください')),
              'quiet',
              'copy',
            ),
          ),
          field('件名', subject),
          field('本文', body),
          row(
            btn('メールの下書きを開く', compose, '', 'mail'),
            btn('件名をコピー', () => copy(subject.value), 'quiet', 'copy'),
            btn('本文をコピー', () => copy(body.value), 'quiet', 'copy'),
            btn(
              '添付ファイルをFinderで表示',
              () => api('reveal', { batch: last.batch, files: items.map((f) => f.file) }),
              'quiet',
              'folder',
            ),
          ),
        ),
      ),
    )
  }
}
async function buildExportFiles(plan, onProgress) {
  const files = [],
    manifest = []
  const plateCache = new Map(),
    overviewSites = new Set()
  const getPlate = (site, kind) => {
    const key = site.id + '|' + kind
    if (!plateCache.has(key))
      plateCache.set(
        key,
        plate(site, kind).then((map) => {
          if (map.overview) overviewSites.add(site.name)
          return map
        }),
      )
    return plateCache.get(key)
  }
  for (const [i, d] of plan.entries()) {
    const prefix = d.file.slice(0, -5)
    for (const [name, make] of [
      [d.file, () => buildWord(d, getPlate)],
      [prefix + '_別添_種リスト.xlsx', () => buildSpeciesExcel(d)],
      [prefix + '_別添_調査資料.pptx', () => buildSiteSlides(d, getPlate)],
    ]) {
      if (onProgress) onProgress(i + 1 + ' / ' + plan.length + '　' + name)
      files.push({ name, data: await make() })
      manifest.push({ office: d.office, kind: d.kind, file: name })
    }
  }
  return { files, manifest, overviewSites: [...overviewSites] }
}
let exporting = false
async function exportAll() {
  if (exporting) return
  exporting = true
  try {
    await flush()
    await refreshSites()
    await loadTaxa()
    const plan = permits(),
      missing = issues(plan)
    if (missing.length) {
      modal(
        '出力前に確認する項目',
        missing.map(([key, t]) =>
          h(
            'div',
            { class: 'result' },
            h('span', { class: 'grow' }, t),
            btn(
              '入力へ',
              () => {
                closeModal()
                go(key)
              },
              'quiet',
              'next',
            ),
          ),
        ),
        [btn('閉じる', closeModal)],
      )
      return
    }
    const state = fingerprint(),
      progress = hint('書類を準備しています…')
    const dialog = modal('申請書と別添資料を出力', [progress], [])
    dialog.querySelector('.modalhead button').hidden = true
    dialog.oncancel = (e) => e.preventDefault()
    const { files, manifest, overviewSites } = await buildExportFiles(plan, (label) => {
      progress.textContent = label
    })
    if (state !== fingerprint())
      throw Error('出力中に調査内容が変わりました。もう一度出力してください。')
    const batch = await api('export', { files })
    P.lastExport = { batch, signature: state, files: manifest, overviewSites }
    scheduleSave()
    await flush()
    closeModal()
    route = 'output'
    render()
    toast('申請書' + plan.length + '通と別添資料' + (files.length - plan.length) + '件を保存しました')
  } finally {
    exporting = false
    const dialog = $('#dialog')
    dialog.oncancel = null
    const close = dialog.querySelector('.modalhead button')
    if (close) close.hidden = false
  }
}
