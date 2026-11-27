'use strict'
function renderOverview(c) {
  const start = inputFor(P.info, 'start', { type: 'date' }),
    end = inputFor(P.info, 'end', { type: 'date' })
  c.append(
    panel(
      '',
      stack(
        h(
          'div',
          { class: 'between' },
          h('h3', {}, '調査期間'),
          btn('カレンダーで選ぶ', calendar, '', 'calendar'),
        ),
        h('div', { class: 'grid2' }, field('着手', start), field('完了', end)),
        infoField('purpose', { area: true, placeholder: '例　XXX国立公園における植物相の調査および標本の採取' }),
        infoField('place', { placeholder: '例　XXX県XXX市（XXX川上流）' }),
      ),
    ),
  )
  c.append(panel('調査する公園・国有林', targetPicker()))
}
function calendar() {
  let first = P.info.start,
    last = P.info.end,
    waiting = false
  let view = new Date((first || isoDate()) + 'T12:00:00')
  view.setDate(1)
  const body = h('div', { class: 'calendar' }),
    status = hint('')
  function draw() {
    const y = view.getFullYear(),
      m = view.getMonth(),
      grid = h('div', { class: 'days' })
    const picker = h('input', {
      type: 'month',
      class: 'text',
      value: y + '-' + String(m + 1).padStart(2, '0'),
      style: 'width:auto',
      onchange: (e) => {
        if (e.target.value) {
          view = new Date(e.target.value + '-01T12:00:00')
          draw()
        }
      },
    })
    body.replaceChildren(
      h(
        'div',
        { class: 'between' },
        btn(
          '前月',
          () => {
            view.setMonth(m - 1)
            draw()
          },
          'quiet',
        ),
        picker,
        btn(
          '翌月',
          () => {
            view.setMonth(m + 1)
            draw()
          },
          'quiet',
        ),
      ),
      grid,
    )
    for (const d of ['日', '月', '火', '水', '木', '金', '土']) grid.append(h('span', {}, d))
    for (let i = 0; i < view.getDay(); i++) grid.append(h('span'))
    for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
      const iso = [y, String(m + 1).padStart(2, '0'), String(d).padStart(2, '0')].join('-')
      const b = btn(
        d,
        () => {
          if (!waiting) {
            first = iso
            last = ''
            waiting = true
          } else {
            ;[first, last] = [first, iso].sort()
            waiting = false
          }
          draw()
        },
        [
          iso === first || iso === last ? 'edge' : iso > first && iso < last ? 'range' : '',
          iso === isoDate() ? 'today' : '',
        ].join(' '),
      )
      b.setAttribute('aria-label', jpDate(iso))
      grid.append(b)
    }
    status.textContent =
      (first ? jpDate(first) : '開始日を選択') + '　〜　' + (last ? jpDate(last) : '終了日を選択')
  }
  draw()
  modal(
    '調査期間を選択',
    [status, body],
    [
      btn('キャンセル', closeModal),
      btn(
        '決定',
        () => {
          if (!first || !last) throw Error('開始日と終了日を選んでください。')
          mark(() => {
            P.info.start = first
            P.info.end = last
          })
          closeModal()
          render()
        },
        'primary',
      ),
    ],
  )
}
function uniqueOffices(role) {
  const unique = new Map()
  for (const x of catalog.offices || []) if (x.role === role) unique.set(x.office_id, x)
  return [...unique.values()]
}
function targetPicker() {
  let tab = 'park'
  const tabs = h('div', { class: 'tabs' }),
    search = h('input', {
      class: 'text',
      type: 'search',
      'aria-label': '調査する公園・国有林を検索',
    }),
    box = listbox(),
    chips = h('div', { class: 'chips' }),
    extra = h('div')
  function draw() {
    search.placeholder = tab === 'park' ? '公園名で検索' : '国有林名・森林管理署で検索'
    tabs.replaceChildren(
      btn(
        '国立公園',
        () => {
          tab = 'park'
          search.value = ''
          draw()
        },
        tab === 'park' ? 'picked' : '',
      ),
      btn(
        '国有林',
        () => {
          tab = 'forest'
          search.value = ''
          draw()
        },
        tab === 'forest' ? 'picked' : '',
      ),
    )
    const q = norm(search.value)
    box.replaceChildren()
    chips.replaceChildren(
      ...P.parks.map((id) => chip(parkName(id))),
      ...P.forests.map((f) => chip(f.name || office(f.id)?.office_name || f.id, 'forest')),
    )
    if (tab === 'park') {
      for (const x of catalog.parks || []) {
        if (x.park_type !== '国立公園' || !norm(x.park_name).includes(q)) continue
        box.append(
          h(
            'label',
            { class: 'result' },
            h('input', {
              type: 'checkbox',
              checked: P.parks.includes(x.park_id),
              onchange: (e) => {
                mark(() => {
                  P.parks = e.target.checked
                    ? [...P.parks, x.park_id]
                    : P.parks.filter((p) => p !== x.park_id)
                })
                draw()
              },
            }),
            x.park_name,
          ),
        )
      }
      extra.replaceChildren()
    } else {
      const records = new Map(P.forests.map((f) => [f.id, f]))
      for (const r of historyList)
        for (const f of r.project?.forests || []) if (!records.has(f.id)) records.set(f.id, f)
      for (const o of uniqueOffices('forest_entry'))
        if (!records.has(o.office_id))
          records.set(o.office_id, { id: o.office_id, name: '', office: o.office_id })
      for (const [id, f] of records) {
        const o = office(f.office || id)
        const parks = (catalog.offices || [])
          .filter((x) => x.office_id === (f.office || id))
          .map((x) => parkName(x.park_id))
        if (!norm([f.name, o?.office_name, ...parks].join(' ')).includes(q)) continue
        box.append(
          h(
            'label',
            { class: 'result' },
            h('input', {
              type: 'checkbox',
              checked: P.forests.some((v) => v.id === id),
              onchange: (e) => {
                mark(() => {
                  P.forests = e.target.checked
                    ? [...P.forests, clone(f)]
                    : P.forests.filter((v) => v.id !== id)
                })
                draw()
              },
            }),
            h(
              'span',
              {},
              f.name || o?.office_name || id,
              f.name && o ? h('small', { class: 'sub' }, '　' + o.office_name) : null,
            ),
          ),
        )
      }
      extra.replaceChildren(
        btn(
          '国有林名を登録',
          () =>
            forestNameDialog(() => {
              tab = 'forest'
              draw()
            }),
          'quiet',
          'plus',
        ),
      )
    }
    if (!box.children.length) box.append(h('div', { class: 'empty' }, '一致する候補はありません。'))
  }
  search.oninput = draw
  draw()
  return stack(tabs, search, box, extra, chips)
}
function forestNameDialog(done) {
  const name = h('input', { class: 'text' })
  const offices = uniqueOffices('forest_entry')
  let selected = offices[0]?.office_id || ''
  modal(
    '国有林名を登録',
    [
      field('国有林名', name),
      field(
        '所管の森林管理署',
        select(
          selected,
          offices.map((x) => [x.office_id, x.office_name]),
          (v) => (selected = v),
        ),
      ),
    ],
    [
      btn('キャンセル', closeModal),
      btn(
        '登録して選択',
        () => {
          if (!name.value.trim() || !selected) throw Error('国有林名と森林管理署を指定してください。')
          const id = selected + '|' + name.value.trim()
          if (!P.forests.some((f) => f.id === id))
            mark(() => P.forests.push({ id, office: selected, name: name.value.trim() }))
          closeModal()
          done()
        },
        'primary',
      ),
    ],
  )
}
function peopleHistory() {
  const out = []
  for (const r of [{ title: 'この調査', project: P }, ...historyList])
    for (const archived of [r.project.applicant, r.project.contact, ...r.project.collectors]) {
      if (!archived?.name) continue
      const p = normalizePerson(archived)
      out.push({
        key: [p.name, p.org, p.address, p.email, p.phone].join('|'),
        text: p.name,
        sub: p.org + '　' + r.title,
        value: p,
      })
    }
  return out
}
function personEditor(initial, keys, save, title) {
  const draft = normalizePerson(initial),
    fields = h('div', { class: 'grid2' })
  const inputs = {}
  for (const k of keys) {
    const i = h('input', {
      class: 'text',
      value: draft[k],
      type: k === 'email' ? 'email' : k === 'phone' ? 'tel' : 'text',
      oninput: (e) => (draft[k] = e.target.value),
    })
    inputs[k] = i
    fields.append(field(personFields[k], i))
  }
  const people = peopleHistory()
  const prior = select(
    '',
    [
      ['', '選択…'],
      ...people
        .filter((x, i, a) => a.findIndex((y) => y.key === x.key) === i)
        .map((x) => [x.key, x.text + '　' + x.value.org]),
    ],
    (v) => {
      const vperson = people.find((x) => x.key === v)?.value
      if (!vperson) return
      if (vperson.legacyContact) draft.legacyContact = vperson.legacyContact
      else delete draft.legacyContact
      for (const k of keys) {
        draft[k] = vperson[k] || ''
        inputs[k].value = draft[k]
      }
    },
  )
  modal(
    title,
    [people.length ? field('登録済みの人物', prior) : null, fields],
    [
      btn('キャンセル', closeModal),
      btn(
        '登録',
        () => {
          if (!draft.name.trim()) throw Error('氏名を入力してください。')
          save(draft)
          closeModal()
          render()
        },
        'primary',
      ),
    ],
  )
  inputs.name.focus()
}
function renderCollectors(c) {
  const collectors = h('div', { class: 'stack' })
  P.collectors.forEach((p, i) => {
    const edit = () =>
      personEditor(
        p,
        ['name', 'org', 'phone', 'email'],
        (v) => mark(() => (P.collectors[i] = v)),
        '採取者を編集',
      )
    const remove = () => {
      mark(() => P.collectors.splice(i, 1))
      render()
    }
    const r = h(
      'div',
      { class: 'result' },
      icon('users'),
      h(
        'div',
        { class: 'grow' },
        h('strong', {}, p.name),
        h('div', { class: 'sub' }, [p.org, p.phone, p.email].filter(Boolean).join('　')),
      ),
      btn('編集', edit, 'quiet'),
      btn('削除', remove, 'quiet danger'),
    )
    collectors.append(
      bindContext(r, () => [
        ['編集', edit],
        ['氏名をコピー', () => copy(p.name)],
        ['一覧から削除', remove],
      ]),
    )
  })
  const add = () =>
    personEditor(
      null,
      ['name', 'org', 'phone', 'email'],
      (v) => mark(() => P.collectors.push(v)),
      '採取者を追加',
    )
  const team = () =>
    chooseHistory(
      '過去の採取者名簿',
      historyList
        .filter((r) => r.id !== P.id && r.project.collectors?.length)
        .map((r) => ({
          key: r.id,
          text: r.title,
          sub: r.project.collectors.map((p) => p.name).join('、'),
          value: r.project.collectors,
        })),
      (list) => {
        mark(() => {
          for (const p of list)
            if (!P.collectors.some((v) => v.name === p.name && v.org === p.org))
              P.collectors.push(normalizePerson(p))
        })
        render()
      },
    )
  c.append(
    panel(
      '',
      collectors,
      row(btn('採取者を追加', add, '', 'plus'),
        historyList.some((r) => r.id !== P.id && r.project.collectors?.length)
          ? btn('過去の名簿から追加', team, 'quiet', 'clock') : null),
    ),
  )
}
function renderPeople(c) {
  const previousPeople = peopleHistory()
  for (const [k, title] of [
    ['applicant', '申請者'],
    ['contact', '手続きの担当者'],
  ]) {
    const p = P[k],
      contents = []
    if (k === 'contact')
      contents.push(
        check('申請者と同じ', P.samePerson, (v) => {
          mark(() => (P.samePerson = v))
          render()
        }),
      )
    if (k === 'applicant' || !P.samePerson) {
      const picker = btn(
        '登録済みの人物から選ぶ',
        () =>
          chooseHistory(title, previousPeople, (v) => {
            mark(() => (P[k] = { ...person(), ...clone(v) }))
            render()
          }),
        'quiet',
        'users',
      )
      contents.push(
        previousPeople.length ? picker : null,
        h(
          'div',
          { class: 'grid2' },
          Object.entries(personFields).map(([key, label]) =>
            field(
              label,
              inputFor(p, key, {
                group: k + key,
                type: key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text',
              }),
            ),
          ),
        ),
      )
    }
    c.append(panel(title, stack(...contents)))
  }
}
const reuseGroups = [
  ['overview', '調査概要・採取内容'],
  ['sites', '調査地点・写真・公園・国有林'],
  ['species', '種リストと適用範囲'],
  ['people', '採取者・申請者・担当者'],
  ['annex', '研究説明・器具の写真'],
]
function remapSpeciesSites(species, before, after) {
  const ids = new Map()
  for (const old of before) {
    const matches = after.filter(
      (site) => norm(site.name) === norm(old.name) && site.context === old.context,
    )
    const target = after.find((site) => site.id === old.id) || (matches.length === 1 ? matches[0] : null)
    if (target) ids.set(old.id, target.id)
  }
  for (const plant of species) {
    if (!Array.isArray(plant.scope)) continue
    plant.scope = plant.scope.flatMap((key) => {
      if (key.startsWith('park|')) return [key]
      const split = key.indexOf('|'),
        id = ids.get(key.slice(0, split))
      if (id) return [id + key.slice(split)]
      plant.needsScope = true
      return []
    })
  }
}
function library() {
  if (!P) return
  const list = historyList.filter((x) => x.id !== P.id),
    checks = new Set(),
    box = h('div', { class: 'stack' })
  let source = list[0]?.project
  if (!source) {
    modal('過去の入力を使う', [hint('ほかに保存済みの調査がありません。')], [btn('閉じる', closeModal)])
    return
  }
  for (const [k, label] of reuseGroups)
    box.append(check(label, false, (v) => (v ? checks.add(k) : checks.delete(k))))
  modal(
    '過去の入力を使う',
    [
      field('過去の調査', select(
        list[0].id, list.map((r) => [r.id, r.title]),
        (v) => (source = list.find((r) => r.id === v).project),
      )),
      box,
      hint('選んだ項目は、現在の調査の内容を置き換えます。'),
    ],
    [
      btn('キャンセル', closeModal),
      btn(
        '選んだ項目を取り込む',
        () => {
          if (!source || !checks.size) throw Error('調査と取り込む項目を選んでください。')
          mark(() => {
            if (checks.has('overview'))
              for (const k of [
                'purpose',
                'place',
                'habitat',
                'quantity',
                'method',
                'related',
                'impact',
                'qualification',
              ])
                P.info[k] = source.info[k] || ''
            const beforeSites = P.sites
            if (checks.has('sites'))
              for (const k of ['sites', 'parks', 'forests']) P[k] = clone(source[k])
            if (checks.has('species')) {
              P.species = clone(source.species)
              if (!checks.has('sites')) remapSpeciesSites(P.species, source.sites, P.sites)
            } else if (checks.has('sites')) remapSpeciesSites(P.species, beforeSites, P.sites)
            if (checks.has('people')) {
              P.collectors = source.collectors.map(normalizePerson)
              P.applicant = normalizePerson(source.applicant)
              P.contact = normalizePerson(source.contact)
              P.samePerson = source.samePerson
            }
            if (checks.has('annex')) {
              for (const k of ['selection', 'research', 'knowledge', 'disposal', 'publication'])
                P.info[k] = source.info[k] || ''
              P.tools = clone(source.tools)
            }
          })
          closeModal()
          render()
          toast('選択した項目を取り込みました')
        },
        'primary',
      ),
    ],
  )
}
async function nextStep(idx) {
  if (idx === 0) {
    if (!P.info.start || !P.info.end || P.info.start > P.info.end)
      throw Error('調査期間の開始日と終了日を確認してください。')
    if (!P.info.purpose.trim() || !P.info.place.trim()) throw Error('調査目的と場所を入力してください。')
    if (!P.parks.length && !P.forests.length) throw Error('国立公園または国有林を選んでください。')
  }
  if (idx === 1) {
    await refreshSites()
    const plan = permits()
    if (plan.some((d) => !d.office)) throw Error('地点ごとの提出窓口を選択してください。')
    if (!plan.length) {
      modal(
        '該当する申請書がありません',
        [
          hint(
            '調査範囲と、地点ごとの採取区分・林班を確認してください。',
          ),
        ],
        [btn('地図に戻る', closeModal, 'primary')],
      )
      return
    }
    modal(
      '作成する申請書は' + plan.length + '通です',
      plan.map((p) => h('div', { class: 'result' }, icon('file'), p.label)),
      [
        btn('範囲に戻る', closeModal),
        btn(
          '採取内容へ',
          () => {
            closeModal()
            go('species')
          },
          'primary',
          'next',
        ),
      ],
    )
    return
  }
  await go(steps[idx + 1][0])
}
