'use strict'
const $ = (selector) => document.querySelector(selector)
const clone = (value) => JSON.parse(JSON.stringify(value))
const uid = () => crypto.randomUUID()
const norm = (v) =>
  String(v || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
// WebKit can preserve the identity of Foundation's shared empty arrays and dictionaries.
const api = async (action, payload = {}) => {
  const reply = await window.webkit.messageHandlers.parkmit.postMessage({ action, payload })
  return reply && typeof reply === 'object' ? clone(reply) : reply
}
const steps = [
  ['overview', '調査概要', 'file'],
  ['map', '調査地点', 'map'],
  ['species', '採取内容・種リスト', 'leaf'],
  ['collectors', '採取者名簿', 'list'],
  ['people', '申請者・担当者', 'users'],
  ['output', '確認と出力', 'out'],
]
const zones = {
  protection: '特別保護地区',
  special_1: '第1種特別地域',
  special_2: '第2種特別地域',
  special_3: '第3種特別地域',
  ordinary: '普通地域',
  marine: '海域公園地区',
  unclassified: '区分未定',
}
const colors = {
  protection: '#d85562',
  special_1: '#d8ac32',
  special_2: '#e2bf51',
  special_3: '#e8cf72',
  ordinary: '#6394ce',
  marine: '#9b9b9b',
  unclassified: '#aaa',
}
const drawings = {
  file: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6',
  folder: 'M3 6h6l2 2h10v11H3z',
  map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z M9 3v15 M15 6v15',
  leaf: 'M20 3C8 3 3 8 5 15c2 7 15 5 15-12z M4 21L15 9',
  users:
    'M8 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M2 21v-2c0-5 12-5 12 0v2 M15 5c5-1 5 7 0 7 M17 15c4 0 5 2 5 5',
  out: 'M4 12v8h16v-8 M12 15V3 M8 7l4-4 4 4',
  plus: 'M12 5v14 M5 12h14',
  next: 'M8 5l7 7-7 7',
  back: 'M15 5l-7 7 7 7',
  copy: 'M8 8h12v13H8z M16 8V3H3v13h5',
  search: 'M15 15l6 6 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18 M9 9c0-4 8-4 6 1-1 2-3 2-3 5 M12 17v.1',
  save: 'M4 3h14l3 3v15H3V3z M7 3v6h9V3 M7 20v-7h10v7',
  list: 'M8 6h13 M8 12h13 M8 18h13 M3 6h1 M3 12h1 M3 18h1',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18 M12 6v6l4 2',
  pin: 'M12 22s7-8 7-13a7 7 0 0 0-14 0c0 5 7 13 7 13z M14 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  mail: 'M3 5h18v14H3z M3 6l9 7 9-7',
  close: 'M6 6l12 12 M18 6L6 18',
  edit: 'M3 21l5-1 12-12-4-4L4 16z',
  calendar: 'M3 5h18v16H3z M7 2v6 M17 2v6 M3 10h18',
  check: 'M4 12l5 5L20 6',
  layers: 'M2 8l10-5 10 5-10 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
}
function icon(key) {
  const ns = 'http://www.w3.org/2000/svg',
    s = document.createElementNS(ns, 'svg'),
    p = document.createElementNS(ns, 'path')
  s.setAttribute('class', 'ico')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('aria-hidden', 'true')
  p.setAttribute('d', drawings[key] || drawings.file)
  s.append(p)
  return s
}
function run(f) {
  return (...a) => {
    try {
      return Promise.resolve(f(...a)).catch(report)
    } catch (e) {
      report(e)
    }
  }
}
const composingInputs = new WeakSet()
document.addEventListener('compositionstart', (e) => composingInputs.add(e.target), true)
document.addEventListener(
  'compositionend',
  (e) => {
    // WebKit can deliver the committing Enter just after compositionend.
    const input = e.target
    setTimeout(() => composingInputs.delete(input), 0)
  },
  true,
)
function plainEnter(e) {
  return (
    e.key === 'Enter' &&
    !e.isComposing &&
    e.keyCode !== 229 &&
    !composingInputs.has(e.target) &&
    !e.repeat &&
    !e.shiftKey &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey
  )
}
function enableExample(input, example) {
  input.dataset.example = example
  if (!input.placeholder) input.placeholder = '例　' + example
  const instruction = 'Enterで表示中の文を入力'
  input.title = instruction
  input.setAttribute('aria-description', instruction)
  input.addEventListener(
    'keydown',
    (e) => {
      if (!plainEnter(e) || input.value !== '' || input.readOnly || input.disabled) return
      e.preventDefault()
      e.stopImmediatePropagation()
      input.value = input.dataset.example
      if (input.selectionStart !== null) input.setSelectionRange(input.value.length, input.value.length)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      if (document.activeElement === input && input.hasAttribute('data-next-description')) {
        const fields = [...$('#page').querySelectorAll('[data-next-description]')]
        fields.slice(fields.indexOf(input) + 1).find((n) =>
          !n.value && n.dataset.example && !n.disabled && n.getClientRects().length)?.focus()
      }
    },
    true,
  )
}
function h(tag, attrs = {}, ...children) {
  const n = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'example' || v == null || v === false) continue
    if (k.startsWith('on')) n.addEventListener(k.slice(2), run(v))
    else if (k === 'class') n.className = v
    else if (k === 'value') n.value = v
    else if (k === 'checked' || k === 'disabled' || k === 'multiple') n[k] = !!v
    else n.setAttribute(k, v === true ? '' : String(v))
  }
  for (const c of children.flat(Infinity))
    if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)))
  if (tag === 'select' && attrs.value != null) n.value = attrs.value
  if (tag === 'input' || tag === 'textarea') {
    const example = attrs.example ?? n.placeholder.match(/^例[：:\s　]+([\s\S]+)$/)?.[1]
    if (example) enableExample(n, example)
  }
  return n
}
const btn = (text, fn, cl = '', ic = '') =>
  h('button', { type: 'button', class: cl, onclick: fn }, ic ? icon(ic) : null, text)
