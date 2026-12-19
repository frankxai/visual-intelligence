// Only the host selects the reviewed export and source mount. No network or writes.
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'

const ops = {
  resolve_brand: ['brand'],
  resolve_character: ['identity'],
  resolve_character_references: ['identity','rendition'],
  resolve_visual_family: ['family'],
  resolve_composition_template: ['family','channel'],
  retrieve_approved_asset: ['identity','rendition','asset','sha256'],
  validate_creative_brief: ['brand','identity','rendition','family','channel','font','action','references'],
}
const fields = [...new Set(Object.values(ops).flat())]
export const creativeTools = Object.entries(ops).map(([name,required]) => ({
  name, description: 'Read '+name+' from the pinned VIS review export. Internal reference use only.',
  inputSchema:{ type:'object', additionalProperties:false, required, properties:Object.fromEntries(
    fields.map(k=>[k,k==='references'?{type:'array',items:{type:'string'}}:{type:'string',minLength:1}])
  )},
}))
const hash = data => createHash('sha256').update(data).digest('hex')
const stop = reason => ({ status:'blocked', reason, publish_authorized:false })
const ok = data => ({ status:'resolved', data, publish_authorized:false })
function one(rows,id) {
  const match=rows.filter(x=>x.id===id)
  if(match.length!==1) throw Error()
  return match[0]
}
export async function resolveBrief(op,q,env=process.env) {
  try {
    if(!Object.hasOwn(ops,op)||ops[op].some(k=>k==='references'?!Array.isArray(q[k]):typeof q[k]!=='string'||!q[k].trim())) return stop('missing_input')
    if(!isAbsolute(env.VIS_BRIEF_EXPORT)) return stop('mount')
    const bytes=await readFile(env.VIS_BRIEF_EXPORT)
    if(hash(bytes)!==env.VIS_BRIEF_SHA256) return stop('unverified_export')
    const d=JSON.parse(bytes)
    if(d.schema!=='vis-brief/1') return stop('schema')
    if(op==='resolve_brand') return ok(one(d.brands,q.brand))
    if(op==='resolve_visual_family') return ok(one(d.families,q.family))
    if(op==='resolve_composition_template') {
      const matches=one(d.families,q.family).templates.filter(t=>t.channel===q.channel)
      return matches.length===1 ? ok(matches[0]) : stop('template')
    }
    const c=one(d.characters,q.identity)
    if(op==='resolve_character') return ok({id:c.id,state:c.state,renditions:c.renditions.map(r=>r.id)})
    if(c.state!=='reference-approved') return stop('identity')
    const r=one(c.renditions,q.rendition)
    if(r.state!=='reference-approved'||!r.assets.length||new Set(r.assets).size!==r.assets.length) return stop('rendition')
    const root=await realpath(env.VIS_BRIEF_ROOT)
    const refs=[]
    for(const id of r.assets) {
      const a=one(d.assets,id)
      if(a.use!=='internal-reference'||!a.version||!a.path||!a.sha256||d.excluded.includes(a.sha256)) return stop('reference')
      const file=await realpath(join(root,a.path))
      const rel=relative(root,file)
      if(!rel||isAbsolute(rel)||rel.split(sep).includes('..')||hash(await readFile(file))!==a.sha256) return stop('digest')
      refs.push({id,version:a.version,sha256:a.sha256,locator:'sha256:'+a.sha256})
    }
    if(op==='retrieve_approved_asset'){
      const hit=one(refs,q.asset)
      return hit.sha256===q.sha256?ok(hit):stop('pin')
    }
    if(op==='resolve_character_references') return ok(refs)
    const b=one(d.brands,q.brand)
    const family=one(d.families,q.family)
    if(!r.brands.includes(b.id)||!r.families.includes(family.id)||!b.fonts.includes(q.font)||
       family.templates.filter(t=>t.channel===q.channel).length!==1||
       JSON.stringify(q.references)!==JSON.stringify(refs.map(v=>v.sha256))) return stop('brief_mismatch')
    return ok({binding:refs,scope:'local-preflight-only',requires:['scene review','provider permission','independent visual review']})
  } catch { return stop('unresolved') }
}
export const creativeHandlers=Object.fromEntries(creativeTools.map(t=>[t.name,q=>resolveBrief(t.name,q)]))
