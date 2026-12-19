import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {creativeTools,resolveBrief} from '../core/creative-brief.mjs'
const digest=b=>createHash('sha256').update(b).digest('hex')
test('seven read-only tools bind only a matching edition',async t=>{
  const root=await mkdtemp(join(tmpdir(),'brief-'))
  t.after(()=>rm(root,{recursive:true}))
  const sha256=digest('example')
  const book={schema:'vis-brief/1',excluded:[],brands:[{id:'brand',fonts:['font']}],
    characters:[{id:'actor',state:'reference-approved',renditions:[{id:'3d',state:'reference-approved',assets:['sheet'],brands:['brand'],families:['cast']}]}],
    assets:[{id:'sheet',use:'internal-reference',version:'1',path:'image',sha256}],
    families:[{id:'cast',templates:[{channel:'hero',layout:'scene'}]}]}
  const env={VIS_BRIEF_EXPORT:join(root,'brief'),VIS_BRIEF_ROOT:root,VIS_BRIEF_SHA256:digest(JSON.stringify(book))}
  await writeFile(env.VIS_BRIEF_EXPORT,JSON.stringify(book))
  await writeFile(join(root,'image'),'example')
  const q={identity:'actor',rendition:'3d',brand:'brand',font:'font',action:'build',channel:'hero',family:'cast',references:[sha256],asset:'sheet',sha256}
  assert.equal(creativeTools.length,7)
  for(const tool of creativeTools){
    const r=await resolveBrief(tool.name,q,env)
    assert.equal(r.status,'resolved')
    assert.equal(r.publish_authorized,false)
  }
  for(const patch of [{identity:'alias'},{font:'other'},{references:[]},{channel:'poster'},{family:'other'},{rendition:'anime'},{action:''}])
    assert.equal((await resolveBrief('validate_creative_brief',{...q,...patch},env)).status,'blocked')
  await writeFile(join(root,'image'),'different')
  assert.equal((await resolveBrief('resolve_character_references',q,env)).status,'blocked')
  assert.equal((await resolveBrief('resolve_brand',q,{...env,VIS_BRIEF_SHA256:''})).status,'blocked')
})