const iconButton = (label, glyph, fn) =>
  h('button', { type: 'button', class: 'quiet icon-action', title: label, 'aria-label': label, onclick: fn }, icon(glyph))
const row = (...c) => h('div', { class: 'row' }, ...c)
const stack = (...c) => h('div', { class: 'stack' }, ...c)
const panel = (title, ...c) => h('section', { class: 'panel' }, title ? h('h2', {}, title) : null, ...c)
const hint = (t) => h('p', { class: 'hint' }, t)
const warning = (t) => h('p', { class: 'warn' }, t)
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input)
const option = (value, label) => h('option', { value }, label)
const select = (value, items, fn) =>
  h(
    'select',
    { class: 'text', value, onchange: (e) => fn(e.target.value) },
    items.map(([v, n]) => option(v, n)),
  )
const check = (text, checked, fn) =>
  h(
    'label',
    { class: 'check' },
    h('input', { type: 'checkbox', checked, onchange: (e) => fn(e.target.checked) }),
    text,
  )
const chip = (t, cl = '') => h('span', { class: 'chip ' + cl }, t)
const listbox = (...c) => h('div', { class: 'listbox' }, ...c)
const isoDate = () => {
  const d = new Date()
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n, i) => (i ? String(n).padStart(2, '0') : n))
    .join('-')
}
const jpDate = (s) =>
  s
    ? String(s)
        .split('-')
        .map(Number)
        .map((n, i) => n + ['年', '月', '日'][i])
        .join('')
    : ''
