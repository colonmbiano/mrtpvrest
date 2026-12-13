const test = require('node:test');
const assert = require('node:assert/strict');
const {initialCampaign,choosePrize,generateRewardCode} = require('./conecta-rewards.core');
test('campaign is disabled and exact distribution matches all 10000 outcomes',()=>{
  assert.equal(initialCampaign.enabled,false);
  assert.equal(initialCampaign.termsApproved,false);
  const counts={};
  for(let i=0;i<10000;i++){const p=choosePrize(initialCampaign.prizes,()=>true,()=>i);counts[p.id]=(counts[p.id]||0)+1;}
  for(const p of initialCampaign.prizes) assert.equal(counts[p.id],p.weight*100);
});
test('exhausted prize becomes no-win',()=>assert.equal(choosePrize(initialCampaign.prizes,()=>false,()=>0).id,'none'));
test('invalid distribution fails closed',()=>assert.throws(()=>choosePrize(initialCampaign.prizes.slice(1),()=>true)));
test('invalid random input rejected',()=>assert.throws(()=>choosePrize(initialCampaign.prizes,()=>true,()=>10000)));
test('secure coupon format',()=>{const codes=Array.from({length:100},generateRewardCode);assert.equal(new Set(codes).size,100);for(const code of codes)assert.match(code,/^MB-[A-F0-9]{28}$/);});
