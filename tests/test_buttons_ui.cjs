// Requires a static frontend on port 3038, Playwright, and Chromium.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true});
 try{for(const role of ['student','admin'])for(const width of [360,1440]){
  const context=await browser.newContext({viewport:{width,height:1000},serviceWorkers:'block'}),page=await context.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const user={id:'student1',uid:'student1',name:'Demo Student',studentNo:'001',role,email:'demo@example.test',access_token:'test-token'};
  await context.addInitScript(user=>sessionStorage.setItem('docutrack:user',JSON.stringify(user)),user);
  const q={id:'q1',label:'Clearance',required:true,types:['pdf'],maxMB:5};
  let stored={id:'R1',uid:'student1',studentName:'Demo Student',studentNo:'001',docId:'d1',type:'Grades',purpose:'Employment',copies:1,price:50,days:2,reqs:[q],files:{q1:{name:'clearance.pdf',path:'student1/R1/q1/file',size:100,state:'Pending'}},status:'Under review',history:[{status:'Submitted',at:1},{status:'Under review',at:2}]};
  let reply,calls=0;
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url());
   const send=(status,body)=>route.fulfill({status,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'},body:JSON.stringify(body)});
   if(request.method()==='OPTIONS')return send(204,null);
   assert.equal(url.pathname,'/api/state');
   if(request.method()==='GET')return send(200,{catalog:[{id:'d1',group:0,name:'Grades',enabled:true,price:50,days:2,reqs:[q]}],requests:[stored],notifs:[],pickup:{days:[1,2,3,4,5],start:'08:00',end:'16:00',limit:40,closed:[],extra:[]}});
   assert.equal(request.method(),'PUT');calls++;
   const state=request.postDataJSON();
   await new Promise(resolve=>reply=async success=>{reply=null;if(success)stored=state.requests[0];await send(success?200:500,success?{ok:true}:{detail:'Internal server error',request_id:'button-failure'});resolve()});
  });
  const until=async predicate=>{for(let i=0;i<100;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,25))}throw Error('Button did not save')};
  const dismiss=async()=>{await page.locator('.ui-toast .ui-icon-button').evaluateAll(nodes=>nodes.forEach(node=>node.click()))};
  const exercise=async(selector,confirm=false)=>{
   const before=structuredClone(stored);
   await dismiss();await page.locator(selector).click();
   if(confirm)await page.getByRole('dialog').getByRole('button',{name:'Cancel request',exact:true}).click();
   await until(()=>reply);assert.equal(await page.locator('.ui-toast--success').count(),0,'No success message before persistence');
   await reply(false);await page.waitForFunction(()=>document.querySelector('main')?.textContent.includes('button-failure'));
   assert.deepEqual(stored,before);
   assert.equal(await page.locator('.status-guidance h2').innerText(),before.status,'Failed action must restore the displayed status');
   await dismiss();await page.locator(selector).click();
   if(confirm)await page.getByRole('dialog').getByRole('button',{name:'Cancel request',exact:true}).click();
   await until(()=>reply);await reply(true);
   await page.waitForSelector('.ui-toast--success');
  };
  await page.goto('http://127.0.0.1:3038/#/r/R1');
  if(role==='student'){
   // Cancelling the dialog must not save or alter the request.
   await page.locator('[data-act="cancel"]').click();await page.keyboard.press('Escape');
   assert.equal(calls,0);
   await exercise('[data-act="cancel"]',true);assert.equal(stored.status,'Cancelled');
  }else{
   await page.locator('details[data-file-panel] > summary').click();
   await exercise('[data-act="rv"][data-s="Verified"]');assert.equal(stored.files.q1.state,'Verified');
   await exercise('[data-act="approve"]');assert.equal(stored.status,'Approved');
   await exercise('[data-act="adv"][data-s="Processing"]');assert.equal(stored.status,'Processing');
   await exercise('[data-act="adv"][data-s="Ready for pickup"]');assert.equal(stored.status,'Ready for pickup');
   await exercise('[data-act="adv"][data-s="Released"]');assert.equal(stored.status,'Released');
  }
  assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  console.log(`${role}, ${width}px: button confirmation, failed save rollback, retry, and status actions passed`);
  await context.close();
 }}finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
