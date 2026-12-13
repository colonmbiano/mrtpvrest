'use strict';
const express=require('express');
const { z }=require('zod');
const {prisma}=require('@mrtpvrest/database');
const {randomUUID}=require('node:crypto');
const {authenticate,requireTenantAccess,requireRole,requirePermission}=require('../middleware/auth.middleware');
const {initialCampaign}=require('../services/conecta-rewards.core');
const {releaseReady}=require('../services/conecta-rewards.service');
const router=express.Router();
const redemption=require('../services/reward-redemption.service');
const first=async(db,sql,...args)=>(await db.$queryRawUnsafe(sql,...args))[0]||null;
const query=(db,sql,...args)=>db.$queryRawUnsafe(sql,...args);
const exec=(db,sql,...args)=>db.$executeRawUnsafe(sql,...args);
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const wrap=fn=>async(req,res)=>{try{
 const rid=req.user?.restaurantId;
 if(!rid||req.user.isDevice)fail(403,'Restaurante no autorizado');
 const restaurant=await prisma.restaurant.findFirst({where:{id:rid,tenantId:req.user.tenantId,slug:'master-burguer-s',isActive:true},select:{id:true}});
 if(!restaurant)fail(403,'Módulo no disponible para este restaurante');
 res.json(await fn(rid,req));
 }catch(e){res.status(e.status||500).json({error:e.status?e.message:'No se pudo completar la operación'});}};
