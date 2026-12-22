interface Field {
  key: string
  value: string
  from: number
  to: number
  quote: string
}

const numeric = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
const boolean = /^(?:true|false)$/i
const plain = /^[\p{L}\p{N}_][\p{L}\p{N}_ .\/-]*$/u
const control = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/

// Only edit isolated top-level scalars. Keep comments, other fields and line
// endings in the original string, even when the file mixes LF and CRLF.
export function editableProperties(text: string): Field[] {
  const opening = text.match(/^\uFEFF?---[ \t]*(?:\r\n?|\n)/)
  if (!opening) return []
  const fields: Field[] = []
  const seen = new Set<string>()
  let pending: Field | undefined
  for (const match of text.slice(opening[0].length).matchAll(/[^\r\n]+/g)) {
    const line = match[0]
    if (/^\s*(?:#|$)/.test(line)) continue
    if (/^\s/.test(line) || /^-(?:\s|$)/.test(line)) {
      pending = undefined
      // Indented flow values can continue at column zero. Do not attempt
      // to classify subsequent lines inside an ambiguous collection.
      if (/[\[{]\s*$/.test(line)) return []
      continue
    }
    if (pending) fields.push(pending)
    pending = undefined
    if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) return fields
    const pair = line.match(/^([\p{L}_][\p{L}\p{N}_-]*):([ \t]*)(.*)$/u)
    if (!pair || seen.has(pair[1])) return []
    const [, key, spaces, tail] = pair
    seen.add(key)
    if (!tail || tail.startsWith('#')) continue
    if (!spaces) return []
    const quote = /^['"]/.test(tail) ? tail[0] : ''
    let raw: string
    let value: string
    if (quote) {
      const literal = tail.match(/^(?:'(?:[^']|'')*'|"(?:[^"\\]|\\.)*")(?=\s+#|\s*$)/)
      if (!literal) return []
      raw = literal[0]
      try { value = quote === "'" ? raw.slice(1,-1).replaceAll("''","'") : JSON.parse(raw) }
      catch { continue }
    } else {
      raw = tail.split(/\s+#/,1)[0].trimEnd()
      if (/^[\[{]/.test(raw) && !/[\]}]$/.test(raw)) return []
      if ((!plain.test(raw) && !numeric.test(raw)) || /^(?:null|yes|no|on|off)$/i.test(raw)) continue
      value = raw
    }
    if (control.test(value)) continue
    const from = opening[0].length + match.index + line.length - tail.length
    pending = {key,value,from,to:from + raw.length,quote}
  }
  return []
}

export function changeProperties(text: string, edits: ReadonlyMap<string,string>) {
  let result = text
  for (const field of editableProperties(text).reverse()) {
    const value = edits.get(field.key)
    if (value === undefined || value === field.value) continue
    if (control.test(value)) throw new Error('Use Source to edit multiline values.')
    let raw = JSON.stringify(value)
    if (field.quote === "'") raw = "'" + value.replaceAll("'", "''") + "'"
    else if (!field.quote) {
      if (numeric.test(field.value)) {
        if (!numeric.test(value)) throw new Error(field.key + ' requires a number.')
        raw = value
      } else if (boolean.test(field.value)) {
        if (!boolean.test(value)) throw new Error(field.key + ' requires true or false.')
        raw = value
      } else if (/^[a-zA-Z][\w .\/-]*$/.test(value) && !/^(?:true|false|null|yes|no|on|off)$/i.test(value) && value === value.trim()) raw = value
    }
    result = result.slice(0,field.from) + raw + result.slice(field.to)
  }
  return result
}
