/**
 * Builds records.json: 30 hand-written answers (questions.mjs) and 7 near misses for each.
 * A near miss differs from the answer in one thing the question asks for.
 * Imports nothing from core/, so the generator and the search cannot share a mistake.
 * Run: node tests/fixtures/footage/build-records.mjs
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { QUESTIONS } from './questions.mjs'

const WORK = {
  carport: ['Carport', 'carport'], solar_carport: ['Solarcarport', 'solar carport'], parking_canopy: ['Parkplatzdach', 'parking canopy'],
  terrace_roof: ['Terrassendach', 'patio roof'], roof_pv: ['Photovoltaikanlage auf dem Dach', 'rooftop solar array'], facade_pv: ['Solarfassade', 'solar facade'],
  substructure: ['Unterkonstruktion', 'mounting frame'], foundation: ['Fundament', 'foundation'], wallbox: ['Wallbox', 'wall charger'],
  battery_storage: ['Batteriespeicher', 'battery unit'], inverter: ['Wechselrichter', 'inverter'], green_roof: ['Gründach', 'green roof'],
  fence: ['Zaun', 'fence'], cabling: ['Verkabelung', 'wiring'], ground_mount: ['Solarpark', 'solar park'],
}
const PHRASES = {
  stage: {
    before: ['Zustand vor Beginn der Arbeiten.', 'State before work began.'], during: ['Die Montage läuft noch.', 'Installation is still in progress.'],
    after: ['Die Anlage ist fertiggestellt.', 'The job is completed.'], detail: ['Aus nächster Nähe aufgenommen.', 'Shot from very close.'],
    team: ['Die Belegschaft posiert gemeinsam.', 'The staff pose together.'],
  },
  light: {
    evening: ['Aufgenommen bei Sonnenuntergang.', 'Taken at sunset.'], morning: ['Frühes Morgenlicht.', 'Early morning light.'], noon: ['Pralle Mittagssonne.', 'Harsh midday sun.'],
    night: ['Es ist Nacht.', 'It is night.'], overcast: ['Der Himmel ist bedeckt.', 'The sky is cloudy.'], rain: ['Es regnet.', 'It is raining.'], snow: ['Alles ist verschneit.', 'Snow covers everything.'],
  },
  place: {
    supermarket: ['Standort ist ein Supermarkt.', 'The site is a supermarket.'], company: ['Auf einem Firmengelände.', 'On company premises.'], farm: ['Auf einem Bauernhof.', 'On a farm.'],
    house: ['Bei einem Einfamilienhaus.', 'At a detached house.'], basement: ['Im Keller.', 'In a basement.'], school: ['An einer Schule.', 'At a school.'],
    factory: ['An einer Fabrikhalle.', 'At a factory building.'], garage: ['In einer Garage.', 'In a garage.'],
  },
  feature: {
    steel: ['Stahlträger sind sichtbar.', 'Steel beams are visible.'], glass: ['Mit Glaseindeckung.', 'With a glass covering.'], crane: ['Ein Kran ist im Einsatz.', 'A crane is at work.'],
    concrete: ['Frischer Beton wird gegossen.', 'Fresh concrete is poured.'], charging: ['Ein Elektroauto wird geladen.', 'An electric vehicle is charging.'], van: ['Ein Transporter steht im Bild.', 'A van is in the picture.'],
    shed: ['Mit angebautem Schuppen.', 'With an attached shed.'], screw: ['Erdschrauben liegen bereit.', 'Ground screws lie ready.'], empty: ['Die Fläche ist leer.', 'The area is empty.'],
    clamp: ['Klemmen halten die Module.', 'Clamps hold the modules.'], led: ['LED-Leuchten sind eingeschaltet.', 'LED lamps are switched on.'], scaffold: ['Ein Gerüst steht davor.', 'Scaffolding stands in front.'],
    plug: ['Der Stecker ist zu sehen.', 'The plug can be seen.'], flowers: ['Blumen blühen.', 'Flowers are in bloom.'], timber: ['Aus Holz gebaut.', 'Built from wood.'],
  },
  angle: { drone: ['Mit der Drohne gefilmt.', 'Captured by drone.'], ground: ['Vom Boden aus gesehen.', 'Seen from ground level.'], timelapse: ['Als Zeitraffer.', 'As a time-lapse.'] },
}
const VALUES = {
  work: Object.keys(WORK), stage: Object.keys(PHRASES.stage), light: Object.keys(PHRASES.light), place: Object.keys(PHRASES.place),
  feature: Object.keys(PHRASES.feature), angle: Object.keys(PHRASES.angle), media: ['image', 'video'],
  people: ['yes', 'no', 'unknown'], plates: ['yes', 'no', 'unknown'], vertical: [true, false, null],
}

function random(seed) {
  let a = seed
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
export const satisfies = (truth, wants) => Object.entries(wants).every(([key, value]) => truth[key] === value)

export function buildRecords(seed = 20261226) {
  const next = random(seed)
  const pick = list => list[Math.floor(next() * list.length)]
  const rows = []
  const roll = () => Object.fromEntries(Object.entries(VALUES).map(([key, list]) => [key, pick(list)]))
  const add = (question, truth, text, shows, language) => {
    const n = rows.length + 1
    const id = String(n).padStart(4, '0')
    const video = truth.media === 'video'
    const tall = truth.vertical === true && next() < 0.5
    const folder = next() < 0.5 ? `Auftrag ${1 + (n % 40)} ${WORK[truth.work][0]}` : `2026-${String(1 + (n % 9)).padStart(2, '0')} Handy`
    rows.push({
      file: `${folder}/IMG_${id}.${video ? 'mp4' : 'jpg'}`, answers: question, truth,
      record: {
        schema: 'footage.v1', sha256: crypto.createHash('sha256').update(`musterbetrieb-${id}`).digest('hex'), media: truth.media,
        width: tall ? 2160 : 3840, height: tall ? 3840 : 2160, duration_s: video ? 5 + (n % 50) : null, captured_on: null,
        work_type: truth.work, stage: truth.stage, description: text, shows, vertical_ok: truth.vertical,
        people: truth.people, plates: truth.plates, address: pick(['no', 'unknown']),
        described_by: { tool: 'fixture', model: null, date: '2026-12-26', language },
        consent: { status: 'unknown', evidence: null, channels: [] },
      },
    })
  }
  QUESTIONS.forEach((question, index) => {
    let truth
    do { truth = { ...roll(), ...question.wants } }
    while (QUESTIONS.some((other, i) => i !== index && satisfies(truth, other.wants)))
    // The hand-written text only states what was asked, so the rest stays out of the truth.
    for (const key of ['stage', 'light', 'place', 'feature', 'angle']) if (!(key in question.wants)) truth[key] = key === 'stage' ? 'unknown' : null
    add(index, truth, question.text, question.shows, /[äöüß]|\b(der|die|einer|eines|auf|im)\b/i.test(question.text) ? 'de' : 'en')
    const keys = Object.keys(question.wants)
    for (let i = 0; i < 7; i++) {
      const changed = keys[i % keys.length]
      let miss
      do { miss = { ...roll(), ...question.wants, [changed]: pick(VALUES[changed]) } }
      while (QUESTIONS.some(other => satisfies(miss, other.wants)))
      const lang = next() < 0.5 ? 0 : 1
      const said = Object.keys(PHRASES).filter(key => key in question.wants ? next() < 0.9 : next() < 0.4)
      const subject = lang === 0 ? `Zu sehen: ${WORK[miss.work][0]}.` : `Shows a ${WORK[miss.work][1]}.`
      const shows = [WORK[miss.work][lang]]
      add(null, miss, [subject, ...said.map(key => PHRASES[key][miss[key]][lang])].join(' '), shows, lang ? 'en' : 'de')
    }
  })
  return rows
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = buildRecords()
  fs.writeFileSync(new URL('./records.json', import.meta.url), `[\n${rows.map(row => JSON.stringify(row)).join(',\n')}\n]\n`)
  console.log(`${rows.length} records`)
}
