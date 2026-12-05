// Run with a static frontend served on port 3038, Playwright, and Chromium.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true});
 try{for(const role of ['student','admin'])for(const width of [360,768,1440]){
  const context=await browser.newContext({viewport:{width,height:1000},timezoneId:'America/Los_Angeles',serviceWorkers:'block'});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  // It is still Dec 4 in this browser, but Dec 5 in the registrar's time zone.
  await page.clock.install({time:new Date('2026-12-04T16:01:00Z')});
  const user={id:'student1',uid:'student1',name:'Demo Student',studentNo:'001',role,email:'demo@example.test',access_token:'test-token'};
  await context.addInitScript(user=>sessionStorage.setItem('docutrack:user',JSON.stringify(user)),user);
  const base={uid:user.uid,studentName:user.name,studentNo:user.studentNo,docId:'d1',type:'Transcript of Records (TOR)',purpose:'Employment',copies:1,price:200,days:7,reqs:[],files:{},history:[{status:'Submitted',at:1}]};
  let records=[{...base,id:'R1',status:'Ready for pickup',pickup:{date:'2026-12-04'}},{...base,id:'R2',status:'Ready for pickup',pickup:{date:'2026-12-05'}},{...base,id:'R3',status:'Released',pickup:{date:'2026-12-04'}}];
  let saves=0;
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url());
   const send=(status,body)=>route.fulfill({status,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'},body:JSON.stringify(body)});
   if(request.method()==='OPTIONS')return send(204,null);
   assert.equal(request.headers().authorization,'Bearer test-token');
   assert.equal(url.pathname,'/api/state');
   if(request.method()==='PUT'){saves++;records=request.postDataJSON().requests;return send(200,{ok:true})}
   return send(200,{catalog:[{id:'d1',group:0,name:base.type,enabled:true,price:200,days:7,reqs:[]}],requests:records,notifs:[],pickup:{days:[1,2,3,4,5],start:'08:00',end:'16:00',limit:40,closed:[],extra:[]}});
  });
  const go=async hash=>{await page.goto('http://127.0.0.1:3038/'+hash);await page.locator('main').waitFor();await page.waitForFunction(()=>!document.querySelector('[data-loading]'))};
  const fits=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`${role}, ${width}px overflow`);
  await go('#/');
  assert.match(await page.locator('a.request-card[href="#/r/R1"]').innerText(),/Unclaimed/);
  await fits();
  await go('#/r/R1');
  assert.equal(await page.locator('.status-guidance h2').innerText(),'Ready for pickup');
  assert.match(await page.locator('.request-summary').innerText(),/Unclaimed/);
  assert.equal(await page.locator('[href^="#/book/"], [data-act="bpick"]').count(),0);
  if(role==='student')assert.match(await page.locator('main').innerText(),/Registrar’s Office during office hours/);
  await fits();
  // The same notice must work in both existing themes.
  await page.getByRole('button',{name:'Use dark theme',exact:true}).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');await fits();
  await page.getByRole('button',{name:'Use light theme',exact:true}).click();
  await go('#/r/R2');assert.doesNotMatch(await page.locator('.request-summary').innerText(),/Unclaimed/);
  await go('#/r/R3');assert.doesNotMatch(await page.locator('.request-summary').innerText(),/Unclaimed/);
  await go('#/pickups');assert.match(await page.locator('a[href="#/r/R1"]').innerText(),/Unclaimed/);await fits();
  if(role==='student'){
   await go('#/book/R1');assert.equal(await page.locator('.status-guidance h2').innerText(),'Ready for pickup');
   assert.equal(await page.locator('[data-act="bpick"]').count(),0);assert.equal(saves,0);
  }else{
   await go('#/r/R1');await page.locator('[data-act="adv"][data-s="Released"]').click();
   await page.waitForFunction(()=>document.querySelector('.status-guidance h2')?.textContent==='Released');
   assert.doesNotMatch(await page.locator('.request-summary').innerText(),/Unclaimed/);assert.equal(records[0].status,'Released');
  }
  assert.deepEqual(errors,[]);await fits();
  await page.screenshot({path:`/tmp/docutrack-unclaimed-${role}-${width}.png`,fullPage:true});
  console.log(`${role}, ${width}px: Philippine cutoff, unclaimed badge, normal statuses, no rescheduling, release, themes passed`);
  await context.close();
 }}finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
