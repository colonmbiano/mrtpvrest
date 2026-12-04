'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { getApiUrl } from '@/lib/config';
type Prize={id:string;label:string;probability:number;minOrder:number;maxDiscount:number|null};
type Campaign={enabled:boolean;id:string;name:string;terms:string;privacyUrl:string;revision:number;cooldownDays:number;validityDays:number;prizes:Prize[]};
type Result={prizeId:string;label:string;code:string|null;expiresAt:string|null;conditions:{minOrder:number;terms:string;type:string;estimatedCost:number}|null};
const colors=['#ffbd28','#a61927','#ff9319','#bc2431','#f9b52b','#8e1724'];
const icons:Record<string,string>={cheese:'🧀',discount10:'🏷️',fries:'🍟',soda:'🥤',discount15:'🏷️',dessert:'🍰',drinks:'🧋',burger:'🍔',none:'↻'};
const base=(slug:string)=>getApiUrl()+'/api/conecta-rewards/'+encodeURIComponent(slug);
async function request<T>(slug:string,path:string,body?:object):Promise<T>{
 const response=await fetch(base(slug)+path,{cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 const data=await response.json();
 if(!response.ok)throw new Error(data.error||'No fue posible completar la solicitud');
 return data as T;
}
export function rewardEvent(slug:string,event:string){void fetch(base(slug)+'/event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event}),keepalive:true}).catch(()=>{});}
export function TrackedLink({slug,event,href,className,children}:{slug:string;event:string;href:string;className:string;children:ReactNode}) {
 return <a href={href} className={className} onClick={()=>rewardEvent(slug,event)}>{children}</a>;
}
export default function RewardWheel({slug}:{slug:string}){
 const [campaign,setCampaign]=useState<Campaign|null>(null),[open,setOpen]=useState(false),[name,setName]=useState(''),[phone,setPhone]=useState(''),[accepted,setAccepted]=useState(false),[verificationId,setVerificationId]=useState(''),[code,setCode]=useState(''),[verified,setVerified]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[rotation,setRotation]=useState(0),[result,setResult]=useState<Result|null>(null),[sound,setSound]=useState(false);
 const session=useRef(''),requestId=useRef(''),pending=useRef(false),timer=useRef<ReturnType<typeof setTimeout>|null>(null),qr=useRef<HTMLCanvasElement>(null);
 useEffect(()=>{let alive=true;request<Campaign>(slug,'').then(c=>{if(alive&&c.enabled)setCampaign(c);}).catch(()=>{});rewardEvent(slug,'visit');return()=>{alive=false;if(timer.current)clearTimeout(timer.current);};},[slug]);
 if(!campaign)return null;
 const c=campaign, size=c.prizes.length, step=360/size;
 const common=()=>({session:session.current,phone,accepted,revision:c.revision,verificationId});
 async function run(task:()=>Promise<void>){if(pending.current)return;pending.current=true;setBusy(true);setError('');try{await task();}catch(e){setError(e instanceof Error?e.message:'Intenta nuevamente');}finally{pending.current=false;setBusy(false);}}
 function enter(){if(!session.current)session.current=crypto.randomUUID();setOpen(true);rewardEvent(slug,'reward');}
 async function start(){await run(async()=>{const r=await request<{verificationId:string}>(slug,'/verify/start',common());setVerificationId(r.verificationId);});}
 async function check(){await run(async()=>{await request(slug,'/verify/check',{...common(),code});setVerified(true);});}
 async function spin(){if(pending.current||result)return;pending.current=true;setBusy(true);setError('');try{
  if(!requestId.current)requestId.current=crypto.randomUUID();
  const r=await request<Result>(slug,'/spin',{...common(),name,requestId:requestId.current});
  const index=c.prizes.findIndex(p=>p.id===r.prizeId);if(index<0)throw new Error('Premio no reconocido. Conserva esta sesión y contacta al restaurante.');
  const target=(360-index*step)%360;
  setRotation(old=>old+360*6+(target-old%360+360)%360);
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  timer.current=setTimeout(()=>{setResult(r);pending.current=false;setBusy(false);if(sound&&r.code){try{const ctx=new AudioContext(),osc=ctx.createOscillator(),gain=ctx.createGain();osc.connect(gain);gain.connect(ctx.destination);osc.frequency.setValueAtTime(660,ctx.currentTime);gain.gain.setValueAtTime(.07,ctx.currentTime);osc.start();osc.stop(ctx.currentTime+.25);osc.onended=()=>{void ctx.close();};}catch{}}},reduced?0:5000);
 }catch(e){pending.current=false;setBusy(false);setError(e instanceof Error?e.message:'Intenta nuevamente');}}
 function save(){if(!result?.code||!qr.current)return;const canvas=document.createElement('canvas');canvas.width=800;canvas.height=800;const ctx=canvas.getContext('2d');if(!ctx)return;ctx.fillStyle='#fff3d7';ctx.fillRect(0,0,800,800);ctx.fillStyle='#981b24';ctx.textAlign='center';ctx.font='bold 42px sans-serif';ctx.fillText('Master Burguer’s',400,70);ctx.font='bold 30px sans-serif';ctx.fillText(result.label,400,135,720);ctx.drawImage(qr.current,220,165,360,360);ctx.fillStyle='#151515';ctx.font='bold 26px monospace';ctx.fillText(result.code,400,580,740);ctx.font='24px sans-serif';ctx.fillText('Válido hasta '+new Date(result.expiresAt!).toLocaleDateString('es-MX'),400,630);ctx.fillText('Compra mínima: $'+(result.conditions?.minOrder||0),400,670);if(result.conditions?.type==='PERCENTAGE')ctx.fillText('Descuento máximo: const a=document.createElement('a');a.download='master-premio.png';a.href=canvas.toDataURL('image/png');a.click();}
 const button='w-full rounded-2xl bg-gradient-to-r from-amber-300 to-orange-500 px-4 py-4 font-black text-black shadow-lg shadow-orange-500/30 disabled:opacity-50';
 const input='w-full rounded-xl border border-amber-500/50 bg-neutral-900 px-4 py-3 text-white';
 return <section className="mt-5 text-center">
 {!open?<><button onClick={enter} className={button+' motion-safe:animate-pulse'}>🎁 Reclama tu premio</button><p className="mt-2 text-sm text-amber-100">Gira la ruleta y gana un cupón o premio especial</p></>:<>
 <button type="button" onClick={()=>setOpen(false)} disabled={busy} className="mb-4 block text-sm text-amber-200">← Volver a Conecta</button>
 <h2 className="rounded-xl bg-gradient-to-r from-amber-300 to-orange-500 py-3 text-2xl font-black text-black">Reclama tu premio</h2>
 <div className="relative mx-auto my-6 aspect-square w-full max-w-[350px]">
 <div aria-hidden className="absolute left-1/2 top-[-8px] z-20 -translate-x-1/2 text-3xl drop-shadow">🔻</div>
 <svg aria-label="Ruleta de premios" viewBox="0 0 320 320" className="h-full w-full rounded-full border-[5px] border-amber-300 shadow-[0_0_22px_#f59e0b]" style={{transform:'rotate('+rotation+'deg)',transition:busy?'transform 5s cubic-bezier(.1,.7,.15,1)':'none'}}>
 {c.prizes.map((p,i)=>{const angle=(i*step-90)*Math.PI/180,a=angle-step*Math.PI/360,b=angle+step*Math.PI/360;const x=(v:number)=>160+151*Math.cos(v),y=(v:number)=>160+151*Math.sin(v);return <g key={p.id}><path d={'M160 160 L'+x(a)+' '+y(a)+' A151 151 0 0 1 '+x(b)+' '+y(b)+' Z'} fill={colors[i%colors.length]} stroke="#8b4914" strokeWidth="1.5"/><g transform={'translate('+(160+108*Math.cos(angle))+' '+(160+108*Math.sin(angle))+') rotate('+(i*step)+')'}><text y="-5" textAnchor="middle" fontSize="21">{icons[p.id]||'🎁'}</text><text y="12" textAnchor="middle" fill={i%2?'white':'#1b1009'} fontWeight="bold" fontSize="9">{p.label.split(' ').slice(0,2).join(' ')}</text><text y="23" textAnchor="middle" fill={i%2?'white':'#1b1009'} fontWeight="bold" fontSize="9">{p.label.split(' ').slice(2).join(' ')}</text></g></g>;})}
 {Array.from({length:30},(_,i)=><circle key={i} cx={160+154*Math.cos(i*Math.PI/15)} cy={160+154*Math.sin(i*Math.PI/15)} r="3" fill="#fff6c4"/>)}
 <circle cx="160" cy="160" r="30" fill="#171717" stroke="#fbbf24" strokeWidth="5"/><text x="160" y="169" textAnchor="middle" fontSize="25">🍔</text>
 </svg></div>
 {!result&&<div className="space-y-3 text-left">
 {!verified&&<><label className="block text-sm">Nombre<input className={input} value={name} maxLength={80} disabled={busy||!!verificationId} onChange={e=>setName(e.target.value)} autoComplete="given-name"/></label>
 <label className="block text-sm">Teléfono<input className={input} value={phone} type="tel" inputMode="tel" disabled={busy||!!verificationId} onChange={e=>setPhone(e.target.value)} autoComplete="tel"/></label>
 <details className="rounded-xl border border-amber-500/40 p-3 text-sm"><summary>Condiciones de participación</summary><p className="mt-2 whitespace-pre-wrap">{c.terms}</p><p>Un giro cada {c.cooldownDays} días. Cupón válido {c.validityDays} días.</p><ul className="mt-2">{c.prizes.map(p=><li key={p.id}>{p.label}: {p.probability}% · mínimo ${p.minOrder}{p.maxDiscount!=null&&` · descuento máximo ${p.maxDiscount}`}</li>)}</ul><a className="underline text-amber-200" href={c.privacyUrl} target="_blank" rel="noreferrer">Aviso de privacidad</a></details>
 <label className="flex gap-2 text-sm"><input type="checkbox" checked={accepted} disabled={busy||!!verificationId} onChange={e=>setAccepted(e.target.checked)}/>Acepto las condiciones y el aviso de privacidad.</label>
 {!verificationId?<button className={button} disabled={busy||!accepted||name.trim().length<2||!phone} onClick={start}>Enviar código por SMS</button>:<><label className="block text-sm">Código recibido<input className={input} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value)}/></label><button className={button} disabled={busy||code.length<4} onClick={check}>Verificar teléfono</button><button className="text-sm underline text-amber-200" disabled={busy} onClick={()=>{setVerificationId('');setCode('');}}>Cambiar número o reenviar código</button></>}</>}
 {verified&&<><label className="flex gap-2 text-sm"><input type="checkbox" checked={sound} onChange={e=>setSound(e.target.checked)}/>Sonido opcional</label><button className={button} disabled={busy} onClick={spin}>{busy?'Girando…':'↻ Girar ruleta'}</button></>}
 </div>}
 {error&&<p role="alert" className="mt-3 rounded-xl bg-red-950 p-3 text-red-200">{error}</p>}
 {result&&<div role="status" className="relative overflow-hidden rounded-2xl border-2 border-red-700 bg-amber-50 p-5 text-neutral-900">
 {result.code?<><div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden motion-reduce:hidden">{Array.from({length:24},(_,i)=><span key={i} className="absolute reward-confetti" style={{left:(i*37%100)+'%',top:'-12px',width:6+i%4,height:10,background:colors[i%colors.length],animationDelay:(i%8)*.12+'s',animationDuration:1.4+(i%5)*.22+'s'}}/>)}</div><span aria-hidden className="motion-safe:animate-bounce inline-block text-3xl">🎉</span><h3 className="text-2xl font-black text-red-800">¡Felicidades!</h3><p className="my-3 rounded-lg bg-amber-300 p-3 text-xl font-black">{result.label}</p><QRCodeCanvas ref={qr} value={result.code} size={220} marginSize={4} className="mx-auto max-w-full"/><p className="my-2 break-all font-mono font-bold">{result.code}</p><p className="text-sm">Válido hasta {new Date(result.expiresAt!).toLocaleDateString('es-MX')} · Compra mínima: ${result.conditions?.minOrder||0}{result.conditions?.type==='PERCENTAGE'&&` · Descuento máximo ${result.conditions.estimatedCost}`}</p><p className="mt-2 text-sm">Presenta tu cupón en caja. Un solo uso.</p><button className={button+' mt-4'} onClick={save}>Guardar cupón como imagen</button></>:<><h3 className="text-xl font-black">¡Gracias por participar!</h3><p>{result.label}. Vuelve en {c.cooldownDays} días.</p></>}
 </div>}
 </>}
 <style jsx>{'@keyframes reward-fall{0%{transform:translateY(0) rotate(0deg);opacity:1}100%{transform:translateY(500px) rotate(540deg);opacity:0}} .reward-confetti{animation:reward-fall 1.8s ease-in forwards;opacity:0} @media (prefers-reduced-motion: reduce){svg{transition:none!important}}'}</style>
 </section>;
}
+result.conditions.estimatedCost,400,700);ctx.fillText('Un solo uso · Presenta en caja',400,755);const a=document.createElement('a');a.download='master-premio.png';a.href=canvas.toDataURL('image/png');a.click();}
 const button='w-full rounded-2xl bg-gradient-to-r from-amber-300 to-orange-500 px-4 py-4 font-black text-black shadow-lg shadow-orange-500/30 disabled:opacity-50';
 const input='w-full rounded-xl border border-amber-500/50 bg-neutral-900 px-4 py-3 text-white';
 return <section className="mt-5 text-center">
 {!open?<><button onClick={enter} className={button+' motion-safe:animate-pulse'}>🎁 Reclama tu premio</button><p className="mt-2 text-sm text-amber-100">Gira la ruleta y gana un cupón o premio especial</p></>:<>
 <button type="button" onClick={()=>setOpen(false)} disabled={busy} className="mb-4 block text-sm text-amber-200">← Volver a Conecta</button>
 <h2 className="rounded-xl bg-gradient-to-r from-amber-300 to-orange-500 py-3 text-2xl font-black text-black">Reclama tu premio</h2>
 <div className="relative mx-auto my-6 aspect-square w-full max-w-[350px]">
 <div aria-hidden className="absolute left-1/2 top-[-8px] z-20 -translate-x-1/2 text-3xl drop-shadow">🔻</div>
 <svg aria-label="Ruleta de premios" viewBox="0 0 320 320" className="h-full w-full rounded-full border-[5px] border-amber-300 shadow-[0_0_22px_#f59e0b]" style={{transform:'rotate('+rotation+'deg)',transition:busy?'transform 5s cubic-bezier(.1,.7,.15,1)':'none'}}>
 {c.prizes.map((p,i)=>{const angle=(i*step-90)*Math.PI/180,a=angle-step*Math.PI/360,b=angle+step*Math.PI/360;const x=(v:number)=>160+151*Math.cos(v),y=(v:number)=>160+151*Math.sin(v);return <g key={p.id}><path d={'M160 160 L'+x(a)+' '+y(a)+' A151 151 0 0 1 '+x(b)+' '+y(b)+' Z'} fill={colors[i%colors.length]} stroke="#8b4914" strokeWidth="1.5"/><g transform={'translate('+(160+108*Math.cos(angle))+' '+(160+108*Math.sin(angle))+') rotate('+(i*step)+')'}><text y="-5" textAnchor="middle" fontSize="21">{icons[p.id]||'🎁'}</text><text y="12" textAnchor="middle" fill={i%2?'white':'#1b1009'} fontWeight="bold" fontSize="9">{p.label.split(' ').slice(0,2).join(' ')}</text><text y="23" textAnchor="middle" fill={i%2?'white':'#1b1009'} fontWeight="bold" fontSize="9">{p.label.split(' ').slice(2).join(' ')}</text></g></g>;})}
 {Array.from({length:30},(_,i)=><circle key={i} cx={160+154*Math.cos(i*Math.PI/15)} cy={160+154*Math.sin(i*Math.PI/15)} r="3" fill="#fff6c4"/>)}
 <circle cx="160" cy="160" r="30" fill="#171717" stroke="#fbbf24" strokeWidth="5"/><text x="160" y="169" textAnchor="middle" fontSize="25">🍔</text>
 </svg></div>
 {!result&&<div className="space-y-3 text-left">
 {!verified&&<><label className="block text-sm">Nombre<input className={input} value={name} maxLength={80} disabled={busy||!!verificationId} onChange={e=>setName(e.target.value)} autoComplete="given-name"/></label>
 <label className="block text-sm">Teléfono<input className={input} value={phone} type="tel" inputMode="tel" disabled={busy||!!verificationId} onChange={e=>setPhone(e.target.value)} autoComplete="tel"/></label>
 <details className="rounded-xl border border-amber-500/40 p-3 text-sm"><summary>Condiciones de participación</summary><p className="mt-2 whitespace-pre-wrap">{c.terms}</p><p>Un giro cada {c.cooldownDays} días. Cupón válido {c.validityDays} días.</p><ul className="mt-2">{c.prizes.map(p=><li key={p.id}>{p.label}: {p.probability}% · mínimo ${p.minOrder}{p.maxDiscount!=null&&` · descuento máximo ${p.maxDiscount}`}</li>)}</ul><a className="underline text-amber-200" href={c.privacyUrl} target="_blank" rel="noreferrer">Aviso de privacidad</a></details>
 <label className="flex gap-2 text-sm"><input type="checkbox" checked={accepted} disabled={busy||!!verificationId} onChange={e=>setAccepted(e.target.checked)}/>Acepto las condiciones y el aviso de privacidad.</label>
 {!verificationId?<button className={button} disabled={busy||!accepted||name.trim().length<2||!phone} onClick={start}>Enviar código por SMS</button>:<><label className="block text-sm">Código recibido<input className={input} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e=>setCode(e.target.value)}/></label><button className={button} disabled={busy||code.length<4} onClick={check}>Verificar teléfono</button><button className="text-sm underline text-amber-200" disabled={busy} onClick={()=>{setVerificationId('');setCode('');}}>Cambiar número o reenviar código</button></>}</>}
 {verified&&<><label className="flex gap-2 text-sm"><input type="checkbox" checked={sound} onChange={e=>setSound(e.target.checked)}/>Sonido opcional</label><button className={button} disabled={busy} onClick={spin}>{busy?'Girando…':'↻ Girar ruleta'}</button></>}
 </div>}
 {error&&<p role="alert" className="mt-3 rounded-xl bg-red-950 p-3 text-red-200">{error}</p>}
 {result&&<div role="status" className="relative overflow-hidden rounded-2xl border-2 border-red-700 bg-amber-50 p-5 text-neutral-900">
 {result.code?<><span aria-hidden className="motion-safe:animate-bounce inline-block text-3xl">🎉</span><h3 className="text-2xl font-black text-red-800">¡Felicidades!</h3><p className="my-3 rounded-lg bg-amber-300 p-3 text-xl font-black">{result.label}</p><QRCodeCanvas ref={qr} value={result.code} size={220} marginSize={4} className="mx-auto max-w-full"/><p className="my-2 break-all font-mono font-bold">{result.code}</p><p className="text-sm">Válido hasta {new Date(result.expiresAt!).toLocaleDateString('es-MX')} · Compra mínima: ${result.conditions?.minOrder||0}</p><p className="mt-2 text-sm">Presenta tu cupón en caja. Un solo uso.</p><button className={button+' mt-4'} onClick={save}>Guardar cupón como imagen</button></>:<><h3 className="text-xl font-black">¡Gracias por participar!</h3><p>{result.label}. Vuelve en {c.cooldownDays} días.</p></>}
 </div>}
 </>}
 <style jsx>{'@media (prefers-reduced-motion: reduce){svg{transition:none!important}}'}</style>
 </section>;
}
