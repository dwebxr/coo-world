// The changelog comment at the top of a script the AI made: what was asked for, one entry a request.
//
//   /**
//    * changelog:
//    * - create: a clock
//    *   with red hands
//    * - edit: make it spin
//    */
//
// An entry has the text of a builder's request. Its further lines are indented under the first, which tells them from
// the next entry. An edit or a fix reads the entries from the script and writes them all again.

const LINE_END = /\r\n|[\n\r\u2028\u2029]/
// a comment, from where the last one ended
const COMMENT = /\s*(\/\/.*|\/\*[\s\S]*?\*\/)/y
// a comment whose first line is `changelog:`: what that line begins with (` * `), and the lines below it
const CHANGELOG = /^\/\*\*\s*?[\n\r\u2028\u2029]([ \t]*\* )changelog:[ \t]*[\n\r\u2028\u2029]([\s\S]*)\*\/$/
const REQUEST = /^(?:create|edit):/

// The changelog is one of the comments the script begins with. Nothing below the first code is looked at: text there
// may be part of a string.
// -> { entries, rest }: its entries, and the script without it. No entries, and the script, when there is none
function takeChangelog(code) {
  COMMENT.lastIndex = 0
  for (let match; (match = COMMENT.exec(code)); ) {
    const [, start, body] = match[1].match(CHANGELOG) ?? []
    const entries = start && readEntries(start, body)
    if (!entries) continue
    const end = COMMENT.lastIndex
    return { entries, rest: code.slice(0, end - match[1].length) + code.slice(end).trimStart() }
  }
  return { entries: [], rest: code }
}

// The entries in the lines below `changelog:`, or null when it is a builder's own comment: something else comes first,
// or none is a request. (One without anything is what a fix of a script without a changelog writes.)
function readEntries(start, body) {
  const entries = []
  let requests = 0
  for (const line of body.split(LINE_END)) {
    const entry = line.startsWith(`${start}- `) ? line.slice(start.length + 2) : ''
    const request = REQUEST.test(entry)
    // (above the first request, older versions could write lines of another comment as entries)
    if (request || (entry && !requests)) {
      entries.push([entry])
      if (request) requests++
    } else if (!entries.length) {
      if (line.trim()) return null
    } else if (line.startsWith(`${start}  `)) entries.at(-1).push(line.slice(start.length + 2))
    // (and further lines as they were asked)
    else entries.at(-1).push(line === start.trimEnd() ? '' : line)
  }
  if (entries.length && !requests) return null
  return entries.map(lines => lines.join('\n').trim()).filter(Boolean)
}

// Where the first code of a script is: past the comments it begins with
export function codeStart(code) {
  let end = 0
  COMMENT.lastIndex = 0
  while (COMMENT.test(code)) end = COMMENT.lastIndex
  return code.length - code.slice(end).trimStart().length
}

export function readChangelog(code) {
  return takeChangelog(code).entries
}

// The code with these entries as its changelog, in place of the one it has
export function writeChangelog(code, entries) {
  const lines = entries.flatMap(entry => {
    const [first, ...further] = entry.trim().split(LINE_END).map(commentText)
    return [` * - ${first}`, ...further.map(line => (line ? ` *   ${line}` : ' *'))]
  })
  return `/**\n * changelog:\n${lines.map(line => `${line}\n`).join('')} */\n\n${takeChangelog(code).rest.trimStart()}`
}

// A line as it may stand in the comment. `*/` would end the comment. The others make the script sandbox (SES) refuse
// the whole script: it looks for them in the text, comments included.
function commentText(line) {
  return line
    .trimEnd()
    .replaceAll('*/', '* /')
    .replaceAll('<!--', '< !--')
    .replaceAll('-->', '-- >')
    .replace(/(^|[^.]|\.\.\.)\bimport(?=\s*(?:\(|\/[/*]))/g, '$1import_')
    .replace(/(^|[^.])\beval(?=\s*\()/g, '$1eval_')
}
