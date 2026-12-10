'use strict';
const {randomUUID}=require('node:crypto');
const {prisma}=require('@mrtpvrest/database');
const {userHasPermission,hasValidOverride}=require('../middleware/auth.middleware');
const schemaReady=()=>process.env.REWARD_WHEEL_SCHEMA_READY==='true';
const fail=(status,message)=>{throw Object.assign(new Error(message),{status,code:'REWARD_CONFLICT'});};
const round=n=>Math.round((Number(n)+Number.EPSILON)*100)/100;
const first=async(db,sql,...args)=>(await db.$queryRawUnsafe(sql,...args))[0]||null;
const exec=(db,sql,...args)=>db.$executeRawUnsafe(sql,...args);
function codeOf(input){const code=String(input||'').trim().toUpperCase();if(!/^MB-[A-F0-9]{28}$/.test(code))fail(400,'Folio inválido');return code;}
function assertActor(req,order){
 if(req.user?.isDevice||!req.user?.id||req.user.restaurantId!==order.restaurantId||!userHasPermission(req,'apply_discount')&&!hasValidOverride(req,'apply_discount'))fail(403,'No autorizado para canjear premios');
 if(req.user.locationId&&req.user.locationId!==order.locationId||req.locationId&&req.locationId!==order.locationId)fail(403,'Pedido de otra sucursal');
}
// Products/modifiers are regular catalog items added to the ticket BEFORE quoting;
// the inventory service consumes those normal recipe lines when paid.
function calculateReward(order,prize){
 if(order.paymentStatus==='PAID'||['CANCELLED','DELIVERED'].includes(order.status)||order.source!=='TPV'||!['DINE_IN','TAKEOUT'].includes(order.orderType)||!order.locationId)fail(409,'Usa una cuenta abierta del TPV en el local');
 if(Number(order.discount)>0||Number(order.promoDiscount)>0||Number(order.pointsUsed)>0||order.couponId)fail(409,'El premio no es acumulable con otros descuentos');
 const subtotal=round(order.subtotal),total=round(order.total);
 if(!Number.isFinite(subtotal)||!Number.isFinite(total)||subtotal<0||total<0)fail(409,'Importe inválido');
 let discount=0,itemId=null;
 if(prize.type==='PERCENTAGE'){
  // Explicit cap: estimatedCost for percentage is its maximum discount.
  discount=round(Math.min(subtotal*Number(prize.value)/100,Number(prize.estimatedCost)));
  if(subtotal<Number(prize.minOrder))fail(409,'Compra mínima no alcanzada');
 }else{
  const items=(order.items||[]).filter(x=>x.menuItemId===prize.menuItemId&&!x.weightKg&&Number(x.quantity)>0);
  if(!items.length)fail(409,'Agrega primero el producto indicado al ticket');
  if(prize.type==='MODIFIER'){
   const candidates=items.flatMap(x=>(x.modifiers||[]).filter(m=>m.modifierId===prize.modifierId&&Number(m.priceAdd)>0).map(m=>({item:x,discount:Number(m.priceAdd)}))).sort((a,b)=>a.discount-b.discount);
   if(!candidates.length)fail(409,'Agrega el extra indicado al producto del ticket');
   discount=round(candidates[0].discount);itemId=candidates[0].item.id;
  }else if(prize.type==='PRODUCT'||prize.type==='BUY_ONE_GET_ONE'){
   // The free unit is the cheapest qualifying line; add-ons are not free.
   const candidates=items.map(x=>({item:x,discount:Number(x.price)-(x.modifiers||[]).reduce((n,m)=>n+Math.max(0,Number(m.priceAdd)||0),0)})).filter(x=>x.discount>0).sort((a,b)=>a.discount-b.discount);
   if(!candidates.length||prize.type==='BUY_ONE_GET_ONE'&&items.reduce((n,x)=>n+Number(x.quantity),0)<2)fail(409,'Agrega las unidades requeridas al ticket');
   discount=round(candidates[0].discount);itemId=candidates[0].item.id;
  }else fail(409,'Tipo de premio no válido');
  // Never give away an upgrade or a more expensive variant beyond the advertised face value.
  if(prize.value!=null){if(!Number.isFinite(Number(prize.value))||Number(prize.value)<=0)fail(409,'Tope de premio inválido');discount=round(Math.min(discount,Number(prize.value)));}
  if(round(subtotal-discount)<Number(prize.minOrder))fail(409,'Compra mínima no alcanzada sin contar el premio');
 }
 if(!Number.isFinite(discount)||discount<=0||discount>subtotal||discount>total)fail(409,'El descuento no puede aplicarse a este ticket');
 return {discount,total:round(total-discount),originalTotal:total,itemId};
}
async function quote(db,{rid,orderId,code,req,lock=false}){
 if(!schemaReady())fail(503,'El canje de premios no está disponible');
 if(lock){const row=await first(db,'SELECT id FROM public.orders WHERE id=$1 AND "restaurantId"=$2 FOR UPDATE',orderId,rid);if(!row)fail(404,'Pedido no encontrado');}
 const order=await db.order.findFirst({where:{id:orderId,restaurantId:rid},include:{items:{include:{modifiers:true}}}});
 if(!order)fail(404,'Pedido no encontrado');assertActor(req,order);
 const coupon=await first(db,"SELECT id,code,prize_snapshot,estimated_cost,status,expires_at FROM reward_private.coupons WHERE restaurant_id=$1 AND code=$2"+(lock?" FOR UPDATE":""),rid,codeOf(code));
 if(!coupon)fail(404,'Cupón no encontrado');
 if(coupon.status!=='AVAILABLE'||new Date(coupon.expires_at)<=new Date())fail(409,'Cupón vencido, cancelado o canjeado');
 return {...calculateReward(order,coupon.prize_snapshot),couponId:coupon.id,code:coupon.code,prize:coupon.prize_snapshot,locationId:order.locationId};
}
async function recordRedemption(tx,{rid,orderId,q,req}){
 const changed=await exec(tx,"UPDATE reward_private.coupons SET status='REDEEMED' WHERE restaurant_id=$1 AND id=$2 AND status='AVAILABLE' AND expires_at>now()",rid,q.couponId);
 if(changed!==1)fail(409,'Cupón ya no disponible');
 let cost=Number(q.prize.estimatedCost),estimated=true;
 if(q.prize.type==='PERCENTAGE'){cost=q.discount;estimated=false;}
 else if(q.prize.type==='PRODUCT'||q.prize.type==='BUY_ONE_GET_ONE'){
  const item=await tx.orderItem.findFirst({where:{id:q.itemId,orderId},select:{costSnapshot:true,modifiers:{select:{id:true}}}});
  if(Number(item?.costSnapshot)>0&&!item.modifiers.length){cost=Number(item.costSnapshot);estimated=false;}
 }
 await exec(tx,"INSERT INTO reward_private.redemptions(id,restaurant_id,coupon_id,order_id,location_id,actor_id,action,cost,discount_amount,cost_is_estimate) VALUES($1,$2,$3,$4,$5,$6,'REDEEM',$7,$8,$9)",randomUUID(),rid,q.couponId,orderId,q.locationId,req.user.id,round(cost),q.discount,estimated);
}
async function verifyPaidReplay(db,{rid,orderId,code,req}){
 if(!schemaReady())fail(503,'Canje no disponible');
 const order=await db.order.findFirst({where:{id:orderId,restaurantId:rid}});if(!order)fail(404,'Pedido no encontrado');assertActor(req,order);
 const row=await first(db,"SELECT r.id FROM reward_private.redemptions r JOIN reward_private.coupons c ON c.id=r.coupon_id AND c.restaurant_id=r.restaurant_id WHERE r.restaurant_id=$1 AND r.order_id=$2 AND r.action='REDEEM' AND c.code=$3 AND c.status='REDEEMED'",rid,orderId,codeOf(code));
 if(!row)fail(409,'Este pedido ya fue cobrado con otro medio o cupón');
}
async function reverseReward(tx,{rid,orderId,actorId,reason,reopen=false}){
 if(!schemaReady())return null;
 // No new schema access for other businesses; only Conecta tenant is supported.
 const restaurant=await tx.restaurant.findFirst({where:{id:rid,slug:'master-burguer-s'},select:{id:true}});if(!restaurant)return null;
 const r=await first(tx,"SELECT r.coupon_id,r.location_id,r.cost,r.discount_amount,r.cost_is_estimate FROM reward_private.redemptions r JOIN reward_private.coupons c ON c.id=r.coupon_id AND c.restaurant_id=r.restaurant_id WHERE r.restaurant_id=$1 AND r.order_id=$2 AND r.action='REDEEM' AND c.status='REDEEMED' FOR UPDATE OF c",rid,orderId);
 if(!r)return null;
 await exec(tx,"UPDATE reward_private.coupons SET status='CANCELLED' WHERE restaurant_id=$1 AND id=$2 AND status='REDEEMED'",rid,r.coupon_id);
 await exec(tx,"INSERT INTO reward_private.redemptions(id,restaurant_id,coupon_id,order_id,location_id,actor_id,action,cost,discount_amount,cost_is_estimate,reason) VALUES($1,$2,$3,$4,$5,$6,'REVERSE',$7,$8,$9,$10)",randomUUID(),rid,r.coupon_id,orderId,r.location_id,actorId,Number(r.cost),Number(r.discount_amount),r.cost_is_estimate,String(reason||'Reversión de venta').slice(0,500));
 if(reopen){const order=await tx.order.findFirst({where:{id:orderId,restaurantId:rid},select:{total:true,discount:true}});if(order)await tx.order.update({where:{id:orderId,restaurantId:rid},data:{discount:round(Math.max(0,Number(order.discount)-Number(r.discount_amount))),total:round(Number(order.total)+Number(r.discount_amount))}});}
 return r;
}
module.exports={schemaReady,calculateReward,quote,recordRedemption,verifyPaidReplay,reverseReward,codeOf};
