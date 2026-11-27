'use strict'

// Keep the example workbook's editable three-column layout, including its print settings.
async function buildSpeciesExcel(d) {
  if (d.plants.length > 1048574) throw Error('種リストがExcelの最大行数を超えています。')
  const zip = await JSZip.loadAsync(await api('speciesWorkbook'), { base64: true })
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const sheetPath = 'xl/worksheets/sheet1.xml'
  const bookPath = 'xl/workbook.xml'
  async function readPart(path) {
    const doc = new DOMParser().parseFromString(await zip.file(path).async('string'), 'application/xml')
    if (doc.getElementsByTagName('parsererror').length)
      throw Error('種リストのExcel雛形を読み取れません。')
    return doc
  }
  const [sheet, book] = await Promise.all([readPart(sheetPath), readPart(bookPath)])
  const rows = sheet.getElementsByTagNameNS(ns, 'sheetData')[0]
  const heading = rows.children[1]
  const prototype = rows.children[2]
  prototype.remove()
  const parks =
    d.kind === 'forest'
      ? [
          ...new Set(
            d.sites
              .flatMap((site) => site.hits.zones.map((zone) => zone.park_id))
              .filter((id) => P.parks.includes(id)),
          ),
        ]
      : [d.park]
  const lastRow = d.plants.length + 2
  const fragment = sheet.createDocumentFragment()
  let count = 0

  function element(tag, value) {
    const node = sheet.createElementNS(ns, tag)
    node.textContent = value
    return node
  }
  function setText(cell, value) {
    if (value.length > 32767)
      throw Error('種リストのセルがExcelの文字数制限を超えています。' + value.slice(0, 30))
    cell.replaceChildren()
    cell.removeAttribute('t')
    if (!value) return
    // OOXML uses this syntax for control characters. Escape literal occurrences first.
    const literal = value
      .replace(/_x([0-9A-Fa-f]{4})_/g, '_x005F_x$1_')
      .replace(
        /[\u0000-\u0008\u000b-\u000d\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu,
        (char) => '_x' + char.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase() + '_',
      )
    const text = element('t', literal)
    text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
    const inline = sheet.createElementNS(ns, 'is')
    inline.append(text)
    cell.setAttribute('t', 'inlineStr')
    cell.append(inline)
  }
  function lineCount(value, width) {
    return value.split(/\r\n?|\n/).reduce((lines, part) => {
      const units = Array.from(part).reduce((sum, char) => sum + (char.codePointAt(0) > 255 ? 2 : 1), 0)
      return lines + Math.max(1, Math.ceil(units / width))
    }, 0)
  }
  for (const [index, plant] of d.plants.entries()) {
    const number = index + 3
    const row = prototype.cloneNode(true)
    row.setAttribute('r', number)
    const [no, species, mark] = row.children
    no.setAttribute('r', 'A' + number)
    no.replaceChildren(element('v', index + 1))
    species.setAttribute('r', 'B' + number)
    mark.setAttribute('r', 'C' + number)
    const name = plant.name + (plant.note ? '（' + plant.note + '）' : '')
    const matches = parks.filter((id) => designated(plant, id))
    if (matches.length) count++
    const label = parks.length === 1 && matches.length ? '+' : matches.map(parkName).join('、')
    setText(species, name)
    setText(mark, label)
    row.setAttribute('ht', Math.min(409, Math.max(lineCount(name, 28), lineCount(label, 21)) * 19 + 1))
    fragment.append(row)
  }
  rows.append(fragment)
  const status = heading.children[2]
  if (parks.length) {
    const label = parks.length === 1 ? parkName(parks[0]) : '該当する国立公園'
    const formula =
      '"' +
      label.replaceAll('"', '""') +
      '"&CHAR(10)&"指定植物（"&COUNTIF(C3:C' +
      Math.max(lastRow, 3) +
      ',"?*")&"種）"'
    status.setAttribute('t', 'str')
    status.replaceChildren(element('f', formula), element('v', label + '\n指定植物（' + count + '種）'))
    heading.setAttribute('ht', Math.max(30, (lineCount(label, 25) + 1) * 15))
  } else {
    setText(status, '指定植物\n（対象の国立公園なし）')
  }
  sheet.getElementsByTagNameNS(ns, 'dimension')[0].setAttribute('ref', 'A1:C' + lastRow)
  const area = Array.from(book.getElementsByTagNameNS(ns, 'definedName')).find(
    (name) => name.getAttribute('name') === '_xlnm.Print_Area',
  )
  area.textContent = "'種リスト'!$A$1:$C$" + lastRow
  const writer = new XMLSerializer()
  zip.file(sheetPath, writer.serializeToString(sheet))
  zip.file(bookPath, writer.serializeToString(book))
  return zip.generateAsync({ type: 'base64', compression: 'DEFLATE' })
}
