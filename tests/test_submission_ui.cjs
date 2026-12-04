// Run against the static frontend with Playwright and Chromium installed.
// python -m http.server 3038 --directory public
// node tests/test_submission_ui.cjs
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const user = { id:'student1', uid:'student1', name:'Demo Student', studentNo:'DEMO001', email:'student@example.test', role:'student', access_token:'test-token' };
const requirement = { id:'q-id', label:'Valid ID (front and back)', required:true, types:['pdf','jpg','png'], maxMB:5 };
const document = { id:'d2', name:'Copy of Grades', group:0, enabled:true, price:50, days:2, reqs:[requirement] };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=', 'base64');
const image = name => ({name, mimeType:'image/png', buffer:png});
const pdf = {name:'both-sides.pdf', mimeType:'application/pdf', buffer:Buffer.from('%PDF-1.7\nmock document')};

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless:true});
  try {
    for (const width of [360, 1440]) {
      const context = await browser.newContext({viewport:{width,height:1000},serviceWorkers:'block'});
      const page = await context.newPage();
      const errors=[], submissions=[], uploads=[];
      let reply, uploadError=false, stateError=false;
      page.on('pageerror', error=>errors.push(error.message));
      await context.addInitScript(user=>sessionStorage.setItem('docutrack:user', JSON.stringify(user)),user);
      const oldFile={fileId:'old',name:'both-sides.pdf',size:100,path:'student1/OLD/q-id/old',state:'Verified'};
      const old={id:'OLD',uid:user.uid,studentName:user.name,studentNo:user.studentNo,docId:document.id,type:document.name,purpose:'Previous request',copies:1,price:50,days:2,reqs:[requirement],files:{'q-id':oldFile},status:'Released',history:[{status:'Submitted',at:1},{status:'Released',at:2}]};
      const savedRequests=[old];
      await page.route('**/api/**', async route=>{
        const request=route.request(), url=new URL(request.url());
        const send=(status,body)=>route.fulfill({status,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'},body:JSON.stringify(body)});
        if(request.method()==='OPTIONS')return send(204,null);
        assert.equal(request.headers().authorization,'Bearer test-token');
        if(url.pathname==='/api/state') {
          assert.equal(request.method(),'GET','Submissions must not resave the full application state');
          if(stateError)return send(500,{detail:'Internal server error',request_id:'load-failure'});
          return send(200,{catalog:[document],requests:savedRequests,notifs:[],pickup:{days:[1,2,3,4,5],start:'08:00',end:'16:00',limit:40,closed:[],extra:[]}});
        }
        if(url.pathname==='/api/files/url')return send(200,{url:'https://files.test/sample.pdf'});
        if(url.pathname==='/api/files') {
          if(uploadError)return send(400,{detail:'This file could not be uploaded. Choose it again.'});
          const body=request.postDataBuffer().toString();
          const path=body.match(/name="path"\r\n\r\n([^\r\n]+)/)[1];
          const name=body.match(/filename="([^"]+)"/)[1];
          uploads.push(path);
          return send(200,{fileId:path.split('/').pop(),name,size:100,path});
        }
        if(url.pathname==='/api/requests') {
          assert.equal(request.method(),'POST');
          const payload=request.postDataJSON();submissions.push(payload);
          await new Promise(resolve=>reply=(status,body)=>{reply=null;resolve(send(status,body))});
          return;
        }
        throw new Error('Unexpected API call: '+url.pathname);
      });
      await page.route('https://files.test/**', route=>{
        assert.equal(route.request().headers().authorization,undefined,'Never forward login tokens to signed storage URLs');
        return route.fulfill({status:200,contentType:'application/pdf',body:pdf.buffer});
      });
      const until=async predicate=>{for(let n=0;n<100;n++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,25))}throw new Error('Timed out waiting for API request')};
      const submit=()=>page.getByRole('button',{name:'Submit request',exact:true}).click();
      const accept=async()=>{await until(()=>reply);const request=submissions.at(-1);const saved={...request,status:'Submitted',history:[{status:'Submitted',at:Date.now()}]};savedRequests.push(saved);await reply(201,saved);await page.waitForURL('**/#/r/'+request.id)};
      await page.goto('http://127.0.0.1:3038/#/new');
      await page.locator('#type').selectOption('d2');
      await page.locator('#purpose').fill('Scholarship');
      await page.locator('input[data-up="q-id"][multiple]').setInputFiles(image('front.png'));
      await submit();
      assert.match(await page.locator('[data-requirement="q-id"] .err').innerText(),/front and back/);
      assert.equal(submissions.length,0);assert.equal(uploads.length,0);
      await page.locator('input[data-up="q-id"][multiple]').setInputFiles(image('back.png'));
      await submit();await until(()=>reply);
      assert.match(page.url(),/#\/new$/,'Do not show Submitted before the server confirms');
      assert.equal(await page.locator('form button.primary').isDisabled(),true);
      await reply(400,{detail:'This document is currently unavailable. Contact the registrar.'});
      await page.waitForFunction(()=>document.querySelector('#msg')?.textContent.includes('currently unavailable'));
      assert.equal(await page.locator('#purpose').inputValue(),'Scholarship');
      assert.match(page.url(),/#\/new$/);
      // Server errors and expired sessions must never clear the form or report success.
      await submit();await until(()=>reply);
      await reply(500,{detail:'Internal server error',request_id:'45c75e7e'});
      await page.waitForFunction(()=>document.querySelector('#msg')?.textContent.includes('45c75e7e'));
      assert.equal(await page.locator('#purpose').inputValue(),'Scholarship');
      assert.match(page.url(),/#\/new$/);
      await submit();await until(()=>reply);
      await reply(401,{detail:'Invalid or expired Bearer token.'});
      await page.waitForFunction(()=>document.querySelector('#msg')?.textContent.includes('Sign in again'));
      assert.equal(await page.locator('#purpose').inputValue(),'Scholarship');
      assert.match(page.url(),/#\/new$/);
      await submit();await accept();
      assert.ok(submissions.every(request=>request.id===submissions[0].id),'Retry the same request reference');
      assert.equal(uploads.length,2,'Retry must retain completed uploads');
      assert.ok(submissions[1].files['q-id'].attachments.every(file=>file.path.startsWith('student1/'+submissions[1].id+'/')));

      // One PDF is valid; upload errors must preserve the form and explain the failure.
      await page.goto('http://127.0.0.1:3038/#/new');
      await page.locator('#type').selectOption('d2');await page.locator('#purpose').fill('Employment');
      await page.locator('input[data-up="q-id"][multiple]').setInputFiles(pdf);
      uploadError=true;await submit();
      await page.waitForFunction(()=>document.querySelector('#msg')?.textContent.includes('Choose it again'));
      assert.equal(submissions.length,4);assert.equal(await page.locator('#purpose').inputValue(),'Employment');
      uploadError=false;await submit();await accept();

      // Request again must copy old files into the new request's storage directory.
      await page.goto('http://127.0.0.1:3038/#/history');
      await page.getByRole('button',{name:'Request again',exact:true}).click();
      await page.waitForURL('**/#/new');
      await submit();await accept();
      const repeated=submissions.at(-1);
      assert.ok(repeated.files['q-id'].path.startsWith('student1/'+repeated.id+'/q-id/'));
      assert.equal(uploads.length,4);
      stateError=true;await page.reload();
      await page.waitForFunction(()=>document.querySelector('.connection-error')?.textContent.includes('load-failure'));
      assert.equal(await page.locator('.dashboard-greeting').count(),0,'Do not render an empty dashboard after a load failure');
      stateError=false;await page.getByRole('button',{name:'Try again',exact:true}).click();
      await page.waitForSelector('.request-summary');
      assert.deepEqual(errors,[],'No unhandled promise errors');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'No horizontal overflow');
      console.log(`${width}px: validation, pending, HTTP 400/401/500 recovery, PDF, upload errors, request again passed`);
      await context.close();
    }
  } finally {await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