router.use(authenticate,requireTenantAccess,(req,res,next)=>{res.set('Cache-Control','no-store');next();});
const admin=requireRole('OWNER','ADMIN','SUPER_ADMIN');
const nullableLimit=z.number().int().positive().max(1000000).nullable();
const nullableMoney=z.number().finite().min(0).max(100000000).nullable();
const prize=z.object({
 id:z.string().regex(/^[a-zA-Z0-9-]{1,80}$/), label:z.string().trim().min(1).max(100),
 type:z.enum(['NONE','PERCENTAGE','PRODUCT','MODIFIER','BUY_ONE_GET_ONE']),
 weight_bp:z.number().int().min(0).max(10000), value:z.number().positive().max(100000).nullable(),
 menu_item_id:z.string().max(100).nullable(),modifier_id:z.string().max(100).nullable(),enabled:z.boolean(),
 min_order:z.number().finite().min(0).max(100000000),estimated_cost:nullableMoney,daily_limit:nullableLimit,total_limit:nullableLimit,
});
const config=z.object({name:z.string().trim().min(1).max(100),terms:z.string().max(20000),privacy_url:z.string().max(2000).refine(v=>v===''||/^https:\/\//.test(v)),revision:z.number().int().positive().optional(),
 cooldown_days:z.number().int().min(1).max(365),validity_days:z.number().int().min(1).max(365),daily_limit:nullableLimit,total_limit:nullableLimit,budget:nullableMoney,
 starts_at:z.string().datetime({offset:true}).nullable(),ends_at:z.string().datetime({offset:true}).nullable(),
 start_time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),end_time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
 prizes:z.array(prize).min(2).max(18),
});
async function readCampaign(db,rid,id){
 const c=await first(db,'SELECT * FROM reward_private.campaigns WHERE restaurant_id=$1 AND id=$2',rid,id);
 if(!c)fail(404,'Campaña no encontrada');
 const p=await query(db,'SELECT * FROM reward_private.prizes WHERE restaurant_id=$1 AND campaign_id=$2 ORDER BY id',rid,id);
 return {...c,prizes:p.map(x=>({...x,value:x.value==null?null:Number(x.value),min_order:Number(x.min_order),estimated_cost:x.estimated_cost==null?null:Number(x.estimated_cost)})),budget:c.budget==null?null:Number(c.budget)};
}
router.get('/campaigns',admin,wrap(async rid=>{
 const rows=await query(prisma,'SELECT id,name,enabled,approved_at,revision FROM reward_private.campaigns WHERE restaurant_id=$1 ORDER BY created_at DESC',rid);
 const products=await prisma.menuItem.findMany({where:{restaurantId:rid,isAvailable:true},select:{id:true,name:true,price:true,modifierGroups:{select:{id:true,name:true,modifiers:{where:{isAvailable:true},select:{id:true,name:true,priceAdd:true}}}}},orderBy:{name:'asc'}});
 return {campaigns:rows,products,releaseReady:releaseReady(),defaults:initialCampaign};
}));
router.get('/campaigns/:id',admin,wrap((rid,req)=>readCampaign(prisma,rid,req.params.id)));
router.post('/campaigns',admin,wrap(async(rid,req)=>{
 const parsed=config.safeParse(req.body);if(!parsed.success)fail(400,'Configuración inválida: '+parsed.error.issues[0].message);
 const d=parsed.data;
 const active=d.prizes.filter(p=>p.enabled);
 if(new Set(d.prizes.map(p=>p.id)).size!==d.prizes.length||active.filter(p=>p.type==='NONE').length!==1||active.reduce((s,p)=>s+p.weight_bp,0)!==10000)fail(400,'Las probabilidades activas deben sumar 100% y debe existir un único segmento sin premio');
 if(d.starts_at&&d.ends_at&&new Date(d.starts_at)>=new Date(d.ends_at))fail(400,'Fechas inválidas');
 if(!!d.start_time!==!!d.end_time)fail(400,'Configura ambos horarios');
 const id=req.body.id?String(req.body.id):randomUUID();
 return prisma.$transaction(async tx=>{
  const existing=await first(tx,'SELECT * FROM reward_private.campaigns WHERE restaurant_id=$1 AND id=$2 FOR UPDATE',rid,id);
  if(req.body.id&&!existing)fail(404,'Campaña no encontrada');
  if(existing&&existing.revision!==d.revision)fail(409,'La campaña fue modificada; recarga');
  for(const p of d.prizes){
   if(p.type==='PERCENTAGE'&&(p.value==null||p.value>100))fail(400,'Indica el porcentaje de '+p.label);
   if(p.menu_item_id&&!await tx.menuItem.findFirst({where:{id:p.menu_item_id,restaurantId:rid},select:{id:true}}))fail(400,'Producto ajeno al restaurante');
   if(p.modifier_id&&!await tx.modifier.findFirst({where:{id:p.modifier_id,group:{menuItem:{id:p.menu_item_id||'',restaurantId:rid}},isAvailable:true},select:{id:true}}))fail(400,'Modificador ajeno al producto');
  }
  if(!existing)await exec(tx,'INSERT INTO reward_private.campaigns(id,restaurant_id,name) VALUES($1,$2,$3)',id,rid,d.name);
  await exec(tx,'UPDATE reward_private.campaigns SET name=$3,terms=$4,privacy_url=$5,cooldown_days=$6,validity_days=$7,daily_limit=$8,total_limit=$9,budget=$10,starts_at=$11::timestamptz,ends_at=$12::timestamptz,start_time=$13::time,end_time=$14::time,enabled=false,approved_at=NULL,approved_by=NULL,revision=revision+1 WHERE restaurant_id=$1 AND id=$2',rid,id,d.name,d.terms,d.privacy_url,d.cooldown_days,d.validity_days,d.daily_limit,d.total_limit,d.budget,d.starts_at,d.ends_at,d.start_time,d.end_time);
  await exec(tx,'UPDATE reward_private.prizes SET enabled=false WHERE restaurant_id=$1 AND campaign_id=$2',rid,id);
  for(const p of d.prizes) await exec(tx,'INSERT INTO reward_private.prizes(id,campaign_id,restaurant_id,label,type,weight_bp,value,menu_item_id,modifier_id,enabled,min_order,estimated_cost,daily_limit,total_limit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(campaign_id,id) DO UPDATE SET label=EXCLUDED.label,type=EXCLUDED.type,weight_bp=EXCLUDED.weight_bp,value=EXCLUDED.value,menu_item_id=EXCLUDED.menu_item_id,modifier_id=EXCLUDED.modifier_id,enabled=EXCLUDED.enabled,min_order=EXCLUDED.min_order,estimated_cost=EXCLUDED.estimated_cost,daily_limit=EXCLUDED.daily_limit,total_limit=EXCLUDED.total_limit WHERE reward_private.prizes.restaurant_id=EXCLUDED.restaurant_id',p.id,id,rid,p.label,p.type,p.weight_bp,p.value,p.menu_item_id,p.modifier_id,p.enabled,p.min_order,p.estimated_cost,p.daily_limit,p.total_limit);
  return readCampaign(tx,rid,id);
 });
}));
router.post('/campaigns/:id/disable',admin,wrap(async(rid,req)=>{
 await exec(prisma,'UPDATE reward_private.campaigns SET enabled=false WHERE restaurant_id=$1 AND id=$2',rid,req.params.id);return {ok:true};
}));
router.post('/campaigns/:id/approve',admin,wrap(async(rid,req)=>{
 if(req.body?.legalApproved!==true)fail(400,'Confirma la revisión de condiciones, aviso de privacidad y requisitos legales');
 return prisma.$transaction(async tx=>{
  const c=await first(tx,'SELECT * FROM reward_private.campaigns WHERE restaurant_id=$1 AND id=$2 FOR UPDATE',rid,req.params.id);
  if(!c||c.revision!==req.body.revision)fail(409,'Revisa la revisión actual');
  if(!c.terms.trim()||!c.privacy_url)fail(400,'Completa condiciones y aviso de privacidad');
  const p=await query(tx,'SELECT * FROM reward_private.prizes WHERE restaurant_id=$1 AND campaign_id=$2 AND enabled',rid,c.id);
  if(p.some(x=>x.type!=='NONE'&&(x.estimated_cost==null||Number(x.estimated_cost)<=0||x.value==null||Number(x.value)<=0||(x.type!=='PERCENTAGE'&&!x.menu_item_id)||(x.type==='MODIFIER'&&!x.modifier_id))))fail(400,'Asocia productos, modificadores, topes y costos positivos para todos los premios');
  await exec(tx,'UPDATE reward_private.campaigns SET approved_at=now(),approved_by=$3 WHERE restaurant_id=$1 AND id=$2',rid,c.id,req.user.id);
  return {ok:true};
 });
}));
router.post('/campaigns/:id/enable',admin,wrap(async(rid,req)=>{
 // Hard release gate stays closed until end-to-end tests and payment integration are approved.
 if(!releaseReady())fail(409,'La integración de canje y verificación aún no está autorizada para producción');
 const n=await exec(prisma,'UPDATE reward_private.campaigns SET enabled=true WHERE restaurant_id=$1 AND id=$2 AND approved_at IS NOT NULL AND revision=$3 AND NOT EXISTS (SELECT 1 FROM reward_private.campaigns x WHERE x.restaurant_id=$1 AND x.enabled AND x.id<>$2)',rid,req.params.id,req.body?.revision);
 if(n!==1)fail(409,'Aprueba esta revisión y desactiva cualquier otra campaña activa');
 return {ok:true};
}));
router.get('/stats',admin,wrap(async rid=>{
 const events=await query(prisma,'SELECT event,count(*)::int AS count FROM reward_private.events WHERE restaurant_id=$1 GROUP BY event',rid);
 const campaigns=await query(prisma,`SELECT c.id,c.name,(SELECT count(*)::int FROM reward_private.spins s WHERE s.campaign_id=c.id AND s.restaurant_id=$1) AS spins,(SELECT count(DISTINCT s.phone_hash)::int FROM reward_private.spins s WHERE s.campaign_id=c.id AND s.restaurant_id=$1) AS participants, count(cp.id)::int AS issued,count(cp.id) FILTER(WHERE cp.status='REDEEMED')::int AS redeemed,count(cp.id) FILTER(WHERE cp.status='AVAILABLE' AND cp.expires_at<=now())::int AS expired,coalesce(sum(cp.estimated_cost),0)::float8 AS estimated_cost,coalesce(sum(r.cost),0)::float8 AS redeemed_cost,coalesce(sum(o.total),0)::float8 AS sales,coalesce(avg(o.total),0)::float8 AS average_ticket FROM reward_private.campaigns c LEFT JOIN reward_private.spins s ON s.campaign_id=c.id AND s.restaurant_id=c.restaurant_id LEFT JOIN reward_private.coupons cp ON cp.spin_id=s.id LEFT JOIN reward_private.redemptions r ON r.coupon_id=cp.id AND r.action='REDEEM' AND cp.status='REDEEMED' LEFT JOIN public.orders o ON o.id=r.order_id AND o."restaurantId"=c.restaurant_id WHERE c.restaurant_id=$1 GROUP BY c.id,c.name ORDER BY c.name`,rid);
 const coupons=await query(prisma,"SELECT cp.id,cp.prize_snapshot->>'label' AS prize,cp.issued_at,cp.expires_at,CASE WHEN cp.status='AVAILABLE' AND cp.expires_at<=now() THEN 'EXPIRED' ELSE cp.status END AS status FROM reward_private.coupons cp WHERE cp.restaurant_id=$1 ORDER BY cp.issued_at DESC LIMIT 500",rid);
 return {events,campaigns,coupons};
}));
router.get('/availability',requireRole('CASHIER','MANAGER','OWNER','ADMIN','SUPER_ADMIN'),async(req,res)=>{
 if(!redemption.schemaReady()||req.user.isDevice||!req.user.restaurantId)return res.json({enabled:false});
 try{const r=await prisma.restaurant.findFirst({where:{id:req.user.restaurantId,tenantId:req.user.tenantId,slug:'master-burguer-s',isActive:true},select:{id:true}});return res.json({enabled:!!r});}catch{return res.json({enabled:false});}
});
router.post('/quote',requireRole('CASHIER','MANAGER','OWNER','ADMIN','SUPER_ADMIN'),requirePermission('apply_discount'),wrap(async(rid,req)=>{
 const orderId=String(req.body?.orderId||'');if(!orderId||orderId.length>100)fail(400,'Pedido inválido');
 const q=await redemption.quote(prisma,{rid,orderId,code:req.body?.code,req});
 return {code:q.code,label:q.prize.label,discount:q.discount,total:q.total,originalTotal:q.originalTotal};
}));
router.post('/validate',requireRole('CASHIER','MANAGER','OWNER','ADMIN','SUPER_ADMIN'),requirePermission('apply_discount'),wrap(async(rid,req)=>{
 const code=String(req.body?.code||'').trim().toUpperCase();
 if(!/^MB-[A-F0-9]{28}$/.test(code))fail(400,'Folio inválido');
 const coupon=await first(prisma,"SELECT prize_snapshot AS prize,expires_at,CASE WHEN status='AVAILABLE' AND expires_at<=now() THEN 'EXPIRED' ELSE status END AS status FROM reward_private.coupons WHERE restaurant_id=$1 AND code=$2",rid,code);
 if(!coupon)fail(404,'Cupón no encontrado');
 if(coupon.status!=='AVAILABLE')fail(409,'Cupón '+coupon.status);
 return coupon;
}));
module.exports=router;
