/* eslint-disable -- one-off script, kept as the record of a finished run */
import * as wc from "/home/andrew-bierman/Code/cirque.worktrees/retrain-new-snow/packages/weather-core/src/index";
import { RESORTS_CATALOG, getResortBySlug } from "/home/andrew-bierman/Code/cirque.worktrees/retrain-new-snow/packages/contracts/src/index";
import { readGzipJson, readServedWeights } from "/home/andrew-bierman/Code/cirque.worktrees/retrain-new-snow/packages/weather-core/evals/powder-days/eval";
const D="/home/andrew-bierman/.cache/cirque/new-snow";const w=await readServedWeights();
const US=RESORTS_CATALOG.filter(r=>r.country==="US");const G=globalThis as any;
async function row(site:any,body:string,now:Date){
 G.__cap=[];const f=async(ml:boolean)=>(await wc.generateResortForecast(site,{},{now,fetchFn:(async()=>new Response(body)) as any,...(ml?{edgeModels:{shortHorizon:w,multiHorizon:w}}:{})} as any)).bands.mid;
 const m=await f(true);const c=G.__cap.filter((x:any)=>x[0]===24)[0]??null;const p=await f(false);
 return {x:c?c.slice(2):null,sf:c?c[1]:null,srv:[m.snow24h.p10Cm,m.snow24h.p50Cm,m.snow24h.p90Cm],phys:p.snow24h.p50Cm,pp:[p.snow24h.p10Cm,p.snow24h.p90Cm]};
}
const same=(r:any,el:number)=>({base:{...r.bands.mid,elevationM:el,name:"b"},mid:{...r.bands.mid,elevationM:el},summit:{...r.bands.mid,elevationM:el,name:"s"}});
const out:any[]=[];
// evaluation cases, for parity with the committed eval
for(const d of await readGzipJson<any[]>("/home/andrew-bierman/Code/cirque.worktrees/retrain-new-snow/packages/weather-core/evals/powder-days/cases.json.gz")){const r=getResortBySlug(d.resort)! as any;
 out.push({set:"eval",st:d.resort,date:d.date,obs:d.observedCm,...await row({...r,latitude:d.latitude,longitude:d.longitude,bands:same(r,d.elevationM)},JSON.stringify(d.forecast),new Date(d.startUtc))})}
console.log("eval",out.length);
const S=await Bun.file(`${D}/stations.json`).json();let seed=1;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;const fit:any={};
for(const a of ["2024-01-01","2024-11-15","2025-11-15"]){for(const s of S){const f=Bun.file(`${D}/raw/om-${s.sid}-${a}.json`);if(!await f.exists())continue;
 const om=await f.json();const ac=(await Bun.file(`${D}/raw/acis-${s.state}-${a}.json`).json()).data.find((z:any)=>z.meta.sids[0].split(" ")[0]===s.sid);if(!ac)continue;const T=om.hourly.time;const PK=Object.keys(om.hourly).filter(k=>k.startsWith("precipitation_"));const P=T.map((_:any,i:number)=>{const v=PK.map(k=>om.hourly[k][i]).filter((z:any)=>z!=null);if(!v.length)return 0;const t=PK.map(k=>om.hourly[k.replace("precipitation","temperature_2m")]?.[i]).filter((z:any)=>z!=null);const tm=t.length?t.reduce((q:number,z:number)=>q+z,0)/t.length:0;return tm>1?0:v.reduce((q:number,z:number)=>q+z,0)/v.length});
 const cell=ac.data.map((z:any)=>z[0]);const obs=cell.map(([v]:any)=>v==="T"?0:/^\d+(\.\d+)?$/.test(v)?parseFloat(v):NaN);
 let b=[-9,7];for(let h=0;h<24;h++){let n=0,so=0,sp=0,oo=0,pp=0,op=0;for(let i=1;i<obs.length;i++){const e=i*24+h;if(!(obs[i]>=0)||e>P.length)continue;let q=0;for(let j=e-24;j<e;j++)q+=P[j]??0;n++;so+=obs[i];sp+=q;oo+=obs[i]**2;pp+=q*q;op+=obs[i]*q}const c=(n*op-so*sp)/Math.sqrt((n*oo-so*so)*(n*pp-sp*sp));if(c>b[0])b=[c,h]}
 fit[s.sid]??=b[1];const quality=b[0]!;if(quality<.3){console.log("skip",s.name,a,quality.toFixed(2));continue}
 let k=0;for(let i=1;i<obs.length;i++){if(!(obs[i]>=0))continue;let H=cell[i][1];H=H>=1&&H<=23?H:fit[s.sid];const e=i*24+H,st=e-24;if(e>T.length)continue;
  const hourly:any={};for(const z in om.hourly)hourly[z]=om.hourly[z].slice(st,e);if(!PK.some(k=>hourly[k].some((z:any)=>z!=null)))continue;
  const r=US[Math.floor(rnd()*US.length)] as any;
  try{out.push({set:a.startsWith("2025-11")?"test":"train",st:s.sid,state:s.state,elev:s.elev,date:new Date(Date.parse(a)+i*864e5).toISOString().slice(0,10),obs:+(obs[i]*2.54).toFixed(1),...await row({...r,latitude:s.ll[1],longitude:s.ll[0],bands:same(r,s.elev)},JSON.stringify({...om,hourly}),new Date(Date.parse(T[st]+"Z")-om.utc_offset_seconds*1000))});k++}catch(x){if(k===0){console.log(s.name,String(x).slice(0,200));break}}}
 console.log(a,s.name,s.state,"hr",fit[s.sid],"corr",quality.toFixed(2),k)}}
await Bun.write(`${D}/corpus.json`,JSON.stringify(out));console.log("rows",out.length);
