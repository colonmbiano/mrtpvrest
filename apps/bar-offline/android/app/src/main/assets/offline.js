'use strict';
// v0.4 local-first inventory and encrypted cloud snapshots.
db.schemaVersion=4;
db.suppliers??=[];
db.ingredients.forEach(i=>{i.costMicros??=null});
db.menu.forEach(p=>{p[9]??=0;p[10]??=65});
syncMaster();
const toMicros=v=>Math.round(Number(v)*1e6);
const unitPesos=m=>m==null?'Pendiente':'$'+(m/1e6).toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:6});
const costValue=(i,q)=>i.costMicros==null?null:Math.round(i.costMicros*q/10000);
const costKnown=o=>o.costStatus==='known'||(!o.costStatus&&Number.isFinite(o.costCents)&&o.costCents>0);
const partQty=n=>Math.round(Number(n)*1000)/1000;
const grossMargin=(price,cost)=>price>0?((price-cost)/price*100):null;
function recipeCost(p){
 const recipe=p[8]||{},entries=Object.entries(recipe).filter(([,q])=>q>0),lines=[];
 let micros=0,complete=true;
 for(const [id,q] of entries){
  const x=db.ingredients.find(i=>i.id===id),known=x&&x.costMicros!=null;
  if(!known)complete=false;
  const value=known?x.costMicros*q:0;micros+=value;
  lines.push({id,name:x?.name||'Insumo faltante',qty:q,unit:x?.unit||'',unitCostMicros:known?x.costMicros:null,costCents:known?Math.round(value/10000):null});
 }
 const additional=asCents(p[9]||0);
 if(entries.length){micros+=additional*10000;if(additional)lines.push({name:'Costos directos adicionales',costCents:additional});}
 else{const manual=asCents(p[7]||0);complete=manual>0;micros=manual*10000;if(manual)lines.push({name:'Costo manual declarado',costCents:manual});}
 return {complete,total:Math.round(micros/10000),lines,missing:lines.filter(l=>l.costCents==null).length};
}
function costsHTML(p){
 const r=recipeCost(p),price=asCents(p[1]),target=Number(p[10]??65),gm=grossMargin(price,r.total);
 let h='<div class="cost-preview"><div class="between"><span>Costo total por porción</span><b class="'+(r.complete?'green':'gold')+'">'+(r.complete?format(r.total):'Por completar')+'</b></div>';
 if(r.lines.length)h+=r.lines.map(l=>'<div class="between"><small>'+esc(l.name)+(l.qty?' · '+stockLabel(l.qty)+' '+esc(l.unit):'')+'</small><small>'+(l.costCents==null?'Pendiente':format(l.costCents))+'</small></div>').join('');
 if(r.complete)h+='<div class="between"><span>Utilidad bruta estimada</span><b>'+format(price-r.total)+'</b></div><div class="between"><span>Margen bruto</span><b class="'+(gm<0?'danger':'green')+'">'+gm.toFixed(1)+'%</b></div><div class="between"><span>Precio sugerido · margen '+target+'%</span><b>'+format(Math.ceil(r.total/(1-target/100)))+'</b></div>';
 else h+='<small class="gold">Configura costos de insumos o captura un costo manual. No bloquea ventas.</small>';
 return h+'<small>Estimación de costo directo, sin renta, nómina, impuestos ni comisiones.</small></div>';
}
movement=(ingredient,delta,type,detail,orderId=null,extra={})=>{
 const x=db.ingredients.find(i=>i.id===ingredient);
 db.movements.push({id:uid(),ingredient,delta:partQty(delta),type,detail,time:now(),actor:activeUser?.id,orderId,unitCostMicros:x?.costMicros??null,...extra});
};
function supplierEdit(n){
 if(!isManager())return;const old=db.suppliers[n];
 editModal(old?'Editar proveedor':'Nuevo proveedor','<div class="form-grid">'+field('Nombre','name','text',old?.name||'','required maxlength="100"')+field('Teléfono','phone','tel',old?.phone||'','maxlength="40"')+field('Referencia / notas','note','text',old?.note||'','maxlength="150"')+'</div>',f=>{
  if(!f.name.trim())throw Error('Escribe el nombre del proveedor.');const x={id:old?.id||uid(),name:f.name.trim(),phone:f.phone,note:f.note};
  if(old)db.suppliers[n]=x;else db.suppliers.push(x);log('Proveedor guardado',x.name);
 });
}
function showSuppliers(){if(!isManager())return;$('adminTitle').textContent='Proveedores';form.innerHTML=table(['Proveedor','Teléfono','Acciones'],db.suppliers.map((s,n)=>[esc(s.name),esc(s.phone||'—'),btn('Editar',"document.getElementById('adminDialog').close();supplierEdit("+n+")",'tiny')]))+btn('Nuevo proveedor',"document.getElementById('adminDialog').close();supplierEdit(-1)",'primary');admin.showModal()}
ingredientEdit=i=>{
 if(!isManager())return;const old=db.ingredients[i];
 editModal(old?'Editar insumo':'Nuevo insumo','<div class="form-grid">'+field('Nombre','name','text',old?.name||'','required maxlength="80"')+select('Unidad base','unit',[['ml','Mililitros (ml)'],['g','Gramos (g)'],['pza','Piezas'],['L','Litros'],['kg','Kilogramos']],old?.unit||'ml')+field('Existencia mínima','min','number',old?.min??0,'required min="0" step="0.001"')+(old?'':field('Existencia inicial','initial','number',0,'required min="0" step="0.001"'))+field('Costo actual MXN por unidad base (opcional)','unitCost','number',old?.costMicros==null?'':(old.costMicros/1e6).toFixed(6),'min="0" max="999999" step="0.000001"')+field('Motivo de costo / referencia','reason','text','','maxlength="120"')+'</div><small>Ejemplo: una botella de 750 ml a $450 equivale a $0.60 por ml. Las compras actualizan el promedio ponderado.</small>',f=>{
  if(!f.name.trim()||!validNum(f.min)||(!old&&!validNum(f.initial))||(f.unitCost!==''&&!validNum(f.unitCost,0)))throw Error('Datos inválidos.');
  if(old&&old.unit!==f.unit&&(db.movements.some(m=>m.ingredient===old.id)||menu.some(p=>p[8]?.[old.id])))throw Error('No cambies unidades de un insumo con movimientos o recetas.');
  const cost=f.unitCost===''?null:toMicros(f.unitCost);
  if(old&&old.costMicros!==cost&&!f.reason.trim())throw Error('Explica el motivo del cambio de costo.');
  const x={id:old?.id||uid(),name:f.name.trim(),unit:f.unit,min:partQty(f.min),costMicros:cost,costUpdated:old?.costMicros===cost?old?.costUpdated:now()};
  if(old){db.ingredients[i]=x;if(old.costMicros!==cost)movement(x.id,0,'Revalorización',f.reason.trim(),null,{priorCostMicros:old.costMicros,newCostMicros:cost})}
  else{db.ingredients.push(x);if(Number(f.initial))movement(x.id,partQty(f.initial),'Inicial',f.reason.trim()||'Existencia inicial')}
  log('Insumo guardado',x.name);
 });
};
stockEdit=i=>{
 if(!isManager())return;const x=db.ingredients[i];if(!x)return;
 editModal('Movimiento · '+x.name,'<p>Existencia actual: <b>'+stockLabel(stock(x.id))+' '+esc(x.unit)+'</b> · Costo promedio: <b>'+unitPesos(x.costMicros)+'</b></p>'+
 select('Movimiento','type',[['Compra','Compra / entrada con costo'],['Merma','Merma / salida'],['Conteo','Conteo físico / ajuste']],'Compra')+
 '<div class="form-grid">'+field('Cantidad de paquetes o unidades','qty','number','','required min="0" step="0.001"')+field('Contenido por paquete en '+x.unit,'pack','number',1,'required min="0.001" step="0.001"')+field('Costo total de compra MXN','cost','number','','min="0" max="99999999" step="0.01"')+'<label>Proveedor (opcional)<select name="supplier">'+options([['','Sin asignar'],...db.suppliers.map(s=>[s.id,s.name])],'')+'</select></label>'+field('Motivo, folio o referencia','detail','text','','required maxlength="160"')+'</div><div class="cost-preview" id="movementPreview"></div>',f=>{
  if(!validNum(f.qty,0,1e8)||!validNum(f.pack,.001,1e8)||!f.detail.trim())throw Error('Verifica cantidad y motivo.');
  const q=partQty(Number(f.qty)*Number(f.pack)),prior=stock(x.id);
  if(q>1e9)throw Error('Cantidad demasiado grande.');
  if(f.type==='Compra'){
   if(q<=0||!validNum(f.cost,0,99999999))throw Error('Indica una cantidad y costo total de compra.');
   if(prior>0&&x.costMicros==null)throw Error('Captura primero el costo de la existencia anterior en Editar insumo para calcular un promedio confiable.');
   const amount=asCents(f.cost),previous=x.costMicros;
   x.costMicros=Math.round((Math.max(0,prior)*(previous||0)+amount*10000)/(prior+q));x.costUpdated=now();
   movement(x.id,q,'Compra',f.detail.trim(),null,{supplierId:f.supplier||null,purchaseCents:amount,packCount:Number(f.qty),packSize:Number(f.pack),purchaseUnitCostMicros:Math.round(amount*10000/q),priorCostMicros:previous,newCostMicros:x.costMicros});
  }else{
   const delta=partQty(f.type==='Conteo'?q-prior:-q);if(!delta)throw Error('No hay cambio de existencia.');if(prior+delta<-.000001)throw Error('La salida supera la existencia.');
   movement(x.id,delta,f.type,f.detail.trim(),null,{beforeQty:prior,afterQty:partQty(prior+delta),varianceCostCents:costValue(x,Math.abs(delta))});
  }
  log('Movimiento de almacén',x.name+' · '+f.type);
 });
 const preview=()=>{const a=form.elements,typ=a.type.value,q=Number(a.qty.value)*Number(a.pack.value),cost=Number(a.cost.value);a.cost.disabled=typ!=='Compra';a.supplier.disabled=typ!=='Compra';let text='Cantidad en unidad base: '+stockLabel(q||0)+' '+x.unit;if(typ==='Compra'&&q>0&&a.cost.value!==''){text+=' · Costo de entrada: '+unitPesos(Math.round(cost*1e6/q));if(stock(x.id)<=0||x.costMicros!=null)text+=' · Nuevo promedio: '+unitPesos(Math.round((stock(x.id)*(x.costMicros||0)+cost*1e6)/(stock(x.id)+q)))}else if(typ==='Conteo')text+=' · Diferencia: '+stockLabel(q-stock(x.id))+' '+x.unit;$('movementPreview').textContent=text};
 form.addEventListener('input',preview,{once:false}); // removed when this dialog closes
 admin.addEventListener('close',()=>form.removeEventListener('input',preview),{once:true});preview();
};
recipeEdit=i=>{
 if(!isManager())return;const p=menu[i];if(!p)return;
 editModal('Ficha de receta · '+p[0],'<p class="muted">Captura la cantidad por bebida o platillo en la unidad base de cada insumo.</p><div class="form-grid">'+db.ingredients.map(x=>field(x.name+' ('+x.unit+') · '+unitPesos(x.costMicros),'q_'+x.id,'number',p[8]?.[x.id]||0,'required min="0" max="999999" step="0.001"')).join('')+
 field('Costo adicional por porción MXN','extra','number',p[9]||0,'required min="0" max="999999" step="0.01"')+field('Margen bruto objetivo %','margin','number',p[10]??65,'required min="0" max="95" step="0.1"')+'<div id="recipePreview" class="wide"></div></div><small>El precio sugerido es informativo; no se modifica el precio de venta automáticamente.</small>',f=>{
  const r={};for(const x of db.ingredients){const v=f['q_'+x.id];if(!validNum(v))throw Error('Cantidad inválida.');if(Number(v)>0)r[x.id]=partQty(v)}
  if(!validNum(f.extra)||!validNum(f.margin,0,95))throw Error('Costo adicional o margen inválido.');
  p[8]=r;p[9]=asCents(f.extra)/100;p[10]=Number(f.margin);db.menu[i]=p;log('Ficha de receta actualizada',p[0]);
 });
 const preview=()=>{const x=[...p],r={};for(const q of db.ingredients){const v=Number(form.elements['q_'+q.id].value);if(v>0)r[q.id]=v}x[8]=r;x[9]=Number(form.elements.extra.value)||0;x[10]=Math.min(95,Math.max(0,Number(form.elements.margin.value)||0));$('recipePreview').innerHTML=costsHTML(x)};
 form.addEventListener('input',preview);admin.addEventListener('close',()=>form.removeEventListener('input',preview),{once:true});preview();
};
renderCatalog=()=>{
 if(!isManager())return;const missing=menu.filter(p=>p[6]!==false&&!recipeCost(p).complete).length;
 view.innerHTML=head('Productos y costos de recetas','Costos calculados con el promedio ponderado de los insumos; las ventas conservan su costo histórico.',btn('Nuevo producto','productEdit(-1)','primary'))+
 kpis([['Productos activos',String(menu.filter(p=>p[6]!==false).length)],['Costos por completar',String(missing)]])+
 panel('Catálogo y rentabilidad',table(['Producto','Categoría','Precio','Costo por porción','Utilidad bruta','Margen','Estado','Acciones'],menu.map((p,i)=>{const c=recipeCost(p),price=asCents(p[1]),m=grossMargin(price,c.total);return [esc(p[0]),esc(p[3]),format(price),c.complete?format(c.total):'<span class="pill yellow">Pendiente</span>',c.complete?format(price-c.total):'—',c.complete?m.toFixed(1)+'%':'—',p[6]===false?'Inactivo':'Activo',btn('Editar','productEdit('+i+')','tiny')+btn('Receta y costos','recipeEdit('+i+')','tiny')]})));
};
renderInventory=()=>{
 if(!isManager())return;const inv=db.ingredients.reduce((a,i)=>a+(costValue(i,stock(i.id))||0),0),low=db.ingredients.filter(i=>stock(i.id)<=i.min),pendingCost=db.ingredients.filter(i=>i.costMicros==null),purchase=db.movements.filter(m=>m.type==='Compra'&&localDate(m.time)===localDate(now())).reduce((a,m)=>a+(m.purchaseCents||0),0);
 view.innerHTML=head('Inventario y compras','Existencia teórica, conteo físico, merma y costo promedio por unidad',btn('Proveedores','showSuppliers()')+btn('Nuevo insumo','ingredientEdit(-1)','primary'))+
 kpis([['Valor conocido',format(inv)],['Existencia baja',String(low.length)],['Sin costo asignado',String(pendingCost.length)],['Compras de hoy',format(purchase)]])+
 panel('Existencias teóricas',table(['Insumo','Unidad','Existencia','Mínimo','Costo / unidad','Valor teórico','Acciones'],db.ingredients.map((i,n)=>[esc(i.name),esc(i.unit),'<b class="'+(stock(i.id)<=i.min?'danger':'green')+'">'+stockLabel(stock(i.id))+'</b>',stockLabel(i.min),unitPesos(i.costMicros),i.costMicros==null?'—':format(costValue(i,stock(i.id))),btn('Compra / ajuste','stockEdit('+n+')','tiny')+btn('Editar','ingredientEdit('+n+')','tiny')])))+
 '<div style="height:14px"></div>'+panel('Compras y movimientos',table(['Fecha','Insumo','Tipo','Cantidad','Costo compra','Proveedor / referencia','Usuario'],db.movements.slice(-150).reverse().map(m=>[esc(dateLabel(m.time)),esc(db.ingredients.find(i=>i.id===m.ingredient)?.name||m.ingredient),esc(m.type),stockLabel(m.delta),m.purchaseCents!=null?format(m.purchaseCents):'—',esc(db.suppliers.find(s=>s.id===m.supplierId)?.name||'')+'<small>'+esc(m.detail)+'</small>',esc(whoName(m.actor))])));
};
const originalDashboardV4=renderDashboard;
renderDashboard=()=>{originalDashboardV4();const today=localDate(now()),sold=orders.filter(o=>o.paid&&!o.voided&&o.time&&localDate(o.time)===today),known=sold.filter(costKnown),unknown=sold.length-known.length,net=known.reduce((s,o)=>s+o.priceCents,0),cost=known.reduce((s,o)=>s+o.costCents,0);
 view.insertAdjacentHTML('beforeend','<div style="height:14px"></div>'+panel('Rentabilidad del día · cuentas liquidadas',kpis([['Ventas con costo conocido',format(net)],['Costo directo conocido',format(cost)],['Utilidad bruta conocida',format(net-cost)],['Productos sin costo',String(unknown)]])+'<small>Estima solo el costo de productos con receta o costo manual registrado al enviar la comanda. No equivale a utilidad neta.</small>'));
};
renderReports=()=>{
 if(!isManager())return;const ps=allPayments().filter(x=>inRange(x.time)),v=totals(ps),sold=orders.filter(o=>!o.voided&&o.paid&&inRange(o.time)),voids=orders.filter(o=>o.voided&&inRange(o.voidTime)),known=sold.filter(costKnown),cost=known.reduce((a,o)=>a+o.costCents,0),knownRevenue=known.reduce((a,o)=>a+o.priceCents,0),byProduct=new Map();
 sold.forEach(o=>{const k=o.productName,r=byProduct.get(k)||{qty:0,revenue:0,cost:0,knownRevenue:0,missing:0};r.qty++;r.revenue+=o.priceCents;if(costKnown(o)){r.cost+=o.costCents;r.knownRevenue+=o.priceCents}else r.missing++;byProduct.set(k,r)});
 const ms=db.movements.filter(m=>inRange(m.time)),purchases=ms.filter(m=>m.type==='Compra'),waste=ms.filter(m=>m.type==='Merma');
 view.innerHTML=head('Reportes y rentabilidad','Cobros por fecha de pago; costos históricos de cuentas liquidadas por fecha de comanda')+'<div class="panel form-grid" style="margin-bottom:14px"><label>Desde<input id="reportFrom" type="date" value="'+reportFrom+'"></label><label>Hasta<input id="reportTo" type="date" value="'+reportTo+'"></label>'+btn('Aplicar','reportDates()','primary')+btn('Ver CSV de cobros','reportCSV()')+'</div>'+
 kpis([['Cobrado',format(v.sales)],['Propinas',format(v.tips)],['Costo directo conocido',format(cost)],['Utilidad bruta conocida',format(knownRevenue-cost)],['Unidades sin costo',String(sold.length-known.length)],['Compras',format(purchases.reduce((a,m)=>a+(m.purchaseCents||0),0))],['Mermas con costo',format(waste.reduce((a,m)=>a+(m.varianceCostCents||0),0))],['Anulaciones',String(voids.length)]])+
 grid(panel('Cobros por método',table(['Método','Consumo','Propina'],['Efectivo','Tarjeta','Transferencia'].map(m=>[m,format(total(ps.filter(p=>p.method===m),'amount')),format(total(ps.filter(p=>p.method===m),'tip'))])))+
 panel('Cobros por cajero',table(['Empleado','Consumo','Propina'],[...new Set(ps.map(p=>p.employee))].map(i=>[esc(whoName(i)),format(total(ps.filter(p=>p.employee===i),'amount')),format(total(ps.filter(p=>p.employee===i),'tip'))]))))+
 '<div style="height:14px"></div>'+panel('Rentabilidad por producto',table(['Producto','Unidades','Ventas','Costo conocido','Utilidad conocida','Sin costo'],[...byProduct.entries()].sort((a,b)=>b[1].revenue-a[1].revenue).map(([p,r])=>[esc(p),String(r.qty),format(r.revenue),format(r.cost),format(r.knownRevenue-r.cost),String(r.missing)]))+'<small>Se excluyen del margen los productos sin costo. Los gastos generales no se descuentan.</small>')+
 '<div style="height:14px"></div>'+panel('Historial de cobros',table(['Fecha','Método','Consumo','Propina','Cajero'],ps.slice().reverse().map(p=>[esc(dateLabel(p.time)),esc(p.method),format(p.amount),format(p.tip),esc(whoName(p.employee))])))+
 '<div style="height:14px"></div>'+panel('Anulaciones',table(['Fecha','Producto','Importe original','Motivo','Autorizó'],voids.map(o=>[esc(dateLabel(o.voidTime)),esc(o.productName),format(o.originalPriceCents??o.priceCents),esc(o.voidReason),esc(whoName(o.voidBy))])));
};