const getPark = (id) => catalog.parks?.find((x) => x.park_id === id)
const parkName = (id) => getPark(id)?.park_name || id
const office = (id) => catalog.offices?.find((x) => x.office_id === id)
const labelForZone = (z) => (z.startsWith('special_') ? 'special' : z)
const activeContact = () => (P.samePerson ? P.applicant : P.contact)
const personFields = {
  name: '氏名',
  org: '所属',
  address: '住所',
  phone: '電話番号',
  email: 'メールアドレス',
}
const person = () => Object.fromEntries(Object.keys(personFields).map((k) => [k, '']))
function normalizePerson(original) {
  const p = { ...person(), ...original }
  for (const key of Object.keys(personFields))
    if (typeof p[key] !== 'string') p[key] = String(p[key] ?? '')
  if (typeof p.contact !== 'string' || !p.contact.trim()) return p
  // Keep the original note for old project files and migrate recognizable details just once.
  p.legacyContact = p.contact
  delete p.contact
  const legacy = p.legacyContact.normalize('NFKC').trim()
  const emailPattern = /[\w.%+'-]+@[\w-]+(?:\.[\w-]+)+/gi
  const emails = [...new Set(legacy.match(emailPattern) || [])]
  if (!p.email.trim() && emails.length === 1) p.email = emails[0]
  const number = legacy
    .replace(emailPattern, '')
    .replace(/(?:e-?mail|tel|電子メール|メール(?:アドレス)?|(?:携帯)?電話(?:番号)?)[\s:]*/gi, '')
    .replace(/^[\s,;／/、・]+|[\s,;／/、・]+$/g, '')
    .replace(/[‐‑‒–—―−ー]/g, '-')
  const digits = number.replace(/\D/g, '')
  const isPhone =
    /^(?:\+|\(?0)[\d\s()-]+$/.test(number) &&
    (number.startsWith('+')
      ? digits.length >= 7 && digits.length <= 15
      : [10, 11].includes(digits.length))
  if (!p.phone.trim() && isPhone) p.phone = number
  return p
}
const defaultMethod = '成熟した個体を選んで根掘りと剪定鋏を用いて採取する．'
const infoNames = {
  purpose: '調査目的',
  place: '場所',
  habitat: '行為地及びその付近の状況',
  quantity: '採取（損傷）物の数量',
  method: '採取（損傷）方法',
  selection: '採取地の選定理由',
  research: '研究等の目的（詳細）',
  knowledge: '既知見と研究との関連',
  disposal: '採取物の処分方法',
  publication: '研究成果の公表予定',
  impact: '採取必要量の理由と植生への影響',
  otherPermits: '他法令の手続き状況',
  owner: '土地所有者の承諾・見込み',
  previous: '過去の許可・条件',
}
function blank(title) {
  return {
    schema: 1,
    id: uid(),
    title,
    info: {
      ...Object.fromEntries(Object.keys(infoNames).map((k) => [k, ''])),
      start: '',
      end: '',
      fileDate: isoDate(),
      method: defaultMethod,
      related: '該当しない。',
      qualification: '',
    },
    parks: [],
    forests: [],
    sites: [],
    species: [],
    collectors: [],
    applicant: person(),
    contact: person(),
    samePerson: true,
    tools: [],
    recipients: {},
    mail: {},
    lastExport: null,
  }
}
let P = null,
  route = 'home',
  catalog = {},
  historyList = [],
  activeSite = '',
  cleanup = null
let dirty = false,
  generation = 0,
  saving = null,
  timer = 0,
  savedError = '',
  undoStack = [],
  redoStack = [],
  lastGroup = '',
  groupTime = 0
let noticeTimer = 0
function toast(t) {
  const n = $('#notice')
  n.textContent = t
  n.hidden = false
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (n.hidden = true), 3500)
}
function report(e) {
  const text = e?.message || String(e)
  if ($('#dialog').open) {
    let msg = $('#dialog .feedback')
    if (!msg) {
      msg = warning(text)
      msg.classList.add('feedback')
      $('#dialog .modalbody').prepend(msg)
    } else msg.textContent = text
  } else modal('操作を完了できませんでした', [warning(text)], [btn('閉じる', closeModal, 'primary')])
}
function modal(title, body, actions = [], wide = false) {
  const d = $('#dialog')
  if (d.open) d.close()
  d.className = wide ? 'dialogWide' : ''
  d.setAttribute('aria-labelledby', 'dialog-title')
  d.replaceChildren(
    h('div', { class: 'modalhead' }, h('h2', { id: 'dialog-title' }, title),
      actions.length ? null : iconButton('閉じる', 'close', closeModal)),
    h('div', { class: 'modalbody' }, body),
    h('div', { class: 'modalfoot' }, actions),
  )
  d.showModal()
  return d
}
function closeModal() {
  const d = $('#dialog')
  if (d.open) d.close()
}
async function context(ev, actions) {
  ev.preventDefault()
  ev.stopPropagation()
  const picked = await api('contextMenu', {
    x: ev.clientX,
    y: ev.clientY,
    labels: actions.map(([label]) => label),
  })
  if (picked !== 'offscreen') {
    if (Number.isInteger(picked) && picked >= 0 && actions[picked]) await run(actions[picked][1])()
    return
  }
  const m = $('#context')
  m.replaceChildren(
    ...actions.map(([name, fn]) => {
      const b = btn(name, () => {
        hideMenu()
        return fn()
      })
      b.setAttribute('role', 'menuitem')
      return b
    }),
  )
  m.hidden = false
  m.style.left = Math.max(3, Math.min(ev.clientX || 100, innerWidth - m.offsetWidth - 8)) + 'px'
  m.style.top = Math.max(3, Math.min(ev.clientY || 100, innerHeight - m.offsetHeight - 8)) + 'px'
  m.querySelector('button')?.focus()
}
function hideMenu() {
  $('#context').hidden = true
}
function bindContext(n, actions) {
  n.tabIndex = 0
  n.addEventListener('contextmenu', (e) => context(e, actions()))
  n.addEventListener('keydown', (e) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const b = n.getBoundingClientRect()
      context(
        {
          clientX: b.left + 18,
          clientY: b.top + 18,
          preventDefault: () => e.preventDefault(),
          stopPropagation: () => e.stopPropagation(),
        },
        actions(),
      )
    }
  })
  return n
}
document.addEventListener('pointerdown', (e) => {
  if (!$('#context').contains(e.target)) hideMenu()
})
document.addEventListener('keydown', (e) => {
  if (!$('#context').hidden) {
    const items = [...document.querySelectorAll('#context button')]
    if (e.key === 'Escape') {
      hideMenu()
      return
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault()
      items[
        (items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) %
          items.length
      ].focus()
    }
  }
})
async function copy(t) {
  await api('clipboard', { text: t })
  toast('コピーしました')
}
function mark(fn, group = '') {
  if (!P) return
  if (!group || group !== lastGroup || Date.now() - groupTime > 1400) {
    undoStack.push(clone(P))
    if (undoStack.length > 50) undoStack.shift()
  }
  groupTime = Date.now()
  lastGroup = group
  redoStack = []
  fn()
  scheduleSave()
}
function scheduleSave() {
  const mails = $('#current-mails')
  if (mails && P.lastExport?.signature !== fingerprint()) {
    mails.replaceWith(warning('編集内容を反映するには、書類をもう一度出力してください。'))
  }
  dirty = true
  ++generation
  clearTimeout(timer)
  timer = setTimeout(
    () =>
      flush().catch((e) => {
        savedError = e.message || String(e)
        saveStatus()
      }),
    350,
  )
  saveStatus()
}
async function flush() {
  clearTimeout(timer)
  if (saving) await saving
  if (!dirty || !P) return
  const version = generation,
    data = clone(P)
  saving = api('save', { project: data })
    .then(() => {
      if (generation === version) dirty = false
      savedError = ''
    })
    .finally(() => {
      saving = null
      saveStatus()
    })
  await saving
  if (dirty) await flush()
}
window.parkmitFlush = flush
function saveStatus() {
  const s = $('#saved')
  if (s) {
    s.title = savedError || ''
    s.onclick = savedError ? () => report(Error(savedError)) : null
  }
  if (s) {
    s.textContent = savedError ? '保存エラー · 詳細' : dirty ? '保存中…' : '保存済み'
    s.disabled = !savedError
  }
  if (s) s.classList.toggle('statuswarn', !!savedError)
}
function undo(redo = false) {
  const from = redo ? redoStack : undoStack,
    to = redo ? undoStack : redoStack
  if (!P || !from.length) {
    toast(redo ? 'やり直せる操作はありません' : '取り消せる操作はありません')
    return
  }
  to.push(clone(P))
  P = from.pop()
  lastGroup = ''
  scheduleSave()
  render()
  toast(redo ? 'やり直しました' : '取り消しました')
}
function inputFor(obj, key, opts = {}) {
  const n = h(opts.area ? 'textarea' : 'input', {
    type: opts.area ? null : opts.type || 'text',
    rows: opts.area ? opts.rows || 2 : null,
    value: obj[key] || '',
    placeholder: opts.placeholder || '',
    example: opts.example,
    'data-next-description': opts.nextDescription,
    oninput: (e) => {
      const val = e.target.value
      mark(() => (obj[key] = val), opts.group || key)
    },
  })
  return n
}
function chooseHistory(label, values, take) {
  const options = values.filter((x, i, a) => a.findIndex((y) => y.key === x.key) === i)
  const search = h('input', {
      class: 'text',
      type: 'search',
      placeholder: '過去の調査名・入力内容を検索',
    }),
    box = listbox()
  function draw() {
    const hits = options.filter((x) => norm(x.text + ' ' + (x.sub || '')).includes(norm(search.value)))
    box.replaceChildren(
      ...(hits.length
        ? hits.map((x) =>
            h(
              'div',
              { class: 'result' },
              h(
                'div',
                { class: 'grow' },
                h('strong', {}, x.text),
                x.sub ? h('div', { class: 'sub' }, x.sub) : null,
              ),
              btn('使う', () => {
                closeModal()
                take(x.value)
              }),
            ),
          )
        : [hint('該当する履歴はありません。')]),
    )
  }
  search.oninput = draw
  draw()
  modal(label, [search, box])
  search.focus()
}
function descriptionHistory(key, records, excludeID) {
  const edited = (r) => r.descriptionDates?.[key] ?? (Date.parse(r.updated) / 1000 || 0)
  return records.filter((r) => r.id !== excludeID && r.project?.info?.[key]?.trim())
    .sort((a, b) => edited(b) - edited(a))
}
function infoField(key, opts = {}) {
  const label = opts.label || infoNames[key] || key
  const lib = descriptionHistory(key, historyList, P.id)
  const latest = lib[0]?.project.info[key]
  const input = inputFor(P.info, key, {
    ...opts, nextDescription: true,
    ...(latest ? { placeholder: latest, example: latest } : {}),
  })
  const base = field(label, input)
  if (lib.length) {
    const b = iconButton(
      label + 'の履歴から選ぶ', 'clock',
      (e) => {
        e.preventDefault()
        chooseHistory(
          infoNames[key] || key,
          lib.map((r) => ({
            key: r.project.info[key],
            text: r.project.info[key],
            sub: r.title,
            value: r.project.info[key],
          })),
          (v) => {
            mark(() => (P.info[key] = v))
            render()
          },
        )
      },
    )
    return h('div', { class: 'history-field' }, base, b)
  }
  return base
}
async function go(r) {
  if (r !== route) {
    clearTimeout(noticeTimer)
    $('#notice').hidden = true
  }
  if (r === 'home') {
    if (P) await flush()
    historyList = await api('history')
  }
  route = r
  render()
}
function render() {
  if (cleanup) {
    cleanup()
    cleanup = null
  }
  hideMenu()
  const page = $('#page'),
    footer = $('#footer')
  const navState = {
    title: P?.title || '',
    projectID: P?.id || '',
    recent: historyList.map((r) => [r.id, r.title, r.path]),
    route,
    steps: steps.map(([r, n]) => [r, n]),
    sites: (P?.sites || []).map((s) => [s.id, s.name]),
    activeSite,
  }
  api('navigation', navState).catch(report)
  page.replaceChildren()
  page.scrollTop = 0
  footer.replaceChildren()
  const content = h('div', { class: 'content ' + (route === 'home' ? 'browser-list' : 'form-pane') })
  page.append(content)
  if (route === 'home') {
    renderHome(content)
    return
  }
  const idx = steps.findIndex((s) => s[0] === route)
  ;({
    overview: renderOverview,
    map: renderMap,
    species: renderSpecies,
    collectors: renderCollectors,
    people: renderPeople,
    output: renderOutput,
  })[route](content)
  footer.append(
    h('button', { id: 'saved', class: 'quiet saved', type: 'button' }),
    h('span', { class: 'grow' }),
    btn('戻る', () => go(idx ? steps[idx - 1][0] : 'home'), 'quiet'),
    idx < steps.length - 1
      ? btn('次へ', () => nextStep(idx), 'primary')
      : btn('申請書と別添資料を保存', exportAll, 'primary', 'out'),
  )
  saveStatus()
}
function normalizeProject(data) {
  const base = blank(data.title)
  const result = {
    ...base,
    ...data,
    info: { ...base.info, ...data.info },
    applicant: normalizePerson(data.applicant),
    contact: normalizePerson(data.contact),
  }
  result.sites = data.sites.map((s) => ({
    ...freshSite(s.name, s.context),
    ...s,
    // Older projects traced the boundary in pin order, including concave survey areas.
    boundaryMode: s.boundaryMode,
    hits: { zones: [], forests: [], ...s.hits },
  }))
  result.species = data.species.map((s) => ({ ...newSpecies(s.name), ...s }))
  result.collectors = data.collectors.map(normalizePerson)
  return result
}
async function loadProject(response) {
  if (!response) return
  P = normalizeProject(response.project)
  savedView = null
  selectedSpecies.clear()
  speciesFilter = ''
  lastSpecies = ''
  undoStack = []
  redoStack = []
  lastGroup = ''
  dirty = false
  savedError = ''
  activeSite = P.sites[0]?.id || ''
  await api('title', { title: P.title + ' — PermitKit' })
  historyList = await api('history')
  route = 'overview'
  render()
  if (response.recovered)
    modal(
      '直前の保存状態を復元しました',
      [
        hint(
          '調査ファイルを読み取れなかったため、直前に保存した内容を開きました。次の編集を保存すると、破損した元ファイルも調査フォルダに保管します。',
        ),
      ],
      [btn('確認', closeModal, 'primary')],
    )
}
async function newProject(source = null) {
  const base = source ? source.title.replace(/^(\d{4})(?=年度)/, (_, y) => String(+y + 1)) : ''
  const now = new Date()
  const fiscalYear = now.getFullYear() - (now.getMonth() < 3 ? 1 : 0)
  const name = h('input', {
    class: 'text',
    value: source && base === source.title ? base + '（複製）' : base,
    example: fiscalYear + '年度_XXX国立公園_植物相調査',
  })
  const sourceID = source?.id || null
  let parent = await api('projectParent', { sourceID })
  const location = h('span', { class: 'hint', style: 'overflow-wrap:anywhere' }, parent)
  let creating = false
  const chooseParent = btn(
    '変更…',
    async () => {
      const chosen = await api('chooseProjectParent', { currentPath: parent })
      if (chosen) {
        parent = chosen
        location.textContent = chosen
      }
      name.focus()
    },
    'quiet',
  )
  const submit = async () => {
    if (creating) return
    const title = name.value.trim()
    if (!title) throw Error('調査名を入力してください。')
    creating = true
    createButton.disabled = chooseParent.disabled = true
    try {
      if (!source || source.id !== P?.id) await flush()
      else await flush().catch(() => {}) // A duplicate can also rescue unsaved edits after a conflict.
      const data = source ? normalizeProject(clone(source)) : blank(title)
      if (!source) {
        const prior = descriptionHistory('method', await api('history'))[0]?.project.info.method
        if (prior && prior !== defaultMethod) data.info.method = ''
      }
      data.id = uid()
      data.title = title
      if (source) {
        data.info.start = ''
        data.info.end = ''
        data.info.fileDate = isoDate()
        data.lastExport = null
        data.mail = {}
      }
      const reply = await api('create', { project: data, sourceID })
      closeModal()
      await loadProject(reply)
    } finally {
      creating = false
      createButton.disabled = chooseParent.disabled = false
    }
  }
  const createButton = btn(source ? '複製' : '作成', submit, 'primary')
  modal(
    source ? '継続調査を複製' : '新規プロジェクト',
    [
      field('調査名', name),
      h('div', { class: 'stack' }, h('span', {}, '保存先'), row(location, chooseParent)),
      source
        ? hint('新年度の調査期間は作成後に指定します。')
        : null,
    ],
    [btn('キャンセル', closeModal), createButton],
  )
  name.focus()
  name.onkeydown = run((e) => {
    if (plainEnter(e)) {
      e.preventDefault()
      return submit()
    }
  })
}
async function openProject(action = 'open', payload = {}) {
  await flush()
  const reply = await api(action, payload)
  if (reply) await loadProject(reply)
}
let projectSort = 'updated',
  projectDescending = true,
  selectedProject = '',
  closingProject = null
