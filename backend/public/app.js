// Validation and request rules
const {validate, isOpenDay: openDay, countOn: bookedOn, availableDates, canTransition, canApprove} = (() => {
const MIME = {pdf:'application/pdf', jpg:'image/jpeg', png:'image/png'};
function validate(file, requirement) {
  let ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'jpeg') ext = 'jpg';
  if (!requirement.types.includes(ext) || MIME[ext] !== file.type) return 'Accepted formats: ' + requirement.types.join(', ').toUpperCase() + '.';
  if (!file.size) return 'The file is empty.';
  if (file.size > requirement.maxMB * 1048576) return `The file is larger than ${requirement.maxMB} MB.`;
  return '';
}
function isOpenDay(pickup, date) {
  return !pickup.closed.includes(date) && (pickup.days.includes(new Date(date+'T00:00').getDay()) || pickup.extra.includes(date));
}
function countOn(requests, date, skip) {
  return requests.filter(r => r.id !== skip && r.status === 'Ready for pickup' && r.pickup?.date === date).length;
}
function availableDates(pickup, requests, skip, max=14, now=new Date()) {
  const dates=[], day=new Date(now);
  day.setHours(0,0,0,0); day.setDate(day.getDate()+1);
  for(let i=0; dates.length<max && i<180; i++,day.setDate(day.getDate()+1)) {
    const date=`${day.getFullYear()}-${String(day.getMonth()+1).padStart(2,'0')}-${String(day.getDate()).padStart(2,'0')}`;
    if(isOpenDay(pickup,date) && countOn(requests,date,skip)<pickup.limit) dates.push(date);
  }
  return dates;
}
const NEXT = {
  Submitted:['Under review','Cancelled'],
  'Under review':['Action needed','Approved','Denied','Cancelled'],
  'Action needed':['Under review','Approved','Denied','Cancelled'],
  Approved:['Processing','Action needed'],
  Processing:['Ready for pickup','Action needed'],
  'Ready for pickup':['Released','Action needed']
};
const canTransition = (from,to) => (NEXT[from] || []).includes(to);
const canApprove = r => r.reqs.every(q => !q.required || r.files[q.id]?.state === 'Verified') && !Object.values(r.files).some(f => ['Rejected','Needs resubmission'].includes(f.state));

return {validate, isOpenDay, countOn, availableDates, canTransition, canApprove};
})();

// Attachment selection
const {filesOf, selectAttachments} = (() => {

// Existing single-file records and new grouped attachments share one reader.
const filesOf = value => !value ? [] : Array.isArray(value) ? value : value.attachments || [value];

function selectAttachments(current, incoming, requirement, replaceIndex=null) {
  const files=filesOf(current), selected=Array.from(incoming);
  for(const file of selected){
    const error=validate(file,requirement);
    if(error)throw new Error(`${file.name}: ${error}`);
  }
  if(replaceIndex!==null){
    if(selected.length!==1)throw new Error('Choose one file to replace this attachment.');
    if(!Number.isInteger(replaceIndex)||replaceIndex<0||replaceIndex>=files.length)throw new Error('This file is no longer selected. Choose it again.');
    return files.map((file,index)=>index===replaceIndex?selected[0]:file);
  }
  return [...files,...selected];
}

return {filesOf, selectAttachments};
})();

// FastAPI + Supabase adapter
const API_BASE = (location.hostname === 'localhost' || location.hostname === '127.0.0.1') ? 'http://localhost:8000' : '';
const seedDemoAccounts = async () => {};

async function loginAccount(email, password) {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  if (!res.ok) throw new Error(await apiError(res, 'Wrong email or password.', false));
  const data = await res.json();
  return data;
}

async function createAccount(fields) {
  const res = await fetch(`${API_BASE}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields)
  });
  if (!res.ok) throw new Error(await apiError(res, 'Could not create account.', false));
  const data = await res.json();
  return { user: data, recoveryCode: 'CONNECTED-TO-EMAIL' };
}

async function changePassword(id, current, password) {
  const res = await fetch(`${API_BASE}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, current, password })
  });
  if (!res.ok) throw new Error(await apiError(res, 'Could not change password.'));
  const data = await res.json();
}

async function recoverAccount() {
  throw new Error('Password recovery is handled via email verification.');
}

// Shared UI components and navigation
const {prepareDialog, preserveFocus, navigationLinks, themeToggle, icon: uiIcon, spinner, skeleton, buttonLoading, showToast, confirmDialog, badge: uiBadge, statCard, enhanceUI, initUI} = (() => {
const navigationItems=[
  ['#/','Dashboard','grid'],['#/docs','Documents','document'],
  ['#/pickups','Pickups','calendar'],['#/alerts','Alerts','bell'],['#/account','Account','person']
];
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths = {check:'m5 12 4 4L19 6',error:'m7 7 10 10M17 7 7 17',warning:'m12 3 10 18H2L12 3Zm0 5v6m0 3v.1',info:'M12 8v.1m0 4v5M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',empty:'M4 5h11l5 5v10H4V5Zm11 0v5h5M8 14h8m-8 3h5',close:'m6 6 12 12M18 6 6 18',sun:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',moon:'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z',collapse:'M9 3H3v18h18V3H9Zm0 0v18m8-14-4 5 4 5',expand:'M9 3H3v18h18V3H9Zm0 0v18m4-14 4 5-4 5',grid:'M3 3h7v7H3V3Zm11 0h7v7h-7V3ZM3 14h7v7H3v-7Zm11 0h7v7h-7v-7Z',document:'M5 3h9l5 5v13H5V3Zm9 0v5h5M8 12h8m-8 4h8',calendar:'M4 5h16v16H4V5Zm3-3v6m10-6v6M4 10h16',bell:'M5 17h14l-2-3V9a5 5 0 0 0-10 0v5l-2 3Zm5 3h4',person:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a8 8 0 0 1 16 0v2'};
const icon = name => `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.info}"/></svg>`;
const typeIcon = type => ({success:'check',error:'error',warning:'warning',info:'info',neutral:'info'}[type] || 'info');
function spinner(size='small', label='Loading') {
  return `<span class="ui-spinner ui-spinner--${size}" ${label ? `role="status" aria-label="${escapeHTML(label)}"` : 'aria-hidden="true"'}></span>`;
}
function button(label,{variant='primary',disabled=false,loading=false,success=false,action='',href=''}={}) {
  const tag=href?'a':'button';
  return `<${tag} ${href?`href="${escapeHTML(href)}"`:'type="button"'} class="ui-button ui-button--${variant}" ${disabled?'disabled':''} ${loading?'aria-busy="true"':''} ${action?`data-ui="${escapeHTML(action)}"`:''}>${loading?spinner('small',null):success?icon('check'):''}${escapeHTML(label)}</${tag}>`;
}
function skeleton(shape='list',count=3) {
  return `<div class="ui-skeleton-group ui-skeleton-${shape}" aria-hidden="true">${Array.from({length:count},()=>'<div class="ui-skeleton-row"><span class="skeleton skeleton-number"></span><span class="skeleton"></span><span class="skeleton"></span></div>').join('')}</div>`;
}
const badge=(label,type='neutral')=>`<span class="badge ui-badge ui-badge--${type}">${icon(typeIcon(type))}<span>${escapeHTML(label)}</span></span>`;
function emptyState(message,{label='Back to requests',href='#/'}={}) {
  return `<div class="empty ui-empty"><span class="ui-empty-icon">${icon('empty')}</span><p>${escapeHTML(message)}</p>${button(label,{variant:'secondary',href})}</div>`;
}
function banner(type,message,{title='',dismissible=true}={}) {
  return `<div class="ui-banner ui-banner--${type}" role="${type==='error'?'alert':'status'}">${icon(typeIcon(type))}<div>${title?`<strong>${escapeHTML(title)}</strong>`:''}<p>${escapeHTML(message)}</p></div>${dismissible?`<button type="button" class="ui-icon-button" data-ui="dismiss-banner" aria-label="Dismiss message">${icon('close')}</button>`:''}</div>`;
}
function statCard(label,value,type='info',{href=''}={}) {
  return `<${href?'a':'div'} class="stat ui-stat ui-stat--${type}${href?' is-clickable':''}" ${href?`href="${escapeHTML(href)}"`:''}><strong>${escapeHTML(value)}</strong><span>${escapeHTML(label)}</span></${href?'a':'div'}>`;
}
const busyButtons=new WeakMap();
function buttonLoading(button,label='Saving...') {
  if(!button || button.disabled || busyButtons.get(button)?.pending) return null;
  const previous=busyButtons.get(button);
  if(previous){clearTimeout(previous.timer);button.innerHTML=previous.html;button.style.minWidth=previous.width;}
  const state={html:button.innerHTML,width:button.style.minWidth,disabled:button.disabled,pending:true};
  busyButtons.set(button,state);
  button.style.minWidth='min('+button.getBoundingClientRect().width+'px, 100%)';
  button.disabled=true;button.setAttribute('aria-busy','true');
  button.innerHTML=spinner('small',null)+escapeHTML(label);
  return success=>{
    state.pending=false;button.disabled=state.disabled;button.removeAttribute('aria-busy');
    const restore=()=>{if(busyButtons.get(button)!==state)return;button.innerHTML=state.html;button.style.minWidth=state.width;busyButtons.delete(button)};
    if(success){button.innerHTML=`<span class="ui-success-check">${icon('check')}</span>`+state.html;state.timer=setTimeout(restore,1000)}else restore();
  };
}
function host() {
  let node=document.getElementById('ui-layer');
  if(!node){node=document.createElement('div');node.id='ui-layer';document.body.append(node)}
  return node;
}
function showToast({type='info',title,message,retry}={}) {
  const titles={success:'Done',error:'Something went wrong',warning:'Check this',info:'Update'};
  let region=document.getElementById('ui-toasts');
  if(!region){region=document.createElement('div');region.id='ui-toasts';region.className='ui-toasts';region.setAttribute('aria-label','Action feedback');host().append(region)}
  const duplicate=type==='error'?null:[...region.children].find(node=>node.dataset.type===type&&node.dataset.message===String(message));
  if(duplicate)return()=>duplicate.querySelector('.ui-icon-button')?.click();
  if(type!=='error')region.querySelectorAll('.ui-toast:not(.ui-toast--error) .ui-icon-button').forEach(control=>control.click());
  const toast=document.createElement('section');toast.dataset.type=type;toast.dataset.message=message;toast.className=`ui-toast ui-toast--${type}`;toast.setAttribute('role',type==='error'?'alert':'status');
  toast.innerHTML=`${icon(typeIcon(type))}<div><strong>${escapeHTML(title||titles[type])}</strong><p>${escapeHTML(message)}</p>${type==='error'?button('Retry',{variant:'secondary',action:'retry'}):''}</div><button type="button" class="ui-icon-button" aria-label="Dismiss notification">${icon('close')}</button><span class="ui-toast-progress" aria-hidden="true"></span>`;
  region.append(toast);positionFeedback();
  let timer,remaining=5000,started,closed=false;
  const close=()=>{closed=true;clearTimeout(timer);toast.remove()};
  const resume=()=>{if(closed||type==='error')return;clearTimeout(timer);started=Date.now();timer=setTimeout(close,remaining);toast.classList.remove('is-paused')};
  const pause=()=>{if(!timer)return;clearTimeout(timer);timer=null;remaining=Math.max(0,remaining-(Date.now()-started));toast.classList.add('is-paused')};
  toast.querySelector('.ui-icon-button').addEventListener('click',close);
  toast.querySelector('[data-ui="retry"]')?.addEventListener('click',()=>{close();if(retry)retry();else document.querySelector('main input,main button')?.focus()});
  toast.addEventListener('mouseenter',pause);toast.addEventListener('mouseleave',()=>{if(!toast.contains(document.activeElement))resume()});
  toast.addEventListener('focusin',pause);toast.addEventListener('focusout',()=>setTimeout(()=>{if(!toast.contains(document.activeElement)&&!toast.matches(':hover'))resume()},0));
  resume();return close;
}
function confirmDialog({title,message,confirmLabel='Confirm'}={}) {
  const previous=document.activeElement,dialog=document.createElement('dialog');dialog.className='ui-dialog';
  dialog.innerHTML=`<form method="dialog"><h2 id="ui-confirm-title">${escapeHTML(title)}</h2><p id="ui-confirm-description">${escapeHTML(message)}</p><div class="ui-dialog-actions"><button class="ui-button ui-button--secondary" value="cancel" autofocus>Cancel</button><button class="ui-button ui-button--danger" value="confirm">${escapeHTML(confirmLabel)}</button></div></form>`;
  prepareDialog(dialog);dialog.setAttribute('aria-labelledby','ui-confirm-title');dialog.setAttribute('aria-describedby','ui-confirm-description');host().append(dialog);
  return new Promise(resolve=>{dialog.addEventListener('close',()=>{const confirmed=dialog.returnValue==='confirm';dialog.remove();if(previous?.isConnected)previous.focus();else document.getElementById('main-content')?.focus();resolve(confirmed)},{once:true});dialog.showModal();dialog.querySelector('[value="cancel"]').focus()});
}
function enhanceUI(root,{emptyAction={label:'New request',href:'#/new'}}={}) {
  if(root.id==='app'&&root.dataset.screen==='auth')document.querySelectorAll('#ui-toasts .ui-icon-button').forEach(control=>control.click());
  enhanceAccessibility(root);applyTheme();positionFeedback();
  root.querySelectorAll('button').forEach(button=>{
    if(button.closest('.brand'))return;
    button.classList.add('ui-button');
    const quiet=button.matches('.eye,.auth-link');
    if(![...button.classList].some(name=>name.startsWith('ui-button--')))button.classList.add(button.classList.contains('danger')?'ui-button--danger':button.classList.contains('primary')||button.classList.contains('dashboard-primary')?'ui-button--primary':quiet?'ui-button--quiet':'ui-button--secondary');
    if(button.matches('.chip,.seg button,.pick'))button.setAttribute('aria-pressed',String(button.classList.contains('on')));
  });
  root.querySelectorAll('label.btn:has(input[type="file"][hidden])').forEach(label=>{
    const input=label.querySelector('input'),trigger=document.createElement('button');trigger.type='button';trigger.className=label.className+' ui-button ui-button--secondary';trigger.textContent=label.textContent.trim();
    label.replaceWith(trigger,input);trigger.addEventListener('click',()=>input.click());
  });
  root.querySelectorAll('.empty:not(.ui-empty)').forEach(original=>{
    let node=original;
    if(node.tagName==='P'){const div=document.createElement('div');for(const attr of node.attributes)div.setAttribute(attr.name,attr.value);div.append(...node.childNodes);node.replaceWith(div);node=div}
    node.querySelector('.empty-icon')?.remove();node.classList.add('ui-empty');node.insertAdjacentHTML('afterbegin',`<span class="ui-empty-icon">${icon('empty')}</span>`);
    if(!node.querySelector('a,button'))node.insertAdjacentHTML('beforeend',button(emptyAction.label,{variant:'secondary',href:emptyAction.href}));
  });
  root.querySelectorAll('.info:not(.ui-banner)').forEach(node=>{const content=document.createElement('div');content.append(...node.childNodes);node.append(content);node.classList.add('ui-banner','ui-banner--info');node.insertAdjacentHTML('afterbegin',icon('info'));node.insertAdjacentHTML('beforeend',`<button type="button" class="ui-icon-button" data-ui="dismiss-banner" aria-label="Dismiss message">${icon('close')}</button>`)});
  root.querySelectorAll('.err').forEach(node=>{node.setAttribute('role','alert');node.setAttribute('aria-live','polite')});
  root.querySelectorAll('.stat:not(.ui-stat)').forEach(node=>node.classList.add('ui-stat',node.classList.contains('needs-attention')?'ui-stat--warning':node.classList.contains('is-ready')?'ui-stat--success':'ui-stat--info'));
}
function initUI(){
  initPreferences();initNavigationAccessibility();
  window.addEventListener('resize',()=>positionFeedback());
  document.addEventListener('beforetoggle',event=>{if(event.target.id==='student-notifications'&&event.newState==='open')positionFeedback(event.target)},true);
  document.addEventListener('click',event=>{if(event.target.closest('[data-ui="dismiss-banner"]'))event.target.closest('.ui-banner')?.remove()});
}

// UI preferences do not read or change account/request storage.
const resolveTheme = (preference,screen='app') => screen==='auth'?'light':preference==='dark'?'dark':'light';
function browserStorage(){try{return globalThis.localStorage}catch{return null}}
function readUIPreferences(storage=browserStorage()) {
  let theme,sidebar;try{theme=storage?.getItem('docutrack:theme');sidebar=storage?.getItem('docutrack:sidebar')}catch{}
  return {theme:['light','dark'].includes(theme)?theme:'light',collapsed:sidebar==='collapsed'};
}
function saveUIPreference(key,value,storage=browserStorage()) {
  try{if(!storage)return false;storage.setItem('docutrack:'+key,value);return true}catch{return false}
}
let preferences=readUIPreferences();
function applyTheme(){
  document.documentElement.dataset.theme=resolveTheme(preferences.theme,document.getElementById('app')?.dataset.screen||'auth');
  document.documentElement.dataset.sidebar=preferences.collapsed?'collapsed':'expanded';
  syncPreferenceControls();
}
function themeToggle(){return `<button type="button" class="theme-toggle ui-button ui-button--secondary" data-ui="theme-toggle" aria-label="Switch theme" aria-pressed="false">${icon('moon')}</button>`}
function navigationLinks({active='#/',unread=0,student=false}={}) {
  const count=Math.max(0,Math.floor(Number(unread)||0));
  return navigationItems.map(([route,label,name])=>{
    if(student && route==='#/')label='My requests';
    if(route==='#/alerts')label='Updates';
    const selected=route===active,alerts=route==='#/alerts',description=label+(alerts&&count?`, ${count} unread`:'');
    return `<a href="${route}"${selected?' aria-current="page"':''} class="nav-item${selected?' on':''}" aria-label="${description}" data-tooltip="${description}"><span class="ind">${icon(name)}${alerts&&count?`<span class="nav-unread" aria-hidden="true">${count>99?'99+':count}</span>`:''}</span><span class="nav-item-label">${label}</span></a>`;
  }).join('');
}

function syncPreferenceControls(){
  const dark=document.documentElement.dataset.theme==='dark';
  document.querySelectorAll('[data-ui="theme-toggle"]').forEach(control=>{control.innerHTML=icon(dark?'sun':'moon');control.setAttribute('aria-pressed',String(dark));control.setAttribute('aria-label',dark?'Use light theme':'Use dark theme');control.dataset.tooltip=control.getAttribute('aria-label')});
  document.querySelectorAll('[data-ui="theme-choice"]').forEach(control=>control.setAttribute('aria-pressed',String(control.dataset.theme===preferences.theme)));
  document.querySelectorAll('[data-ui="sidebar-toggle"]').forEach(control=>{const text=preferences.collapsed?'Expand sidebar':'Collapse sidebar';control.innerHTML=icon(preferences.collapsed?'expand':'collapse')+`<span class="nav-item-label">${text}</span>`;control.setAttribute('aria-expanded',String(!preferences.collapsed));control.setAttribute('aria-label',text);control.dataset.tooltip=text});
}
function initPreferences(){
  applyTheme();
  document.addEventListener('click',event=>{
    const control=event.target.closest('[data-ui]');if(!control)return;
    if(control.dataset.ui==='theme-toggle'||control.dataset.ui==='theme-choice'){
      preferences.theme=control.dataset.ui==='theme-choice'?control.dataset.theme:document.documentElement.dataset.theme==='dark'?'light':'dark';
      const saved=saveUIPreference('theme',preferences.theme);applyTheme();
      showToast({type:saved?'success':'warning',message:saved?'Theme updated.':'Theme updated for this visit. Browser storage is unavailable.'});
    }else if(control.dataset.ui==='sidebar-toggle'){
      preferences.collapsed=!preferences.collapsed;
      const saved=saveUIPreference('sidebar',preferences.collapsed?'collapsed':'expanded');applyTheme();
      if(!saved)showToast({type:'warning',message:'Sidebar updated for this visit. Browser storage is unavailable.'});
    }
  });
}
function enhanceAccessibility(root){
  const main=root.querySelector('main');if(main){if(!main.id)main.id='main-content';main.tabIndex=-1}
  root.querySelectorAll('label.sr-only').forEach(label=>label.classList.remove('sr-only'));
  root.querySelectorAll('input:not([type="hidden"]):not([type="file"]),select,textarea').forEach((field,index)=>{
    if(!field.id)field.id='field-'+index;
    if(field.labels?.length)return;
    const sibling=field.previousElementSibling;
    if(sibling?.tagName==='LABEL'&&!sibling.htmlFor){sibling.htmlFor=field.id;return}
    const label=document.createElement('label');label.htmlFor=field.id;label.textContent=field.getAttribute('aria-label')||field.placeholder||field.name||'Value';
    if(field.type==='checkbox')field.parentNode.append(label);else field.before(label);
  });
  root.querySelectorAll('button[aria-label],a[data-tooltip]').forEach(control=>{
    if(control.matches('button[aria-label]'))control.dataset.tooltip=control.getAttribute('aria-label');
  });
}
function initNavigationAccessibility(){
  let tooltip,owner;
  const hide=()=>{if(owner){const ids=(owner.getAttribute('aria-describedby')||'').split(' ').filter(id=>id&&id!=='ui-tooltip');if(ids.length)owner.setAttribute('aria-describedby',ids.join(' '));else owner.removeAttribute('aria-describedby')};tooltip?.remove();tooltip=null;owner=null};
  const show=control=>{
    hide();const label=control?.dataset.tooltip||(!control?.textContent.trim()?control?.getAttribute('aria-label'):'');if(!label)return;
    owner=control;tooltip=document.createElement('div');tooltip.id='ui-tooltip';tooltip.className='ui-tooltip';tooltip.setAttribute('role','tooltip');tooltip.textContent=label;host().append(tooltip);
    control.setAttribute('aria-describedby',((control.getAttribute('aria-describedby')||'')+' ui-tooltip').trim());
    const rect=control.getBoundingClientRect(),size=tooltip.getBoundingClientRect();
    tooltip.style.left=Math.max(8,Math.min(innerWidth-size.width-8,rect.left+(rect.width-size.width)/2))+'px';
    tooltip.style.top=(rect.bottom+size.height+16<innerHeight?rect.bottom+8:Math.max(8,rect.top-size.height-8))+'px';
  };
  document.addEventListener('pointerover',event=>{const target=event.target.closest('[data-tooltip],button[aria-label]');if(target&&!target.contains(event.relatedTarget))show(target)});
  document.addEventListener('pointerout',event=>{if(owner&&!owner.contains(event.relatedTarget))hide()});
  document.addEventListener('focusin',event=>{const target=event.target.closest('[data-tooltip],button[aria-label]');if(target)show(target);else hide()});
  document.addEventListener('focusout',hide);
  document.addEventListener('scroll',hide,true);window.addEventListener('hashchange',hide);
  document.addEventListener('click',event=>{
    hide();
    if(event.target.closest('.skip-link')){event.preventDefault();document.getElementById('main-content')?.focus()}
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'){hide();const menu=document.getElementById('account-menu');if(menu?.matches(':popover-open')){menu.hidePopover();document.getElementById('account-menu-toggle')?.focus()}}
    const toggle=event.target.closest('#account-menu-toggle'),menu=document.getElementById('account-menu');
    if(toggle&&event.key==='ArrowDown'){event.preventDefault();menu.showPopover();menu.querySelector('[role="menuitem"]')?.focus()}
    if(!event.target.closest('#account-menu'))return;
    const items=[...menu.querySelectorAll('[role="menuitem"]')],index=items.indexOf(document.activeElement);
    if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)){event.preventDefault();items[event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus()}
  });
  document.addEventListener('toggle',event=>{
    if(event.target.id!=='account-menu')return;
    const toggle=document.getElementById('account-menu-toggle'),open=event.newState==='open';toggle?.setAttribute('aria-expanded',String(open));
    if(open){if(!event.target.contains(document.activeElement))event.target.querySelector('[role="menuitem"]')?.focus()}else if(document.activeElement===document.body||event.target.contains(document.activeElement))toggle?.focus();
  },true);
}

// Remember a control by its existing identity when a local filter rerenders the shell.
function preserveFocus(root){
  const previous=document.activeElement;if(!root.contains(previous))return()=>{};
  const attrs=['data-act','data-ui','data-v','data-id','data-q','data-d','data-route','name','role'];
  const identity=previous.id?'#'+CSS.escape(previous.id):previous.tagName+attrs.filter(name=>previous.hasAttribute(name)).map(name=>`[${name}="${CSS.escape(previous.getAttribute(name))}"]`).join('');
  const specific=previous.id||attrs.some(name=>previous.hasAttribute(name));
  return()=>{const target=previous.isConnected?previous:specific?[...root.querySelectorAll(identity)].find(node=>node.getClientRects().length):null;(target||root.querySelector('main'))?.focus({preventScroll:true})};
}

// Native modal isolation plus explicit Tab wrapping keeps focus out of browser chrome.
function prepareDialog(dialog){
  dialog.tabIndex=-1;
  dialog.addEventListener('keydown',event=>{
    if(event.key!=='Tab')return;
    const controls=[...dialog.querySelectorAll('button:not(:disabled),a[href],input:not([type="hidden"]):not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])')].filter(control=>control.getClientRects().length);
    const first=controls[0],last=controls.at(-1),active=document.activeElement;
    if(!first){event.preventDefault();dialog.focus()}
    else if(event.shiftKey&&active===first||!event.shiftKey&&active===last||!dialog.contains(active)){event.preventDefault();(event.shiftKey?last:first).focus()}
  });
}

// Anchor feedback below the actual header, including the compact mobile header.
function positionFeedback(openPanel){
  const gap=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--space-1'))||8;
  const header=document.querySelector('#app > header.workspace-header');
  const top=(header?.getBoundingClientRect().bottom||gap)+gap;
  const bottom=innerWidth<768?(document.querySelector('#app > nav')?.getBoundingClientRect().height||0):0;
  const available=Math.max(88,innerHeight-top-bottom-gap*2);
  const region=document.getElementById('ui-toasts');
  if(region){region.style.setProperty('--feedback-top',top+'px');region.style.setProperty('--feedback-available',available+'px')}
  const panel=openPanel||document.querySelector('#student-notifications:popover-open');
  if(panel){const trigger=document.querySelector('[popovertarget="student-notifications"]');const width=parseFloat(getComputedStyle(panel).width)||innerWidth-gap*4;const right=Math.max(gap*2,Math.min(innerWidth-width-gap*2,innerWidth-(trigger?.getBoundingClientRect().right||innerWidth-gap*2)));panel.style.top=top+'px';panel.style.right=right+'px';panel.style.bottom='auto';panel.style.maxHeight=available+'px'}
}

return {prepareDialog, preserveFocus, navigationLinks, themeToggle, icon, spinner, skeleton, buttonLoading, showToast, confirmDialog, badge, statCard, enhanceUI, initUI};
})();

