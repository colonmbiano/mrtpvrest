'use strict';
const {before,after,test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createRequire}=require('node:module');
const url=new URL(process.env.DATABASE_URL||'http://missing');
assert(['localhost','127.0.0.1'].includes(url.hostname)&&/test/i.test(url.pathname)&&
 (['55439','55449'].includes(url.port)||(process.env.CI==='true'&&url.port==='5432')),
 'Solo una base PostgreSQL desechable de pruebas');
const {prisma,runWithBypass}=require('../../packages/database');
const service=require('../../apps/backend/src/services/conecta-rewards.service');
const redeem=require('../../apps/backend/src/services/reward-redemption.service');
const routes=require('../../apps/backend/src/routes/orders.routes');
const axios=createRequire(require.resolve('../../apps/backend/src/services/conecta-rewards.service'))('axios');
const payment=routes.stack.find(l=>l.route?.path==='/:id/payment'&&l.route.methods.put).route.stack.at(-1).handle;
const mockEnv={REWARD_WHEEL_SCHEMA_READY:'true',REWARD_WHEEL_RELEASE_READY:'true',REWARD_HASH_SECRET:'integration-test-secret-not-for-production-1234',REWARD_VERIFY_KEY:'mock',REWARD_VERIFY_SECRET:'mock',REWARD_VERIFY_SERVICE:'VA'+'a'.repeat(32)};
let tenant,restaurant,location,product,ingredient,secondTenant,secondRestaurant,seq=0,oldAxios;
const cid='test-rewards-'+randomUUID();
const rid=()=>restaurant.id;
const exec=(sql,...args)=>prisma.$executeRawUnsafe(sql,...args);
const read=(sql,...args)=>prisma.$queryRawUnsafe(sql,...args);
const req=(orderId,body)=>({params:{id:orderId},body,headers:{},restaurantId:rid(),locationId:location.id,user:{id:'integration-owner',role:'OWNER',tenantId:tenant.id,restaurantId:rid()},app:{get:()=>null}});
async function invoke(orderId,body){let status=200,data;const res={status(s){status=s;return this;},json(d){data=d;return this;},setHeader(){}};await payment(req(orderId,body),res);return{status,data};}
before(async()=>runWithBypass(async()=>{
 Object.assign(process.env,mockEnv);
 oldAxios=axios.post;
 const sids=new Map();
 axios.post=async(url,body)=>{
  const fields=new URLSearchParams(body);
  if(url.endsWith('/Verifications')){const sid='VE'+randomUUID().replace(/-/g,'');sids.set(sid,fields.get('To'));return{data:{status:'pending',sid}};}
  if(url.endsWith('/VerificationCheck'))return{data:{status:fields.get('Code')==='123456'?'approved':'pending',to:sids.get(fields.get('VerificationSid'))}};
  throw new Error('No external network in test');
 };
 tenant=await prisma.tenant.create({data:{name:'Reward test',slug:'reward-'+randomUUID(),ownerEmail:'reward@example.invalid'}});
 // The only public pilot uses this slug. The database guard above prevents prod.
 restaurant=await prisma.restaurant.create({data:{tenantId:tenant.id,slug:'master-burguer-s',name:'Reward test'}});
 location=await prisma.location.create({data:{restaurantId:rid(),name:'Test',slug:'reward-location-'+randomUUID()}});
 const category=await prisma.category.create({data:{restaurantId:rid(),name:'Test'}});
 product=await prisma.menuItem.create({data:{restaurantId:rid(),categoryId:category.id,name:'Test burger',price:100,activeDays:[]}});
 ingredient=await prisma.ingredient.create({data:{restaurantId:rid(),locationId:location.id,name:'Test ingredient',stock:100,cost:10,baseUnit:'PIECE'}});
 await prisma.recipe.create({data:{restaurantId:rid(),menuItemId:product.id,items:{create:{ingredientId:ingredient.id,quantity:1,unit:'PIECE'}}}});
 secondTenant=await prisma.tenant.create({data:{name:'Other tenant',slug:'other-'+randomUUID(),ownerEmail:'other@example.invalid'}});
 secondRestaurant=await prisma.restaurant.create({data:{tenantId:secondTenant.id,slug:'other-'+randomUUID(),name:'Other tenant'}});
 await exec("INSERT INTO reward_private.campaigns(id,restaurant_id,name,enabled,approved_at,approved_by,terms,privacy_url,budget,daily_limit,total_limit) VALUES($1,$2,'Test campaign',true,now(),'test','Test terms','https://example.invalid/privacy',500,10,10)",cid,rid());
 await exec("INSERT INTO reward_private.prizes(id,campaign_id,restaurant_id,label,type,weight_bp,value,estimated_cost,min_order) VALUES('discount', $1,$2,'10%','PERCENTAGE',10000,10,20,0),('none',$1,$2,'No prize','NONE',0,NULL,NULL,0)",cid,rid());
}));
after(async()=>{
 if(oldAxios)axios.post=oldAxios;
 try{await runWithBypass(async()=>{
  if(restaurant){for(const t of ['redemptions','coupons','spins','verifications','events','prizes','campaigns'])await exec('DELETE FROM reward_private.'+t+' WHERE restaurant_id=$1',rid());
   await prisma.stockMovement.deleteMany({where:{locationId:location.id}});
   await prisma.accessLog.deleteMany({where:{restaurantId:rid()}});
   await prisma.order.deleteMany({where:{restaurantId:rid()}});
   await prisma.restaurant.delete({where:{id:rid()}});
  }
  if(secondRestaurant)await prisma.restaurant.delete({where:{id:secondRestaurant.id}});
  if(tenant)await prisma.tenant.delete({where:{id:tenant.id}});
  if(secondTenant)await prisma.tenant.delete({where:{id:secondTenant.id}});
 });}finally{await prisma.$disconnect();}
});
async function issue(){
 const phone='722555'+String(++seq).padStart(4,'0'),session=randomUUID();
 const body={phone,session,accepted:true,revision:1,name:'Test customer'};
 const v=await service.startVerification(rid(),body);
 await service.confirmVerification(rid(),{...body,...v,code:'123456'});
 const spin={...body,...v,requestId:randomUUID()};
 const result=await service.spin(rid(),spin);
 return {result,spin};
}
async function order(){return prisma.order.create({data:{restaurantId:rid(),locationId:location.id,orderNumber:'reward-test-'+randomUUID(),orderType:'TAKEOUT',source:'TPV',status:'CONFIRMED',paymentMethod:'PENDING',subtotal:100,total:100,items:{create:{menuItemId:product.id,name:product.name,quantity:1,price:100,subtotal:100}}}});}
test('private campaign, verified spin, replay and cooldown',async()=>{
 const publicCampaign=await service.publicCampaign(rid());
 assert.equal(publicCampaign.enabled,true);
 assert.equal((await service.publicCampaign(secondRestaurant.id)).enabled,false);
 const {result,spin}=await issue();
 assert.match(result.code,/^MB-[A-F0-9]{28}$/);
 const replay=await service.spin(rid(),spin);
 assert.equal(replay.code,result.code);
 await assert.rejects(service.startVerification(rid(),{...spin,session:randomUUID()}),{status:409});
 const rows=await read('SELECT count(*)::int AS n FROM reward_private.spins WHERE restaurant_id=$1 AND request_id=$2',rid(),spin.requestId);
 assert.equal(rows[0].n,1);
});
test('two concurrent checkouts cannot redeem the same coupon; only one stock deduction',async()=>{
 const {result}=await issue();
 const a=await order(),b=await order();
 const stockBefore=(await prisma.ingredient.findUnique({where:{id:ingredient.id}})).stock;
 const body={paymentMethod:'CASH',rewardCode:result.code,rewardExpectedTotal:90};
 const results=await Promise.all([invoke(a.id,body),invoke(b.id,body)]);
 assert.deepEqual(results.map(x=>x.status).sort(),[200,409],JSON.stringify(results));
 const paid=results[0].status===200?a:b,other=paid.id===a.id?b:a;
 assert.equal((await prisma.order.findUnique({where:{id:paid.id}})).total,90);
 assert.equal((await prisma.order.findUnique({where:{id:other.id}})).paymentStatus,'PENDING');
 assert.equal((await prisma.ingredient.findUnique({where:{id:ingredient.id}})).stock,stockBefore-1);
 const replay=await invoke(paid.id,body);
 assert.equal(replay.status,200);
 assert.equal((await prisma.ingredient.findUnique({where:{id:ingredient.id}})).stock,stockBefore-1);
 const rows=await read("SELECT count(*)::int AS n FROM reward_private.redemptions WHERE restaurant_id=$1 AND action='REDEEM' AND order_id=$2",rid(),paid.id);
 assert.equal(rows[0].n,1);
 await prisma.$transaction(tx=>redeem.reverseReward(tx,{rid:rid(),orderId:paid.id,actorId:'integration-owner',reason:'Test full reversal'}));
 const cp=await read('SELECT status FROM reward_private.coupons WHERE code=$1',result.code);
 assert.equal(cp[0].status,'CANCELLED');
});
test('expired coupon and changed total never charge or consume inventory',async()=>{
 const {result}=await issue();const o=await order();
 const body={paymentMethod:'CASH',rewardCode:result.code,rewardExpectedTotal:80};
 assert.equal((await invoke(o.id,body)).status,409);
 await exec("UPDATE reward_private.coupons SET expires_at=now()-interval '1 second' WHERE code=$1",result.code);
 assert.equal((await invoke(o.id,{...body,rewardExpectedTotal:90})).status,409);
 assert.equal((await prisma.order.findUnique({where:{id:o.id}})).paymentStatus,'PENDING');
});
