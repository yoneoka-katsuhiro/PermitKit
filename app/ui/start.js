'use strict'
window.parkmitCommand = async (name) => {
  try {
    if (exporting) return
    if (closingProject) await closingProject
    if (name.startsWith('trash|')) return await confirmProjectTrash(name.slice(6))
    if (name.startsWith('revealRecent|')) return await api('showRecent', { id: name.slice(13) })
    if (name.startsWith('duplicate|')) {
      const id = name.slice(10)
      const source = P?.id === id ? P : historyList.find((r) => r.id === id)?.project
      if (source) return await newProject(source)
      return
    }
    if (name === 'addSite' && P) {
      await go('map')
      return addSite()
    }
    if (name.startsWith('siteAction|') && P) {
      const [, id, key] = name.split('|'),
        s = P.sites.find((v) => v.id === id)
      if (s) {
        route = 'map'
        setActive(s)
        const action = siteOps(s).find((op) => op[2] === key)
        if (action) return action[1]()
      }
      return
    }
    if (name.startsWith('nav:')) {
      if ($('#dialog').open) return
      const next = name.slice(4)
      if (next.startsWith('recent|')) return await openProject('recent', { id: next.slice(7) })
      if (next === 'library') return library()
      if (next.startsWith('site|')) {
        const s = P?.sites.find((s) => s.id === next.slice(5))
        if (s) {
          route = 'map'
          setActive(s)
        }
        return
      }
      if (next === 'home' || (P && steps.some(([r]) => r === next))) return go(next)
      return
    }
    switch (name) {
      case 'new':
        return newProject()
      case 'open':
      case 'openPending':
        return await openProject(name)
      case 'duplicate':
        if (!P) {
          const records = historyList.map((r) => ({
            key: r.id,
            text: r.title,
            sub: r.path,
            value: r.project,
          }))
          return chooseHistory('複製するプロジェクト', records, (p) => newProject(p))
        }
        return newProject(P)
      case 'home':
        return go('home')
      case 'close':
        return await closeProject()
      case 'save':
        if (P) {
          await flush()
          toast('保存しました')
        }
        return
      case 'backup':
        if (P) {
          const path = await api('backup', { project: clone(P) })
          if (path)
            modal('バックアップを保存しました', [hint(path)], [btn('閉じる', closeModal, 'primary')])
        }
        return
      case 'restore':
        if (P) {
          await flush()
          const prior = await api('previous', { id: P.id })
          modal(
            '直前の保存状態に戻しますか',
            [hint('最後に自動保存したひとつ前の状態に戻します。戻した後でも、⌘Z（取り消す）で今の内容に戻せます。')],
            [
              btn('キャンセル', closeModal),
              btn(
                '直前の状態に戻す',
                () => {
                  mark(() => (P = normalizeProject(prior)))
                  activeSite = P.sites[0]?.id || ''
                  closeModal()
                  render()
                },
                'primary',
              ),
            ],
          )
        }
        return
      case 'folder':
        if (P) await api('reveal')
        return
      case 'output':
        if (P) {
          closeModal()
          return go('output')
        }
        return
      case 'data': {
        await flush()
        const v = await api('chooseData')
        if (v) {
          catalog = v.catalog
          historyList = v.history
          mapCache.clear()
          speciesCache.clear()
          designationTables.clear()
          if (P)
            mark(() =>
              P.sites.forEach((s) => {
                s.analysis = ''
                s.hits = { zones: [], forests: [] }
              }),
            )
          render()
        }
        return
      }
      case 'undo':
      case 'redo': {
        if (
          document.activeElement?.matches('input:not([type=checkbox]),textarea') &&
          document.queryCommandEnabled(name)
        ) {
          document.execCommand(name)
          return
        }
        if (!$('#dialog').open) undo(name === 'redo')
        return
      }
      case 'find': {
        const inModal = $('#dialog').open,
          root = inModal ? $('#dialog') : $('#page')
        let target = root.querySelector('input[type=search]')
        if (target) {
          const tools = target.closest('.list-tools')
          if (tools) tools.hidden = false
          target.focus()
          target.select()
          return
        }
        const choices = [...root.querySelectorAll('h2,h3,label.field>span,tr[data-row]')]
          .map((n, i) => ({ key: i, text: n.textContent.trim(), value: n }))
          .filter((x) => x.text)
        chooseHistory('画面内を検索', choices, (n) => {
          n.scrollIntoView({ block: 'center' })
          ;(n.closest('label')?.querySelector('input,textarea') || n).focus?.()
        })
        return
      }
      case 'help':
        return help()
      case 'mcpSettings': {
        const command = await api('mcpExecutable')
        const config = { mcpServers: { permitkit: { command, args: ['--mcp'] } } }
        const json = JSON.stringify(config, null, 2)
        const shellPath = "'" + command.replaceAll("'", "'\\''") + "'"
        const claude = 'claude mcp add --scope user permitkit -- ' + shellPath + ' --mcp'
        const codex = 'codex mcp add permitkit -- ' + shellPath + ' --mcp'
        const example = 'この計画で採取許可を申請します。調査地点の区域と林班を確認し、足りない情報をまとめて聞いてください。申請書（Word）、種リスト（Excel）、地図・写真（PowerPoint）と窓口ごとのメール文面を作ってください。'
        return modal('AIアプリとの接続', [
          h('strong', {}, 'Claude Code・Codex'),
          hint('使うアプリの登録コマンドをコピーし、ターミナルで実行してください。'),
          row(btn('Claude Code用をコピー', () => copy(claude), '', 'copy'), btn('Codex用をコピー', () => copy(codex), '', 'copy')),
          h('strong', {}, 'Claudeデスクトップアプリ・その他のMCPクライアント'),
          hint('新しい設定ファイルには以下のJSONを貼り付けます。設定済みの場合は、既存の mcpServers に permitkit の項目を追加してください。'),
          h('textarea', { readOnly: true, rows: 7, value: json, 'aria-label': 'MCPサーバー設定（JSON）' }),
          btn('JSONをコピー', () => copy(json), '', 'copy'),
          hint('保存後はAIアプリを再起動してください。PermitKitを移動した場合は再登録が必要です。'),
          field('AIへの頼み方の例', h('textarea', { readOnly: true, rows: 3, value: example })),
          btn('例をコピー', () => copy(example), 'quiet', 'copy'),
        ], [btn('閉じる', closeModal, 'primary')])
      }
      case 'sources':
        return sources()
    }
  } catch (e) {
    report(e)
  }
}
async function launch() {
  const result = await api('init')
  catalog = result.catalog
  historyList = result.history
  if (!result.mcp) render()
  const pending = await api('ready')
  if (pending) await openProject('openPending')
}
launch().catch((e) => {
  api('startupFailure', { message: e.message || String(e) }).catch(() => {})
  document.querySelector('#page').replaceChildren(
    warning('初期化できませんでした。' + (e.message || String(e))),
    btn('再読み込み', () => location.reload()),
  )
})
