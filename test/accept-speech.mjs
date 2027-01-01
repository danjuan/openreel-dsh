// Explicit live acceptance. Only OS-generated fixtures are eligible for upload.
import { execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { BlockList, isIP } from 'node:net'
import { transcribe, normalizeEndpoint } from '../src/host/caption-service.js'

export const prompts = {
  zh:['欢迎来到视频剪辑测试','今天是星期三','我们一起给视频添加字幕'],
  en:['Welcome to the video editing test','Today is Wednesday','We are adding subtitles to this video']
}

export function service() {
  const file = join(homedir(), '.dsh','openreel-caption-service.json')
  const address = normalizeEndpoint(JSON.parse(readFileSync(file,'utf8')).endpoint)
  const local = new BlockList()
  local.addSubnet('10.0.0.0',8)
  local.addSubnet('172.16.0.0',12)
  local.addSubnet('192.168.0.0',16)
  local.addSubnet('100.64.0.0',10)
  const host = new URL(address).hostname
  if (isIP(host)!==4 || !local.check(host)) throw new Error('An enabled intranet IPv4 service is required.')
  return address
}
const ffmpeg = args => execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y',...args],{maxBuffer:32*1024*1024})
export function synthesize(lang, lines = prompts[lang]) {
  const home = mkdtempSync(join(tmpdir(),'openreel-spoken-'))
  const silence = n => Buffer.alloc(Math.round(n*16000)*2)
  try {
    const clips = []
    for (const [i,line] of lines.entries()) {
      const name = join(home,i+'.aiff')
      execFileSync('say',['-v', lang==='zh'?'Tingting':'Samantha','-r','155','-o',name,line])
      const pcm = ffmpeg(['-i',name,'-ar','16000','-ac','1','-f','s16le','-'])
      if(pcm.length < 8000) throw new Error('Missing OS speech output')
      clips.push(pcm)
    }
    const chunks = [silence(0.4)], spans=[]
    for (const pcm of clips) {
      const start = chunks.reduce((n,c)=>n+c.length,0)/32000
      spans.push([start,start+pcm.length/32000])
      chunks.push(pcm,silence(0.85))
    }
    return { pcm:Buffer.concat(chunks), spans }
  } finally {rmSync(home,{recursive:true,force:true})}
}
export function render(pcm, file) {
  execFileSync('ffmpeg',['-loglevel','error','-y','-f','s16le','-ar','16000','-ac','1','-i','pipe:0',
    '-f','lavfi','-i','color=c=teal:size=480x270:rate=30','-map','1:v','-map','0:a','-shortest',
    '-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',file],{input:pcm})
}
// Both written forms of the fixed Mandarin prompt are valid transcripts.
// Keep the exact simplified score visible separately from script equivalence.
const traditional = ['歡迎來到視頻剪輯測試','今天是星期三','我們一起給視頻添加字幕']
export function quality(lang,raw,ref = prompts[lang].join(' ')) {
  const clean = s=>[...s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')]
  const a=clean(ref), b=clean(raw)
  let row=Array.from({length:b.length+1},(_,i)=>i)
  for(let i=0;i<a.length;i++){
    const next = [i+1]
    for(let j=0;j<b.length;j++) next.push(Math.min(row[j+1]+1,next[j]+1,row[j]+Number(a[i]!==b[j])))
    row=next
  }
  const matchedScript = row.at(-1)===0 ? 'exact' :
    lang==='zh' && b.join('')===clean(traditional.join('')).join('') ? 'traditional' : null
  return { expected:a.length, recognized:b.length, edits:row.at(-1), charErrorRate:row.at(-1)/a.length, matchedScript }
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  if(!process.argv.includes('--live')) throw new Error('Use --live for intranet testing with synthetic speech.')
  const dir=resolve(process.env.OPENREEL_PACKAGE_RESULTS || 'output/acceptance','speech')
  mkdirSync(dir,{recursive:true})
  const endpoint=service()
  const summary=[]
  for(const lang of ['zh','en']){
    const {pcm,spans}=synthesize(lang)
    const file=join(dir,lang+'.flac')
    execFileSync('ffmpeg',['-loglevel','error','-y','-f','s16le','-ar','16000','-ac','1','-i','pipe:0','-sample_fmt','s16',file],{input:pcm})
    const data=readFileSync(file)
    for(const hint of [lang,'auto']){
      const info={lang,hint,duration:pcm.length/32000,spans}
      const start=Date.now()
      try {
        const {cues,srt}=await transcribe(endpoint,data,hint,AbortSignal.timeout(90000))
        const score=quality(lang,cues.map(c=>c.text).join(' '))
        const ordered=cues.every((c,i)=>!i||c.startTime>=cues[i-1].startTime)
        Object.assign(info,{ms:Date.now()-start,cues:cues.length,ordered,score,intervals:cues.map(c=>[c.startTime,c.endTime])})
        writeFileSync(join(dir,lang+'-'+hint+'.srt'),srt)
        if(!ordered||!score.matchedScript) process.exitCode=1
      }catch(e){info.failure=e.code??e.name;process.exitCode=1}
      console.log(JSON.stringify(info))
      summary.push(info)
      writeFileSync(join(dir,'results.json'),JSON.stringify(summary,null,2)+'\n')
    }
  }
}
