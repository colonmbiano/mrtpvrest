'use strict';
// MRTPVREST Bar v0.3 — extension of the original POS, with device-local data.
const roles={admin:'Propietario',manager:'Gerente',cashier:'Cajero',server:'Mesero',bar:'Bartender',kitchen:'Cocina'};
const allowed={admin:[0,1,2,3,4,5,6,7,8,9,10],manager:[0,1,2,3,4,5,6,7,8,9],cashier:[0,3,9],server:[0,9],bar:[1],kitchen:[2]};
const initialMenu=menu.map(p=>[...p,true,0,{}]);
const initialTables=tables.map((name,i)=>({name,zone:i<6?'Salón':i<8?'Barra':'VIP',active:true}));
let db={version:3,employees:[],menu:initialMenu,tables:initialTables,ingredients:[],movements:[],shifts:[],reservations:[],audit:[],attendance:[],settings:{business:'Bar Latino',currency:'MXN'}};
let activeUser=null,failures=0,blockedUntil=0,remoteItems=[],adminHandler=null;
let localRevision=0, restoredFlag=false;
const auth=$('authDialog'), admin=$('adminDialog'), af=$('authForm'), form=$('adminForm');
const uid=()=>crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b=>b.toString(16).padStart(2,'0')).join('');
const now=()=>Date.now(), dateLabel=v=>v?new Date(v).toLocaleString('es-MX'):'—';
const localDate=v=>{const d=new Date(v);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')};
const asCents=v=>Math.round(Number(v)*100);
const validNum=(v,min=0,max=999999)=>Number.isFinite(Number(v))&&Number(v)>=min&&Number(v)<=max&&String(v).trim()!=='';
const role=()=>activeUser?.role;
const employeeAttendance=id=>db.attendance.find(a=>a.employee===id&&!a.out);
function clockAttendance(){if(!activeUser)return;const a=employeeAttendance(activeUser.id);if(a){if(!confirm('¿Registrar salida de personal?'))return;a.out=now();log('Salida de personal')}else{db.attendance.push({employee:activeUser.id,in:now(),out:null});log('Entrada de personal')}persist()}
const isManager=()=>['admin','manager'].includes(role());
const can=n=>!!activeUser&&allowed[role()]?.includes(n);
const canSell=()=>['admin','manager','cashier','server'].includes(role());
const canCharge=()=>['admin','manager','cashier'].includes(role());
const currentShift=()=>db.shifts.find(s=>!s.closed);
const whoName=id=>db.employees.find(e=>e.id===id)?.name||'Sin asignar';
function loadState(){
 try{
  const raw=device?device.read():localStorage.getItem(key);
  const saved=raw?JSON.parse(raw):[];
  if(Array.isArray(saved)){orders=saved}
  else if(saved&&saved.version===3&&Array.isArray(saved.orders)&&saved.db&&Array.isArray(saved.db.employees)&&Array.isArray(saved.db.menu)&&Array.isArray(saved.db.tables)){orders=saved.orders;db=saved.db;db.attendance??=[];localRevision=Number.isSafeInteger(saved.revision)&&saved.revision>=0?saved.revision:0}
  else throw Error('Formato desconocido');
  menu.splice(0,menu.length,...db.menu);tables.splice(0,tables.length,...db.tables.map(x=>x.name));
  for(const o of orders){if(!menu[o.p])throw Error('Producto faltante');o.priceCents??=asCents(menu[o.p][1]);o.productName??=menu[o.p][0];o.id??=uid();o.payments??=(o.paid?[{id:uid(),amount:o.priceCents,tip:0,method:'Efectivo',time:o.time}]:[]);}
 }catch(e){document.body.dataset.readError='true';alert('No se pudieron leer los datos. No se modificarán: '+e.message)}
}
function log(action,detail=''){db.audit.push({id:uid(),time:now(),actor:activeUser?.id||null,action,detail:String(detail).slice(0,500)})}
function persist(refresh=true){
 if(document.body.dataset.readError){alert('Almacenamiento no disponible. No se guardaron los cambios.');return false}
 const next=localRevision+1;
 try{const raw=JSON.stringify({version:3,revision:next,restored:restoredFlag,orders,db});if(device){if(!device.store(raw))throw Error('storage')}else localStorage.setItem(key,raw);localRevision=next;restoredFlag=false}
 catch(e){alert('No se pudo guardar. Se recargarán los datos anteriores.');location.reload();return false}
 if(refresh)render();if(typeof scheduleBackup==='function')scheduleBackup();return true
}
save=()=>persist();
loadState();
function syncMaster(){menu.splice(0,menu.length,...db.menu);tables.splice(0,tables.length,...db.tables.map(x=>x.name))}
async function hashPin(pin,salt){
 if(!crypto.subtle){if(!globalThis.CryptoJS)throw Error('Este navegador no permite proteger el PIN. Actualiza Android System WebView.');return CryptoJS.PBKDF2(pin,salt,{keySize:8,iterations:120000,hasher:CryptoJS.algo.SHA256}).toString(CryptoJS.enc.Hex)}
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveBits']);
 return Array.from(new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode(salt),iterations:120000,hash:'SHA-256'},key,256))).map(b=>b.toString(16).padStart(2,'0')).join('')
}
const pinOK=p=>/^\d{6,8}$/.test(p);
const field=(title,name,type='text',value='',attrs='')=>'<label>'+esc(title)+'<input name="'+name+'" type="'+type+'" value="'+esc(value)+'" '+attrs+'></label>';
const options=(items,selected)=>items.map(([v,n])=>'<option value="'+esc(v)+'" '+(String(v)===String(selected)?'selected':'')+'>'+esc(n)+'</option>').join('');
const select=(title,name,items,selected)=>'<label>'+esc(title)+'<select name="'+name+'" required>'+options(items,selected)+'</select></label>';
function login(){
 activeUser=null;cart=[];t=-1;tabs.innerHTML='';view.innerHTML='<div class="empty">Inicia sesión para acceder a MRTPVREST Bar.</div>';
 const setup=!db.employees.length;
 $('authTitle').textContent=setup?'Configura tu bar':'Selecciona tu usuario';
 $('authHelp').textContent=setup?'Crea el propietario de este dispositivo. Conserva el PIN en un lugar seguro.':'El PIN protege las funciones autorizadas en este dispositivo.';
 $('authError').textContent='';
 af.innerHTML=(setup?field('Nombre del propietario','name','text','','required maxlength="80"'):select('Usuario','user',db.employees.filter(e=>e.active).map(e=>[e.id,e.name+' · '+roles[e.role]])))+field('PIN de 6 a 8 dígitos','pin','password','','required inputmode="numeric" minlength="6" maxlength="8" autocomplete="off"')+(setup?field('Confirma el PIN','confirm','password','','required inputmode="numeric" minlength="6" maxlength="8"'): '')+'<button class="pay">'+(setup?'Crear propietario':'Entrar')+'</button>';
 if(!auth.open)auth.showModal();
}
auth.addEventListener('cancel',e=>e.preventDefault());
af.onsubmit=async e=>{
 e.preventDefault();const f=Object.fromEntries(Array.from(af.elements).filter(x=>x.name&&!x.disabled).map(x=>[x.name,x.value])),button=af.querySelector('button');$('authError').textContent='';
 if(now()<blockedUntil){$('authError').textContent='Espera un minuto antes de reintentar.';return}
 if(!pinOK(f.pin)){$('authError').textContent='El PIN debe contener entre 6 y 8 dígitos.';return}
 button.disabled=true;
 try{
  let emp;
  if(!db.employees.length){if(!f.name.trim()||f.pin!==f.confirm)throw Error('Verifica el nombre y la confirmación del PIN.');const salt=uid();emp={id:uid(),name:f.name.trim(),role:'admin',active:true,salt,hash:await hashPin(f.pin,salt)};db.employees.push(emp);activeUser=emp;log('Propietario creado');if(!persist(false))return}
  else{emp=db.employees.find(x=>x.id===f.user&&x.active);if(!emp||await hashPin(f.pin,emp.salt)!==emp.hash){failures++;if(failures>=5){blockedUntil=now()+60000;failures=0}throw Error('PIN incorrecto.')}activeUser=emp;log('Inicio de sesión');if(!persist(false))return}
  failures=0;af.reset();auth.close();page=isManager()?4:allowed[role()][0];t=-1;render();
 }catch(e){$('authError').textContent=e.message}finally{button.disabled=false}
};
function logout(){if(cart.length&&!confirm('¿Descartar la ronda que no has enviado?'))return;log('Salida de sesión');persist(false);login()}
function requireShift(){if(currentShift())return true;alert('Abre un turno de caja antes de registrar ventas.');if(can(3))go(3);return false}
const originalGo=go;go=(n,table=-1)=>{if(!can(n)){alert('No tienes permiso para esta sección.');return}if(n===0&&table>=0&&(!canSell()||db.tables[table]?.active===false))return;originalGo(n,table)};
function setZone(n){zoneFilter=['Todas',...zoneGroups().map(z=>z[0])][n]||'Todas';renderFloor()}
function zoneGroups(){const groups=new Map();db.tables.forEach((v,i)=>{if(!v.active)return;if(!groups.has(v.zone))groups.set(v.zone,[]);groups.get(v.zone).push(i)});return [...groups.entries()]}
const originalAdd=add;add=p=>{if(!canSell()||!requireShift()||menu[p]?.[6]===false)return;originalAdd(p)};
const originalRepeat=repeat;repeat=()=>{if(!canSell()||!requireShift())return;const a=aRepeat().filter(x=>menu[x.p][6]!==false);cart=a;renderAccount()};
const stock=id=>db.movements.filter(m=>m.ingredient===id).reduce((a,m)=>a+m.delta,0);
const stockLabel=n=>Number(n.toFixed(3)).toLocaleString('es-MX');
function movement(ingredient,delta,type,detail,orderId=null){db.movements.push({id:uid(),ingredient,delta,type,detail,time:now(),actor:activeUser?.id,orderId})}
send=()=>{
 if(!canSell()||!requireShift()||!cart.length||t<0)return;
 if(cart.some(i=>menu[i.p][6]===false)){alert('Hay un producto desactivado en la ronda.');return}
 const batch=orders.length,time=now(),shift=currentShift();
 const draft=cart.map(i=>{const p=menu[i.p];const cost=recipeCost(p);return {...i,p:i.p,id:uid(),productName:p[0],priceCents:asCents(p[1]),costCents:cost.complete?cost.total:null,costStatus:cost.complete?'known':'missing',costBreakdown:cost.lines,recipe:{...(p[8]||{})},t,g:guest,batch,state:0,time,employee:activeUser.id,shift:shift.id,payments:[]}});
 const required={};draft.forEach(o=>Object.entries(o.recipe).forEach(([id,q])=>required[id]=(required[id]||0)+q));
 const shortage=Object.entries(required).filter(([id,q])=>stock(id)+0.000001<q).map(([id])=>db.ingredients.find(i=>i.id===id)?.name||id);
 if(shortage.length){alert('Inventario insuficiente: '+shortage.join(', ')+'. Registra una entrada o ajuste antes de enviar.');return}
 orders.push(...draft);draft.forEach(o=>Object.entries(o.recipe).forEach(([id,q])=>movement(id,-q,'Consumo',o.productName,o.id)));
 log('Ronda enviada',tables[t]+' · '+draft.length+' productos');cart=[];save()
};
const originalAdvance=advance;advance=(indices,state)=>{if(!can(page)||![1,2].includes(page))return;log('Comanda '+(state===0?'en preparación':'lista'),indices.length+' productos');originalAdvance(indices,state)};
const originalPay=pay;pay=()=>{if(!canCharge()){alert('Solo caja o un gerente puede cobrar.');return}if(!requireShift())return;originalPay()};
charge.onsubmit=e=>{
 e.preventDefault();const a=account(),amount=cents(fields.amount),tip=cents(fields.tip);
 if(!canCharge()||!currentShift()||!checkout.open||!a.length||cart.length||a.some(i=>i.state!==2)||!charge.checkValidity()||!Number.isInteger(amount)||!Number.isInteger(tip)||amount>balance(a)||amount<=0||tip<0)return;
 const settled=amount===balance(a);a.forEach(i=>{i.payments??=[];i.paid=settled});
 a[0].payments.push({id:uid(),amount,tip,method:fields.method.value,time:now(),employee:activeUser.id,shift:currentShift().id});
 log('Pago registrado',tables[t]+' · '+format(amount)+' + '+format(tip)+' propina');checkout.close();save();
};
const originalTransfer=tableForm.onsubmit;
tableForm.onsubmit=e=>{if(!canSell())return;log('Movimiento de mesa',tables[t]+' → '+tables[Number(tableForm.elements.destination.value)]);originalTransfer(e)};
const originalOpenTransfer=openTransfer;openTransfer=mode=>{if(!canSell())return;originalOpenTransfer(mode);for(const o of [...tableForm.elements.destination.options])if(!db.tables[Number(o.value)]?.active)o.remove();if(tableDialog.open&&!tableForm.elements.destination.options.length){tableDialog.close();alert('No hay destinos activos disponibles.')}};
function editModal(title,html,handler,submit='Guardar'){
 $('adminTitle').textContent=title;form.innerHTML=html+'<div class="actionbar"><button class="pay">'+esc(submit)+'</button><button type="button" onclick="document.getElementById(\'adminDialog\').close()">Cancelar</button></div><p id="formError" class="danger" role="alert"></p>';adminHandler=handler;admin.showModal()
}
form.onsubmit=async e=>{e.preventDefault();const b=form.querySelector('button.pay');b.disabled=true;try{await adminHandler(Object.fromEntries(Array.from(form.elements).filter(x=>x.name&&!x.disabled).map(x=>[x.name,x.value])));if(admin.open)admin.close();if(activeUser)persist()}catch(e){$('formError').textContent=e.message}finally{b.disabled=false}};
const head=(title,desc,actions='')=>'<div class="section-head"><div><h1>'+esc(title)+'</h1><p>'+esc(desc)+'</p></div><div class="actionbar">'+actions+'</div></div>';
const metric=(label,value)=>'<article class="metric"><small>'+esc(label)+'</small><strong>'+esc(value)+'</strong></article>';
const kpis=items=>'<div class="kpi-grid" style="margin-bottom:14px">'+items.map(x=>metric(...x)).join('')+'</div>';
const panel=(title,content)=>'<article class="panel stack"><h2>'+esc(title)+'</h2>'+content+'</article>';
const grid=content=>'<div class="admin-grid">'+content+'</div>';
const empty=msg=>'<div class="empty">'+esc(msg)+'</div>';
const table=(cols,rows)=>rows.length?'<div class="admin-table"><table><thead><tr>'+cols.map(c=>'<th>'+esc(c)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':empty('Sin registros');
const openOrders=()=>orders.filter(o=>!o.paid&&!o.voided);
const allPayments=()=>payments(orders.filter(o=>!o.voided));
const shiftPayments=s=>allPayments().filter(p=>p.shift===s?.id);
const shiftCash=s=>s.opening+shiftPayments(s).filter(p=>p.method==='Efectivo').reduce((a,p)=>a+p.amount+p.tip,0)+s.movements.reduce((a,m)=>a+m.delta,0);
const totals=ps=>({sales:total(ps,'amount'),tips:total(ps,'tip'),cash:ps.filter(p=>p.method==='Efectivo').reduce((n,p)=>n+p.amount+p.tip,0)});
function renderDashboard(){
 const today=localDate(now()),ps=allPayments().filter(p=>p.time&&localDate(p.time)===today),v=totals(ps),open=openOrders();
 const activeTables=db.tables.filter(x=>x.active).length,occupied=new Set(open.map(o=>o.t)).size,low=db.ingredients.filter(i=>stock(i.id)<=i.min);
 view.innerHTML=head('Panel de control',db.settings.business+' · '+new Date().toLocaleDateString('es-MX'),btn('Nueva cuenta','go(0)','primary')+btn('Caja','go(3)'))+kpis([['Ventas de hoy',format(v.sales)],['Propinas de hoy',format(v.tips)],['Por cobrar',format(balance(open))],['Mesas ocupadas',occupied+' / '+activeTables],['Comandas por preparar',String(open.filter(o=>o.state<2).length)],['Inventario bajo',String(low.length)]])+
 grid(panel('Ventas por método',table(['Método','Consumo','Propinas'],['Efectivo','Tarjeta','Transferencia'].map(m=>[m,format(total(ps.filter(p=>p.method===m),'amount')),format(total(ps.filter(p=>p.method===m),'tip'))])))+
 panel('Operación actual',table(['Mesa','Productos','Saldo'],[...new Set(open.map(o=>o.t))].map(id=>[esc(tables[id]),String(tableOrders(id).length),btn(format(balance(tableOrders(id))),'go(0,'+id+')','tiny')]))+
 btn('Ver comandas de barra','go(1)','full')+btn('Ver comandas de cocina','go(2)','full'))+
 panel('Alertas de almacén',low.length?table(['Insumo','Existencia','Mínimo'],low.map(i=>[esc(i.name),'<b class="danger">'+stockLabel(stock(i.id))+' '+esc(i.unit)+'</b>',stockLabel(i.min)])):empty(db.ingredients.length?'Sin alertas':'Configura insumos y recetas'))+
 panel('Actividad reciente',table(['Hora','Acción','Usuario'],db.audit.slice(-6).reverse().map(a=>[esc(dateLabel(a.time)),esc(a.action)+'<small>'+esc(a.detail)+'</small>',esc(whoName(a.actor))]))))
}
function renderEmployees(){
 if(!isManager())return;view.innerHTML=head('Empleados','Usuarios, PIN y permisos por rol',btn('Nuevo empleado','employeeEdit(-1)','primary'))+panel('Personal',table(['Empleado','Rol','Estado','Acciones'],db.employees.map((e,i)=>[esc(e.name),esc(roles[e.role]),e.active?'<span class="pill green">Activo</span>':'<span class="pill red">Inactivo</span>',(role()==='admin'||!['admin','manager'].includes(e.role))?btn('Editar','employeeEdit('+i+')','tiny'):'—'])))+'<div style="height:14px"></div>'+panel('Asistencia del personal',table(['Empleado','Entrada','Salida'],db.attendance.slice(-100).reverse().map(a=>[esc(whoName(a.employee)),esc(dateLabel(a.in)),a.out?esc(dateLabel(a.out)):'En turno'])))+grid(panel('Permisos',table(['Rol','Acceso'],Object.entries(allowed).map(([r,p])=>[esc(roles[r]),esc(p.map(n=>pages[n]).join(', '))]))))
}
function employeeEdit(i){if(!isManager())return;const old=db.employees[i];if(old&&role()!=='admin'&&['admin','manager'].includes(old.role))return;
 const rs=Object.entries(roles).filter(([r])=>role()==='admin'||!['admin','manager'].includes(r));
 editModal(old?'Editar empleado':'Nuevo empleado','<div class="form-grid">'+field('Nombre','name','text',old?.name||'','required maxlength="80"')+select('Rol','role',rs,old?.role||'server')+select('Estado','active',[['true','Activo'],['false','Inactivo']],old?.active??true)+field(old?'Nuevo PIN (opcional)':'PIN de 6 a 8 dígitos','pin','password','',(old?'':'required ')+'inputmode="numeric" minlength="6" maxlength="8" autocomplete="off"')+'</div>',async f=>{
  if(!f.name.trim()||!rs.some(([r])=>r===f.role))throw Error('Datos de empleado inválidos.');
  if(old?.id===activeUser.id&&(f.active==='false'||f.role!==old.role))throw Error('No puedes desactivar o cambiar tu propio rol.');
  if(old?.role==='admin'&&(!db.employees.some(e=>e.id!==old.id&&e.role==='admin'&&e.active))&&(f.role!=='admin'||f.active==='false'))throw Error('Debe quedar un propietario activo.');
  const e={...(old||{id:uid()}),name:f.name.trim(),role:f.role,active:f.active==='true'};
  if(f.pin){if(!pinOK(f.pin))throw Error('PIN inválido.');e.salt=uid();e.hash=await hashPin(f.pin,e.salt)}if(!e.hash)throw Error('El PIN es obligatorio.');
  if(old)db.employees[i]=e;else db.employees.push(e);if(e.id===activeUser.id)activeUser=e;log(old?'Empleado actualizado':'Empleado creado',e.name+' · '+roles[e.role])
 })
}
const categoryItems=()=>categories.slice(1).map(([v])=>[v,v]);
function renderCatalog(){if(!isManager())return;view.innerHTML=head('Productos y precios','Catálogo local · las ventas anteriores conservan su precio',btn('Nuevo producto','productEdit(-1)','primary'))+panel('Catálogo',table(['Producto','Categoría','Precio','Costo unitario','Estado','Acciones'],menu.map((p,i)=>[esc(p[0]),esc(p[3]),format(asCents(p[1])),format(asCents(p[7]||0)),p[6]===false?'Inactivo':'Activo',btn('Editar','productEdit('+i+')','tiny')+btn('Receta','recipeEdit('+i+')','tiny')])));}
function productEdit(i){if(!isManager())return;const p=menu[i];editModal(p?'Editar producto':'Nuevo producto','<div class="form-grid">'+field('Nombre','name','text',p?.[0]||'','required maxlength="100"')+select('Categoría','cat',categoryItems(),p?.[3]||'Cócteles')+field('Precio de venta MXN','price','number',p?.[1]??'','required min="0.01" max="999999" step="0.01"')+field('Costo manual MXN (sin receta)','cost','number',p?.[7]??0,'required min="0" max="999999" step="0.01"')+select('Estado','active',[['true','Activo'],['false','Inactivo']],p?.[6]!==false)+'</div>',f=>{
 if(!f.name.trim()||!validNum(f.price,.01)||!validNum(f.cost)||!categoryItems().some(([c])=>c===f.cat))throw Error('Datos de producto inválidos.');
 if(p&&p[3]!==f.cat&&openOrders().some(o=>o.p===i))throw Error('Finaliza comandas abiertas antes de cambiar la categoría.');
 const row=[f.name.trim(),asCents(f.price)/100,p?.[2]||0,f.cat,p?.[4]||'',p?.[5]||categories.find(x=>x[0]===f.cat)?.[1]||'•',f.active==='true',asCents(f.cost)/100,p?.[8]||{},p?.[9]||0,p?.[10]??65];if(p)db.menu[i]=row;else db.menu.push(row);syncMaster();log(p?'Producto actualizado':'Producto creado',row[0])
})}
function recipeEdit(i){if(!isManager())return;const p=menu[i];if(!p)return;if(!db.ingredients.length){alert('Crea primero insumos en Inventario.');go(7);return}editModal('Receta · '+p[0],'<p class="muted">Cantidad de cada insumo por producto vendido. Cero significa que no se utiliza.</p><div class="form-grid">'+db.ingredients.map(x=>field(x.name+' ('+x.unit+')','q_'+x.id,'number',p[8]?.[x.id]||0,'required min="0" max="999999" step="0.001"')).join('')+'</div>',f=>{const r={};for(const x of db.ingredients){const v=f['q_'+x.id];if(!validNum(v))throw Error('Cantidad inválida.');if(Number(v)>0)r[x.id]=Number(v)}p[8]=r;db.menu[i]=p;log('Receta actualizada',p[0])})}
function importCatalog(){if(!isManager()){alert('Solo administración puede importar.');return}if(!confirm('¿Agregar productos nuevos al catálogo local? No cambiará precios anteriores.'))return;let count=0;for(const p of remoteItems){if(typeof p.name!=='string'||!validNum(p.price,.01)||menu.some(x=>x[0].toLowerCase()===p.name.toLowerCase()))continue;db.menu.push([p.name.slice(0,100),asCents(p.price)/100,0,'Sin alcohol','','•',true,0,{}]);count++}syncMaster();log('Catálogo importado',count+' productos nuevos (revisar categoría y receta)');remote.close();persist();alert(count+' productos agregados. Revisa sus categorías y recetas.')}
function renderInventory(){if(!isManager())return;view.innerHTML=head('Inventario','Entradas, mermas, ajustes y consumo por receta',btn('Nuevo insumo','ingredientEdit(-1)','primary'))+kpis([['Insumos',String(db.ingredients.length)],['Existencia baja',String(db.ingredients.filter(i=>stock(i.id)<=i.min).length)],['Movimientos',String(db.movements.length)]])+panel('Existencias teóricas',table(['Insumo','Unidad','Existencia','Mínimo','Acciones'],db.ingredients.map((i,n)=>[esc(i.name),esc(i.unit),'<b class="'+(stock(i.id)<=i.min?'danger':'green')+'">'+stockLabel(stock(i.id))+'</b>',stockLabel(i.min),btn('Entrada / ajuste','stockEdit('+n+')','tiny')+btn('Editar','ingredientEdit('+n+')','tiny')])))+'<div style="height:14px"></div>'+panel('Movimientos recientes',table(['Fecha','Insumo','Tipo','Cantidad','Motivo','Usuario'],db.movements.slice(-100).reverse().map(m=>[esc(dateLabel(m.time)),esc(db.ingredients.find(i=>i.id===m.ingredient)?.name||m.ingredient),esc(m.type),stockLabel(m.delta),esc(m.detail),esc(whoName(m.actor))])))}
function ingredientEdit(i){if(!isManager())return;const old=db.ingredients[i];editModal(old?'Editar insumo':'Nuevo insumo','<div class="form-grid">'+field('Nombre','name','text',old?.name||'','required maxlength="80"')+select('Unidad','unit',[['ml','Mililitros (ml)'],['g','Gramos (g)'],['pza','Piezas'],['L','Litros'],['kg','Kilogramos']],old?.unit||'ml')+field('Existencia mínima','min','number',old?.min??0,'required min="0" step="0.001"')+(old?'':field('Existencia inicial','initial','number',0,'required min="0" step="0.001"'))+'</div>',f=>{if(!f.name.trim()||!validNum(f.min)||(!old&&!validNum(f.initial)))throw Error('Datos inválidos.');if(old&&old.unit!==f.unit&&(db.movements.some(m=>m.ingredient===old.id)||menu.some(p=>p[8]?.[old.id])))throw Error('No cambies unidades de un insumo con movimientos o recetas.');const x={id:old?.id||uid(),name:f.name.trim(),unit:f.unit,min:Number(f.min)};if(old)db.ingredients[i]=x;else{db.ingredients.push(x);if(Number(f.initial))movement(x.id,Number(f.initial),'Inicial','Alta de insumo')}log('Insumo guardado',x.name)})}
function stockEdit(i){if(!isManager())return;const x=db.ingredients[i];if(!x)return;editModal('Movimiento · '+x.name,'<p>Existencia actual: <b>'+stockLabel(stock(x.id))+' '+esc(x.unit)+'</b></p>'+select('Movimiento','type',[['Compra','Entrada / compra'],['Merma','Merma / salida'],['Conteo','Conteo físico']],'Compra')+field('Cantidad en '+x.unit,'qty','number','','required min="0" step="0.001"')+field('Motivo, proveedor o referencia','detail','text','','required maxlength="160"'),f=>{if(!validNum(f.qty)||!f.detail.trim())throw Error('Verifica cantidad y motivo.');const q=Number(f.qty),delta=f.type==='Conteo'?q-stock(x.id):f.type==='Merma'?-q:q;if(!delta)throw Error('No hay cambio de existencia.');if(stock(x.id)+delta < -0.00001)throw Error('La salida supera la existencia.');movement(x.id,delta,f.type,f.detail.trim());log('Movimiento de almacén',x.name+' '+stockLabel(delta)+' '+x.unit)})}
function renderCash(){if(!can(3))return;const s=currentShift(),ps=s?shiftPayments(s):[],v=totals(ps);
 view.innerHTML=head('Caja y turnos','Arqueo de efectivo y registro por método de pago',s?btn('Entrada / salida','cashMovement()')+btn('Cerrar turno','closeShift()','primary'):btn('Abrir turno','openShift()','primary'))+(s?kpis([['Fondo inicial',format(s.opening)],['Ventas del turno',format(v.sales)],['Propinas',format(v.tips)],['Efectivo esperado',format(shiftCash(s))]])+grid(panel('Turno abierto', '<p>Abrió '+esc(whoName(s.actor))+'<small>'+esc(dateLabel(s.opened))+'</small></p>'+table(['Método','Consumo','Propinas'],['Efectivo','Tarjeta','Transferencia'].map(m=>[m,format(total(ps.filter(p=>p.method===m),'amount')),format(total(ps.filter(p=>p.method===m),'tip'))])))+panel('Movimientos de caja',table(['Fecha','Importe','Motivo'],s.movements.map(m=>[esc(dateLabel(m.time)),format(m.delta),esc(m.detail)])))):empty('Sin turno abierto. Abre caja antes de registrar ventas.'))+'<div style="height:14px"></div>'+panel('Historial de turnos',table(['Apertura','Cierre','Responsable','Esperado efectivo','Contado','Diferencia'],db.shifts.slice().reverse().map(x=>[esc(dateLabel(x.opened)),esc(dateLabel(x.closed)),esc(whoName(x.actor)),format(x.closed?x.expected:shiftCash(x)),x.closed?format(x.counted):'—',x.closed?format(x.counted-x.expected):'—'])))}
function openShift(){if(!canCharge()||currentShift())return;editModal('Abrir turno',field('Fondo inicial en efectivo MXN','opening','number',0,'required min="0" step="0.01"'),f=>{if(!validNum(f.opening)||currentShift())throw Error('Fondo inválido o turno ya abierto.');db.shifts.push({id:uid(),opened:now(),actor:activeUser.id,opening:asCents(f.opening),movements:[]});log('Turno abierto',format(asCents(f.opening)))})}
function cashMovement(){if(!canCharge()||!currentShift())return;editModal('Movimiento de efectivo',select('Tipo','type',[['in','Entrada'],['out','Salida']],'out')+field('Importe MXN','amount','number','','required min="0.01" step="0.01"')+field('Motivo obligatorio','detail','text','','required maxlength="160"'),f=>{const s=currentShift();if(!s||!validNum(f.amount,.01)||!f.detail.trim())throw Error('Datos inválidos.');const delta=asCents(f.amount)*(f.type==='out'?-1:1);if(shiftCash(s)+delta<0)throw Error('La salida supera el efectivo esperado.');s.movements.push({time:now(),delta,detail:f.detail.trim(),actor:activeUser.id});log('Movimiento de caja',format(delta)+' · '+f.detail.trim())})}
function closeShift(){if(!canCharge()||!currentShift())return;const s=currentShift();editModal('Cerrar turno','<div class="panel stack"><div class="between"><span>Efectivo esperado</span><b>'+format(shiftCash(s))+'</b></div><small>Las cuentas abiertas se conservan y podrán cobrarse en otro turno. Propinas en efectivo están incluidas.</small></div>'+field('Efectivo contado MXN','counted','number','','required min="0" step="0.01"')+field('Observación del corte','detail','text','','maxlength="160"'),f=>{if(!validNum(f.counted)||currentShift()!==s)throw Error('Importe inválido o turno cambiado.');s.expected=shiftCash(s);s.counted=asCents(f.counted);s.closed=now();s.closedBy=activeUser.id;s.detail=f.detail;log('Turno cerrado','Diferencia '+format(s.counted-s.expected))},'Confirmar corte')}
let reportFrom=localDate(now()),reportTo=reportFrom;
function inRange(v){return v&&localDate(v)>=reportFrom&&localDate(v)<=reportTo}
function reportDates(){reportFrom=$('reportFrom').value;reportTo=$('reportTo').value;if(reportFrom>reportTo){alert('El rango de fechas es inválido.');return}renderReports()}
function renderReports(){if(!isManager())return;const ps=allPayments().filter(x=>inRange(x.time)),v=totals(ps),sold=orders.filter(o=>!o.voided&&o.paid&&inRange(o.time)),voids=orders.filter(o=>o.voided&&inRange(o.voidTime));
 const byProduct=new Map();sold.forEach(o=>{let k=o.productName,r=byProduct.get(k)||[0,0,0];r[0]++;r[1]+=o.priceCents;r[2]+=o.costCents||0;byProduct.set(k,r)});
 view.innerHTML=head('Reportes','Consulta cobros por fecha; productos por fecha de comanda')+'<div class="panel form-grid" style="margin-bottom:14px"><label>Desde<input id="reportFrom" type="date" value="'+reportFrom+'"></label><label>Hasta<input id="reportTo" type="date" value="'+reportTo+'"></label>'+btn('Aplicar','reportDates()','primary')+btn('Ver CSV','reportCSV()')+'</div>'+kpis([['Cobrado',format(v.sales)],['Propinas',format(v.tips)],['Anulaciones',String(voids.length)],['Pagos',String(ps.length)]])+grid(panel('Cobros por método',table(['Método','Consumo','Propina'],['Efectivo','Tarjeta','Transferencia'].map(m=>[m,format(total(ps.filter(p=>p.method===m),'amount')),format(total(ps.filter(p=>p.method===m),'tip'))])))+panel('Cobros por cajero',table(['Empleado','Consumo','Propina'],[...new Set(ps.map(p=>p.employee))].map(i=>[esc(whoName(i)),format(total(ps.filter(p=>p.employee===i),'amount')),format(total(ps.filter(p=>p.employee===i),'tip'))])))+panel('Productos de cuentas liquidadas',table(['Producto','Unidades','Importe','Costo estimado'],[...byProduct.entries()].sort((a,b)=>b[1][1]-a[1][1]).map(([p,r])=>[esc(p),String(r[0]),format(r[1]),format(r[2])])))+panel('Propinas por cobrador',table(['Empleado','Total'],[...new Set(ps.map(p=>p.employee))].map(i=>[esc(whoName(i)),format(total(ps.filter(p=>p.employee===i),'tip'))]))))+'<div style="height:14px"></div>'+panel('Historial de cobros',table(['Fecha','Método','Consumo','Propina','Cajero'],ps.slice().reverse().map(p=>[esc(dateLabel(p.time)),esc(p.method),format(p.amount),format(p.tip),esc(whoName(p.employee))])))+'<div style="height:14px"></div>'+panel('Anulaciones',table(['Fecha','Producto','Importe original','Motivo','Autorizó'],voids.map(o=>[esc(dateLabel(o.voidTime)),esc(o.productName),format(o.priceCents),esc(o.voidReason),esc(whoName(o.voidBy))])))}
function copyTextModal(title,content){$('adminTitle').textContent=title;form.innerHTML='<p class="muted">Selecciona y copia el contenido para guardarlo fuera de la aplicación.</p><textarea readonly id="exportText" rows="10"></textarea><button type="button" onclick="document.getElementById(\'exportText\').select()">Seleccionar todo</button><button type="button" onclick="document.getElementById(\'adminDialog\').close()">Cerrar</button>';$('exportText').value=content;admin.showModal()}
function reportCSV(){if(!isManager())return;const cell=s=>'"'+String(s??'').replaceAll('"','""').replace(/^[=+@-]/,"'$&")+'"';copyTextModal('CSV de cobros',[['Fecha','Método','Consumo MXN','Propina MXN','Cajero'],...allPayments().filter(p=>inRange(p.time)).map(p=>[dateLabel(p.time),p.method,money(p.amount),money(p.tip),whoName(p.employee)])].map(a=>a.map(cell).join(',')).join('\n'))}
function renderReservations(){if(!can(9))return;view.innerHTML=head('Reservaciones','Agenda y asignación de mesas',btn('Nueva reserva','reserveEdit(-1)','primary'))+panel('Agenda',table(['Fecha','Cliente','Personas','Mesa','Estado','Contacto','Acciones'],db.reservations.slice().sort((a,b)=>a.when.localeCompare(b.when)).map(r=>[esc(r.when.replace('T',' ')),esc(r.name),String(r.people),esc(tables[r.table]||'Sin asignar'),esc(r.status),esc(r.contact||'—'),btn('Editar','reserveEdit('+db.reservations.indexOf(r)+')','tiny')])));}
function reserveEdit(i){if(!can(9))return;const r=db.reservations[i],active=db.tables.map((x,n)=>[n,x.name]).filter(([n])=>db.tables[n].active||r?.table===n);editModal(r?'Editar reserva':'Nueva reserva','<div class="form-grid">'+field('Nombre','name','text',r?.name||'','required maxlength="80"')+field('Teléfono','contact','tel',r?.contact||'','maxlength="30"')+field('Fecha y hora','when','datetime-local',r?.when||'','required')+field('Personas','people','number',r?.people??2,'required min="1" max="80" step="1"')+select('Mesa','table',active,r?.table??active[0]?.[0])+select('Estado','status',[['Pendiente','Pendiente'],['Confirmada','Confirmada'],['Llegó','Llegó'],['Cancelada','Cancelada']],r?.status||'Pendiente')+'</div>',f=>{if(!f.name.trim()||!Number.isFinite(new Date(f.when).getTime())||!validNum(f.people,1,80)||!active.some(([n])=>String(n)===f.table))throw Error('Datos inválidos.');if(['Pendiente','Confirmada'].includes(f.status)&&db.reservations.some(o=>o!==r&&o.table===Number(f.table)&&['Pendiente','Confirmada'].includes(o.status)&&Math.abs(new Date(o.when)-new Date(f.when))<90*60000))throw Error('Ya existe otra reservación en esa mesa dentro de 90 minutos.');const x={id:r?.id||uid(),name:f.name.trim(),contact:f.contact,when:f.when,people:Number(f.people),table:Number(f.table),status:f.status};if(r)db.reservations[i]=x;else db.reservations.push(x);log('Reserva guardada',x.name+' · '+x.when)})}
function renderSettings(){if(role()!=='admin')return;view.innerHTML=head('Ajustes','Configuración del dispositivo y respaldo de datos')+grid(panel('Negocio','<h3>'+esc(db.settings.business)+'</h3><small>Moneda: MXN · Base local</small>'+btn('Editar nombre','businessEdit()','full')+btn('Consultar catálogo MRTPVREST','remote.showModal()','full',!device))+
panel('Respaldo','<p class="muted">El respaldo contiene ventas, empleados (PIN protegido), inventario y reservas. Consérvalo en privado.</p>'+btn('Ver respaldo JSON','backup()','full')+btn('Restaurar respaldo','restoreBackup()','full')+'<small>Esta versión no sincroniza datos con otras terminales. El catálogo remoto solo se consulta o importa.</small>'))+'<div style="height:14px"></div>'+panel('Mesas y zonas','<div class="subhead"><small>Los identificadores permanecen fijos para conservar el historial.</small>'+btn('Agregar mesa','tableEdit(-1)','primary')+'</div>'+table(['Mesa','Zona','Estado','Acción'],db.tables.map((x,i)=>[esc(x.name),esc(x.zone),x.active?'Activa':'Inactiva',btn('Editar','tableEdit('+i+')','tiny')])))+'<div style="height:14px"></div>'+panel('Bitácora de actividad',table(['Fecha','Usuario','Acción','Detalle'],db.audit.slice(-150).reverse().map(a=>[esc(dateLabel(a.time)),esc(whoName(a.actor)),esc(a.action),esc(a.detail)])))}
function businessEdit(){if(role()!=='admin')return;editModal('Nombre del negocio',field('Nombre','name','text',db.settings.business,'required maxlength="100"'),f=>{if(!f.name.trim())throw Error('Escribe un nombre.');db.settings.business=f.name.trim();log('Nombre de negocio actualizado')})}
function tableEdit(i){if(role()!=='admin')return;const x=db.tables[i];editModal(x?'Editar mesa':'Nueva mesa','<div class="form-grid">'+field('Nombre','name','text',x?.name||'','required maxlength="40"')+select('Zona','zone',[['Salón','Salón'],['Barra','Barra'],['VIP','VIP'],['Terraza','Terraza']],x?.zone||'Salón')+select('Estado','active',[['true','Activa'],['false','Inactiva']],x?.active??true)+'</div>',f=>{if(!f.name.trim())throw Error('Escribe un nombre.');if(f.active==='false'&&tableOrders(i).length)throw Error('No puedes desactivar una mesa con cuenta abierta.');if(db.tables.some((t,n)=>n!==i&&t.name.toLowerCase()===f.name.trim().toLowerCase()))throw Error('El nombre ya existe.');const v={name:f.name.trim(),zone:f.zone,active:f.active==='true'};if(x)db.tables[i]=v;else db.tables.push(v);syncMaster();log('Mesa guardada',v.name)})}
function restoreBackup(){
 if(role()!=='admin')return;
 $('adminTitle').textContent='Restaurar respaldo';
 form.innerHTML='<p class="danger">Reemplazará todos los datos locales de esta beta. Conserva un respaldo actual y verifica que conozcas el PIN del propietario del archivo.</p><label>Pega el JSON<textarea name="json" required rows="8"></textarea></label><label>Escribe RESTAURAR para confirmar<input name="confirm" required autocomplete="off"></label><button class="pay">Restaurar</button><p id="formError" class="danger"></p>';
 adminHandler=f=>{
  if(f.confirm!=='RESTAURAR')throw Error('Escribe RESTAURAR para confirmar.');
  let x;try{x=JSON.parse(f.json)}catch{throw Error('JSON inválido.')}
  const d=x?.db,required=['employees','menu','tables','ingredients','movements','shifts','reservations','audit'];
  if(x?.version!==3||!Array.isArray(x.orders)||!d||required.some(k=>!Array.isArray(d[k]))||!d.settings||!d.employees.some(e=>e.active&&e.role==='admin'&&typeof e.hash==='string'&&typeof e.salt==='string')||x.orders.some(o=>!Number.isInteger(o.p)||!d.menu[o.p]||!d.tables[o.t]||!Number.isFinite(o.priceCents))||d.menu.some(p=>!Array.isArray(p)||typeof p[0]!=='string'||!validNum(p[1],.01))||d.tables.some(t=>typeof t.name!=='string'||!['Salón','Barra','VIP','Terraza'].includes(t.zone)))throw Error('Respaldo incompatible o incompleto.');
  if(!confirm('¿Confirmas reemplazar toda la información de esta beta?'))throw Error('Restauración cancelada.');
  db=d;db.attendance??=[];orders=x.orders;syncMaster();activeUser=null;persist(false);admin.close();login();
 };
 admin.showModal()
}
function backup(){if(role()!=='admin')return;copyTextModal('Respaldo privado',JSON.stringify({version:3,revision:localRevision,orders,db},null,2))}
function voidItem(i){if(!isManager())return;const o=orders[i];if(!o||o.paid||o.voided||payments(account()).length)return;editModal('Anular · '+o.productName,'<p class="muted">Se conserva el historial. Si el producto ya se preparó, el consumo se mantiene como merma.</p>'+field('Motivo obligatorio','reason','text','','required maxlength="160"'),f=>{if(!f.reason.trim()||o.paid||o.voided||payments(account()).length)throw Error('No se puede anular este producto.');o.voided=true;o.voidTime=now();o.voidReason=f.reason.trim();o.voidBy=activeUser.id;if(o.state===0)Object.entries(o.recipe||{}).forEach(([id,q])=>movement(id,q,'Reversión',o.productName,o.id));log('Producto anulado',o.productName+' · '+o.voidReason)},'Anular producto')}
function discountItem(i){if(!isManager())return;const o=orders[i];if(!o||o.paid||o.voided||payments(account()).length)return;editModal('Descuento · '+o.productName,'<p>Precio actual '+format(o.priceCents)+'</p>'+field('Nuevo precio MXN','price','number',money(o.priceCents),'required min="0.01" step="0.01"')+field('Motivo','reason','text','','required maxlength="160"'),f=>{if(!validNum(f.price,.01,o.priceCents/100)||!f.reason.trim()||payments(account()).length||o.paid||o.voided)throw Error('Descuento inválido.');o.originalPriceCents??=o.priceCents;o.priceCents=asCents(f.price);log('Descuento',o.productName+' · '+format(o.originalPriceCents-o.priceCents)+' · '+f.reason.trim())})}
const originalRenderAccount=renderAccount;renderAccount=()=>{
 originalRenderAccount();const a=account();
 if(!canCharge()){const p=$('accountPanel');p.querySelectorAll('button').forEach(b=>{if(b.textContent.startsWith('Cobrar'))b.disabled=true});$('mobileDock')?.querySelectorAll('button').forEach(b=>{if(b.textContent==='Cobrar')b.disabled=true})}
 if(isManager()&&a.length&&!payments(a).length&&!cart.length){$('accountPanel').insertAdjacentHTML('beforeend','<details><summary>Autorizaciones de gerente</summary>'+a.map(o=>'<div class="line"><small>'+esc(o.productName)+'</small><div>'+btn('Descuento','discountItem('+orders.indexOf(o)+')','tiny')+btn('Anular','voidItem('+orders.indexOf(o)+')','tiny')+'</div></div>').join('')+'</details>')}
};
render=()=>{
 if(!activeUser)return;syncMaster();
 if(!can(page))page=allowed[role()][0];
 tabs.innerHTML=pages.map((label,n)=>can(n)?btn(label,'go('+n+')',page===n?'on':''):'').join('');
 const s=currentShift();$('shiftStatus').textContent=s?'Turno abierto':'Sin turno';$('shiftStatus').className=s?'pill green':'pill';
 $('nativeActions').innerHTML=btn(employeeAttendance(activeUser.id)?'Registrar salida':'Registrar entrada','clockAttendance()','tiny')+btn(esc(activeUser.name)+' · Cerrar sesión','logout()','tiny');
 if(page===0){if(t<0)renderFloor();else renderPOS()}else if(page===1||page===2)renderStation();else [renderCash,renderDashboard,renderEmployees,renderCatalog,renderInventory,renderReports,renderReservations,renderSettings][page-3]();
};
// Startup is owned by offline.js.