function resetProject() {
  clearTimeout(timer)
  P = null
  dirty = false
  savedError = ''
  activeSite = ''
  savedView = null
  lastGroup = ''
  undoStack = []
  redoStack = []
  selectedSpecies.clear()
}
function closeProject() {
  if (closingProject || !P || $('#dialog').open) return closingProject
  const id = P.id
  $('main').inert = true
  closingProject = (async () => {
    try {
      await flush()
      await api('closeProject', { id })
      if (P?.id === id) {
        resetProject()
        await go('home')
      }
    } finally {
      $('main').inert = false
      closingProject = null
    }
  })()
  return closingProject
}
async function confirmProjectTrash(id) {
  if (!id) return
  if (P?.id === id) await flush()
  const target = await api('trashInfo', { id })
  const cancel = btn('キャンセル', closeModal)
  const remove = btn(
    'ゴミ箱に入れる',
    async () => {
      if (remove.disabled) return
      remove.disabled = cancel.disabled = true
      try {
        if (P?.id === id) await flush()
        const reply = await api('trashProject', { id, folder: target.folder, identity: target.identity })
        historyList = reply.history
        if (selectedProject === id) selectedProject = ''
        if (reply.closed) {
          resetProject()
          route = 'home'
        }
        closeModal()
        render()
        toast('「' + target.title + '」をゴミ箱に移動しました')
      } finally {
        remove.disabled = cancel.disabled = false
      }
    },
    'primary',
  )
  modal(
    '「' + target.title + '」を削除しますか',
    [
      h('p', {}, 'この調査のフォルダ全体を、写真・出力済みの書類と一緒にMacのゴミ箱に移します。'),
      h('p', { style: 'overflow-wrap:anywhere' }, target.folder),
    ],
    [cancel, remove],
  )
  cancel.focus()
}
function renderHome(c) {
  const recents = h('tbody'),
    headings = h('tr'),
    table = h(
      'table',
      { class: 'project-table', 'aria-label': '最近使ったプロジェクト' },
      h('thead', {}, headings),
      recents,
    )
  const search = h('input', {
    class: 'text project-search',
    type: 'search',
    placeholder: '検索',
    'aria-label': 'プロジェクトを検索',
  })
  const count = h('span', { role: 'status' }),
    showFolder = async (x) => api('showRecent', { id: x.id })
  const empty = h('div', { class: 'project-empty' })
  const list = h('div', { class: 'project-browser' }, table, empty)
  const duplicate = btn(
    '複製',
    () => {
      const x = historyList.find((r) => r.id === selectedProject)
      if (x) newProject(x.project)
    },
    'quiet',
    'copy',
  )
  const open = btn('開く', () => openProject('recent', { id: selectedProject }))
  const trash = btn('削除…', () => confirmProjectTrash(selectedProject), 'quiet')
  const footer = $('#footer')
  footer.append(count, h('span', { class: 'grow' }), trash, duplicate, open)
  function value(r, key) {
    return key === 'sites' || key === 'species' ? r.project[key].length : r[key]
  }
  function draw() {
    const rows = historyList
      .filter((x) => norm(x.title).includes(norm(search.value)))
      .sort((a, b) => {
        const l = value(a, projectSort),
          r = value(b, projectSort)
        return (
          (typeof l === 'number' ? l - r : String(l).localeCompare(String(r), 'ja')) *
          (projectDescending ? -1 : 1)
        )
      })
    const cols = [
      ['title', '調査名'],
      ['updated', '変更日'],
      ['sites', '地点数'],
      ['species', '種数'],
    ]
    headings.replaceChildren(
      ...cols.map(([key, label]) =>
        h(
          'th',
          {
            'aria-sort': projectSort === key ? (projectDescending ? 'descending' : 'ascending') : 'none',
          },
          btn(
            label + (projectSort === key ? (projectDescending ? ' ﹀' : ' ﹇') : ''),
            () => {
              projectDescending = projectSort === key ? !projectDescending : key === 'updated'
              projectSort = key
              draw()
            },
            'column-sort',
          ),
        ),
      ),
    )
    const selectRow = (id) => {
      selectedProject = id
      for (const row of recents.children) row.classList.toggle('selected', row.dataset.id === id)
      open.disabled = duplicate.disabled = trash.disabled = !id
    }
    recents.replaceChildren(
      ...rows.map((x, index) => {
        const read = () => openProject('recent', { id: x.id })
        const actions = () => {
          selectRow(x.id)
          return [
            ['開く', read],
            ['継続調査を複製', () => newProject(x.project)],
            ['Finderで表示', () => showFolder(x)],
            ['調査名をコピー', () => copy(x.title)],
            ['削除…', () => confirmProjectTrash(x.id)],
          ]
        }
        const r = h(
          'tr',
          { 'data-id': x.id, tabindex: 0, onclick: () => selectRow(x.id), ondblclick: read },
          h(
            'td',
            {},
            h(
              'div',
              { class: 'filename' },
              icon('folder'),
              h(
                'button',
                {
                  type: 'button',
                  class: 'quiet',
                  title: x.path,
                  'aria-haspopup': 'menu',
                  style:
                    'display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left',
                  onclick: (e) => context(e, actions()),
                },
                x.title,
              ),
            ),
          ),
          h(
            'td',
            {},
            new Date(x.updated).toLocaleString('ja-JP', {
              year: 'numeric',
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            }),
          ),
          h('td', {}, x.project.sites.length),
          h('td', {}, x.project.species.length),
        )
        r.onkeydown = run((e) => {
          if (e.key === 'Enter' && e.target === r) {
            e.preventDefault()
            return read()
          }
          const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
          if (delta) {
            e.preventDefault()
            const next = recents.children[Math.min(rows.length - 1, Math.max(0, index + delta))]
            next.focus()
            selectRow(next.dataset.id)
          }
        })
        r.onfocus = () => selectRow(x.id)
        return bindContext(r, actions)
      }),
    )
    selectRow(rows.some((x) => x.id === selectedProject) ? selectedProject : '')
    empty.hidden = rows.length > 0
    empty.replaceChildren(
      h(
        'p',
        {},
        historyList.length
          ? '一致するプロジェクトはありません。'
          : '最近使ったプロジェクトはありません。',
      ),
    )
    if (!historyList.length) empty.append(btn('新規プロジェクト…', () => newProject()))
    count.textContent = rows.length ? rows.length + '件' : ''
  }
  search.oninput = draw
  if (!catalog.parks?.length)
    c.append(
      h(
        'div',
        { class: 'data-banner' },
        btn('公園データのフォルダを選ぶ…', () => window.parkmitCommand('data')),
      ),
    )
  const tools = h('div', { class: 'list-tools', hidden: !historyList.length }, h('span', { class: 'grow' }), search)
  search.onkeydown = (e) => {
    if (e.key === 'Escape') {
      search.value = ''
      draw()
    }
  }
  c.append(tools, list)
  draw()
}
function help() {
  modal(
    'PermitKitの使い方',
    [
      ...[
        ['前回の文章を使う', '欄に薄く表示された文章は、Enterでそのまま入力できます。時計のボタンからは、ほかの調査で書いた文章を選べます。'],
        ['オフラインで地図を使う', '出発前に「調査地点」で「地図をオフライン保存…」を選びます。'],
        ['右クリック', '地点・ピン・種の行を右クリック（またはControl＋クリック）すると、その行で使える操作が出ます。キーボードではShift＋F10。'],
        ['ドラッグ＆ドロップ', '種リストの画面にはCSVを、地点や器具の写真欄には写真をドロップできます。'],
        ['保存', '変更は自動で保存されます。Fileメニューから直前の状態に戻したり、写真と書類を含むバックアップを書き出せます。'],
      ].map(([k, v]) => h('div', {}, h('strong', {}, k), hint(v))),
      h('strong', {}, 'キーボードショートカット'),
      h(
        'table',
        { class: 'shortcuts' },
        h(
          'tbody',
          {},
          [
            ['⌘N', '新規プロジェクト'],
            ['⌘O', 'プロジェクトを開く'],
            ['⇧⌘D', '継続調査として複製'],
            ['⌘W', 'プロジェクトを閉じる'],
            ['⌘S', '保存'],
            ['⌘Z / ⇧⌘Z', '取り消す / やり直す'],
            ['⌘F', '検索'],
            ['⇧⌘E', '確認と出力'],
            ['⌘1〜⌘6', '調査概要〜確認と出力に移動'],
            ['⌘0', 'プロジェクト一覧'],
            ['⌃⌘S', 'サイドバーを表示／非表示'],
          ].map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))),
        ),
      ),
    ],
    [btn('閉じる', closeModal, 'primary')],
  )
}
function sources() {
  modal(
    '資料の出典とライセンス',
    [
      catalog.parks?.length ? btn('公園データの出典をFinderで表示', () => api('showParkDataSources')) : null,
      h(
        'a',
        { href: 'https://www.env.go.jp/park/apply/basic_01.html' },
        '環境省　国立公園の届出・申請様式',
      ),
      h(
        'a',
        { href: 'https://www.rinya.maff.go.jp/j/kokuyu_rinya/nyurin/' },
        '林野庁　国有林野への入林',
      ),
      h(
        'details',
        {},
        h('summary', {}, '使用した国有林の申請様式'),
        stack(
          ...[
            ['北海道', 'hokkaido/apply/nyurin/attach/doc/kouzan-5.docx'],
            ['東北', 'tohoku/apply/nyurin/attach/doc/300326kouzansyokubutu-3.docx'],
            ['関東', 'kanto/apply/nyurin/attach/doc/kouzansyokubutu_300605-2.docx'],
            ['中部', 'chubu/introduction/gaiyou_kyoku/nyurinkyoka/attach/doc/kouzanshokubutsu-2.docx'],
            ['近畿中国', 'kinki/apply/license/attach/doc/n-kouzansyokubutsu-2.doc'],
            ['四国', 'shikoku/apply/nyurin/attach/doc/alpineplant-2.docx'],
            ['九州', 'kyusyu/apply/nyurin/formalities/attach/doc/case_8-11.docx'],
          ].map(([name, path]) =>
            h(
              'a',
              { href: 'https://www.rinya.maff.go.jp/' + path },
              name + '森林管理局　高山植物等採取申請書',
            ),
          ),
        ),
      ),
      h(
        'a',
        { href: 'https://doi.org/10.57400/data.bnmnsbot.22696618.v1' },
        'シダ植物736分類群の原典　日本産シダ植物標準リスト2.0',
      ),
      h(
        'a',
        { href: 'https://jpfern.la.coocan.jp/names/index2.html' },
        '和名の出典　日本産シダ植物インデックス（2025年1月24日版）',
      ),
      h(
        'a',
        { href: 'https://doi.org/10.5061/dryad.4362p32' },
        'シダ植物の標本分布　海老原・Nitta（2019）全国約10 kmメッシュ（ESM2）',
      ),
      hint(
        '背景地図は国土地理院、公園の区域は各公園の配信元、林班界は国土数値情報（国有林野）を使用。LeafletはBSD-2-Clause、JSZip・pdf-lib・PptxGenJSはMITライセンスに基づいて使用しています。ライセンス全文はアプリ内のResources/ui/vendorに同梱しています。',
      ),
    ],
    [btn('閉じる', closeModal, 'primary')],
  )
}