// The only authoritative state is local SQLite; network is an independent backup channel.
const cloudSupported=!!device&&typeof device.cloud==='function';
let cloudState={linked:false,hasIdentity:false,lastRevision:0,storedAt:''},cloudBusy=false,cloudError='',lastAttempt=0,nextAllowed=0,retryDelay=15000,backupTimer=null,backupDue=0;
const pendingCloud=new Map();
window.barCloudResult=(id,payload)=>{
 const r=pendingCloud.get(id);if(!r)return;clearTimeout(r.timer);pendingCloud.delete(id);
 if(payload?.ok)r.resolve(payload.result);else{const e=new Error(payload?.error||'Respaldo pendiente.');e.status=payload?.status||0;r.reject(e);}
};
function callCloud(action,args={}){
 if(!cloudSupported)return Promise.reject(new Error('Esta versión del contenedor Android aún no admite respaldo en la nube.'));
 const id=uid();
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{pendingCloud.delete(id);reject(new Error('El servidor no confirmó la operación. La caja sigue funcionando.'))},120000);
  pendingCloud.set(id,{resolve,reject,timer});
  try{device.cloud(id,action,JSON.stringify(args))}catch(e){clearTimeout(timer);pendingCloud.delete(id);reject(e)}
 });
}
function backupSummary(){
 if(!cloudSupported)return 'Datos locales · Nube no disponible en este contenedor';
 if(cloudBusy)return 'Respaldando · Caja disponible';
 if(!cloudState.linked)return cloudState.hasIdentity?'Respaldo pausado · Local seguro':'Nube sin vincular · Operación local';
 if(cloudState.lastRevision>=localRevision)return 'Respaldo confirmado';
 return 'Respaldo pendiente · Operación local';
}
function updateBackupStatus(){
 const el=$('backupStatus');if(el){el.textContent=backupSummary();el.className=cloudState.linked&&cloudState.lastRevision>=localRevision?'green':'gold'}
 const card=$('cloudPanel');if(card&&!admin.open)card.innerHTML=cloudPanelContent();
}
function scheduleBackup(force=false){
 updateBackupStatus();
 if(!cloudSupported||!cloudState.linked||cloudBusy||cloudState.lastRevision>=localRevision)return;
 const delay=force?0:Math.max(3000,nextAllowed-now(),lastAttempt+60000-now());
 const due=now()+delay;if(backupTimer&&backupDue<=due)return;clearTimeout(backupTimer);backupDue=due;backupTimer=setTimeout(()=>{backupTimer=null;backupDue=0;runBackup(false)},delay);
}
async function refreshCloud(){
 if(!cloudSupported)return;try{cloudState=await callCloud('status');cloudError='';scheduleBackup()}catch(e){cloudError=e.message;updateBackupStatus()}
}
async function runBackup(manual=false){
 if(!cloudSupported||!cloudState.linked||cloudBusy||cloudState.lastRevision>=localRevision){updateBackupStatus();return}
 cloudBusy=true;lastAttempt=now();updateBackupStatus();
 try{cloudState=await callCloud('upload');cloudError='';retryDelay=15000;nextAllowed=now()+60000}
 catch(e){cloudError=e.message;nextAllowed=now()+retryDelay;retryDelay=Math.min(300000,retryDelay*2);if(e.status===401){cloudState.linked=false;cloudError='La vinculación caducó o fue revocada. Vuelve a vincular; tus ventas siguen guardadas.'}}
 finally{cloudBusy=false;updateBackupStatus();scheduleBackup()}
}
function cloudPanelContent(){
 const label=cloudState.linked?'Vinculado':'No vinculado';
 return '<div class="between wrap"><h2>Respaldo en la nube</h2><span class="pill '+(cloudState.linked?'green':'')+'">'+label+'</span></div><p>'+esc(backupSummary())+'</p>'+
 '<div class="cash-values"><div><small>Revisión local</small><strong>'+localRevision+'</strong></div><div><small>Última revisión confirmada</small><strong>'+cloudState.lastRevision+'</strong></div><div><small>Último respaldo</small><strong style="font-size:14px">'+esc(cloudState.storedAt?dateLabel(cloudState.storedAt):'Sin confirmar')+'</strong></div></div>'+
 (cloudError?'<p class="danger">'+esc(cloudError)+'</p>':'')+
 '<small>La copia es cifrada y no comparte ventas con otras terminales. Los cambios se respaldan mientras la aplicación está abierta o al volver a abrirla. Sin conexión, se conserva la revisión local.</small>'+
 '<div class="actionbar">'+btn(cloudState.linked?'Renovar vinculación':'Vincular MRTPVREST','cloudPair()','primary',!cloudSupported||cloudBusy)+btn('Respaldar ahora','runBackup(true)','',!cloudSupported||!cloudState.linked||cloudBusy)+btn('Código de recuperación','cloudCode()','',!cloudSupported||!cloudState.hasIdentity||cloudBusy)+btn('Pausar nube','cloudPause()','',!cloudSupported||!cloudState.linked||cloudBusy)+btn('Recuperar respaldo','cloudRestore()','',!cloudSupported||cloudBusy)+'</div>';
}
const originalSettingsV4=renderSettings;
renderSettings=()=>{originalSettingsV4();if(role()!=='admin')return;view.insertAdjacentHTML('afterbegin','<section class="panel stack backup-card" id="cloudPanel" style="margin-bottom:14px">'+cloudPanelContent()+'</section><section class="panel stack" style="margin-bottom:14px"><h2>Respaldo local sin internet</h2><p class="muted">Guarda una copia de archivo en la memoria del dispositivo. También hay puntos de recuperación recientes en SQLite.</p><div class="actionbar">'+btn('Guardar archivo','exportLocalFile()','primary',!device||typeof device.exportLocal!=='function')+btn('Abrir archivo','importLocalFile()','',!device||typeof device.importLocal!=='function')+btn('Puntos de recuperación','localHistory()','',!device||typeof device.history!=='function')+'</div></section>')};
function cloudPair(){
 if(role()!=='admin'||!cloudSupported||cloudBusy)return;
 editModal('Vincular respaldo con MRTPVREST','<p class="muted">Una sola vez, con una cuenta autorizada del restaurante. La contraseña se usa solo para esta vinculación y no se guarda. Puedes trabajar sin internet después.</p>'+field('Correo MRTPVREST','email','email','','required autocomplete="username"')+field('Contraseña','password','password','','required autocomplete="current-password"'),async f=>{
  const r=await callCloud('pair',{email:f.email,password:f.password});cloudState=r;cloudError='';log('Respaldo vinculado','Identidad de Bar independiente de retail');const code=r.recoveryCode;delete cloudState.recoveryCode;setTimeout(()=>{copyTextModal('Guarda este código de recuperación',code);$('exportText').setAttribute('aria-label','Código privado. No compartir.');scheduleBackup(true)},20);
 },'Vincular');
}
async function cloudCode(){if(role()!=='admin'||!cloudSupported||cloudBusy)return;try{const r=await callCloud('recoveryCode');copyTextModal('Código privado de recuperación',r.code)}catch(e){alert(e.message)}}
async function cloudPause(){if(role()!=='admin'||!cloudSupported||!cloudState.linked||!confirm('¿Pausar los respaldos? La caja local continuará funcionando y podrás volver a vincularla.'))return;try{cloudState=await callCloud('pause');cloudError='';log('Respaldo pausado');persist()}catch(e){alert(e.message)}}
function exportLocalFile(){if(role()!=='admin'||!device||typeof device.exportLocal!=='function')return;if(confirm('El archivo local contiene datos privados de operación. Guárdalo en una ubicación segura.'))device.exportLocal()}
function importLocalFile(){if(role()!=='admin'||!device||typeof device.importLocal!=='function')return;device.importLocal()}
window.barLocalFileResult=async(action,ok,detail)=>{
 if(role()!=='admin')return;
 if(!ok||action==='export'){alert(detail);return}
 try{const x=validateRestore(JSON.parse(detail));if(!confirm('¿Restaurar este archivo y reemplazar los datos locales? Se conservará un punto de recuperación.'))return;await pauseBeforeLocalRestore();applyRestored(x);activeUser=null;login()}catch(e){alert(e.message)}
};
function localHistory(){if(role()!=='admin'||!device||typeof device.history!=='function')return;try{const rows=JSON.parse(device.history());$('adminTitle').textContent='Puntos de recuperación local';form.innerHTML='<small>Copias automáticas cada 25 revisiones y antes de recuperar un respaldo. Restaurar crea una revisión nueva.</small>'+table(['Revisión','Acción'],rows.map(r=>[String(r),btn('Restaurar','restoreHistory('+Number(r)+')','tiny')]))+btn('Cerrar',"document.getElementById('adminDialog').close()");admin.showModal()}catch(e){alert(e.message)}}
async function restoreHistory(revision){if(role()!=='admin'||!Number.isSafeInteger(revision))return;try{const x=validateRestore(JSON.parse(device.historyData(revision)));if(!confirm('¿Restaurar revisión '+revision+'? Se guardará antes la revisión actual.'))return;await pauseBeforeLocalRestore();applyRestored(x);admin.close();activeUser=null;login()}catch(e){alert(e.message)}}
async function pauseBeforeLocalRestore(){if(!cloudSupported||!cloudState.linked)return;if(!confirm('La nube se pausará durante la restauración local. Después verifica el negocio y vuelve a vincular la cuenta.'))throw Error('Restauración cancelada.');clearTimeout(backupTimer);backupTimer=null;backupDue=0;cloudState=await callCloud('pause');cloudError='';updateBackupStatus()}
function validateRestore(x){
 const d=x?.db,required=['employees','menu','tables','ingredients','movements','shifts','reservations','audit'];
 if(x?.version!==3||!Array.isArray(x.orders)||!d||required.some(k=>!Array.isArray(d[k]))||!d.settings||!d.employees.some(e=>e.active&&e.role==='admin'&&typeof e.hash==='string'&&typeof e.salt==='string')||x.orders.some(o=>!Number.isInteger(o.p)||!d.menu[o.p]||!d.tables[o.t]||!Number.isFinite(o.priceCents))||d.menu.some(p=>!Array.isArray(p)||typeof p[0]!=='string'||!validNum(p[1],.01))||d.tables.some(t=>typeof t.name!=='string'||!['Salón','Barra','VIP','Terraza'].includes(t.zone)))throw Error('Respaldo incompatible o incompleto.');
 return x
}
function applyRestored(x){
 validateRestore(x);const previous={db,orders,localRevision};const d=x.db;
 d.attendance??=[];d.suppliers??=[];d.schemaVersion=4;d.ingredients.forEach(i=>i.costMicros??=null);d.menu.forEach(p=>{p[9]??=0;p[10]??=65});
 db=d;orders=x.orders;syncMaster();localRevision=Math.max(localRevision,Number.isSafeInteger(x.revision)?x.revision:0);restoredFlag=true;
 if(!persist(false)){db=previous.db;orders=previous.orders;localRevision=previous.localRevision;syncMaster();throw Error('No se pudo guardar la recuperación.')}
}
function cloudRestore(){if(role()!=='admin'||!cloudSupported||cloudBusy)return;editModal('Recuperar respaldo cifrado','<p class="danger">Solo restaura si deseas reemplazar los datos locales. Guarda antes una copia de la información actual. Necesitarás el código privado y la cuenta del mismo restaurante.</p>'+field('Código privado','code','password','','required autocomplete="off"')+field('Correo MRTPVREST','email','email','','required')+field('Contraseña','password','password','','required autocomplete="current-password"'),async f=>{
 const r=await callCloud('recover',f);validateRestore(r.data);
 if(!confirm('Se encontró la revisión '+r.revision+'. ¿Confirmas reemplazar la información local con esta copia?')){await callCloud('cancelRestore');throw Error('Recuperación cancelada.')}
 applyRestored(r.data);try{cloudState=await callCloud('commitRestore')}catch(e){cloudError=e.message;}
 activeUser=null;admin.close();login();
 },'Buscar y recuperar')}
restoreBackup=()=>{if(role()!=='admin')return;editModal('Restaurar respaldo local','<p class="danger">Reemplazará todos los datos. Guarda antes una copia de la información actual.</p><label>JSON del respaldo<textarea name="json" required rows="8"></textarea></label>'+field('Escribe RESTAURAR','confirm','text','','required autocomplete="off"'),async f=>{
 if(f.confirm!=='RESTAURAR')throw Error('Escribe RESTAURAR.');let x;try{x=JSON.parse(f.json)}catch{throw Error('JSON inválido.')}validateRestore(x);if(!confirm('¿Confirmas reemplazar los datos locales?'))throw Error('Restauración cancelada.');await pauseBeforeLocalRestore();applyRestored(x);activeUser=null;admin.close();login();
 },'Restaurar respaldo')}
const originalRenderV4=render;render=()=>{originalRenderV4();updateBackupStatus()};
window.barAppResumed=()=>{refreshCloud();scheduleBackup()};
window.addEventListener('online',()=>{nextAllowed=0;refreshCloud();scheduleBackup(true)});
document.addEventListener('visibilitychange',()=>{if(!document.hidden){refreshCloud();scheduleBackup()}});
setInterval(()=>{scheduleBackup()},30000);
login();
refreshCloud();