// Application screens, routes and actions

const GROUPS = ['Academic Records', 'Certifications', 'Other Registrar Services'];
const ID = ['Valid ID (front and back)', true, 'School ID or government ID'];
const AUTH = ['Authorization letter and representative ID', false, 'Only if someone else will claim the document'];
const CLEAR = ['Accomplished clearance form', true, 'Signed by all required offices'];
// Common defaults only. The registrar should check them against the school's own policy.
const SEED = [
  [0, 'Transcript of Records (TOR)', [ID, CLEAR, AUTH]],
  [0, 'Certificate of Grades', [ID, AUTH]],
  [0, 'Copy of Grades', [ID, AUTH]],
  [0, 'Certificate of Enrollment (COE)', [ID, AUTH]],
  [0, 'Certificate of Registration (COR)', [ID, AUTH]],
  [0, 'Certificate of Graduation', [ID, AUTH]],
  [0, 'Diploma', [ID, CLEAR, AUTH]],
  [0, 'Honorable Dismissal / Transfer Credentials', [ID, CLEAR, ['Transfer request letter', true, 'Addressed to the registrar, with the name of the receiving school']]],
  [1, 'Good Moral Character Certificate', [ID, AUTH]],
  [1, 'Certificate of Student Status', [ID, AUTH]],
  [1, 'Certificate of Units Earned', [ID, AUTH]],
  [1, 'Certificate of Medium of Instruction', [ID, AUTH]],
  [1, 'Certificate of Expected Graduation', [ID, AUTH]],
  [1, 'Certificate of Attendance', [ID, AUTH]],
  [2, 'Certified True Copy of Academic Records', [ID, ['Copy of the record to be certified', true, 'Clear scan or photo'], AUTH]],
  [2, 'Replacement or Reissuance of Diploma', [ID, ['Affidavit of loss', true, 'Notarized'], AUTH]],
  [2, 'Other Documents (subject to registrar approval)', [ID, ['Letter describing the document needed', true, 'State what you need and why']]]
];
// Sample fees (PHP) and working days, in the same order as SEED. The registrar can change them under Fees.
const DEFAULTS = [[200, 7], [100, 3], [50, 2], [50, 2], [50, 2], [100, 5], [500, 10], [300, 7], [100, 3], [50, 2], [100, 3], [100, 3], [100, 3], [50, 3], [50, 3], [1000, 15], [null, null]];
const STEPS = ['Submitted', 'Under review', 'Approved', 'Processing', 'Ready for pickup', 'Released'];
const BAD = ['Rejected', 'Needs resubmission'];
const EXT = { pdf: '.pdf', jpg: '.jpg,.jpeg', png: '.png' };
const MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png' };
const DEV = 'docutrack:device';
// Per-device notification preferences.
const dev = (() => { try { return { pushOn: false, pushed: [], ...JSON.parse(localStorage.getItem(DEV)) }; } catch { return { pushOn: false, pushed: [] }; } })();
const saveDev = () => { try { localStorage.setItem(DEV, JSON.stringify(dev)); } catch {} };
const defaultPickup = () => ({ days: [1, 2, 3, 4, 5], start: '08:00', end: '16:00', limit: 40, closed: [], extra: [] });
const byId = id => document.getElementById(id);

// Passwords are stored as salted PBKDF2 hashes using Web Crypto.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const shortId = n => [...crypto.getRandomValues(new Uint8Array(n))].map(x => CODE_CHARS[x % CODE_CHARS.length]).join('');
const pwError = p => p.length < 8 ? 'Use at least 8 characters.' : '';
const pwField = (id, name, ac, label) => `<label for="${id}">${label}</label>
  <div class="pw"><input id="${id}" name="${name}" type="password" required ${name === 'current' || ac === 'current-password' ? '' : 'minlength="8"'} autocomplete="${ac}">
  <button type="button" class="eye" data-act="eye" aria-label="Show password" aria-pressed="false">Show</button></div>`;
let authMode = 'in';
let resetPreview = { step: 'email', email: '', code: '' };

const uid = () => Math.random().toString(36).slice(2, 9);
const newReq = () => ({ id: 'q' + uid(), label: 'New requirement', required: true, hint: '', types: ['pdf', 'jpg', 'png'], maxMB: 5 });
const mkReqs = list => list.map(([label, required, hint]) => ({ ...newReq(), label, required, hint }));
const seedCatalog = () => SEED.map(([group, name, reqs], i) => ({
  id: 'd' + i, group, name, enabled: true, price: DEFAULTS[i][0], days: DEFAULTS[i][1], instructions: '', reqs: mkReqs(reqs)
}));

