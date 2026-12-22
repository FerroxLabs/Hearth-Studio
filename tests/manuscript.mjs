// Mixed line endings, padding, BOM. Only the digit in the last cell should change.
export const manuscript = [
  '---\r\ntitle: Field notes\r\n---\r\n\r\n',
  '# Survey log\n\n',
  'A **quiet** afternoon on the water.\r\n\r\n',
  '<!-- retain this editing note -->\n\n',
  'Read [the reference][map].\r\n\r\n',
  '| Station   | Count |\r\n| :-------- | ----: |\r\n| North     |     4 |\r\n\r\n',
  '- First item\n  - Nested item\n\n',
  ':::callout\nUnusual syntax.\n:::\n\n',
  '[map]: https://example.invalid/route\n'
].join('')
export const raw = Buffer.from('\ufeff'+manuscript)
export const changed = Buffer.from('\ufeff'+manuscript.replace('     4 |','     5 |'))
