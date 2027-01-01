// Re-run the offline packaged-editor checks in temporary DSH/Chrome profiles.
// This never invokes the opt-in live model or the configured caption service.
import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, digest, inspectArchive } from './harness-package.mjs'

const root = fileURLToPath(new URL('../',import.meta.url))
const output = resolve(root,process.env.OPENREEL_PACKAGE_RESULTS || 'output/acceptance')
const dir = resolve(root,process.env.OPENREEL_PACKAGE || 'dist')
const [tar,previous] = process.argv.slice(2)
assert.ok(tar && previous,'Pass the .tgz path and a read-only previous plugin directory.')
const archive=inspectArchive(resolve(tar))
assert.equal(describe(dir).tree,archive.tree,'OPENREEL_PACKAGE must match the archive')
assert.equal(describe(resolve(root,'dist')).tree,archive.tree,'Rebuild and pack dist first')
assert.ok(process.env.DSH_RUNTIME_ROOT,'Provide the unpacked Harness runtime.')
const env={...process.env,OPENREEL_PACKAGE:dir,OPENREEL_ACCEPT_DIR:resolve(output,'final'),
  OPENREEL_TEST_ARTIFACTS:resolve(output,'export')}
mkdirSync(env.OPENREEL_TEST_ARTIFACTS,{recursive:true})
const proof=resolve(output,'package-proof.json')
writeFileSync(proof,JSON.stringify({status:'incomplete'}))
async function run(log,...args){
  console.log('Running',args[0])
  const path=resolve(output,log+'.log')
  try {
    const runEnv=log==='ore-manual'?{...env,OPENREEL_ACCEPT_DIR:output}:env
    const {stdout,stderr}=await promisify(execFile)(process.execPath,args,{env:runEnv,cwd:root,maxBuffer:32*1024*1024})
    writeFileSync(path,stdout+stderr)
  } catch(error) {
    writeFileSync(path,(error.stdout||'')+(error.stderr||''))
    throw error
  }
}
// Separate browser profiles, ports and artifact paths. Finish every lane
// before reporting errors so a retry never races a still-running test.
const failures=[]
const lane=async tests=>{
  for(const args of tests)await run(...args).catch(error=>failures.push(error))
}
await Promise.all([
  lane([['ore-mcp-transport','--test','--test-reporter=tap','test/mcp-transport.mjs'],
    ['ore-mcp','test/accept-mcp.mjs',archive.file]]),
  lane([['ore-f-inspector','test/accept-inspector.mjs'],['ore-ripple-transitions','test/accept-ripple-transitions.mjs']]),
  lane([['ore-f-timeline','test/accept-timeline.mjs'],['ore-f-extra','test/accept-extra.mjs'],
    ['ore-audio-sync','test/accept-audio-sync.mjs'],['ore-ripple-resume','test/accept-ripple-resume.mjs']]),
  lane([['ore-runtime','--test','test/host-runtime.mjs'],['ore-webgl','test/webgl-browser.mjs'],
    ['ore-desktop','test/upgrade-desktop.mjs',dir],['harness','test/harness-browser.mjs'],
    ['ore-manual','test/accept-manual.mjs',archive.file],['upgrade','test/upgrade-browser.mjs',resolve(previous),dir],
    ['ore-f-render','test/accept-render.mjs']])
])
if(failures.length)throw new AggregateError(failures,'Package acceptance failed')
assert.equal(describe(dir).tree,archive.tree)
writeFileSync(proof,JSON.stringify({...archive,file:relative(root,archive.file),
  client:digest(readFileSync(resolve(dir,'client.js')))},null,2)+'\n')
console.log('Verified',archive.hash)
