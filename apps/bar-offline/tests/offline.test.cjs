const {JSDOM,VirtualConsole}=require(process.env.JSDOM_MODULE||'jsdom');
const fs=require('fs'),assert=require('assert'),crypto=require('crypto').webcrypto,path=require('path');
const assets=path.resolve(__dirname,'../android/app/src/main/assets');
let html=fs.readFileSync(path.join(assets,'bar.html'),'utf8').replace(/<script src="([^"]+)"><\/script>/g,(_,n)=>'<script>'+fs.readFileSync(path.join(assets,n),'utf8')+'</script>');
let disk='[]',errors=[],networkOnline=false,linked=false,ack=0,uploadAttempts=0;
function start(){let v=new VirtualConsole();v.on('jsdomError',e=>errors.push(e.message));const dom=new JSDOM(html,{url:'https://local.bar.test/',runScripts:'dangerously',virtualConsole:v,beforeParse(w){Object.defineProperty(w,'crypto',{value:crypto});w.TextEncoder=TextEncoder;w.confirm=()=>true;w.alert=m=>{throw Error('Alert: '+m)};w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')};w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');this.dispatchEvent(new w.Event('close'))};w.BarDevice={read:()=>disk,store:s=>{let x=JSON.parse(s),prev=JSON.parse(disk);assert(x.revision>(prev.revision||0));disk=s;return true},printTicket:()=>{},cloud:(id,action,args)=>setTimeout(()=>{let out={ok:true,result:{linked,hasIdentity:linked,lastRevision:ack,storedAt:ack?'2026-12-19T18:00:00Z':''}};if(action==='pair'){linked=true;out.result.linked=true;out.result.hasIdentity=true;out.result.recoveryCode='BAR4.test'}else if(action==='upload'){uploadAttempts++;if(!networkOnline)out={ok:false,error:'Offline',status:0};else{ack=JSON.parse(disk).revision;out.result.lastRevision=ack;out.result.storedAt='2026-12-19T18:00:00Z'}}w.barCloudResult(id,out)},5)}}});return dom}
let d=start(),w=d.window,doc=w.document;const run=s=>w.eval(s),field=(id,n,v)=>doc.querySelector('#'+id+' [name="'+n+'"]').value=v;
const pause=(ms=300)=>new Promise(r=>setTimeout(r,ms));
async function submit(id){doc.getElementById(id).dispatchEvent(new w.Event('submit',{cancelable:true}));await pause();let err=doc.querySelector(id==='authForm'?'#authError':'#formError')?.textContent;if(err)throw Error(err)}
function text(s){assert(doc.querySelector('main').textContent.includes(s),'missing '+s)}
(async()=>{
 field('authForm','name','Alex');field('authForm','pin','654321');field('authForm','confirm','654321');await submit('authForm');text('Panel de control');
 assert.equal(ack,0);assert.equal(uploadAttempts,0);
 run('go(5); employeeEdit(-1)');field('adminForm','name','Caja Uno');field('adminForm','role','cashier');field('adminForm','pin','123456');await submit('adminForm');
 run('go(7);ingredientEdit(-1)');field('adminForm','name','Tequila');field('adminForm','initial',0);field('adminForm','min',100);await submit('adminForm');
 run('stockEdit(0)');field('adminForm','qty',1);field('adminForm','pack',750);field('adminForm','cost',450);field('adminForm','detail','Factura proveedor 1');await submit('adminForm');
 assert.equal(run('stock(db.ingredients[0].id)'),750);assert.equal(run('db.ingredients[0].costMicros'),600000);
 run('go(6);recipeEdit(3)');doc.querySelector('#adminForm input[name^=q_] ').value='45';await submit('adminForm');
 assert.equal(run('recipeCost(menu[3]).total'),2700);
 run('go(3);openShift()');field('adminForm','opening',500);await submit('adminForm');
 run('go(0,0);add(3);send()');assert.equal(run('stock(db.ingredients[0].id)'),705);assert.equal(run('orders[0].costCents'),2700);
 run('go(1);advance([0],0);advance([0],1);go(0,0);pay()');field('charge','tip',10);await submit('charge');assert.equal(run('orders[0].paid'),true);
 run('go(7);stockEdit(0)');field('adminForm','qty',1);field('adminForm','pack',750);field('adminForm','cost',600);field('adminForm','detail','Factura proveedor 2');await submit('adminForm');
 assert.equal(run('stock(db.ingredients[0].id)'),1455);assert.equal(run('db.ingredients[0].costMicros'),Math.round(1023000000/1455));assert.equal(run('orders[0].costCents'),2700);assert.equal(run('recipeCost(menu[3]).total'),3164);
 run('go(3)');text('$605.00');run('closeShift()');field('adminForm','counted',605);await submit('adminForm');assert.equal(run('db.shifts[0].expected'),60500);
 run('go(8)');text('$95.00');text('$27.00');text('$68.00');
 const offlineRev=JSON.parse(disk).revision;assert(offlineRev>10);assert.equal(ack,0);
 run('go(10);cloudPair()');field('adminForm','email','test@example.test');field('adminForm','password','not-a-real-password');await submit('adminForm');await pause();run("if(admin.open)admin.close()");assert(linked);assert(!disk.includes('not-a-real-password'));assert(!disk.includes('BAR4.test'));
 await run('runBackup(true)');await pause();assert(uploadAttempts>0);assert.equal(ack,0);assert(JSON.parse(disk).revision>=offlineRev);assert(run('cloudError').includes('Offline'));
 networkOnline=true;await run('runBackup(true)');await pause();assert.equal(ack,JSON.parse(disk).revision);assert.equal(run('cloudState.lastRevision'),ack);
 run('go(3);openShift()');field('adminForm','opening',300);await submit('adminForm');assert(JSON.parse(disk).revision>ack);
 d.window.close();d=start();w=d.window;doc=w.document;
 field('authForm','user',run('db.employees[1].id'));field('authForm','pin','123456');await submit('authForm');text('Plano de mesas');assert(!doc.getElementById('tabs').textContent.includes('Empleados'));assert.equal(run('orders.length'),1);assert.equal(run('stock(db.ingredients[0].id)'),1455);assert.equal(run('orders[0].costCents'),2700);
 assert(!disk.includes('654321'));assert(!disk.includes('123456'));assert.equal(errors.length,0);
 console.log('PASS local-first: offline setup, employees, opening shift, purchase pack/unit conversion, weighted average, recipe cost, price/cost snapshot, sale/dispatch/payment, offline close, profit report, failed cloud upload, local revision preserved, confirmed retry, restart & permissions.');
 d.window.close();
})().catch(e=>{console.error(e,errors);d.window.close();process.exit(1)});