const blank = () => ({user:null, catalog:[], requests:[], notifs:[], users:[], pickup:defaultPickup()});
let S = blank(), ready = false;
async function apiError(response, fallback, sessionRequired = true) {
  const body = await response.json().catch(() => null);
  let message = typeof body?.detail === 'string' ? body.detail
    : Array.isArray(body?.detail) ? body.detail.map(error => error.msg).filter(Boolean).join(' ') : '';
  if (response.status === 401 && sessionRequired) message = 'Your session is missing or has expired. Sign in again before retrying.';
  else if (response.status >= 500 && (!message || message === 'Internal server error')) {
    message = 'The server could not complete this action. Keep this page open and try again. If it continues, contact the registrar.';
  }
  const reference = body?.request_id || response.headers.get('X-Request-ID');
  return (message || fallback) + (reference ? ` Reference: ${reference}.` : '');
}
function attachmentError(value, requirement) {
  const selected = filesOf(value);
  if (!selected.length) return requirement.required ? 'Upload the required files.' : '';
  if (/front.*back/i.test(requirement.label) && selected.length < 2) {
    const file = selected[0], pdf = file instanceof Blob ? file.type === 'application/pdf' : /\.pdf$/i.test(file.name || '');
    if (!pdf) return 'Upload both the front and back ID images, or one PDF containing both sides.';
  }
  return '';
}
function authHeaders(extra = {}) {
  const saved = JSON.parse(sessionStorage.getItem('docutrack:user') || 'null');
  const token = saved?.access_token || saved?.token || S.user?.access_token || S.user?.token || '';
  return token ? { ...extra, Authorization: `Bearer ${token}` } : { ...extra };
}
async function loadLocal() {
  const res = await fetch(`${API_BASE}/api/state`, { headers: authHeaders() });
  if (res.status === 401) {
    sessionStorage.removeItem('docutrack:user');
    S.user = null;
    return;
  }
  if (!res.ok) throw new Error(await apiError(res, 'Could not load your requests. Try again.'));
  const saved = await res.json();
  Object.assign(S, saved);
  S.pickup = { ...defaultPickup(), ...saved.pickup };
  S.catalog.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  S.requests.sort((a, b) => b.history.at(0).at - a.history.at(0).at);
  S.notifs.sort((a, b) => b.at - a.at);
}
const store = {
  async save() {
    const finish = beginSaveFeedback();
    let success = false;
    try {
      const { catalog, requests, notifs, pickup } = S;
      const res = await fetch(`${API_BASE}/api/state`, {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ catalog, requests, notifs, pickup })
      });
      if (!res.ok) throw new Error(await apiError(res, 'Failed to save changes to server.'));
      if(savedButtonPending)savedButtonConfirmed=true;
      success = true; return true;
    } catch (e) { if(!savedButtonPending)toast(e.message, 'error', () => store.save().catch(()=>{})); throw e; }
    finally { finish(success); }
  },
  async createRequest(request) {
    const finish = beginSaveFeedback();
    let success = false;
    try {
      const res = await fetch(`${API_BASE}/api/requests`, {
        method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(request)
      });
      if (!res.ok) throw new Error(await apiError(res, 'The request could not be saved. Keep your form open and try again.'));
      const saved = await res.json();
      success = true;
      return saved;
    } finally { finish(success); }
  },
  async storedFile(file) {
    const res = await fetch(`${API_BASE}/api/files/url?path=${encodeURIComponent(file.path)}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(await apiError(res, 'Could not reuse this file. Upload it again.'));
    const { url } = await res.json();
    const download = await fetch(url);
    if (!download.ok) throw new Error('Could not reuse this file. Upload it again.');
    const blob = await download.blob();
    return new File([blob], file.name, { type: blob.type });
  },
  async putFile(file, rq, requestId) {
    const error = validate(file, rq);
    if (error) throw new Error(error);
    const fileId = crypto.randomUUID(), path = `${S.user.uid}/${requestId}/${rq.id}/${fileId}`;
    const form = new FormData();
    form.append('path', path);
    form.append('fileId', fileId);
    form.append('file', file);
    const res = await fetch(`${API_BASE}/api/files`, { method: 'POST', headers: authHeaders(), body: form });
    if (!res.ok) throw new Error(await apiError(res, 'File upload failed.'));
    return await res.json();
  },
  async putFiles(value, requirement, requestId, ownerUid = S.user?.uid) {
    checkUploadAccount(ownerUid);
    const selected = filesOf(value);
    const countError = attachmentError(value, requirement);
    if (countError) throw new Error(requirement.label + ': ' + countError);
    for (const file of selected) if (file instanceof Blob) { const error = validate(file, requirement); if (error) throw new Error(`${file.name}: ${error}`); }
    const attachments = [];
    for (const file of selected) {
      checkUploadAccount(ownerUid);
      const prefix = `${ownerUid}/${requestId}/${requirement.id}/`;
      const upload = file instanceof Blob ? file : file.path?.startsWith(prefix) ? null : await store.storedFile(file);
      checkUploadAccount(ownerUid);
      attachments.push(upload ? await store.putFile(upload, requirement, requestId) : file);
      checkUploadAccount(ownerUid);
    }
    return attachments.length === 1 ? attachments.at(0) : { ...attachments.at(0), attachments };
  }
};
// Loading placeholders represent pending data, never an empty request list.
function showBootLoading() {
  let user;
  try { user = JSON.parse(sessionStorage.getItem('docutrack:user')); } catch {}
  app.dataset.loading = 'true';
  app.dataset.screen = user ? 'app' : 'auth';
  const title = user ? (user.role === 'admin' ? 'Loading registrar dashboard' : 'Loading your requests') : 'Opening DocuTrack';
  app.innerHTML = `<main id="main-content" class="boot-main" tabindex="-1"><div class="boot-brand">${brand()}</div><section class="loading-workspace" ${user ? 'data-loading-dashboard' : ''} role="status" aria-live="polite" aria-busy="true"><div class="loading-caption">${spinner('large', null)}<div><h1>${title}</h1><p>${user ? 'Getting your latest requests and updates. Please wait.' : 'Connecting to the document portal. Please wait.'}</p></div></div>${user ? `<div class="loading-stats" aria-hidden="true">${[1,2,3].map(()=>'<div class="loading-stat"><span class="skeleton skeleton-number"></span><span class="skeleton"></span></div>').join('')}</div><div class="loading-list" aria-hidden="true"><span class="skeleton skeleton-heading"></span>${skeleton('queue',3)}</div>` : ''}</section></main>`;
  enhanceUI(app);
}
function showBootError(error) {
  delete app.dataset.loading;
  app.dataset.screen = 'auth';
  app.innerHTML = `<main id="main-content" class="boot-main" tabindex="-1"><div class="boot-brand">${brand()}</div><section class="connection-error" role="alert"><span class="document-symbol">${uiIcon('error')}</span><h1>Couldn’t load DocuTrack</h1><p>Check your internet connection and try again. If the problem continues, contact the registrar.</p><p class="note">${esc(error.message)}</p><button type="button" class="primary" data-act="retry-load">Try again</button></section></main>`;
  enhanceUI(app);
}
let pendingSaves = 0, saveFailed = false, saveMessage = '', saveFeedbackTimer;
function saveFeedbackMarkup() {
  return pendingSaves ? `${spinner('small',null)}<span>Saving changes…</span>` : saveMessage ? `${uiIcon(saveFailed ? 'error' : 'check')}<span>${saveMessage}</span>` : '';
}
function refreshSaveFeedback() {
  const node = app.querySelector('[data-save-feedback]');
  if (node) { node.innerHTML = saveFeedbackMarkup(); node.hidden = !pendingSaves && !saveMessage; node.dataset.failed = String(saveFailed); }
}
function beginSaveFeedback() {
  if (!pendingSaves) saveFailed = false;
  pendingSaves++; saveMessage = ''; clearTimeout(saveFeedbackTimer); refreshSaveFeedback();
  return success => {
    if (!success) saveFailed = true;
    pendingSaves--;
    if (!pendingSaves) {
      saveMessage = saveFailed ? 'Changes could not be saved.' : 'All changes saved';
      if (!saveFailed) {
        app.querySelectorAll('[data-save-failed]').forEach(node=>{node.textContent='Saved';delete node.dataset.saveFailed});
        saveFeedbackTimer = setTimeout(()=>{saveMessage='';refreshSaveFeedback()},4000);
      }
    }
    refreshSaveFeedback();
  };
}

async function boot() {
  ready = false; showBootLoading();
  try {
    S = blank();
    const savedUser = sessionStorage.getItem('docutrack:user');
    S.user = savedUser ? JSON.parse(savedUser) : null;
    if (!S.user) {
      ready = true; render(); return;
    }
    await loadLocal();
    if (!S.user) {
      ready = true; render(); return;
    }
    if (!S.catalog.length && S.user.role === 'admin') { S.catalog = seedCatalog(); await store.save(); }
    ready = true; remind(); render(); pushNew();
  } catch (e) {
    ready = false;
    showBootError(e);
  }
}
function signIn(user) {
  sessionStorage.setItem('docutrack:user', JSON.stringify(user));
  draft = { docId: '', purpose: '', copies: 1, files: {}, err: {}, from: '' };
  location.hash = '#/'; boot();
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ready) { loadLocal().then(render).catch(error => toast(error.message)); }
});

let draft = { docId: '', purpose: '', copies: 1, files: {}, err: {}, from: '' };
let pendingSubmission=null;
const replacementUploads=new Set();
function checkUploadAccount(uid){
  if(!uid || S.user?.uid!==uid)throw new Error('Your sign-in changed. Please select the files again after signing in.');
}
function applyUploadLocks(){
  const form=app.querySelector('form[data-form="new"]');
  if(pendingSubmission && form){
    form.setAttribute('aria-busy','true');
    for(const control of form.elements){
      if(!pendingSubmission.controls.has(control))pendingSubmission.controls.set(control,control.disabled);
      control.disabled=true;
    }
  }
  app.querySelectorAll('input[data-rep]').forEach(input=>{
    if(!replacementUploads.has(`${input.dataset.id}/${input.dataset.rep}`))return;
    input.disabled=true;const button=input.previousElementSibling;
    if(button?.matches('button')){button.disabled=true;button.setAttribute('aria-busy','true');if(!button.querySelector('.ui-spinner'))button.textContent='Uploading files...'}
  });
}

let notice = '', lastHash = null;

const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = t => new Date(t).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
const fsize = n => n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const docOf = id => S.catalog.find(d => d.id === id);
const acc = types => types.map(t => EXT[t]).join(',');
const fmtList = types => types.map(t => t === 'jpg' ? 'JPG/JPEG' : t.toUpperCase()).join(', ');
const isAdmin = () => S.user.role === 'admin';
const isOpen = r => !['Released', 'Denied', 'Cancelled'].includes(r.status);
const FILTERS = {
  Review: ['To review', ['Submitted', 'Under review']],
  Action: ['Waiting on student', ['Action needed']],
  Progress: ['In progress', ['Approved', 'Processing']],
  Ready: ['Ready for pickup', ['Ready for pickup']],
  Closed: ['Closed', ['Released', 'Denied', 'Cancelled']]
};
const ORDER = ['Submitted', 'Under review', 'Action needed', 'Approved', 'Processing', 'Ready for pickup', 'Released', 'Denied', 'Cancelled'];
let aFilter = 'All', aGroup = 'day', aQuery = '', dQuery = '', cQuery = '';
const openQ = new Set();
const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d; };
const startOfWeek = t => { const d = startOfDay(t); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; };
function groupLabel(t) {
  const now = Date.now(), f = x => x.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
  if (aGroup === 'day') {
    const diff = Math.round((startOfDay(now) - startOfDay(t)) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    return new Date(t).toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' });
  }
  const w = startOfWeek(t), diff = Math.round((startOfWeek(now) - w) / 604800000);
  if (diff === 0) return 'This week';
  if (diff === 1) return 'Last week';
  const e = new Date(w); e.setDate(e.getDate() + 6);
  return `${f(w)} to ${f(e)}`;
}
const nextReview = skip => S.requests
  .filter(r => r.id !== skip && FILTERS.Review[1].includes(r.status))
  .sort((x, y) => x.history[0].at - y.history[0].at)[0];
function adminList() {
  const q = aQuery.toLowerCase();
  const l = S.requests.filter(r => (aFilter === 'All' || FILTERS[aFilter][1].includes(r.status)) &&
    (!q || [r.id, r.studentName, r.studentNo, r.type].some(x => x.toLowerCase().includes(q))));
  if (!l.length) return '<p class="empty">No matching requests.</p>';
  const start = aGroup === 'week' ? startOfWeek : startOfDay, groups = new Map();
  l.forEach(r => {
    const k = +start(r.history[0].at);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  });
  return [...groups].sort((x, y) => y[0] - x[0]).map(([k, rs]) =>
    `<h3 class="grp">${groupLabel(k)}<span>${rs.length}</span></h3>` +
    rs.sort((x, y) => ORDER.indexOf(x.status) - ORDER.indexOf(y.status) || x.history[0].at - y.history[0].at).map(card).join('')).join('');
}
function adminDash() {
  const chip = (k, label, n) => `<button type="button" class="chip ${aFilter === k ? 'on' : ''}" data-act="flt" data-v="${k}">${label}<b>${n}</b></button>`;
  const chips = chip('All', 'All requests', S.requests.length) +
    Object.entries(FILTERS).map(([k, [label, st]]) => chip(k, label, S.requests.filter(r => st.includes(r.status)).length)).join('');
  const todo = S.requests.filter(r => FILTERS.Review[1].includes(r.status)).length;
  const seg = (v, label) => `<button type="button" class="${aGroup === v ? 'on' : ''}" data-act="grp" data-v="${v}">${label}</button>`;
    return `<div class="queue-panel"><section class="workspace-intro"><div><p class="desk-label">Request management</p><h2>Keep every request moving.</h2><p>${todo ? `${todo} request${todo === 1 ? '' : 's'} to review` : 'Nothing waiting for review'}</p></div>
      ${todo ? '<button type="button" class="btn" data-act="next">Review next</button>' : ''}</section>
    <section class="register-metrics" aria-label="Request overview">${statCard('To review',todo,'info')}${statCard('In preparation',S.requests.filter(r => ['Approved','Processing'].includes(r.status)).length,'warning')}${statCard('Ready for pickup',S.requests.filter(r => r.status === 'Ready for pickup').length,'success')}</section>
    <div class="register-heading"><h2>Request register</h2><span class="meta">${S.requests.length} total requests</span></div>
    <div class="chips" role="group" aria-label="Filter requests by status">${chips}</div>
    <label for="asearch">Search requests</label><input id="asearch" type="search" placeholder="Search name, student number, or ID" value="${esc(aQuery)}">
    <div class="seg">${seg('day', 'By day')}${seg('week', 'By week')}</div>
    <div id="alist">${adminList()}</div></div>`;
}
const mine = () => S.requests.filter(r => r.studentNo === S.user.studentNo);

const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const t12 = t => new Date('2000-01-01T' + t).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
const shortDay = d => new Date(d + 'T00:00').toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' });
const fmtPickup = (p, hrs) => shortDay(p.date) + (hrs ? ` (${t12(S.pickup.start)} to ${t12(S.pickup.end)})` : '');
function dayLabel(date) {
  const diff = Math.round((new Date(date + 'T00:00') - startOfDay(Date.now())) / 86400000);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : new Date(date + 'T00:00').toLocaleDateString('en-PH', { weekday: 'long', month: 'short', day: 'numeric' });
}
const isOpenDay = date => openDay(S.pickup, date);
const countOn = (date, skip) => bookedOn(S.requests, date, skip);
const openDates = (skip, max=14) => availableDates(S.pickup, S.requests, skip, max);
function autoAssign(r) {
  const k = openDates(r.id, 1)[0];
  if (k) r.pickup = { date: k, auto: true, at: Date.now() }; else delete r.pickup;
}
/* Reassign closed or over-capacity days, counting each change before assigning the next request. */
function reflow() {
  let n = 0;
  S.requests.filter(r => r.status === 'Ready for pickup').forEach(r => {
    if (r.pickup && isOpenDay(r.pickup.date) && countOn(r.pickup.date, r.id) < S.pickup.limit) return;
    const was = r.pickup?.date;
    autoAssign(r);
    if (!r.pickup && !was) return;
    n++;
    notify(!r.pickup ? `Your pickup day for ${r.id} was cancelled because the pickup schedule changed. A new day will be set soon.`
      : was ? `Your pickup day for ${r.id} moved from ${shortDay(was)} to ${fmtPickup(r.pickup, true)} because the pickup schedule changed.`
      : `Your pickup day for ${r.id} is ${fmtPickup(r.pickup, true)}. Bring a valid ID.`, 'student', r.id);
  });
  return n;
}
function remind() {
  if (!S.user || isAdmin()) return 0; // each student's own device sends their reminder
  const t = ymd(new Date(Date.now() + 86400000));
  let n = 0;
  mine().forEach(r => {
    if (r.status === 'Ready for pickup' && r.pickup && r.pickup.date === t && !r.pickup.reminded) {
      const text=`Reminder: pick up your ${r.type} (${r.id}) tomorrow, ${fmtPickup(r.pickup, true)}. Bring a valid ID.`;
      if(S.notifs.some(item=>item.to==='student' && item.uid===S.user.uid && item.rid===r.id && item.text===text))return;
      n++;
      notify(text, 'student', r.id);
    }
  });
  if (n) store.save();
  return n;
}
async function book(id, date) {
  const r = S.requests.find(x => x.id === id);
  if (!r || r.studentNo !== S.user.studentNo || r.status !== 'Ready for pickup') return;
  if (!openDates(id, 30).includes(date)) { toast('That day is no longer available.'); return render(); }
  r.pickup = { date, auto: false, at: Date.now() };
  notify(`${r.studentName} chose pickup day ${fmtPickup(r.pickup)} for ${r.type} (${r.id}).`, 'admin', r.id);
  notify(`Pickup day for ${r.id}: ${fmtPickup(r.pickup, true)}. Bring a valid ID.`, 'student', r.id);
  await store.save(); location.hash = '#/r/' + r.id;
}
function editPickup(t) {
  const P = S.pickup, k = t.dataset.p;
  if (k === 'day') { const n = Number(t.dataset.v), v = new Set(P.days); t.checked ? v.add(n) : v.delete(n); P.days = [...v]; }
  else if (k === 'start' || k === 'end') {
    const next = { ...P, [k]: t.value };
    if (!t.value || toMin(next.end) <= toMin(next.start)) { notice = 'Closing time must be later than opening time.'; return render(); }
    P[k] = t.value;
  } else if (k === 'limit') P.limit = Math.min(500, Math.max(1, Math.floor(Number(t.value)) || 1));
  const moved = reflow();
  const saved = store.save();
  if (moved) render();
  return saved.then(()=>toast(moved ? `Saved. ${moved} pickup${moved === 1 ? '' : 's'} moved to another day.` : 'Saved'));
}

function notify(text, to, rid) {
  const who = to === 'student' ? S.requests.find(x => x.id === rid)?.uid || null : null;
  S.notifs.unshift({ id: crypto.randomUUID(), to, uid: who, text, rid, at: Date.now(), read: false });
}
const myNotifs = () => S.notifs.filter(n => n.to === S.user.role && (n.to === 'admin' || n.uid === S.user.uid));
const pendingNotificationReads = new Set();
function refreshNotificationCount() {
  const count = myNotifs().filter(n => !n.read).length;
  app.querySelectorAll('.notification-toggle').forEach(button => {
    button.setAttribute('aria-label', `Updates, ${count} unread`);
    button.querySelector('.count')?.remove();
    if (count) { const badge=document.createElement('span'); badge.className='count'; badge.setAttribute('aria-hidden','true'); badge.textContent=count; button.append(badge); }
  });
  app.querySelectorAll('[data-notification-id]').forEach(row => {
    if (!myNotifs().find(n => n.id === row.dataset.notificationId)?.read) return;
    row.classList.remove('unread'); row.querySelector('.notification-unread')?.remove();
    const status=row.querySelector('.notification-status'); if(status)status.textContent='Earlier update';
  });
}
async function markNotificationsRead(ids) {
  const owner=S.user?.uid;
  const unread=new Set(myNotifs().filter(n=>!n.read).map(n=>n.id));
  ids=[...new Set(ids)].filter(id=>unread.has(id)&&!pendingNotificationReads.has(id));
  if (!ids.length) return;
  ids.forEach(id=>pendingNotificationReads.add(id));
  try {
    for(let start=0;start<ids.length;start+=100){
      const batch=ids.slice(start,start+100);
      const response=await fetch(`${API_BASE}/api/notifications/read`,{
        method:'PATCH',headers:authHeaders({'Content-Type':'application/json'}),body:JSON.stringify({ids:batch})
      });
      if(!response.ok)throw new Error(await apiError(response,'Could not mark updates as read. Try again.'));
      const {read_ids}=await response.json();
      if(S.user?.uid!==owner)return;
      myNotifs().filter(n=>batch.includes(n.id)&&read_ids.includes(n.id)).forEach(n=>{n.read=true});
      refreshNotificationCount();
    }
  } catch(error){ if(S.user?.uid===owner)toast(error.message,'error',()=>markNotificationsRead(ids)); }
  finally{ids.forEach(id=>pendingNotificationReads.delete(id))}
}

function setStatus(r, status, msg) {
  if (!canTransition(r.status, status)) { toast('That status change is not available.'); return false; }
  r.status = status;
  r.history.push({ status, at: Date.now() });
  if (msg) notify(msg, 'student', r.id);
}

// Student receipt acknowledgment is browser-local until a backend endpoint is added.
function canConfirmReceipt(request, user) {
  return Boolean(request && user?.role === 'student' && user.uid && request.uid === user.uid && request.studentNo === user.studentNo && request.status === 'Released');
}
const receiptKey = (request, user) => 'docutrack:received:' + JSON.stringify([user.uid, request.id]);
function receiptAcknowledgedAt(request, user) {
  if (!canConfirmReceipt(request, user)) return null;
  try {
    const at = Number(localStorage.getItem(receiptKey(request, user)));
    return at > 0 && Number.isFinite(new Date(at).getTime()) ? at : null;
  } catch { return null; }
}
function confirmReceipt(request, user) {
  if (!canConfirmReceipt(request, user)) throw new Error('Only the student can acknowledge their released document.');
  const previous = receiptAcknowledgedAt(request, user);
  if (previous) return previous;
  const at = Date.now();
  localStorage.setItem(receiptKey(request, user), String(at));
  return at;
}
function receiptPanel(request) {
  if (!canConfirmReceipt(request, S.user)) return '';
  const at = receiptAcknowledgedAt(request, S.user);
  return `<section class="card receipt-panel" aria-labelledby="receipt-heading"><h2 id="receipt-heading">Document receipt</h2>
    ${at ? `${uiBadge('Receipt confirmed', 'success')}<p role="status">You confirmed receipt on ${fmt(at)}.</p>` : `<p>The registrar has marked this document as released. If you have collected it, you can acknowledge receipt below.</p><button type="button" class="primary" data-act="confirm-received" data-id="${esc(request.id)}">Confirm received</button>`}
    <p class="note">Saved only on this browser. This acknowledgment does not change the registrar’s release record.</p></section>`;
}

function requestGuidance(request, admin=false) {
  if (admin) {
    const staffMessages = {
      Submitted: 'Open supporting files to review the student’s requirements.',
      'Under review': 'Review supporting files and verify each required file before approving the request.',
      'Action needed': 'Waiting for the student to replace the returned files. Review the new uploads when they arrive.',
      Approved: 'Start preparing the document, then mark the request as Processing.',
      Processing: 'Mark the request as Ready for pickup when the document is prepared.',
      'Ready for pickup': 'Check the pickup schedule. Mark as Released after handing over the document.',
      Released: 'This request is closed. Its collection is recorded in the request progress.',
      Denied: 'This request was denied. The student can read the reason in their request.',
      Cancelled: 'This request is cancelled and no longer needs processing.'
    };
    return staffMessages[request.status] || 'Review the request details before taking an action.';
  }
  const messages = {
    Submitted: 'Your request is in the queue. The registrar will review your requirements.',
    'Under review': 'The registrar is checking your requirements. Check Updates for any questions.',
    'Action needed': 'Review the registrar’s notes and upload the requested replacement files.',
    Approved: 'Your request is approved and waiting for document preparation.',
    Processing: 'Your document is being prepared. Check back for a pickup update.',
    Released: 'Your document has been collected. You can find this request in History.',
    Denied: 'Read the registrar’s reason before starting another request.',
    Cancelled: 'This request is cancelled. You can start a new one when you need it.'
  };
  if (request.status === 'Ready for pickup') return request.pickup
    ? 'Check your pickup date and bring a valid ID when collecting your document.'
    : 'Your document is ready. A pickup date will be assigned when a day is available.';
  return messages[request.status] || 'Open the request for details or contact the registrar for help.';
}

function badge(s) {
  const type = ['Action needed', 'Denied', ...BAD].includes(s) ? 'error'
    : ['Approved', 'Ready for pickup', 'Verified'].includes(s) ? 'success'
    : ['Released', 'Cancelled'].includes(s) ? 'neutral' : 'info';
  return uiBadge(s, type);
}

function card(r) {
  return `<a class="card request-card" href="#/r/${r.id}"><span class="request-icon">${ICON.doc}</span><div class="request-content">
    <div class="row"><span class="name">${esc(r.type)}</span>${badge(r.status)}</div>
    <div class="meta">${esc(r.id)}${isAdmin() ? ' &middot; ' + esc(r.studentName) : ''}</div>
    <p class="request-guidance">${esc(requestGuidance(r, isAdmin()))}</p>${r.status === 'Ready for pickup' && r.pickup ? `<p class="pickup-date">${ICON.event}<strong>Pickup: ${esc(fmtPickup(r.pickup, true))}</strong></p>` : ''}<div class="request-bottom"><span class="meta">Submitted ${fmt(r.history[0].at)}</span><span class="text-link">${isAdmin() ? 'Review request' : 'Track request'}</span></div>
  </div></a>`;
}

const ICON = Object.fromEntries(Object.entries({
  list: 'M3 13h2v-2H3v2zm0 4h2v-2H3v2zm0-8h2V7H3v2zm4 4h14v-2H7v2zm0 4h14v-2H7v2zM7 7v2h14V7H7z',
  add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  bell: 'M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z',
  clock: 'M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z',
  grid: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
  event: 'M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-1.99.9-1.99 2L3 20c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zM9 14H7v-2h2v2zm4 0h-2v-2h2v2zm4 0h-2v-2h2v2zm-8 4H7v-2h2v2zm4 0h-2v-2h2v2zm4 0h-2v-2h2v2z',
  person: 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
  back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z',
  doc: 'M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z'
}).map(([k, d]) => [k, `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`]));

const brand = () => `<a class="brand" href="#/" aria-label="DocuTrack home"><span class="brand-mark app-brand-mark"><img src="icons/docutrack-logo.png" alt="DocuTrack logo" width="44" height="44"></span><span>DocuTrack<small>Request · Track · Collect</small></span></a>`;
function authLayout(content) {
  return `<div class="auth-layout">
    <div class="auth-content">
      <a class="auth-brand" href="#/" aria-label="DocuTrack home"><img src="icons/docutrack-logo.png" alt="" width="52" height="52"><span>DocuTrack<small>Request · Track · Collect</small></span></a>
      <section class="auth-form" aria-label="Account access">
        ${content}
      </section>
      <p class="auth-school"><img src="icons/cdm-seal.png" alt="" width="24" height="24">Colegio de Montalban · Need help? Visit the Registrar's Office.</p>
    </div>
  </div>`;
}

function resetPreviewView() {
  const { step, email } = resetPreview;
  const stage = ['email', 'code', 'password', 'done'].indexOf(step);
  const steps = `<ol class="reset-steps" aria-label="Password reset steps">${['Email', 'Code', 'New password'].map((label, i) => `<li class="${i <= stage ? 'reached' : ''}" ${i === stage ? 'aria-current="step"' : ''}><span>${i + 1}</span>${label}</li>`).join('')}</ol>`;
  const back = '<button type="button" class="auth-link reset-back" data-act="auth" data-v="in">Back to sign in</button>';
  if (step === 'done') return `<main><h1 class="auth-title" tabindex="-1">Password updated</h1><p class="form-intro">Your password has been reset. You can now sign in with your new password.</p><button type="button" class="primary" data-act="auth" data-v="in">Back to sign in</button></main>`;
  if (step === 'code') return `<main>${steps}<h1 class="auth-title" tabindex="-1">Check your email</h1><p class="form-intro">We sent a six-digit verification code to <strong>${esc(email)}</strong>.</p>
    <form data-form="reset-preview" data-step="code"><label for="recovery">Email verification code</label><input id="recovery" name="recovery" class="reset-code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" placeholder="000000" required><p class="err" aria-live="polite"></p><button class="primary">Verify code</button></form>
    <div class="reset-actions"><button type="button" class="auth-link" data-act="reset-preview-resend">Resend code</button><button type="button" class="auth-link" data-act="reset-preview-step" data-v="email">Change email</button></div><p class="reset-status" role="status" aria-live="polite"></p>${back}</main>`;
  if (step === 'password') return `<main>${steps}<h1 class="auth-title" tabindex="-1">Create a new password</h1><p class="form-intro">Choose a password with at least 8 characters.</p>
    <form data-form="reset-preview" data-step="password">${pwField('fp','password','new-password','New password')}${pwField('fc','confirm','new-password','Confirm new password')}<p class="err" aria-live="polite"></p><button class="primary">Reset password</button></form>${back}</main>`;
  return `<main>${steps}<h1 class="auth-title" tabindex="-1">Forgot your password?</h1><p class="form-intro">Enter your account email to receive a verification code.</p>
    <form data-form="reset-preview" data-step="email"><label for="fe">Email address</label><input id="fe" name="email" type="email" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="name@email.com" value="${esc(email)}" required><p class="err" aria-live="polite"></p><button class="primary">Send code</button></form>${back}</main>`;
}

function shell(title, body, tab) {
  const student = !isAdmin();
  const n = myNotifs().filter(x => !x.read).length;
  const current = tab === '#/new' ? '#/docs' : tab === '#/history' ? '#/' : tab;
  const tabs = navigationLinks({active:current,unread:n,student});
  const descriptions = {'#/':'Your requests and next steps, in one place.','#/docs':'Browse documents and their requirements.','#/pickups':'See document collections and pickup dates.','#/alerts':'Updates about your requests and collections.','#/account':'Manage your profile, password and notification preferences.'};
  const description = current === '#/' && !student ? 'Review incoming requests and keep students informed.' : descriptions[current] || 'Review details and choose your next step.';
  const back = /^#\/(r\/|docs\/|fees$|schedule$|book\/)/.test(location.hash);
  const notifications = `<aside id="student-notifications" class="student-notifications" popover aria-label="Notifications"><h2>Notifications</h2>${myNotifs().length ? myNotifs().slice(0, 6).map(item => `<${item.rid ? 'a' : 'p'} class="notification-row" data-notification-id="${esc(item.id)}" ${item.rid ? `href="#/r/${esc(item.rid)}"` : ''}>${!item.read ? '<span class="notification-unread">Unread</span>' : ''}<span>${esc(item.text)}</span><time class="meta" datetime="${new Date(item.at).toISOString()}">${fmt(item.at)}</time></${item.rid ? 'a' : 'p'}>`).join('') : '<p class="notification-empty">No notifications yet.</p>'}<a class="text-link notification-all" href="#/alerts">View all updates</a></aside>`;
  return `<header class="top workspace-header${student ? ' student-header' : ''}" data-workspace>
    ${back ? `<button class="back" data-act="back" aria-label="Back">${ICON.back}</button>` : ''}
    <div class="student-mobile-brand">${brand()}</div>
    <div class="page-heading"><p class="workspace-label">${student ? 'Student services' : 'Registrar workspace'}</p><h1>${esc(title)}</h1><p class="page-description">${esc(description)}</p><p class="save-feedback" data-save-feedback role="status" aria-live="polite" ${!pendingSaves && !saveMessage ? 'hidden' : ''}>${saveFeedbackMarkup()}</p></div>
    <div class="header-account"><span class="avatar desktop-avatar" aria-hidden="true">${esc(S.user.name.slice(0,1).toUpperCase())}</span><span class="account-name">${esc(S.user.name)}<small>${isAdmin() ? 'Registrar' : esc(S.user.studentNo)}</small></span>
      ${themeToggle()}<button type="button" class="notification-toggle${student ? '' : ' registrar-notification-toggle'}" popovertarget="student-notifications" aria-label="Updates, ${n} unread">${ICON.bell}<span class="notification-label">Updates</span>${n ? `<span class="count" aria-hidden="true">${n}</span>` : ''}</button>
      <button type="button" class="signout desktop-signout" data-act="logout">Sign out</button>
      <button type="button" id="account-menu-toggle" class="mobile-avatar" popovertarget="account-menu" aria-label="Open account menu" aria-haspopup="menu" aria-expanded="false" aria-controls="account-menu">${esc(S.user.name.slice(0,1).toUpperCase())}</button>
    </div></header>
    <main id="main-content" tabindex="-1"${student ? ' class="student-main"' : ''}>${notice ? `<p class="err" role="alert">${esc(notice)}</p>` : ''}${body}</main>${notifications}
    <div id="account-menu" class="account-menu" popover role="menu" aria-label="Account"><p>${esc(S.user.name)}</p><a role="menuitem" class="btn" href="#/account">Account</a><button role="menuitem" type="button" class="ui-button ui-button--secondary" data-act="logout">Sign out</button></div>
    <nav class="tabs workspace-nav${student ? ' student-nav' : ''}" aria-label="Main navigation"><div class="nav-brand">${brand()}</div>${tabs}<div class="nav-footer">Colegio de Montalban<small>Document request portal</small></div><button type="button" class="sidebar-collapse" data-ui="sidebar-toggle" aria-label="Collapse sidebar" aria-expanded="true">${uiIcon('collapse')}<span class="nav-item-label">Collapse sidebar</span></button></nav>`;
}
function studentCatalog() {
  const query = cQuery.trim().toLowerCase();
  return GROUPS.map((group, i) => {
    const docs = S.catalog.filter(d => d.enabled && d.group === i && d.name.toLowerCase().includes(query));
    const expanded = i === 0 || !!query;
    return docs.length ? `<details class="req catalog-group" ${expanded ? 'open' : ''}><summary tabindex="-1"><button type="button" class="catalog-toggle" data-act="catalog-toggle" aria-expanded="${expanded}" aria-controls="catalog-group-${i}"><span class="name">${esc(group)}</span><span class="meta">${docs.length} documents</span></button></summary><div class="body document-grid" id="catalog-group-${i}">${docs.map(d => `<article class="document-tile student-document"><div class="tile-heading"><span class="document-symbol">${ICON.doc}</span><h3 class="document-title">${esc(d.name)}</h3></div>${documentFacts(d)}<button type="button" class="tile-request" data-act="choose" data-id="${d.id}" aria-label="Request ${esc(d.name)}">Request document</button></article>`).join('')}</div></details>` : '';
  }).join('') || '<p class="empty">No matching documents.</p>';
}

const attachmentPreviewUrls=new Set();
let attachmentPreviewGeneration=0;
function clearAttachmentPreviews(){
  attachmentPreviewGeneration++;
  for(const url of attachmentPreviewUrls)URL.revokeObjectURL(url);
  attachmentPreviewUrls.clear();
}
function attachmentList(value, draftRequirement=null) {
  return `<ul class="attachment-list${draftRequirement ? '' : ' attachment-list--compact'}">${filesOf(value).map((file,index)=>{
    const image=file instanceof Blob ? file.type.startsWith('image/') : /\.(jpe?g|png)$/i.test(file.name);
    let source='';
    if(draftRequirement && image && file instanceof Blob){source=URL.createObjectURL(file);attachmentPreviewUrls.add(source)}
    const preview=image ? `<img class="attachment-image" ${source ? `src="${source}"` : `data-attachment-path="${esc(file.path)}"`} alt="Preview of ${esc(file.name)}">` : `<span class="attachment-file-icon">${ICON.doc}<span>PDF document</span></span>`;
    const actions=draftRequirement ? `<button type="button" data-act="dprev" data-q="${draftRequirement.id}" data-file-index="${index}" title="Preview ${esc(file.name)}">Preview</button><label class="btn">Replace<input type="file" hidden data-up="${draftRequirement.id}" data-replace-index="${index}" accept="${acc(draftRequirement.types)}"></label><button type="button" data-act="drm" data-q="${draftRequirement.id}" data-file-index="${index}" title="Remove ${esc(file.name)}">Remove</button>` : `<button type="button" data-act="view" data-path="${esc(file.path)}" title="Preview ${esc(file.name)}">Preview</button>`;
    return `<li class="attachment-item">${draftRequirement ? `<div class="attachment-preview">${preview}</div>` : ''}<div class="attachment-info"><p class="attachment-name">${esc(file.name)}</p><p class="meta">${fsize(file.size)}</p></div><div class="btns attachment-actions">${actions}</div></li>`;
  }).join('')}</ul>`;
}
function loadAttachmentPreviews(root){
  const generation=attachmentPreviewGeneration;
  root.querySelectorAll('.attachment-image').forEach(async image=>{
    const unavailable=()=>{if(!image.isConnected)return;const note=document.createElement('span');note.className='meta';note.textContent='Image preview unavailable. Use Preview to open the file.';image.replaceWith(note)};
    image.onerror=unavailable;
    if(!image.dataset.attachmentPath)return;
    try{
      const file=await getBlob(image.dataset.attachmentPath);
      if(!image.isConnected || generation!==attachmentPreviewGeneration)return;
      if(!file)return unavailable();
      const url=URL.createObjectURL(file);attachmentPreviewUrls.add(url);image.src=url;
    }catch{unavailable()}
  });
}
function reqsHtml() {
  const d = docOf(draft.docId);
  if (!d) return '<div class="upload-placeholder"><span class="request-icon">' + ICON.doc + '</span><h3>Your supporting files go here</h3><p>Choose a document to see the files you need to upload.</p></div>';
  const info = `<div class="info">${d.price == null ? 'Fee: not set' : 'Fee: &#8369;' + d.price.toFixed(2)}<br>${d.days == null ? 'Processing time: not set' : 'Estimated processing: ' + d.days + ' working days'}${d.instructions ? '<br>' + esc(d.instructions) : ''}</div>`;
  const rows = d.reqs.map(q => {
    const files=filesOf(draft.files[q.id]), error=draft.err[q.id];
    return `<div class="card upload-requirement" data-requirement="${q.id}"><div class="row"><span class="name">${esc(q.label)}</span><span class="badge ${q.required ? 'active' : 'done'}">${q.required ? 'Required' : 'Optional'}</span></div>${q.hint ? `<div class="meta">${esc(q.hint)}</div>` : ''}<p class="meta">${fmtList(q.types)}, up to ${q.maxMB} MB per file</p><p class="note">${/front.*back/i.test(q.label) ? 'Add front and back as separate images, or one PDF containing both sides.' : 'You can add more than one file for this requirement.'}</p>${files.length ? attachmentList(files,q) : ''}<label class="btn up">${files.length ? 'Add files' : 'Upload files'}<input type="file" multiple hidden data-up="${q.id}" accept="${acc(q.types)}"></label>${files.length ? `<p class="meta upload-count" role="status">${files.length} file${files.length===1?'':'s'} selected. Check each preview before submitting.</p>` : ''}${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}</div>`;
  }).join('');
  return `${info}<h3>Supporting files</h3>${rows || '<p class="meta">No files required.</p>'}`;
}
const renderReqs = () => {
  const requirement=document.activeElement?.closest('[data-requirement]')?.dataset.requirement;
  clearAttachmentPreviews();const root=document.getElementById('reqs');root.innerHTML=reqsHtml();enhanceUI(root);loadAttachmentPreviews(root);applyUploadLocks();
  if(requirement)root.querySelector(`[data-requirement="${CSS.escape(requirement)}"] button.up`)?.focus({preventScroll:true});
};

const views = {
  login() {
    const head = '<header class="top"><h1>DocuTrack<small>Colegio de Montalban</small></h1></header>';
    const back = '<button type="button" class="secondary" data-act="auth" data-v="in">Back to sign in</button>';
    const em = (id) => `<label for="${id}">Email</label><input id="${id}" name="email" type="email" required autocomplete="email" autocapitalize="none" spellcheck="false">`;
    if (authMode === 'up') return `${head}<main><h1 class="auth-title">Create student account</h1><p class="form-intro">Use your student details to keep your requests together.</p>
      <form data-form="register">
        <label for="rn">Full name</label><input id="rn" name="name" required autocomplete="name">
        <label for="rs">Student number</label><input id="rs" name="studentNo" required autocomplete="off">
        ${em('re')}
        ${pwField('rp', 'password', 'new-password', 'Password')}
        ${pwField('rc', 'confirm', 'new-password', 'Confirm password')}
        <p class="err"></p><button class="primary">Create account</button></form>${back}</main>`;
    if (authMode === 'forgot') return resetPreviewView();
    return `${head}<main><h1 class="auth-title">Sign in</h1><p class="form-intro">Sign in to request school documents, track progress, and plan your pickup.</p>
      <form data-form="login">
        <label for="le">Email</label><input id="le" name="email" type="email" placeholder="name@email.com" inputmode="email" required autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="le-error">
        <p id="le-error" class="field-error">Enter a valid email address.</p>
        <div class="auth-label-row"><label for="lp">Password</label><button type="button" class="auth-link" data-act="auth" data-v="forgot">Forgot password?</button></div>
        <div class="pw"><input id="lp" name="password" type="password" placeholder="Enter your password" required autocomplete="current-password" aria-describedby="lp-error">
          <button type="button" class="eye" data-act="eye" aria-label="Show password" aria-pressed="false" aria-controls="lp">Show</button></div>
        <p id="lp-error" class="field-error">Enter your password.</p>
        <p class="err" aria-live="polite" aria-atomic="true"></p><button class="primary">Sign in</button></form>
      <p class="auth-register">New student? <button type="button" class="auth-link" data-act="auth" data-v="up">Create an account</button></p>
      <footer class="auth-footer"><p class="note">Registrar access is assigned by the school.</p></footer></main>`;
  },

  account() {
    const u = S.user, supported = 'Notification' in window, perm = supported ? Notification.permission : 'none';
    const push = !supported ? `<p class="note">This browser can't show notifications. On iPhone and iPad, add DocuTrack to the Home Screen first.</p>`
      : perm === 'denied' ? `<p class="note">Notifications are blocked. Allow them for this site in your browser settings, then come back.</p>`
      : perm === 'granted' && dev.pushOn ? `<p class="meta">On for this device.</p><div class="btns"><button type="button" data-act="pushoff">Turn off</button></div>`
      : `<p class="meta">Get a notice when a request changes or a pickup is booked.</p><div class="btns"><button type="button" data-act="pushon">Turn on notifications</button></div>`;
    return shell('Account', `<div class="account-grid"><section class="card account-profile"><span class="document-symbol">${ICON.person}</span><h2>Your profile</h2><dl><dt>Name</dt><dd>${esc(u.name)}</dd><dt>Email</dt><dd>${esc(u.email)}</dd>${u.role === 'student' ? `<dt>Student number</dt><dd>${esc(u.studentNo)}</dd>` : ''}</dl></section><section class="card account-notifications"><span class="document-symbol">${ICON.bell}</span><h2>Request notifications</h2><p class="note">Choose how this device keeps you updated.</p>${push}</section><details class="ret account-security"><summary>Change password</summary><form data-form="chpw">${pwField('cp', 'current', 'current-password', 'Current password')}${pwField('cn', 'password', 'new-password', 'New password')}${pwField('cc', 'confirm', 'new-password', 'Confirm new password')}<p class="err"></p><button class="primary">Change password</button></form></details></div>`, '#/account');
  },

  pickups() {
    const P = S.pickup, today = ymd(new Date());
    const booked = S.requests.filter(r => r.status === 'Ready for pickup' && r.pickup).sort((a, b) => a.pickup.date.localeCompare(b.pickup.date) || a.studentName.localeCompare(b.studentName));
    const waiting = S.requests.filter(r => r.status === 'Ready for pickup' && !r.pickup);
    const body = [...new Set(booked.map(r => r.pickup.date))].map(d => {
      const l = booked.filter(r => r.pickup.date === d);
      return `<h3 class="grp">${esc(dayLabel(d))}<span>${l.length}/${P.limit}</span></h3>` + l.map(r => `<article class="collection-record"><a class="card" href="#/r/${r.id}">
        <div class="row"><span class="name">${esc(r.studentName)}</span></div>
        <div class="meta">${esc(r.type)} &middot; ${esc(r.id)}</div></a>` +
        (d <= today ? `<div class="btns"><button type="button" data-act="adv" data-id="${r.id}" data-s="Released">Mark as Released</button></div>` : '') + '</article>').join('');
    }).join('');
    const wait = waiting.length ? `<h3 class="grp">No pickup day yet<span>${waiting.length}</span></h3>` + waiting.map(card).join('') : '';
    return shell('Pickups', `<a class="card" href="#/schedule"><span class="name">Pickup schedule</span><br><span class="meta">Open days, hours and limits</span></a>` +
      `<div class="collection-grid">${body + wait || '<p class="empty">No pickups scheduled.</p>'}</div>`, '#/pickups');
  },

  schedule() {
    const P = S.pickup, dn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const days = [1, 2, 3, 4, 5, 6, 0].map(i => `<label><input type="checkbox" data-p="day" data-v="${i}" ${P.days.includes(i) ? 'checked' : ''}>${dn[i]}</label>`).join('');
    const dl = k => P[k].length ? `<div class="list">${[...P[k]].sort().map(d => `<div class="item"><span class="name grow">${esc(shortDay(d))}</span><button type="button" class="btn" data-act="deldate" data-k="${k}" data-v="${d}">Remove</button></div>`).join('')}</div>` : '';
    return shell('Pickup schedule', `<p class="info">Students get the next available pickup day. Changes save automatically and may move existing bookings.</p><div class="schedule-grid">
      <div class="panel"><label>Open days each week</label><div class="chk">${days}</div>
        <div class="two"><div><label>Opens</label><input type="time" data-p="start" value="${P.start}"></div>
          <div><label>Closes</label><input type="time" data-p="end" value="${P.end}"></div></div>
        <label>Most pickups per day</label><input type="number" min="1" max="500" data-p="limit" value="${P.limit}"></div>
      <details class="ret" data-schedule-panel="extra"><summary>Extra open dates</summary>${dl('extra') || '<p class="note">None.</p>'}
      <label for="d-extra">Add an open date</label><input id="d-extra" type="date">
      <button type="button" id="schedule-add-extra" class="secondary" data-act="adddate" data-k="extra">Add open date</button></details>
      <details class="ret" data-schedule-panel="closed"><summary>Closed dates</summary>${dl('closed') || '<p class="note">None.</p>'}
      <label for="d-closed">Add a closed date</label><input id="d-closed" type="date">
      <button type="button" id="schedule-add-closed" class="secondary" data-act="adddate" data-k="closed">Add closed date</button></details></div>`, '#/pickups');
  },

  book(id) {
    const r = S.requests.find(x => x.id === id), P = S.pickup;
    if (!r || isAdmin() || r.studentNo !== S.user.studentNo || r.status !== 'Ready for pickup') return shell('Pickup day', '<p class="empty">Pickup days are not available for this request.</p>', '#/');
    const days = openDates(r.id);
    if (!days.length) return shell('Pickup day', '<p class="empty">No pickup days are open yet.</p>', '#/');
    const rows = days.map(d => {
      const left = P.limit - countOn(d, r.id), cur = r.pickup && r.pickup.date === d;
      return `<button type="button" class="pick ${cur ? 'on' : ''}" data-act="bpick" data-id="${r.id}" data-d="${d}"><span class="name">${esc(dayLabel(d))}</span><span class="meta">${cur ? 'Your day' : left + (left === 1 ? ' spot left' : ' spots left')}</span></button>`;
    }).join('');
    return shell('Pickup day', `<p class="info">${esc(r.type)} (${esc(r.id)}). Pickup hours ${t12(P.start)} to ${t12(P.end)}. Bring a valid ID. A representative also needs your authorization letter and their own ID.</p><div class="picks">${rows}</div>`, '#/');
  },

  home() {
    if (isAdmin()) return shell('Dashboard', adminDash(), '#/');
    const list = mine().filter(isOpen);
    const ready = list.filter(r => r.status === 'Ready for pickup').length;
    const action = list.filter(r => r.status === 'Action needed').length;
    const rows = list.map(r => `<a class="request-card dashboard-request-row" href="#/r/${r.id}"><div class="row"><span class="name">${esc(r.type)}</span>${badge(r.status)}</div><p class="request-reference">${esc(r.id)} · Submitted ${fmt(r.history[0].at)}</p><p class="request-guidance">${esc(requestGuidance(r, isAdmin()))}</p><ol class="request-progress" aria-label="Request milestones">${['Submitted', 'Under review', 'Processing', 'Ready for pickup'].map((status, i) => `<li class="${STEPS.indexOf(r.status) >= STEPS.indexOf(status) ? 'done' : ''}" ${r.status === status ? 'aria-current="step"' : ''}><span>${i + 1}</span>${status === 'Ready for pickup' ? 'Ready' : status}</li>`).join('')}</ol><span class="text-link">Track request</span></a>`).join('');
    return shell('My requests', `<div class="student-dashboard">
      <section class="dashboard-greeting workspace-intro"><div><p class="desk-label"><span class="desktop-school">Colegio de Montalban · </span>Student services</p><h2>Hello, ${esc(S.user.name.trim().split(/\s+/)[0])}.</h2><p>Request your documents here. We’ll keep the next step clear.</p></div><a class="btn dashboard-primary" href="#/new">${ICON.add}New request</a></section>
      ${(() => { const t = list.find(r => r.status === 'Action needed') || list.find(r => r.status === 'Ready for pickup'); return t ? `<a class="next-step${t.status === 'Action needed' ? ' is-action' : ''}" href="#/r/${t.id}"><strong>${t.status === 'Action needed' ? 'Action needed' : 'Ready for pickup'}</strong><span>${esc(t.type)}</span><span class="next-step-go">Open</span></a>` : ''; })()}
      <nav class="task-shortcuts" aria-label="Student tasks"><a href="#/docs"><span class="document-symbol">${ICON.doc}</span><span><strong>Browse documents</strong><small>See fees and processing times</small></span></a><a href="#/pickups"><span class="document-symbol">${ICON.event}</span><span><strong>Plan your pickup</strong><small>See ready documents and collection dates</small></span></a></nav>
      <section class="register-metrics" aria-label="Your request overview">${statCard('Active requests',list.length,'info')}${statCard('Needs your attention',action,'warning')}${statCard('Ready for pickup',ready,'success')}</section>
      <section class="dashboard-panel active-panel" aria-label="Active requests"><div class="section-heading"><h2>Active requests</h2><a class="text-link" href="#/history">History</a></div>${rows || '<div class="empty"><h3>No active requests yet</h3><p>Start a request when you need a document. Its progress and next steps will appear here.</p></div>'}</section>
      </div>`, '#/');
  },

  studentDocs() {
    return shell('Documents', `<div class="catalog-page"><section class="catalog-intro"><p class="desk-label">Your document collection</p><h2>Which document do you need?</h2><p>Compare fees and working days. Choose Request document to see the full requirements and complete your request.</p></section><div class="catalog-search"><label for="csearch">Search documents</label><input id="csearch" type="search" placeholder="Find a document by name" value="${esc(cQuery)}"><p class="note">Fees in PHP · Times in working days</p></div><div id="catalog-list">${studentCatalog()}</div></div>`, '#/docs');
  },
  studentPickups() {
    const list=mine().filter(r=>r.status==='Ready for pickup');
    return shell('Pickups', list.length?`<p class="page-hint">Check each document below for its pickup date or scheduling update. Bring a valid ID when collecting your document.</p><div class="collection-grid">${list.map(card).join('')}</div>`:'<div class="empty"><h2>No documents ready for pickup</h2><p>When a request is ready, your collection date will appear here. Track your active requests for the latest progress.</p><a class="btn" href="#/">Track my requests</a></div>', '#/pickups');
  },

  history() {
    const list = mine().filter(r => !isOpen(r));
    return shell('History', list.length ? `<div class="collection-grid">${list.map(r => `<article class="collection-record">${card(r)}<button type="button" class="secondary" data-act="again" data-id="${r.id}">Request again</button></article>`).join('')}</div>` : `<div class="empty"><h3>No completed requests</h3><p>Finished requests appear here.</p></div>`, '#/history');
  },

  new() {
    const open = S.catalog.filter(d => d.enabled);
    if (!open.length) return shell('New request', '<p class="empty">No documents are available right now.</p>', '#/new');
    const opts = GROUPS.map((g, i) => {
      const l = open.filter(d => d.group === i);
      return l.length ? `<optgroup label="${g}">${l.map(d => `<option value="${d.id}" ${d.id === draft.docId ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</optgroup>` : '';
    }).join('');
    return shell('New request', `${draft.from ? `<p class="info">Copied from ${esc(draft.from)}. Replace anything out of date, such as an expired ID.</p>` : ''}<ol class="request-overview" aria-label="How to request a document"><li><span>1</span><div><strong>Choose a document</strong><small>Check the fee and working days</small></div></li><li><span>2</span><div><strong>Add your details</strong><small>Tell us why you need it</small></div></li><li><span>3</span><div><strong>Attach and send</strong><small>Check files before submitting</small></div></li></ol><form data-form="new" class="request-form"><section class="request-fields" aria-label="Request details"><h2>About your request</h2><p class="note">Complete the details below, then attach the required files.</p>
      <label for="type">Document</label>
      <select id="type" data-ch="doc"><option value="">Select a document</option>${opts}</select>
      <label for="purpose">Purpose</label>
      <input id="purpose" name="purpose" required placeholder="e.g. Scholarship or job application" value="${esc(draft.purpose)}">
      <label for="copies">Copies (up to 10)</label>
      <input id="copies" name="copies" type="number" min="1" max="10" required value="${esc(draft.copies)}"></section><section id="reqs" aria-label="Supporting files">${reqsHtml()}</section><div class="request-submit"><p id="msg" class="err" role="alert"></p>
      <button class="primary">Submit request</button><p class="note">After submitting, track the review and any required actions in My requests.</p></div></form>`, '#/new');
  },

  detail(id) {
    const r = S.requests.find(x => x.id === id);
    if (!r || (!isAdmin() && r.studentNo !== S.user.studentNo)) return shell('Request', '<p class="empty">Request not found.</p>', '#/');
    if (isAdmin() && r.status === 'Submitted') { setStatus(r, 'Under review', 'Your request is now under review.'); store.save(); }
    const steps = STEPS.map(s => {
      const h = r.history.find(x => x.status === s);
      return `<li class="${h ? 'done' : ''}" ${r.status === s ? 'aria-current="step"' : ''}>${s}${h ? `<small>${fmt(h.at)}</small>` : ''}</li>`;
    }).join('');
    const nextStep = requestGuidance(r, isAdmin());
    const head = `<div class="card request-summary"><dl>
      <dt>Document</dt><dd>${esc(r.type)}</dd>
      ${isAdmin() ? `<dt>Student</dt><dd>${esc(r.studentName)} (${esc(r.studentNo)})</dd>` : ''}
      <dt>Purpose</dt><dd>${esc(r.purpose)}</dd><dt>Copies</dt><dd>${r.copies}</dd>
      <dt>Fee</dt><dd>${r.price == null ? 'Not set' : '&#8369;' + r.price.toFixed(2)}</dd>${r.pickup && r.status === 'Ready for pickup' ? `<dt>Pickup</dt><dd>${esc(fmtPickup(r.pickup, true))}</dd>` : ''}</dl>
      <div>${badge(r.status)}</div>${r.denyReason ? `<p class="err">Reason: ${esc(r.denyReason)}</p>` : ''}</div>`;
    const pick = !isAdmin() && r.status === 'Ready for pickup'
      ? (r.pickup ? `<div class="info">Pick up on <b>${esc(fmtPickup(r.pickup, true))}</b>. Bring a valid ID.</div><div class="btns"><a class="btn" href="#/book/${r.id}">Pick another day</a></div>`
        : '<div class="info">No pickup day is open yet. You will get an alert when the registrar sets one.</div>') : '';
    const cancel = !isAdmin() && ['Submitted', 'Under review', 'Action needed'].includes(r.status)
      ? `<button type="button" class="secondary danger" data-act="cancel" data-id="${r.id}">Cancel request</button>`
      : !isAdmin() && isOpen(r) ? '<p class="note">To cancel after approval, please contact the registrar.</p>' : '';
    return shell('Request details', `<p class="request-reference detail-reference">Request ${esc(r.id)}</p><div class="status-guidance${r.status === 'Action needed' ? ' needs-action' : ''}"><span class="document-symbol">${r.status === 'Ready for pickup' ? ICON.event : ICON.doc}</span><div><h2>${esc(r.status)}</h2><p>${esc(nextStep)}</p></div></div><div class="detail-grid"><section aria-label="Request information">${head}${pick}${receiptPanel(r)}${isAdmin() ? adminFiles(r) : r.status==='Action needed' ? `<details class="ret" data-file-panel><summary>Update required files</summary>${studentCorrections(r)}</details>` : ''}${!isAdmin() && !isOpen(r) ? `<button type="button" class="${r.status === 'Released' ? 'secondary' : 'primary'}" data-act="again" data-id="${r.id}">Request again</button>` : ''}${cancel}</section><aside aria-label="Request progress"><h2>Request progress</h2><p class="note">Follow your document from submission to collection.</p><ol class="steps">${steps}</ol></aside></div>`, '#/');
  },

  alerts() {
    const list = myNotifs().map(n => {
      const tag = n.rid ? 'a' : 'div';
      return `<${tag} data-notification-id="${esc(n.id)}" class="card notif ${n.read ? '' : 'unread'}" ${n.rid ? `href="#/r/${n.rid}"` : ''}><p class="notification-status">${n.read ? 'Earlier update' : 'New update'}</p><p>${esc(n.text)}</p><div class="meta">${fmt(n.at)}</div></${tag}>`;
    }).join('');
    const html = shell('Updates', list ? `<div class="alerts-grid">${list}</div>` : `<div class="empty"><h3>You’re up to date</h3><p>Request decisions, required actions, and pickup updates will appear here.</p><a class="btn" href="#/">Back to requests</a></div>`, '#/alerts');
    return html;
  },

  docs() {
    return shell('Documents', `<div class="catalog-page"><div class="catalog-overview"><section class="catalog-intro"><p class="desk-label">The service collection</p><h2>Document services</h2><p>Manage the documents students can request and the files they need to provide.</p><p class="catalog-tally"><strong data-offered-count>${S.catalog.filter(d => d.enabled).length}</strong> offered <span>of ${S.catalog.length} services</span></p></section><a class="catalog-shortcut" href="#/fees"><span class="document-symbol">${ICON.clock}</span><h2>Fees &amp; turnaround</h2><p>Keep prices and processing times up to date.</p><span class="text-link">Manage fees</span></a></div><div class="catalog-search"><label for="dsearch">Search documents</label><input id="dsearch" type="search" placeholder="Find a document by name" value="${esc(dQuery)}"></div><div id="dlist">${docsList()}</div></div>`, '#/docs');
  },

  fees() {
    const row = d => `<div class="item fee document-tile"><div class="tile-heading"><span class="document-symbol">${ICON.doc}</span><h3 class="document-title">${esc(d.name)}</h3></div><div class="two"><div><label for="fee-${d.id}">Fee (PHP)</label><input id="fee-${d.id}" type="number" min="0" step="0.01" placeholder="Not set" aria-label="Fee for ${esc(d.name)}" data-f="price" data-d="${d.id}" value="${d.price ?? ''}"></div><div><label for="days-${d.id}">Working days</label><input id="days-${d.id}" type="number" min="0" placeholder="Not set" aria-label="Processing days for ${esc(d.name)}" data-f="days" data-d="${d.id}" value="${d.days ?? ''}"></div></div></div>`;
    const body = GROUPS.map((g, i) => {
      const l = S.catalog.filter(d => d.group === i && d.enabled);
      return l.length ? `<section class="document-section"><div class="document-section-heading"><h2>${esc(g)}</h2><span class="meta">${l.length} services</span></div><div class="document-grid fees-grid">${l.map(row).join('')}</div></section>` : '';
    }).join('');
    return shell('Fees', `<div class="catalog-page"><p class="info">Changes save automatically. Fees are in PHP; processing times are working days.</p>${body || '<p class="empty">No documents are switched on.</p>'}</div>`, '#/docs');
  },

  docEdit(id) {
    const d = docOf(id);
    if (!d) return shell('Document', '<p class="empty">Not found.</p>', '#/docs');
    const at = (f, q) => `data-f="${f}" data-d="${d.id}"${q ? ` data-q="${q.id}"` : ''}`;
    const reqs = d.reqs.map(q => `<details class="req" data-q="${q.id}" ${openQ.has(q.id) ? 'open' : ''}>
      <summary><span class="name">${esc(q.label)}</span>
        <span class="meta">${q.required ? 'Required' : 'Optional'} &middot; ${fmtList(q.types)} &middot; ${q.maxMB} MB</span></summary>
      <div class="body">
        <label>Name</label><input ${at('label', q)} value="${esc(q.label)}">
        <label>Instructions for the student</label><input ${at('hint', q)} value="${esc(q.hint)}">
        <div class="two">
          <div><label>Type</label><select ${at('required', q)}><option value="1" ${q.required ? 'selected' : ''}>Required</option><option value="0" ${q.required ? '' : 'selected'}>Optional</option></select></div>
          <div><label>Max size (MB)</label><input type="number" min="1" max="10" ${at('maxMB', q)} value="${q.maxMB}"></div>
        </div>
        <label>Accepted formats</label>
        <div class="chk">${Object.keys(EXT).map(t => `<label><input type="checkbox" ${at('types', q)} data-t="${t}" ${q.types.includes(t) ? 'checked' : ''}>${t === 'jpg' ? 'JPG/JPEG' : t.toUpperCase()}</label>`).join('')}</div>
        <button type="button" class="secondary danger" data-act="delreq" data-d="${d.id}" data-q="${q.id}">Remove requirement</button>
      </div></details>`).join('');
    return shell(d.name, `
      <div class="panel">
        <div class="item"><span class="name">Offered to students</span>
          <label class="switch"><input type="checkbox" aria-label="Offered to students" ${at('enabled')} ${d.enabled ? 'checked' : ''}><span></span></label></div>
        <label>Name</label><input ${at('name')} value="${esc(d.name)}">
        <div class="two">
          <div><label>Fee (PHP)</label><input type="number" min="0" step="0.01" ${at('price')} value="${d.price ?? ''}" placeholder="Not set"></div>
          <div><label>Processing days</label><input type="number" min="0" ${at('days')} value="${d.days ?? ''}" placeholder="Not set"></div>
        </div>
        <label>Notes shown to students</label><textarea ${at('instructions')}>${esc(d.instructions)}</textarea>
      </div>
      <h3>Files students upload</h3>${reqs}
      <button type="button" class="secondary" data-act="addreq" data-d="${d.id}">Add requirement</button>
      <button type="button" class="secondary" data-act="resetreq" data-d="${d.id}">Restore defaults</button>`, '#/docs');
  }
};

function studentCorrections(r) {
  return r.reqs.filter(q=>BAD.includes(r.files[q.id]?.state)).map(q=>{
    const f=r.files[q.id];
    return `<div class="card"><div class="row"><span class="name">${esc(q.label)}</span>${badge(f.state)}</div>${attachmentList(f)}${f.reason ? `<p class="err">Registrar's note: ${esc(f.reason)}</p>` : ''}<p class="note">Choose all replacement files together. They will replace this requirement's current files.</p><label class="btn">Upload replacement<input type="file" multiple hidden data-rep="${q.id}" data-id="${r.id}" accept="${acc(q.types)}"></label></div>`;
  }).join('');
}

function documentFacts(d) {
  return `<dl class="document-facts"><div><dt>Fee</dt><dd>${d.price == null ? 'Not set' : '₱' + d.price.toFixed(2)}</dd></div><div><dt>Working days</dt><dd>${d.days ?? 'Not set'}</dd></div><div><dt>Files</dt><dd>${d.reqs.length}</dd></div></dl>`;
}
function docsList() {
  const q = dQuery.toLowerCase();
  const row = d => `<article class="document-tile"><div class="tile-heading"><span class="document-symbol">${ICON.doc}</span><h3 class="document-title">${esc(d.name)}</h3></div>${documentFacts(d)}
    <div class="tile-footer"><div class="document-availability"><label class="switch"><input type="checkbox" aria-label="Offered to students" data-f="enabled" data-d="${d.id}" ${d.enabled ? 'checked' : ''}><span aria-hidden="true"></span></label><span class="availability-label" aria-hidden="true"></span></div><a class="btn" href="#/docs/${d.id}">Edit document</a></div></article>`;
  return GROUPS.map((g, i) => {
    const l = S.catalog.filter(d => d.group === i && (!q || d.name.toLowerCase().includes(q)));
    return l.length ? `<section class="document-section"><div class="document-section-heading"><h2>${esc(g)}</h2><span class="meta">${l.length} services</span></div><div class="document-grid">${l.map(row).join('')}</div></section>` : '';
  }).join('') || '<p class="empty">No matching documents.</p>';
}

function toast(msg, type, retry) {
  const feedbackType=type || (/saved|changed|reset|completed|released|approved/i.test(msg) ? 'success' : 'info');
  if(app.dataset.screen==='auth') {
    const error=app.querySelector('form .err');
    if(feedbackType==='error' && error?.textContent===String(msg)) return;
    const main=app.querySelector('main');if(!main)return;
    let status=main.querySelector('.auth-feedback');
    if(!status){status=document.createElement('p');status.className='auth-feedback';const form=main.querySelector('form');if(form)form.before(status);else main.append(status)}
    status.dataset.type=feedbackType;status.setAttribute('role',feedbackType==='error'?'alert':'status');status.textContent=msg;return;
  }
  showToast({type:feedbackType,message:msg,retry});
}

function adminFiles(r) {
  const need = r.reqs.filter(q => q.required);
  const done = need.filter(q => r.files[q.id]?.state === 'Verified').length;
  const ready = canApprove(r);
  const rows = r.reqs.map(q => {
    const f = r.files[q.id];
    if (!f) return `<div class="card"><div class="row"><span class="name">${esc(q.label)}</span><span class="badge done">Optional</span></div><div class="meta">Not uploaded</div></div>`;
    const act = (s, l) => `<button type="button" data-act="rv" data-s="${s}" data-q="${q.id}" data-id="${r.id}">${l}</button>`;
    return `<div class="card"><div class="row"><span class="name">${esc(q.label)}${q.required ? '' : ' (optional)'}</span>${badge(f.state)}</div>
      ${attachmentList(f)}${filesOf(f).length>1 ? '<p class="note">Check every attachment before verifying this requirement.</p>' : ''}
      ${f.reason ? `<p class="err">Note: ${esc(f.reason)}</p>` : ''}
      <div class="btns"><button type="button" class="tonal" data-act="rv" data-s="Verified" data-q="${q.id}" data-id="${r.id}">${filesOf(f).length>1 ? 'Verify all files' : 'Verify'}</button></div>
      <details class="ret"><summary>${filesOf(f).length>1 ? 'Return these files' : 'Return this file'}</summary>
        <input data-reason="${q.id}" placeholder="Reason for the student">
        <div class="btns">${act('Needs resubmission', 'Ask for a new file')}${act('Rejected', 'Reject')}</div></details></div>`;
  }).join('');
  let actions = '';
  const idx = ['Approved', 'Processing', 'Ready for pickup', 'Released'].indexOf(r.status);
  if (['Under review', 'Action needed'].includes(r.status)) {
    actions = `<button class="primary" data-act="approve" data-id="${r.id}" ${ready ? '' : 'disabled'}>Approve request</button>
      
      <details class="ret deny"><summary>Deny request</summary>
        <input data-reason="deny" placeholder="Reason for the student">
        <button class="secondary danger" data-act="deny" data-id="${r.id}">Deny</button></details>`;
  } else if (idx >= 0 && idx < 3) {
    const next = ['Processing', 'Ready for pickup', 'Released'][idx];
    actions = `<button class="primary" data-act="adv" data-id="${r.id}" data-s="${next}">Mark as ${next}</button>`;
  }
  const nxt = nextReview(r.id);
  const queue = nxt ? `<a class="text-link next-review" href="#/r/${nxt.id}">Next to review: ${esc(nxt.studentName)} &middot; ${esc(nxt.type)}</a>` : '';
  return `<section class="review-bar" aria-label="Decision"><p class="lead">${done} of ${need.length} required files verified</p>${actions}${!ready && ['Under review', 'Action needed'].includes(r.status) ? '<p class="note">Verify every required file to approve.</p>' : ''}</section><details class="ret" data-file-panel><summary>Review supporting files</summary>${rows}</details>` + queue;
}

function render() {
  clearAttachmentPreviews();
  const restoreFocus=preserveFocus(app),moved=location.hash!==lastHash;
  const filePanelOpen=!moved && !!app.querySelector('details[data-file-panel][open]');
  const openSchedulePanels=new Set(!moved?[...app.querySelectorAll('details[data-schedule-panel][open]')].map(panel=>panel.dataset.schedulePanel):[]);
  const finishFocus=()=>{if(moved&&lastHash!==null)app.querySelector('main')?.focus({preventScroll:true});else restoreFocus();lastHash=location.hash};
  app.dataset.screen = !S.user ? 'auth' : location.hash === '#/new' ? 'new' : 'app';
  if (!ready) { showBootLoading(); return; }
  delete app.dataset.loading;
  if (!S.user) { app.innerHTML = authLayout(views.login());  enhanceUI(app); finishFocus(); return; }
  const h = location.hash || '#/', admin = isAdmin();
  let m, html;
  if ((m = h.match(/^#\/r\/(.+)$/))) html = views.detail(decodeURIComponent(m[1]));
  else if (admin && (m = h.match(/^#\/docs\/(.+)$/))) html = views.docEdit(m[1]);
  else if (h === '#/docs') html = admin ? views.docs() : views.studentDocs();
  else if (admin && h === '#/fees') html = views.fees();
  else if (h === '#/pickups') html = admin ? views.pickups() : views.studentPickups();
  else if (admin && h === '#/schedule') html = views.schedule();
  else if (!admin && (m = h.match(/^#\/book\/(.+)$/))) html = views.book(decodeURIComponent(m[1]));
  else if (h === '#/account') html = views.account();
  else if (h === '#/alerts') html = views.alerts();
  else if (!admin && h === '#/new') html = views.new();
  else if (!admin && h === '#/history') html = views.history();
  else html = views.home();
  const keep = app.querySelector('main')?.scrollTop || 0;
  app.innerHTML = html;
  if(filePanelOpen)app.querySelector('details[data-file-panel]')?.setAttribute('open','');
  app.querySelectorAll('details[data-schedule-panel]').forEach(panel=>{panel.open=openSchedulePanels.has(panel.dataset.schedulePanel)});
  enhanceUI(app,{emptyAction:admin?{label:'View documents',href:'#/docs'}:{label:'New request',href:'#/new'}});
  loadAttachmentPreviews(app);
  applyUploadLocks();
  
  const main = app.querySelector('main');
  if (main) {
    main.scrollTop = moved || notice ? 0 : keep;
    if (moved) main.classList.add('enter');
  }
  finishFocus();
  notice = '';
  if(h === '#/alerts')markNotificationsRead(myNotifs().filter(n=>!n.read).map(n=>n.id));
}

/* A draft file is either a File picked on this device, or the details of a file already uploaded (reused). */
async function requestAgain(id) {
  const r = S.requests.find(x => x.id === id), d = r && docOf(r.docId);
  if (!r || r.studentNo !== S.user.studentNo) return;
  if (!d || !d.enabled) { notice = 'This document is no longer offered.'; return render(); }
  draft = { docId: d.id, purpose: r.purpose, copies: r.copies, files: {}, err: {}, from: r.id };
  for (const q of d.reqs) {
    const f = r.files[q.id];
    if (!f || BAD.includes(f.state)) continue; // never carry over a rejected file
    const attachments=filesOf(f);
    if(attachments.length && attachments.every(file=>{let ext=file.name.split('.').pop().toLowerCase();if(ext==='jpeg')ext='jpg';return file.path && !validate({name:file.name,size:file.size,type:MIME[ext]},q)}))draft.files[q.id]=attachments.map(({fileId,name,size,path})=>({fileId,name,size,path}));
  }
  if (location.hash === '#/new') render(); else location.hash = '#/new';
}

// ponytail: UI-only recovery; replace with verified email recovery after UI approval.
async function handleResetPreview(form, fields) {
  const error = form.querySelector('.err');
  const button = form.querySelector('button.primary');
  error.textContent = '';
  const finish = buttonLoading(button, 'Please wait...');
  if (!finish) return;
  try {
    if (form.dataset.step === 'email') {
      const email = fields.email.trim().toLowerCase();
      const res = await fetch(`${API_BASE}/api/auth/reset/request`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Could not send reset code.');
      resetPreview.email = email;
      resetPreview.step = 'code';
    } else if (form.dataset.step === 'code') {
      const code = fields.recovery.trim();
      const res = await fetch(`${API_BASE}/api/auth/reset/verify`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: resetPreview.email, code })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Invalid verification code.');
      resetPreview.code = code;
      resetPreview.step = 'password';
    } else if (form.dataset.step === 'password') {
      if (pwError(fields.password)) throw new Error(pwError(fields.password));
      if (fields.password !== fields.confirm) throw new Error('The passwords do not match.');
      const res = await fetch(`${API_BASE}/api/auth/reset/confirm`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: resetPreview.email, code: resetPreview.code, password: fields.password })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Could not reset password.');
      resetPreview.step = 'done';
    }
    finish(true);
    render();
    app.querySelector('main .auth-title')?.focus();
  } catch (err) {
    finish(false);
    error.textContent = err.message;
  }
}

async function handleAuth(kind, f, form) {
  const say = message => { form.querySelector('.err').textContent = message; };
  const button = form.querySelector('button.primary');
  const finish = buttonLoading(button, kind === 'login' ? 'Signing in...' : kind === 'register' ? 'Creating account...' : 'Updating password...');
  if (!finish) return;
  let completed = false;
  try {
    if (kind === 'login') {
      const user = await loginAccount(f.email, f.password);
      completed = true; authMode = 'in'; signIn(user); toast('Signed in.', 'success'); return;
    }
    if (pwError(f.password)) return say(pwError(f.password));
    if (f.password !== f.confirm) return say('The passwords do not match.');
    if (kind === 'register') {
      const { user } = await createAccount(f);
      completed = true; authMode = 'in'; signIn(user); toast('Account created.', 'success');
    } else if (kind === 'chpw') {
      await changePassword(S.user.uid, f.current, f.password);
      form.reset(); say(''); toast('Password changed');
    }
    completed = true;
  } catch (error) { say(error.message || String(error)); toast(error.message || String(error), 'error', () => form.querySelector('input:not([type=hidden])')?.focus()); }
  finally { finish(completed); }
}
async function enablePush(button) {
  if (!('Notification' in window)) return toast("This browser can't show notifications.",'warning');
  const finish=buttonLoading(button,'Enabling...');if(!finish)return;
  let enabled=false;
  try {
    const perm=await Notification.requestPermission();
    dev.pushOn=perm==='granted';saveDev();enabled=dev.pushOn;
    if(dev.pushOn){const reg=await navigator.serviceWorker?.ready.catch(()=>null);reg?.showNotification('DocuTrack',{body:'Notifications are on for this device.',icon:'icons/icon-192.png'})}
    render();toast(enabled?'Notifications turned on.':'Notifications are blocked. Enable them in your browser settings.',enabled?'success':'warning');
  } catch(error){toast(error.message,'error',()=>enablePush(app.querySelector('[data-act="pushon"]')))}
  finally{finish(enabled)}
}

/* Local notifications: shown when another tab or window of this browser changes the data.
   Delivery to a closed app on another device needs a push server (for example Web Push);
   sw.js already handles the 'push' event for it. */
async function pushNew() {
  if (!S.user || !dev.pushOn || !('Notification' in window) || Notification.permission !== 'granted') return;
  const fresh = myNotifs().filter(n => !n.read && !dev.pushed.includes(n.id)).reverse();
  if (!fresh.length) return;
  const reg = await navigator.serviceWorker?.ready.catch(() => null);
  for (const n of fresh) {
    dev.pushed.push(n.id);
    const opts = { body: n.text, tag: n.id, icon: 'icons/icon-192.png', data: { url: n.rid ? '#/r/' + n.rid : '#/alerts' } };
    if (reg) reg.showNotification('DocuTrack', opts); else new Notification('DocuTrack', opts);
  }
  dev.pushed = dev.pushed.slice(-200); saveDev();
}

async function openFile(path, button) {
  const finish = button ? buttonLoading(button, 'Opening...') : null;
  const preview = window.open('', '_blank');
  try {
    const res = await fetch(`${API_BASE}/api/files/url?path=${encodeURIComponent(path)}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(await apiError(res, 'Could not retrieve file.'));
    const { url } = await res.json();
    if (preview) preview.location = url;
    else throw new Error('Allow popups to preview files.');
    finish?.(true); toast('File preview opened.', 'success');
  } catch (error) { preview?.close(); finish?.(false); toast(error.message, 'error', () => openFile(path, button)); }
}

function openDraftFile(file,button) {
  if(!(file instanceof Blob))return openFile(file.path,button);
  const url=URL.createObjectURL(file),preview=window.open(url,'_blank');
  if(!preview){URL.revokeObjectURL(url);toast('Allow popups to preview files.','error',()=>openDraftFile(file,button));return}
  setTimeout(()=>URL.revokeObjectURL(url),60000);toast('File preview opened.','success');
}

async function replaceFile(id, qid, files, button) {
  const key=`${id}/${qid}`;
  if(replacementUploads.has(key))return toast('These files are still uploading. Please wait.','info');
  let r=S.requests.find(x=>x.id===id);const q=r?.reqs.find(x=>x.id===qid);
  if(!q)return toast('This requirement is no longer available. Reload the request.','error');
  const ownerUid=S.user?.uid,finish=button?buttonLoading(button,'Uploading files...'):null;
  const before={files:structuredClone(r.files),status:r.status,history:structuredClone(r.history),notifs:structuredClone(S.notifs)};
  if(button&&!finish)return;
  let completed=false;replacementUploads.add(key);applyUploadLocks();
  try {
    const meta=await store.putFiles(selectAttachments(null,files,q),q,id,ownerUid);
    checkUploadAccount(ownerUid);r=S.requests.find(x=>x.id===id);
    if(!r || !isOpen(r) || !BAD.includes(r.files[qid]?.state))throw new Error('This request has changed. Reload before replacing its files.');
    r.files[qid]={...meta,state:'Pending',reason:''};
    notify(`${r.studentName} uploaded a replacement for "${q.label}" on ${r.id}.`,'admin',r.id);
    if(r.status==='Action needed' && !Object.values(r.files).some(f=>BAD.includes(f.state)))setStatus(r,'Under review');
    await store.save();completed=true;
  }catch(error){if(S.user?.uid===ownerUid){Object.assign(r,{files:before.files,status:before.status,history:before.history});S.notifs=before.notifs;notice=`${q.label}: ${error.message}`}}
  finally{replacementUploads.delete(key);finish?.(completed)}
  render();if(completed)toast('Replacement files uploaded.','success');
}

async function review(id, qid, state, reason) {
  const r = S.requests.find(x => x.id === id), q = r.reqs.find(x => x.id === qid);
  if (!isOpen(r)) return toast('This request is closed.');
  if (state !== 'Verified' && !reason) return toast('Add a reason first.','warning');
  r.files[qid].state = state;
  r.files[qid].reason = state === 'Verified' ? '' : reason;
  if (state !== 'Verified') {
    if (r.status !== 'Action needed') setStatus(r, 'Action needed');
    notify(`${q.label} on ${r.id}: ${state.toLowerCase()}. ${reason}`, 'student', r.id);
  }
  await store.save();
  render();toast(state === 'Verified'?'File verified.':'File review saved.','success');
}

function editField(t) {
  const d = docOf(t.dataset.d), q = t.dataset.q && d.reqs.find(x => x.id === t.dataset.q), o = q || d, f = t.dataset.f;
  if (f === 'enabled') o.enabled = t.checked;
  else if (f === 'required') o.required = t.value === '1';
  else if (f === 'types') {
    const s = new Set(o.types);
    t.checked ? s.add(t.dataset.t) : s.delete(t.dataset.t);
    if (!s.size) { notice = 'Keep at least one accepted format.'; return render(); }
    o.types = [...s];
  } else if (f === 'maxMB') o.maxMB = Math.min(10, Math.max(1, Number(t.value) || 5));
  else if (f === 'price' || f === 'days') o[f] = t.value === '' ? null : Math.max(0, Number(t.value));
  else o[f] = t.value;
  return store.save().then(()=>toast('Saved'));
}

async function saveStatusUI(field,action){
  const host=field.closest('.switch')?.parentElement || field.parentElement;
  let status=host.querySelector(':scope > .ui-saving-status');
  if(!status){status=document.createElement('span');status.className='ui-saving-status';status.setAttribute('role','status');host.append(status)}
  status.innerHTML=spinner('small',null)+'<span>Saving…</span>';
  const disabled=field.disabled; field.disabled=true;
  try {
    await action();
    if(field.dataset.f==='enabled')app.querySelector('[data-offered-count]')?.replaceChildren(String(S.catalog.filter(d=>d.enabled).length));
    status.textContent='Saved'; delete status.dataset.saveFailed;
  } catch { status.textContent='Not saved. Use Retry in the error message.'; status.dataset.saveFailed='true'; }
  finally { field.disabled=disabled; }
}
document.addEventListener('input', e => {
  if (e.target.id === 'csearch') { cQuery = e.target.value; document.getElementById('catalog-list').innerHTML = studentCatalog(); return; }
  if (e.target.id === 'asearch') { aQuery = e.target.value; document.getElementById('alist').innerHTML = adminList(); return; }
  if (e.target.id === 'dsearch') { dQuery = e.target.value; document.getElementById('dlist').innerHTML = docsList(); return; }
  if (e.target.form?.dataset.form !== 'new' || pendingSubmission) return;
  if (e.target.name === 'purpose') draft.purpose = e.target.value;
  if (e.target.name === 'copies') draft.copies = e.target.value;
});

document.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.f) return saveStatusUI(t,()=>editField(t));
  if (t.dataset.p) return saveStatusUI(t,()=>editPickup(t));
  if(pendingSubmission && (t.dataset.ch==='doc' || t.dataset.up))return;
  if (t.dataset.ch === 'doc') {
    draft.docId = t.value; draft.files = {}; draft.err = {}; draft.from = ''; delete draft.requestId;
    return renderReqs();
  }
  const selected=Array.from(t.files || []);
  if(!selected.length)return;
  if(t.dataset.up){
    const q=docOf(draft.docId).reqs.find(x=>x.id===t.dataset.up);
    try{draft.files[q.id]=selectAttachments(draft.files[q.id],selected,q,t.hasAttribute('data-replace-index')?Number(t.dataset.replaceIndex):null);delete draft.err[q.id]}catch(error){draft.err[q.id]=error.message}
    renderReqs();
  }else if(t.dataset.rep)replaceFile(t.dataset.id,t.dataset.rep,selected,t.previousElementSibling);
});

document.addEventListener('submit', async e => {
  const kind = e.target.dataset.form;
  if (!kind) return;
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  if (kind === 'reset-preview') return await handleResetPreview(e.target, f);
  if (kind !== 'new') return handleAuth(kind, f, e.target);
  if (e.target.dataset.submitting || pendingSubmission) return;
  const d = docOf(draft.docId), msg = document.getElementById('msg');
  if (!d || !d.enabled) { msg.textContent = 'Select a document first.'; return; }
  draft.err = {};
  for (const q of d.reqs) { const error = attachmentError(draft.files[q.id], q); if (error) draft.err[q.id] = error; }
  if (Object.keys(draft.err).length) { renderReqs(); msg.textContent = 'Check the supporting files below before submitting.'; return; }
  const pendingFiles={...draft.files},owner={...S.user};
  const form = e.target, button = form.querySelector('button.primary'), finish=buttonLoading(button,'Submitting request...');
  if(!finish)return;let completed=false;
  form.dataset.submitting = 'true';
  const operation={draft,controls:new Map()};pendingSubmission=operation;applyUploadLocks();
  try {
    const files = {}, id = (draft.requestId ||= `DT-${new Date().getFullYear()}-${shortId(6)}`);
    for (const q of d.reqs) {
      const x=pendingFiles[q.id];
      if(filesOf(x).length) { files[q.id]={...await store.putFiles(x,q,id,owner.uid),state:'Pending',reason:''}; draft.files[q.id]=files[q.id]; }
    }
    checkUploadAccount(owner.uid);
    if(draft!==operation.draft)throw new Error('Your draft changed. Please review it and submit again.');
    const request = {
      id, uid: owner.uid, studentName: owner.name, studentNo: owner.studentNo, docId: d.id, type: d.name,
      purpose: f.purpose.trim(), copies: Number(f.copies), price: d.price, days: d.days,
      reqs: d.reqs.map(({ id, label, required, types, maxMB }) => ({ id, label, required, types, maxMB })),
      files, status: 'Submitted', history: [{ status: 'Submitted', at: Date.now() }]
    };
    const saved = await store.createRequest(request);
    checkUploadAccount(owner.uid);
    S.requests = [saved, ...S.requests.filter(r => r.id !== saved.id)];
    draft = { docId: '', purpose: '', copies: 1, files: {}, err: {}, from: '' };
    completed=true;
    location.hash = `#/r/${saved.id}`;
    toast('Request saved.','success');
  } catch (err) { msg.textContent = err.message;toast(err.message,'error',()=>{form.querySelector('input,textarea')?.focus()}); }
  finally {
    delete form.dataset.submitting;
    if(pendingSubmission===operation){
      for(const [control,disabled] of operation.controls)if(control.isConnected)control.disabled=disabled;
      pendingSubmission=null;form.removeAttribute('aria-busy');app.querySelector('form[data-form="new"]')?.removeAttribute('aria-busy');
    }
    finish(completed);
  }
});

const savedButtonActions = new Set(['bpick','adddate','deldate','cancel','rv','addreq','resetreq','delreq','approve','deny','adv']);
let savedButtonPending = false, savedButtonConfirmed = false;
async function runSavedButton(button, action) {
  if(savedButtonPending)return;
  const finish=buttonLoading(button,'Saving...'); if(!finish)return;
  const owner=S.user?.uid;
  const before=structuredClone({catalog:S.catalog,requests:S.requests,notifs:S.notifs,pickup:S.pickup});
  savedButtonPending=true;savedButtonConfirmed=false;let success=false;
  try { await action(); success=true; }
  catch(error){
    if(S.user?.uid===owner){Object.assign(S,before);notice=error.message;render();toast(error.message,'error');}
  } finally {savedButtonPending=false;finish(success && savedButtonConfirmed)}
}

async function handleAppAction(e, saving = false) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const a = b.dataset.act, d = b.dataset;
  if(!saving && savedButtonActions.has(a))return runSavedButton(b,()=>handleAppAction(e,true));
  if(pendingSubmission && ['choose','again','drm'].includes(a))return toast('Your request is still uploading. Please wait.','info');
  const reason = k => (app.querySelector(`[data-reason="${k}"]`)?.value || '').trim();
  if (a === 'retry-load') { await boot(); return; }
  if (a === 'confirm-received') {
    const request = S.requests.find(request => request.id === d.id);
    if (!canConfirmReceipt(request, S.user)) return;
    const finish = buttonLoading(b, 'Confirming receipt...');
    if (!finish) return;
    try {
      confirmReceipt(request, S.user);
      finish(true); render(); toast('Receipt confirmed on this browser.', 'success');
    } catch {
      finish(false);
      toast('Could not save your acknowledgment. Allow browser storage, then try again.', 'error', () => app.querySelector('[data-act="confirm-received"]')?.click());
    }
    return;
  }
  if (a === 'logout') { authMode = 'in'; sessionStorage.removeItem('docutrack:user'); location.hash = '#/'; boot();toast('Signed out.','success'); }
  else if (a === 'catalog-toggle') {
    const group = b.closest('details'); group.open = !group.open; b.setAttribute('aria-expanded', String(group.open));
  }
  else if (a === 'choose') {
    draft = {docId:d.id, purpose:'', copies:1, files:{}, err:{}, from:''};
    location.hash = '#/new';
  }
  else if (a === 'eye') {
    const i = b.parentElement.querySelector('input'), show = i.type === 'password';
    i.type = show ? 'text' : 'password'; b.textContent = show ? 'Hide' : 'Show'; b.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); b.setAttribute('aria-pressed', String(show));
  }
  else if (a === 'reset-preview-step') { resetPreview.step = d.v; render(); app.querySelector('main .auth-title')?.focus(); }
  else if (a === 'reset-preview-resend') { const st = app.querySelector('.reset-status'); st.textContent = 'Sending new code...'; fetch(`${API_BASE}/api/auth/reset/request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: resetPreview.email }) }).then(r => { st.textContent = r.ok ? 'A new 6-digit code was sent.' : 'Could not resend code.'; }); }
  else if (a === 'auth') { if (d.v === 'forgot') resetPreview = { step: 'email', email: '', code: '' }; authMode = d.v; if (d.v === 'in') location.hash = '#/'; render(); }
  else if (a === 'pushon') await enablePush(b);
  else if (a === 'pushoff') { dev.pushOn = false; saveDev(); render();toast('Notifications turned off.','success'); }
  else if (a === 'bpick') await book(d.id, d.d);
  else if (a === 'adddate') {
    const v = byId('d-' + d.k).value, other = d.k === 'closed' ? 'extra' : 'closed';
    if (!v) return toast('Pick a date first.');
    if (v < ymd(new Date())) return toast('Choose a date that is not in the past.');
    if (!S.pickup[d.k].includes(v)) S.pickup[d.k].push(v);
    S.pickup[other] = S.pickup[other].filter(x => x !== v);
    const moved = reflow(); await store.save(); render();
    toast(moved ? `${moved} pickup${moved === 1 ? '' : 's'} moved to another day.` : 'Pickup schedule saved.','success');
  }
  else if (a === 'deldate') {
    if(!await confirmDialog({title:'Remove this date?',message:'This removes the date from the pickup schedule and may reassign affected pickups.',confirmLabel:'Remove date'}))return;
    S.pickup[d.k] = S.pickup[d.k].filter(x => x !== d.v);
    const moved = reflow(); await store.save(); render();
    toast(moved ? `${moved} pickup${moved === 1 ? '' : 's'} moved to another day.` : 'Pickup schedule saved.','success');
  }
  else if (a === 'cancel') {
    const r = S.requests.find(x => x.id === d.id);
    if (!r || r.studentNo !== S.user.studentNo || !['Submitted', 'Under review', 'Action needed'].includes(r.status)) return;
    if (!await confirmDialog({title:'Cancel this request?',message:`Cancel ${r.type} (${r.id}). It will move to History, and you can request it again later.`,confirmLabel:'Cancel request'})) return;
    setStatus(r, 'Cancelled', `Your request ${r.id} was cancelled.`);
    notify(`${r.studentName} cancelled ${r.type} (${r.id}).`, 'admin', r.id);
    await store.save(); render();toast('Request cancelled.','success');
  }
  else if (a === 'back') { history.length > 1 ? history.back() : (location.hash = '#/'); }
  else if (a === 'grp') { aGroup = d.v; render(); }
  else if (a === 'next') { const n = nextReview(); if (n) location.hash = '#/r/' + n.id; }
  else if (a === 'flt') { aFilter = aFilter === d.v ? 'All' : d.v; render(); }
  else if (a === 'view') await openFile(d.path,b);
  else if (a === 'again') requestAgain(d.id);
  else if (a === 'dprev') {
    const file=filesOf(draft.files[d.q])[Number(d.fileIndex)||0];if(!file)return;
    await openDraftFile(file,b);
  }
  else if (a === 'drm') {
    const remaining=filesOf(draft.files[d.q]).filter((_,index)=>index!==Number(d.fileIndex));
    if(remaining.length)draft.files[d.q]=remaining;else delete draft.files[d.q];
    delete draft.err[d.q];renderReqs();
    app.querySelector(`[data-requirement="${CSS.escape(d.q)}"] button`)?.focus();
  }
  else if (a === 'rv') {if(d.s !== 'Verified' && !await confirmDialog({title:d.s === 'Rejected'?'Reject this file?':'Return this file?',message:'The student will see your reason and may need to provide a replacement.',confirmLabel:d.s === 'Rejected'?'Reject file':'Return file'}))return;await review(d.id,d.q,d.s,reason(d.q));}
  else if (a === 'addreq') { const q = newReq(); docOf(d.d).reqs.push(q); openQ.add(q.id); await store.save(); render();toast('Requirement added.','success'); }
  else if (a === 'resetreq') {
    if (!await confirmDialog({title:'Restore default requirements?',message:'This replaces this document’s current requirement settings with the default list.',confirmLabel:'Restore defaults'})) return;
    docOf(d.d).reqs = mkReqs(SEED[Number(d.d.slice(1))][2]);
    openQ.clear(); await store.save(); render();toast('Default requirements restored.','success');
  }
  else if (a === 'delreq') { if(!await confirmDialog({title:'Remove this requirement?',message:'This removes the requirement from this document’s future request form.',confirmLabel:'Remove requirement'}))return; const x = docOf(d.d); x.reqs = x.reqs.filter(q => q.id !== d.q); await store.save(); render();toast('Requirement removed.','success'); }
  else if (a === 'approve') {
    const r = S.requests.find(x => x.id === d.id);
    const ok = canApprove(r);
    if (!ok) notice = 'Verify every required file before approving.';
    else { setStatus(r, 'Approved', 'Your request was approved.'); await store.save(); }
    render();if(ok)toast('Request approved.','success');
  } else if (a === 'deny') {
    const r = S.requests.find(x => x.id === d.id), why = reason('deny');
    if (!why) return toast('Add a reason for the denial.','warning');
    if(!await confirmDialog({title:'Reject this request?',message:`Reject ${r.type} (${r.id}) with the reason you entered. The student will see this decision.`,confirmLabel:'Reject request'}))return;
    r.denyReason = why; setStatus(r, 'Denied', `Your request ${r.id} was denied. ${why}`); await store.save();
    render();toast('Request rejected.','success');
  } else if (a === 'adv') {
    const r = S.requests.find(x => x.id === d.id);
    if (d.s === 'Ready for pickup') autoAssign(r);
    setStatus(r, d.s, d.s === 'Ready for pickup'
      ? (r.pickup ? `${r.type} (${r.id}) is ready. Pick up on ${fmtPickup(r.pickup, true)}. You can choose another day in the app.` : `${r.type} (${r.id}) is ready for pickup. A pickup day will be set soon.`)
      : `${r.type} (${r.id}): ${d.s}.`);
    await store.save(); render();toast(`Request marked ${d.s}.`,'success');
  }
}
document.addEventListener('click', handleAppAction);

document.addEventListener('toggle', e => {
  if(e.target.id==='student-notifications' && e.newState==='open')markNotificationsRead([...e.target.querySelectorAll('[data-notification-id]')].map(row=>row.dataset.notificationId));
  if (e.target.matches?.('details.catalog-group')) e.target.querySelector('.catalog-toggle')?.setAttribute('aria-expanded', String(e.target.open));
  if (e.target.matches?.('details.req')) e.target.open ? openQ.add(e.target.dataset.q) : openQ.delete(e.target.dataset.q);
}, true);

window.addEventListener('hashchange', () => { if (!S.user) authMode = 'in'; render(); });
initUI();
showBootLoading();
seedDemoAccounts().then(boot).catch(error => {
  showBootError(error);
});
setInterval(() => { if (remind()) { store.save(); render(); pushNew(); } }, 3600000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(registration => registration.update()).catch(() => {});


