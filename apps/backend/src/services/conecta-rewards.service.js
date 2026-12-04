'use strict';
const { prisma } = require('@mrtpvrest/database');
const { createHmac, randomUUID } = require('node:crypto');
const axios = require('axios');
const { choosePrize, generateRewardCode } = require('./conecta-rewards.core');
const fail = (status, message) => { const e = new Error(message); e.status = status; throw e; };
const first = async (db, sql, ...args) => (await db.$queryRawUnsafe(sql, ...args))[0] || null;
const query = (db, sql, ...args) => db.$queryRawUnsafe(sql, ...args);
const exec = (db, sql, ...args) => db.$executeRawUnsafe(sql, ...args);
const releaseReady = () => process.env.REWARD_WHEEL_SCHEMA_READY === 'true' && process.env.REWARD_WHEEL_RELEASE_READY === 'true' && !!process.env.REWARD_HASH_SECRET && process.env.REWARD_HASH_SECRET.length >= 32 && !!process.env.REWARD_VERIFY_KEY && !!process.env.REWARD_VERIFY_SECRET && /^VA[0-9a-f]{32}$/i.test(process.env.REWARD_VERIFY_SERVICE || '');
function hash(kind, rid, value) {
  if (!releaseReady()) fail(503,'Promoción no disponible');
  return createHmac('sha256',process.env.REWARD_HASH_SECRET).update(JSON.stringify([kind,rid,value])).digest('hex');
}
function phoneNumber(value) {
  const s = String(value || '').replace(/[\s()+-]/g,'');
  const n = s.length === 10 ? '52'+s : s;
  if (!/^52[1-9][0-9]{9}$/.test(n)) fail(400,'Ingresa un teléfono mexicano de 10 dígitos');
  return '+'+n;
}
function session(value) {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) fail(400,'Sesión inválida');
  return value;
}
function uuid(value) {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) fail(400,'Solicitud inválida');
  return value;
}
async function verifyApi(path, fields) {
  if (!releaseReady()) fail(503,'Verificación no disponible');
  try {
    const {data} = await axios.post('https://verify.twilio.com/v2/Services/'+process.env.REWARD_VERIFY_SERVICE+'/'+path,
      new URLSearchParams(fields).toString(), { auth:{username:process.env.REWARD_VERIFY_KEY,password:process.env.REWARD_VERIFY_SECRET}, headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:10000 });
    return data;
  } catch(e) { if (e.response?.status===429) fail(429,'Demasiados intentos'); if (e.response?.status===404 || e.response?.status===400) fail(400,'Verificación inválida o vencida'); fail(503,'No fue posible verificar el teléfono'); }
}
const activeSql = "SELECT * FROM reward_private.campaigns WHERE restaurant_id=$1 AND enabled AND approved_at IS NOT NULL AND (starts_at IS NULL OR starts_at<=now()) AND (ends_at IS NULL OR ends_at>now()) AND (start_time IS NULL OR end_time IS NULL OR (start_time<=end_time AND (now() AT TIME ZONE timezone)::time BETWEEN start_time AND end_time) OR (start_time>end_time AND ((now() AT TIME ZONE timezone)::time>=start_time OR (now() AT TIME ZONE timezone)::time<=end_time)))";
async function active(db,rid,lock=false) {
  if (!releaseReady()) return null;
  return first(db,activeSql+(lock?' FOR UPDATE':''),rid);
}
async function prizes(db,rid,cid) { return query(db,"SELECT * FROM reward_private.prizes WHERE restaurant_id=$1 AND campaign_id=$2 AND enabled ORDER BY id",rid,cid); }
async function publicCampaign(rid) {
  const c=await active(prisma,rid);
  if(!c) return {enabled:false};
  const p=await prizes(prisma,rid,c.id);
  if(!p.length || p.reduce((s,x)=>s+x.weight_bp,0)!==10000 || p.filter(x=>x.type==='NONE').length!==1) return {enabled:false};
  return {enabled:true,id:c.id,name:c.name,terms:c.terms,privacyUrl:c.privacy_url,revision:c.revision,cooldownDays:c.cooldown_days,validityDays:c.validity_days,
    prizes:p.map(x=>({id:x.id,label:x.label,probability:x.weight_bp/100,minOrder:Number(x.min_order),maxDiscount:x.type==='PERCENTAGE'?(x.estimated_cost!=null?Number(x.estimated_cost):null):(x.value!=null?Number(x.value):null)}))};
}
async function startVerification(rid,body) {
  const phone=phoneNumber(body.phone), ph=hash('phone',rid,phone), sh=hash('session',rid,session(body.session));
  if(body.accepted!==true) fail(400,'Acepta las condiciones y el aviso de privacidad');
  const v=await prisma.$transaction(async tx=>{
    const c=await active(tx,rid,true);
    if(!c || c.revision!==body.revision) fail(409,'La promoción cambió. Actualiza la página.');
    const recent=await first(tx,"SELECT count(*)::int AS n FROM reward_private.verifications WHERE restaurant_id=$1 AND phone_hash=$2 AND created_at>now()-interval '1 hour'",rid,ph);
    const global=await first(tx,"SELECT count(*)::int AS n FROM reward_private.verifications WHERE restaurant_id=$1 AND created_at>now()-interval '1 hour'",rid);
    if(recent.n>=3 || global.n>=100) fail(429,'Intenta más tarde');
    const played=await first(tx,"SELECT id FROM reward_private.spins WHERE restaurant_id=$1 AND phone_hash=$2 AND created_at>now()-($3::int * interval '1 day')",rid,ph,c.cooldown_days);
    if(played) fail(409,'Ya participaste. Vuelve cuando termine tu periodo de espera.');
    const id=randomUUID();
    await exec(tx,"INSERT INTO reward_private.verifications(id,restaurant_id,campaign_id,phone_hash,session_hash,revision,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '10 minutes')",id,rid,c.id,ph,sh,c.revision);
    return {id};
  });
  const result=await verifyApi('Verifications',{To:phone,Channel:'sms'});
  if(result.status!=='pending' || !/^VE[0-9a-f]{32}$/i.test(result.sid||'')) fail(503,'No se pudo enviar el código');
  await exec(prisma,"UPDATE reward_private.verifications SET provider_sid=$3 WHERE restaurant_id=$1 AND id=$2",rid,v.id,result.sid);
  return {verificationId:v.id};
}
async function confirmVerification(rid,body) {
  const phone=phoneNumber(body.phone), ph=hash('phone',rid,phone), sh=hash('session',rid,session(body.session)), id=uuid(body.verificationId);
  const code=String(body.code||'');
  if(!/^[0-9]{4,10}$/.test(code)) fail(400,'Código inválido');
  const v=await first(prisma,"UPDATE reward_private.verifications SET attempts=attempts+1 WHERE restaurant_id=$1 AND id=$2 AND phone_hash=$3 AND session_hash=$4 AND expires_at>now() AND consumed_at IS NULL AND verified_at IS NULL AND attempts<5 AND provider_sid IS NOT NULL RETURNING provider_sid",rid,id,ph,sh);
  if(!v) fail(409,'Verificación vencida o agotada');
  const result=await verifyApi('VerificationCheck',{VerificationSid:v.provider_sid,Code:code});
  if(result.status!=='approved' || result.to!==phone) fail(400,'Código incorrecto');
  const updated=await exec(prisma,"UPDATE reward_private.verifications SET verified_at=now() WHERE restaurant_id=$1 AND id=$2 AND expires_at>now() AND consumed_at IS NULL",rid,id);
  if(updated!==1) fail(409,'Verificación vencida');
  return {verified:true};
}
async function spin(rid,body) {
  const phone=phoneNumber(body.phone), ph=hash('phone',rid,phone), sh=hash('session',rid,session(body.session)), vid=uuid(body.verificationId), requestId=uuid(body.requestId);
  const name=String(body.name||'').trim();
  if(name.length<2 || name.length>80 || body.accepted!==true) fail(400,'Completa tus datos y acepta las condiciones');
  return prisma.$transaction(async tx=>{
    // Campaign row serializes all prize/budget checks; phone history also spans campaigns.
    const c=await active(tx,rid,true);
    if(!c || c.revision!==body.revision) fail(409,'Promoción no disponible o modificada');
    const v=await first(tx,"SELECT * FROM reward_private.verifications WHERE restaurant_id=$1 AND id=$2 AND phone_hash=$3 AND session_hash=$4 AND campaign_id=$5 FOR UPDATE",rid,vid,ph,sh,c.id);
    if(!v || !v.verified_at || v.revision!==c.revision) fail(403,'Verifica tu teléfono');
    const previous=await first(tx,"SELECT s.prize_id AS \"prizeId\",p.label,cp.code,cp.expires_at AS \"expiresAt\",cp.prize_snapshot AS conditions FROM reward_private.spins s JOIN reward_private.prizes p ON p.campaign_id=s.campaign_id AND p.id=s.prize_id LEFT JOIN reward_private.coupons cp ON cp.spin_id=s.id WHERE s.restaurant_id=$1 AND s.verification_id=$2 AND s.request_id=$3",rid,vid,requestId);
    if(previous) return previous;
    if(v.consumed_at || new Date(v.expires_at)<=new Date()) fail(409,'Verificación ya utilizada o vencida');
    const played=await first(tx,"SELECT id FROM reward_private.spins WHERE restaurant_id=$1 AND phone_hash=$2 AND created_at>now()-($3::int * interval '1 day')",rid,ph,c.cooldown_days);
    if(played) fail(409,'Ya participaste');
    const p=await prizes(tx,rid,c.id);
    const counts=await query(tx,"SELECT s.prize_id,count(*)::int AS total,count(*) FILTER (WHERE (s.created_at AT TIME ZONE $3)::date=(now() AT TIME ZONE $3)::date)::int AS daily,coalesce(sum(cp.estimated_cost),0) AS cost FROM reward_private.spins s JOIN reward_private.coupons cp ON cp.spin_id=s.id WHERE s.restaurant_id=$1 AND s.campaign_id=$2 GROUP BY s.prize_id",rid,c.id,c.timezone);
    const sum=(k)=>counts.reduce((n,x)=>n+Number(x[k]),0);
    const available=(x)=>{
      const n=counts.find(z=>z.prize_id===x.id)||{daily:0,total:0};
      return Number(x.estimated_cost)>0 && Number(x.value)>0 && (x.type==='PERCENTAGE'||x.menu_item_id) &&
        (x.type!=='MODIFIER'||x.modifier_id) &&
        (c.daily_limit==null||sum('daily')<c.daily_limit) && (c.total_limit==null||sum('total')<c.total_limit) &&
        (x.daily_limit==null||n.daily<x.daily_limit) && (x.total_limit==null||n.total<x.total_limit) &&
        (c.budget==null||sum('cost')+Number(x.estimated_cost)<=Number(c.budget));
    };
    const prize=choosePrize(p.map(x=>({...x,weight:x.weight_bp/100})),available);
    // Preserve existing customer data if the number is already registered.
    const customer=await first(tx,'INSERT INTO public.customers(id,"restaurantId",phone,name,"ordersCount","totalSpent","createdAt","updatedAt") VALUES($1,$2,$3,$4,0,0,now(),now()) ON CONFLICT ("restaurantId",phone) DO UPDATE SET phone=EXCLUDED.phone RETURNING id',randomUUID(),rid,phone.slice(1),name);
    const sid=randomUUID();
    await exec(tx,"INSERT INTO reward_private.spins(id,restaurant_id,campaign_id,prize_id,verification_id,customer_id,phone_hash,request_id,terms_revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",sid,rid,c.id,prize.id,vid,customer.id,ph,requestId,c.revision);
    await exec(tx,"UPDATE reward_private.verifications SET consumed_at=now() WHERE restaurant_id=$1 AND id=$2",rid,vid);
    if(prize.type==='NONE') return {prizeId:prize.id,label:prize.label,code:null,expiresAt:null,conditions:null};
    const snapshot={label:prize.label,type:prize.type,value:prize.value==null?null:Number(prize.value),menuItemId:prize.menu_item_id,modifierId:prize.modifier_id,minOrder:Number(prize.min_order),estimatedCost:Number(prize.estimated_cost),maxDiscount:prize.type==='PERCENTAGE'?Number(prize.estimated_cost):Number(prize.value),terms:c.terms,revision:c.revision};
    const coupon=await first(tx,"INSERT INTO reward_private.coupons(id,restaurant_id,spin_id,code,prize_snapshot,estimated_cost,expires_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,now()+($7::int*interval '1 day')) RETURNING code,expires_at AS \"expiresAt\"",randomUUID(),rid,sid,generateRewardCode(),JSON.stringify(snapshot),Number(prize.estimated_cost),c.validity_days);
    return {prizeId:prize.id,label:prize.label,...coupon,conditions:snapshot};
  },{timeout:10000});
}
module.exports={releaseReady,publicCampaign,startVerification,confirmVerification,spin,phoneNumber};
