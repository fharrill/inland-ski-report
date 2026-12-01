// Scrapes resort-reported snow depths into snow-report.json.
// Run by .github/workflows/snow-report.yml; the page reads the JSON from its own site, so the
// browser never has to fetch resort sites directly (they don't allow cross-site requests).
//
//   node scripts/snow-report.mjs                    fetch live pages, write snow-report.json
//   node scripts/snow-report.mjs --fixtures DIR [--out FILE]
//        parse saved pages DIR/<id>.html instead of fetching; print, and write FILE if given
//
// Resorts not listed here (Jackson Hole, Schweitzer, Echo Valley, Leavenworth) don't publish depths
// in a page a script can read: theirs load through private feeds or sit behind a bot check.
import {readFile,writeFile} from 'node:fs/promises';

const OUT='snow-report.json';
const UA='Mozilla/5.0 (compatible; snow-report-bot/1.0)';

/* ---------- text helpers ---------- */
const ENT={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',rsquo:"'",lsquo:"'",rdquo:'"',ldquo:'"',Prime:'"',prime:"'",deg:'°'};
const decode=s=>s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi,(m,e)=>e[0]==='#'?String.fromCodePoint(e[1]==='x'||e[1]==='X'?parseInt(e.slice(2),16):+e.slice(1)):(ENT[e]??m));
function text(html){
  return decode(html.replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' '))
    .replace(/\\n/g,' ').replace(/[″“”]/g,'"').replace(/\s+/g,' ');
}
/* "18", "<18\"", "12.5 in.", "N/A", "" -> {in, text} or null */
function depth(raw){
  if(raw==null) return null;
  const s=String(raw).trim(), m=s.match(/^([<>~]?)\s*(\d+(?:\.\d+)?)/);
  if(!m) return null;
  const v=+m[2]; if(!(v>=0&&v<=400)) return null;
  return {in:v,text:(m[1]||'')+m[2]+'"'};
}
const pick=(t,re,i=1)=>{const m=t.match(re);return m?m[i]:null;};

