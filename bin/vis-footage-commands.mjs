/** `vis footage <command>`. Kept beside vis.mjs so the footage lane does not grow the main file. */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { loadConfig, openVisDatabase } from '../core/vis-core.mjs'
import { loadFootage, normalizeChannel, recordCheck, recordConsent } from '../core/vis-footage-consent.mjs'
import { buildFootageTemplate, findFootage, importFootage, loadVocabulary, usableFootage } from '../core/vis-footage.mjs'
import { hashFile } from '../core/vis-file-hash.mjs'

const HELP = `vis footage <command>
  template <folder> [--output file]   Empty records for photos and videos that have no description yet
  import <file> [--check]             Check and store descriptions. Never sets consent. --check stores nothing
  find "<words>" [--limit n] [--channel name]
                                      Search in German or English. --channel keeps only files usable there
  usable --channel <name>             Files that may be used on one channel. --why lists the rest with reasons
  consent <file or sha256> --status granted|refused|withdrawn --by "<name>" [--channel a --channel b] [--evidence "<where>"]
                                      A person records consent. Granting asks for confirmation at a terminal
  check <file or sha256> --by "<name>"
                                      A person confirms people, plates and address were looked at
Options: --root <path>, --json, --vocabulary <file>
Describing files: docs/FOOTAGE.md`

const VALUES = new Set(['--root', '-r', '--output', '-o', '--limit', '--channel', '--status', '--by', '--evidence', '--vocabulary'])
const SWITCHES = new Set(['--json', '--check', '--why', '--help'])

