jest.mock('@mrtpvrest/database',()=>({prisma:{}}));
jest.mock('../src/middleware/auth.middleware',()=>({userHasPermission:()=>true,hasValidOverride:()=>false}));
const {initialCampaign,choosePrize,generateRewardCode}=require('../src/services/conecta-rewards.core');
const {calculateReward,codeOf}=require('../src/services/reward-redemption.service');
describe('Conecta reward selection',()=>{
 test('disabled defaults and all 10,000 possible outcomes',()=>{
  expect(initialCampaign.enabled).toBe(false);
  const counts={};for(let i=0;i<10000;i++){const p=choosePrize(initialCampaign.prizes,()=>true,()=>i);counts[p.id]=(counts[p.id]||0)+1;}
  initialCampaign.prizes.forEach(p=>expect(counts[p.id]).toBe(p.weight*100));
 });
 test('exhaustion converts to no-win; invalid distribution rejected',()=>{
  expect(choosePrize(initialCampaign.prizes,()=>false,()=>0).id).toBe('none');
  expect(()=>choosePrize(initialCampaign.prizes.slice(1),()=>true)).toThrow('INVALID_DISTRIBUTION');
 });
 test('secure codes match supported scanner format',()=>{
  const codes=Array.from({length:100},generateRewardCode);
  expect(new Set(codes).size).toBe(100);
  codes.forEach(c=>expect(codeOf(c)).toMatch(/^MB-[A-F0-9]{28}$/));
  expect(()=>codeOf('MB-123')).toThrow();
 });
});
const order={paymentStatus:'PENDING',status:'CONFIRMED',source:'TPV',orderType:'DINE_IN',locationId:'loc',discount:0,promoDiscount:0,pointsUsed:0,subtotal:300,total:300,items:[{id:'line',menuItemId:'burger',price:120,quantity:2,modifiers:[{modifierId:'cheese',priceAdd:20}]}]};
describe('Conecta server-side quote',()=>{
 test.each([
  [{type:'PERCENTAGE',value:10,estimatedCost:50,minOrder:0},30],
  [{type:'PERCENTAGE',value:15,estimatedCost:20,minOrder:0},20],
  [{type:'PRODUCT',menuItemId:'burger',minOrder:0},100],
  [{type:'MODIFIER',menuItemId:'burger',modifierId:'cheese',minOrder:0},20],
  [{type:'BUY_ONE_GET_ONE',menuItemId:'burger',minOrder:0},100],
 ])('calculates prize %j from real order', (prize,discount)=>expect(calculateReward(order,prize)).toMatchObject({discount,total:300-discount}));
 test('rejects stacked promotion, missing product, minimum not met, quantity and non-TPV source',()=>{
  const p={type:'PERCENTAGE',value:10,estimatedCost:50,minOrder:0};
  expect(()=>calculateReward({...order,promoDiscount:10},p)).toThrow();
  expect(()=>calculateReward(order,{type:'PRODUCT',menuItemId:'missing',minOrder:0})).toThrow();
  expect(()=>calculateReward(order,{type:'PRODUCT',menuItemId:'burger',minOrder:201})).toThrow();
  expect(()=>calculateReward({...order,items:[{...order.items[0],quantity:1}]},{type:'BUY_ONE_GET_ONE',menuItemId:'burger',minOrder:0})).toThrow();
  expect(()=>calculateReward({...order,source:'WEB'},p)).toThrow();
  expect(()=>calculateReward({...order,paymentStatus:'PAID'},p)).toThrow();
 });
});
