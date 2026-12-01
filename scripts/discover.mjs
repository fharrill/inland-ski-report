// Temporary: fetch each resort's homepage and likely snow-report pages so parsers can be written.
import {mkdir,writeFile} from 'node:fs/promises';
const SITES={mtspokane:'https://mtspokane.com',n49:'https://ski49n.com',bluewood:'https://bluewood.com',loup:'https://skitheloup.org/',
 mission:'https://missionridge.com',leavenworth:'https://skileavenworth.com',echo:'https://echovalley.org/',schweitzer:'https://schweitzer.com',
 silver:'https://silvermt.com',lookout:'https://skilookout.com',jackson:'https://www.jacksonhole.com',snowking:'https://snowkingmountain.com',targhee:'https://www.grandtarghee.com'};
const UA='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const get=async u=>{try{const r=await fetch(u,{headers:{'User-Agent':UA,Accept:'text/html,application/json,*/*'},redirect:'follow',signal:AbortSignal.timeout(20000)});return {status:r.status,url:r.url,body:await r.text()};}catch(e){return {status:0,url:u,body:String(e)};}};
const out={};
const EXTRA={mtspokane:['https://www.mtspokane.com/conditions'],n49:['https://ski49n.com/mountain-info/expanded-conditions'],
 schweitzer:['https://v4.mtnfeed.com/static/js/main.js'],jackson:['https://www.jacksonhole.com/mountain-report.html','https://www.jacksonhole.com/winter-mountain-report.html','https://www.jacksonhole.com/conditions'],
 echo:['https://skiechovalley.com/'],leavenworth:['https://skileavenworth.com/','https://www.skileavenworth.com/']};
await mkdir('debug2',{recursive:true});
const out2={};
for(const [id,list] of Object.entries(EXTRA)){ out2[id]=[]; await mkdir('debug2/'+id,{recursive:true});
  for(const [i,u] of list.entries()){const p=await get(u); out2[id].push({i,status:p.status,url:p.url,len:p.body.length}); await writeFile(`debug2/${id}/${i}.txt`,p.body);} }
await writeFile('debug2/index.json',JSON.stringify(out2,null,1));
if(process.env.ROUND2) process.exit(0);
await mkdir('debug',{recursive:true});
for(const [id,home] of Object.entries(SITES)){
  const h=await get(home); const urls=new Set();
  for(const m of h.body.matchAll(/href=["']([^"'#]+)["']/gi)){
    let u; try{u=new URL(m[1],h.url);}catch{continue}
    if(new URL(h.url).hostname.replace(/^www\./,'')!==u.hostname.replace(/^www\./,'')) continue;
    if(/snow|report|condition|mountain-info|weather/i.test(u.pathname)) urls.add(u.href);
  }
  const pages=[{...h,from:'home'}];
  for(const u of [...urls].slice(0,8)) pages.push({...(await get(u)),from:u});
  out[id]=pages.map((p,i)=>({i,status:p.status,url:p.url,len:p.body.length}));
  await mkdir('debug/'+id,{recursive:true});
  for(const [i,p] of pages.entries()) await writeFile(`debug/${id}/${i}.html`,p.body);
}
await writeFile('debug/index.json',JSON.stringify(out,null,1));