/* ---------- per-resort parsers: (html, text) -> {base, summit, new24, updated, closed} ---------- */
const AREAS={
  mtspokane:{url:'https://www.mtspokane.com/conditions',parse:(h,t)=>({
    base:pick(t,/Base Depth\s+(\S+)/i), summit:pick(t,/Summit Depth\s+(\S+)/i),
    new24:pick(t,/New Snow in Last 24 Hours\s+(\S+)/i)})},
  '49n':{url:'https://ski49n.com/mountain-info/expanded-conditions',parse:(h,t)=>({
    base:pick(t,/New Snow Base\b.*?Snow Depth\s*([<>]?\d+(?:\.\d+)?)?\s*"/i),
    summit:pick(t,/\bSummit 12 Hours\b.*?Snow Depth\s*([<>]?\d+(?:\.\d+)?)?\s*"/i),
    new24:pick(t,/New Snow Base 12 Hours \S+ 24 Hours\s+(\S+)/i),
    updated:pick(t,/Last updated:\s*(\d+\/\d+\/\d+ at \d+:\d+\s*[ap]m)/i)})},
  bluewood:{url:'https://bluewood.com/conditions',parse:(h,t)=>({
    base:pick(t,/Base report\b.*?Snow depth\s+(\S+)\s*in/i), summit:pick(t,/Summit report\b.*?Snow depth\s+(\S+)\s*in/i),
    new24:pick(t,/Base report\b.*?24-hour snow\s+(\S+)\s*in/i),
    updated:pick(t,/Last updated\s+([A-Z][a-z]+ \d+, \d{4}(?: \([^)]*\))?)/)})},
  loup:{url:'https://skitheloup.org/mountain/conditions-weather/',parse:(h,t)=>{
    const d=t.match(/Base Snow Top Snow Season Snowfall\s+(\S+)\s+(\S+)/i), n=t.match(/48-Hour Snowfall\s+\S+\s+(\S+)/i);
    return {base:d&&d[1], summit:d&&d[2], new24:n&&n[1], updated:pick(t,/As of (\d+\/\d+\/\d+)/i)};}},
  mission:{url:'https://www.missionridge.com/mountain-report/',parse:(h,t)=>{
    // table columns are Summit, Midway, Base
    const d=t.match(/Base Depth\s+(\S+)\s+(\S+)\s+(\S+)/i), n=t.match(/24 hr snow\s+(\S+)\s+(\S+)\s+(\S+)/i);
    return {summit:d&&d[1], base:d&&d[3], new24:n&&n[1], updated:pick(t,/Last updated:\s*([\d:]+, \d{4}-\d\d-\d\d)/i)};}},
  silver:{url:'https://silvermt.com/snow-report/',parse:(h,t)=>{
    const tile=label=>{const m=h.match(new RegExp('stat-tile__value">([^<]*)<(?:(?!stat-tile__value)[\\s\\S])*?stat-tile__label">\\s*'+label+'\\s*<','i'));return m&&m[1];};
    return {base:pick(t,/Snow Report 24hr: \S+ in\. Base:\s*(\S+)\s*in/i), summit:tile('Summit Snow Depth'), new24:tile('Last 24 Hours')};}},
  lookout:{url:'https://skilookout.com/snow-report/',parse:(h,t)=>{
    const f=k=>pick(h,new RegExp('\\b'+k+'\\|([^|]*)\\|'));
    return {base:f('surface_depth_base'), summit:f('surface_depth_summit'), new24:pick(t,/Summit 24h Snow:\s*(\S+)/i), updated:f('lastupdated')};}},
  snowking:{url:'https://snowkingmountain.com/mountain/conditions/',parse:(h,t)=>{
    const d=t.match(/(\S+)"\s*BASE\s+(\S+)"\s*THE SUMMIT\s+(\S+)"\s*New Snow in 24/);
    return {base:d&&d[1], summit:d&&d[2], new24:d&&d[3]};}},
  targhee:{url:'https://www.grandtarghee.com/mountain/reports-hours/mountain-report',parse:(h,t)=>({
    // Targhee reports one settled depth, measured mid-mountain, as "base depth"
    base:pick(t,/Base Depth\s+(\S+)"/i), new24:pick(t,/24 ?HR\s+(\S+)"/i),
    updated:pick(t,/Current snapshot:\s*([\d:]+\s*[ap]m\s*M[SD]T)/i)})},
};

async function fetchHtml(url,tries=2){
  try{ return await fetchOnce(url); }
  catch(e){ if(tries<=1) throw e; await new Promise(r=>setTimeout(r,5000)); return fetchHtml(url,tries-1); }
}
async function fetchOnce(url){
  const r=await fetch(url,{headers:{'User-Agent':UA,Accept:'text/html'},redirect:'follow',signal:AbortSignal.timeout(25000)});
  if(!r.ok) throw new Error('HTTP '+r.status);
  return r.text();
}
function parseArea(id,html){
  const t=text(html), raw=AREAS[id].parse(html,t)||{};
  const out={base:depth(raw.base), summit:depth(raw.summit), new24:depth(raw.new24),
    updated:raw.updated?String(raw.updated).trim():null, closed:/closed for the season/i.test(t)||undefined};
  out.found=!!(out.base||out.summit);
  return out;
}

const arg=k=>process.argv.includes(k)?process.argv[process.argv.indexOf(k)+1]:null;
const fixDir=process.argv.includes('--fixtures')?process.argv[process.argv.indexOf('--fixtures')+1]:null;
let prev={}; if(!fixDir){ try{prev=JSON.parse(await readFile(OUT,'utf8')).areas||{};}catch{} }
const now=new Date().toISOString(), areas={};
for(const [id,a] of Object.entries(AREAS)){
  try{
    const html=fixDir?await readFile(`${fixDir}/${id}.html`,'utf8'):await fetchHtml(a.url);
    areas[id]={...parseArea(id,html),source:a.url};
  }catch(e){
    // keep the last good reading, marked with when it was last read successfully
    areas[id]=prev[id]?{...prev[id],error:String(e.message||e)}:{found:false,source:a.url,error:String(e.message||e)};
  }
  console.log(id.padEnd(10),areas[id].error?'ERROR '+areas[id].error:'',
    'base',areas[id].base?.text??'-','summit',areas[id].summit?.text??'-','24h',areas[id].new24?.text??'-','|',areas[id].updated??'');
}
// only rewrite the file (and so only commit) when a reading changed
if(fixDir){ if(arg('--out')) await writeFile(arg('--out'),JSON.stringify({generated:now,areas},null,1)+'\n'); }
else{
  if(JSON.stringify(areas)===JSON.stringify(prev)) console.log('No change.');
  else await writeFile(OUT,JSON.stringify({generated:now,areas},null,1)+'\n');
}