function parse(args) {
  const flags = {}, rest = []
  for (let i = 0; i < args.length; i++) {
    if (VALUES.has(args[i])) {
      const value = args[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${args[i]} needs a value`)
      ;(flags[args[i]] ||= []).push(value); i++
    } else if (SWITCHES.has(args[i])) flags[args[i]] = true
    else if (args[i].startsWith('--')) throw new Error(`Unknown option ${args[i]}`)
    else rest.push(args[i])
  }
  return { flags, rest, one: name => flags[name]?.at(-1) ?? null }
}

/** Typed at a real terminal. A pipe, a scheduled job or an agent's plain shell cannot answer it. */
async function confirm(question, expected) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('A person must do this at a terminal. Nothing was changed.')
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await prompt.question(`${question}\nType "${expected}" to confirm: `)
  prompt.close()
  if (answer.trim() !== expected) throw new Error('Not confirmed. Nothing was changed.')
}

export async function runFootage(args, projectRoot) {
  const [command, ...tail] = args
  if (!command || command === 'help' || tail.includes('--help')) { console.log(HELP); return }
  const { flags, rest, one } = parse(tail)
  const root = path.resolve(one('--root') || one('-r') || projectRoot())
  const config = loadConfig(root)
  const json = value => console.log(JSON.stringify(value, null, 2))
  const db = openVisDatabase(root, config)
  try {
    if (command === 'template') {
      if (!rest[0]) throw new Error('Name a folder')
      const result = buildFootageTemplate(db, rest[0], config)
      const output = one('--output') || one('-o')
      // Warnings go to stderr, so a template piped from stdout stays valid JSON.
      if (result.unsupported.length) console.error(`${result.unsupported.length} files in a format VIS does not index, for example ${result.unsupported[0]}. Convert them first.`)
      for (const item of result.unreadable) console.error(`Could not read ${item.file}: ${item.error}`)
      if (!output) return json(result.records)
      if (fs.existsSync(output)) throw new Error(`${output} exists. Choose a new name so finished descriptions are not lost.`)
      fs.writeFileSync(output, `${JSON.stringify(result.records, null, 2)}\n`)
      console.log(`${result.records.length} new, ${result.already_described} already described, ${result.duplicates} duplicates`)
      return
    }
    if (command === 'import') {
      if (!rest[0]) throw new Error('Name a file')
      const result = importFootage(db, rest[0], { vocabulary: loadVocabulary(root, config, one('--vocabulary')), checkOnly: Boolean(flags['--check']) })
      if (result.errors.length) process.exitCode = 1
      if (flags['--json']) return json(result)
      if (result.errors.length) {
        console.error(`Nothing was stored. ${result.errors.length} records need a fix:`)
        for (const item of result.errors.slice(0, 20)) console.error(`  record ${item.record}${item.file ? ` (${item.file})` : ''}: ${item.problems.join('; ')}`)
        return
      }
      console.log(`${result.check_only ? 'Checked, nothing stored: ' : ''}${result.stored} new, ${result.changed} changed, ${result.unchanged} unchanged, ${result.not_described} not described yet`)
      if (result.consent_ignored) console.log(`${result.consent_ignored} records claimed consent or a check. That was ignored. Only a person can set it.`)
      if (result.needs_check_again) console.log(`${result.needs_check_again} records changed people, plates or address and need a person's check again.`)
      if (result.not_in_catalog) console.log(`${result.not_in_catalog} files are not in the catalog yet. Run vis scan --media-root <folder>.`)
      return
    }
    if (command === 'find') {
      if ((flags['--channel'] || []).length > 1) throw new Error('Name one channel with --channel')
      const channel = flags['--channel'] ? normalizeChannel(one('--channel')) : null
      const result = findFootage(db, rest.join(' '), { vocabulary: loadVocabulary(root, config, one('--vocabulary')), limit: one('--limit') || 5, channel })
      if (flags['--json']) return json(result)
      if (!result.results.length) console.log('Nothing found.')
      for (const item of result.results) {
        console.log(`${item.path || item.file || item.sha256}\n  ${item.description}\n  ${item.cleared_channels.length ? `may be used on: ${item.cleared_channels.join(', ')}` : `not usable: ${item.not_cleared_because}`}`)
      }
      return
    }
    if (command === 'usable') {
      if ((flags['--channel'] || []).length !== 1) throw new Error('Name one channel with --channel')
      const result = usableFootage(db, one('--channel'))
      if (flags['--json']) return json(flags['--why'] ? result : { channel: result.channel, usable: result.usable, blocked: result.blocked.length })
      console.log(`${result.usable.length} usable on ${result.channel}, ${result.blocked.length} not`)
      for (const item of result.usable) console.log(`${item.path}\n  ${item.description}`)
      if (flags['--why']) for (const item of result.blocked) console.log(`not usable: ${item.file || item.sha256}: ${item.reason}`)
      return
    }
    if (command === 'consent' || command === 'check') {
      if (rest.length !== 1) throw new Error('Name one file or sha256')
      const sha256 = /^[0-9a-f]{64}$/i.test(rest[0]) ? rest[0].toLowerCase() : hashFile(rest[0])
      const entry = loadFootage(db).get(sha256)
      if (!entry) throw new Error('No footage record for this file. Import its description first.')
      const by = one('--by')
      if (!by?.trim()) throw new Error('Name the person with --by')
      const label = `${entry.record.file || sha256}\n${entry.record.description}`
      if (command === 'check') {
        await confirm(`${label}\npeople: ${entry.record.people}, plates: ${entry.record.plates}, address: ${entry.record.address}\n${by} looked at the file and it may be shown.`, 'checked')
        return json(recordCheck(db, { sha256, checkedBy: by }))
      }
      const status = one('--status')
      const channels = (flags['--channel'] || []).flatMap(value => value.split(',')).map(normalizeChannel)
      // Refusing or withdrawing only closes a file, so it needs no confirmation.
      if (status === 'granted') await confirm(`${label}\n${by} grants use on: ${channels.join(', ') || 'no channel named'}\nevidence: ${one('--evidence') || 'none'}`, 'granted')
      return json(recordConsent(db, { sha256, status, channels, evidence: one('--evidence'), decidedBy: by }))
    }
    throw new Error(`Unknown footage command: ${command}\n${HELP}`)
  } finally { db.close() }
}
