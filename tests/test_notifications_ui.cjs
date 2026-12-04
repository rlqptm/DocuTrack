// Requires a static frontend on port 3038, Playwright, and Chromium.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true});
 try{for(const role of ['student','admin'])for(const width of [360,1440]){
  const context=await browser.newContext({viewport:{width,height:1000},serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const user={id:'user1',uid:'user1',name:'Demo User',studentNo:'001',role,email:'demo@example.test',access_token:'test-token'};
  await context.addInitScript(user=>sessionStorage.setItem('docutrack:user',JSON.stringify(user)),user);
  const notifs=Array.from({length:8},(_,i)=>({id:`00000000-0000-0000-0000-${String(i+1).padStart(12,'0')}`,uid:role==='admin'?null:user.uid,to:role,text:`Update ${i+1}`,at:Date.now()-i,read:false}));
  let fail=true,calls=0;
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url());
   const send=(status,body)=>route.fulfill({status,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'},body:JSON.stringify(body)});
   if(request.method()==='OPTIONS')return send(204,null);
   assert.equal(request.headers().authorization,'Bearer test-token');
   if(url.pathname==='/api/state'){
    assert.equal(request.method(),'GET','Opening notifications must not resave requests');
    return send(200,{catalog:[{id:'d1',group:0,name:'Grades',enabled:true,price:50,days:2,reqs:[]}],requests:[],notifs,pickup:{days:[1,2,3,4,5],start:'08:00',end:'16:00',limit:40,closed:[],extra:[]}});
   }
   assert.equal(url.pathname,'/api/notifications/read');assert.equal(request.method(),'PATCH');calls++;
   if(fail)return send(500,{detail:'Internal server error',request_id:'read-failure'});
   const {ids}=request.postDataJSON();notifs.filter(n=>ids.includes(n.id)).forEach(n=>n.read=true);
   return send(200,{read_ids:ids});
  });
  await page.goto('http://127.0.0.1:3038/#/');
  const bell=page.locator('.notification-toggle');
  await page.getByRole('button',{name:'Updates, 8 unread',exact:true}).click();
  await page.waitForFunction(()=>document.body.textContent.includes('read-failure'));
  assert.equal(await bell.getAttribute('aria-label'),'Updates, 8 unread','Failed persistence must not clear the badge');
  assert.equal(await page.locator('#student-notifications:popover-open').count(),1);
  fail=false;
  await bell.click();await bell.click();
  await page.waitForFunction(()=>document.querySelector('.notification-toggle')?.getAttribute('aria-label')==='Updates, 2 unread');
  assert.equal(await page.locator('#student-notifications .notification-unread').count(),0);
  const count=calls;await bell.click();await bell.click();
  assert.equal(calls,count,'Reopening already-read notifications must not save again');
  await page.getByRole('link',{name:'View all updates',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.notification-toggle')?.getAttribute('aria-label')==='Updates, 0 unread');
  assert.equal(await bell.locator('.count').count(),0);
  assert.equal(await page.locator('.notif.unread').count(),0);
  await page.reload();
  await page.getByRole('button',{name:'Updates, 0 unread',exact:true}).waitFor();
  assert.equal(notifs.filter(n=>!n.read).length,0);
  assert.deepEqual(errors,[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  console.log(`${role}, ${width}px: failed save, bell count, all updates, reopen, reload passed`);
  await context.close();
 }
 // The backend does not persist a browser-only pickup.reminded flag.
 // Reloading must use the saved notification to avoid sending the same reminder again.
 {
  const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
  const user={id:'student1',uid:'student1',name:'Demo',studentNo:'001',role:'student',email:'demo@example.test',access_token:'test-token'};
  await context.addInitScript(user=>sessionStorage.setItem('docutrack:user',JSON.stringify(user)),user);
  const tomorrow=new Date(Date.now()+86400000),date=[tomorrow.getFullYear(),String(tomorrow.getMonth()+1).padStart(2,'0'),String(tomorrow.getDate()).padStart(2,'0')].join('-');
  const record={id:'R1',uid:user.uid,studentName:user.name,studentNo:user.studentNo,docId:'d1',type:'Grades',purpose:'Employment',copies:1,price:50,days:2,reqs:[],files:{},status:'Ready for pickup',pickup:{date},history:[{status:'Submitted',at:1}]};
  let notifs=[],saves=0;
  await page.route('**/api/**',async route=>{
   const request=route.request();
   const send=(status,body)=>route.fulfill({status,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'},body:JSON.stringify(body)});
   if(request.method()==='OPTIONS')return send(204,null);
   if(request.method()==='PUT'){saves++;notifs=request.postDataJSON().notifs;return send(200,{ok:true})}
   return send(200,{catalog:[{id:'d1',group:0,name:'Grades',enabled:true,price:50,days:2,reqs:[]}],requests:[record],notifs,pickup:{days:[1,2,3,4,5],start:'08:00',end:'16:00',limit:40,closed:[],extra:[]}});
  });
  await page.goto('http://127.0.0.1:3038/#/');
  await page.getByRole('button',{name:'Updates, 1 unread',exact:true}).waitFor();
  await page.waitForFunction(()=>document.body.textContent.includes('All changes saved'));
  assert.equal(saves,1);assert.equal(notifs.length,1);
  await page.reload();await page.getByRole('button',{name:'Updates, 1 unread',exact:true}).waitFor();
  assert.equal(saves,1);assert.equal(notifs.length,1);
  console.log('Pickup reminder stays unique after reload');await context.close();
 }
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
