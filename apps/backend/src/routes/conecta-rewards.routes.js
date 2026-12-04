'use strict';
const express=require('express');
const rateLimit=require('express-rate-limit');
const {prisma}=require('@mrtpvrest/database');
const {randomUUID}=require('node:crypto');
const service=require('../services/conecta-rewards.service');
const router=express.Router();
const limiter=(max,windowMs)=>rateLimit({max,windowMs,standardHeaders:true,legacyHeaders:false});
router.use(limiter(60,60000));
router.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
const wrap=fn=>async(req,res)=>{
  try{
    // Do not trust request restaurant IDs. Resolve only the original Conecta slug.
    if(req.params.slug!=='master-burguer-s') return res.status(404).json({error:'Promoción no encontrada'});
    const restaurant=await prisma.restaurant.findFirst({where:{slug:req.params.slug,isActive:true},select:{id:true}});
    if(!restaurant) return res.status(404).json({error:'Promoción no encontrada'});
    res.json(await fn(restaurant.id,req));
  }catch(e){res.status(e.status||503).json({error:e.status?e.message:'Promoción no disponible'});}
};
router.get('/:slug',wrap(rid=>service.publicCampaign(rid)));
router.post('/:slug/verify/start',limiter(5,600000),wrap((rid,req)=>service.startVerification(rid,req.body||{})));
router.post('/:slug/verify/check',limiter(15,600000),wrap((rid,req)=>service.confirmVerification(rid,req.body||{})));
router.post('/:slug/spin',limiter(10,600000),wrap((rid,req)=>service.spin(rid,req.body||{})));
router.post('/:slug/event',limiter(30,60000),wrap(async(rid,req)=>{
  const event=req.body?.event;
  if(!['visit','menu','whatsapp','maps','review','reward'].includes(event)) return {ok:false};
  if(!service.releaseReady()) return {ok:true};
  await prisma.$executeRawUnsafe('INSERT INTO reward_private.events(id,restaurant_id,event) VALUES($1,$2,$3)',randomUUID(),rid,event);
  return {ok:true};
}));
module.exports=router;
