'use strict';
// Initial Conecta campaign configuration. Not imported by the WhatsApp game.
// Persist and validate through the future campaign admin before activation.
const { randomInt, randomBytes } = require('node:crypto');
const initialCampaign = {
  enabled: false, cooldownDays: 7, validityDays: 7, termsApproved: false,
  prizes: [
    ['cheese','Extra de queso gratis',25,'MODIFIER'],
    ['discount10','10% de descuento',20,'PERCENTAGE',10],
    ['fries','Papas gratis',15,'PRODUCT'],
    ['soda','Refresco gratis',10,'PRODUCT'],
    ['discount15','15% de descuento',5,'PERCENTAGE',15],
    ['dessert','Postre gratis',4,'PRODUCT'],
    ['drinks','2x1 en bebidas sin alcohol',5,'BUY_ONE_GET_ONE'],
    ['burger','Hamburguesa clásica gratis',1,'PRODUCT'],
    ['none','Sigue participando',15,'NONE']
  ].map(([id,label,weight,type,value]) => ({id,label,weight,type,value: value ?? null, minOrderAmount:0, dailyLimit:null,totalLimit:null,menuItemId:null,estimatedCost:null}))
};
// Integer basis points avoid floating point rounding. Unavailable prizes become
// no-win, never silently increase the probability of another award.
function choosePrize(prizes, eligible, rng = randomInt) {
  if (!Array.isArray(prizes) || !prizes.length) throw new Error('INVALID_PRIZES');
  const ids = new Set();
  const weights = prizes.map(p => {
    if (!p.id || ids.has(p.id) || !Number.isFinite(p.weight) || p.weight < 0 || p.weight > 100) throw new Error('INVALID_PRIZES');
    ids.add(p.id);
    const n = Math.round(p.weight * 100);
    if (Math.abs(n - p.weight * 100) > 1e-8) throw new Error('INVALID_WEIGHT');
    return n;
  });
  const none = prizes.filter(p => p.type === 'NONE');
  if (weights.reduce((a,b)=>a+b,0) !== 10000 || none.length !== 1) throw new Error('INVALID_DISTRIBUTION');
  let draw = rng(10000);
  if (!Number.isInteger(draw) || draw < 0 || draw >= 10000) throw new Error('INVALID_DRAW');
  for (let i=0;i<prizes.length;i++) {
    draw -= weights[i];
    if (draw < 0) return prizes[i].type === 'NONE' || eligible(prizes[i]) ? prizes[i] : none[0];
  }
  throw new Error('INVALID_DISTRIBUTION');
}
function generateRewardCode() { return 'MB-' + randomBytes(14).toString('hex').toUpperCase(); }
module.exports = { initialCampaign, choosePrize, generateRewardCode };
