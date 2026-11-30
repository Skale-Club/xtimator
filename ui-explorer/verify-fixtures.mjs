import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const origin=`http://127.0.0.1:${process.env.UI_EXPLORER_PORT||5190}`;
const cli=process.env.AGENT_BROWSER_CLI||path.join(os.homedir(),'AppData/Roaming/npm/node_modules/agent-browser/bin/agent-browser-win32-x64.exe');
const output=fileURLToPath(new URL('../.local/ui-explorer/evidence/fixtures.json',import.meta.url));
const results=[];
const call=(...args)=>{const result=JSON.parse(execFileSync(cli,['--session','xtimator-explorer-verify','--json',...args],{encoding:'utf8',windowsHide:true,timeout:25000,maxBuffer:2000000}));if(!result.success)throw Error(result.error);return result.data;};
const ready=`(async()=>{const deadline=Date.now()+18000;do{if(window.__UI_EXPLORER_ERROR__)throw Error(window.__UI_EXPLORER_ERROR__);if(window.__UI_EXPLORER_READY__&&document.fonts.status==='loaded')return {text:document.body.innerText.length,overflow:document.documentElement.scrollWidth>innerWidth};await new Promise(r=>setTimeout(r,100))}while(Date.now()<deadline);throw Error('Fixture readiness timeout')})()`;
try{
 const catalog=await(await fetch(origin+'/__ui-explorer/catalog')).json();
 const items=[...catalog.screens,...catalog.components].filter(x=>x.fixture);
 for(const [width,height] of [[1440,900],[768,1024],[390,844]]){
  call('set','viewport',String(width),String(height));
  for(const item of items){
   const preview=origin+'/ui-explorer/preview.html?'+(item.kind==='screen'?'scenario='+encodeURIComponent(item.id):'name='+encodeURIComponent(item.name));
   call('open',preview);const state=call('eval',ready).result;
   assert(state.text>0);results.push({item:item.id,width,...state});
  }
  console.log(`PASS ${items.length} actual fixtures at ${width}px`);
 }
 call('open',origin+'/ui-explorer/preview.html?name=Button');call('eval',ready);
 call('find','role','button','click','--name','New estimate');
 assert.match(call('eval','document.body.innerText').result,/Clicks: 1/);
 call('open',origin+'/ui-explorer/preview.html?name=Switch');call('eval',ready);
 call('find','role','switch','click');assert.match(call('eval','document.body.innerText').result,/Hidden/);
 call('open',origin+'/ui-explorer/preview.html?name=Dialog');call('eval',ready);
 const buttonText=call('eval',"[...document.querySelectorAll('button')].find(b=>b.getAttribute('data-slot')==='dialog-trigger')?.textContent").result;
 assert(buttonText);call('find','role','button','click','--name',buttonText.trim());
 assert.equal(call('eval',"document.querySelector('[role=dialog]')!==null").result,true);
 console.log('PASS actual Button, Switch and Dialog interactions');
 call('open',origin+'/ui-explorer/#tokens');
 const tokenReady=`(async()=>{for(let i=0;i<100;i++){if(document.querySelectorAll('.ux-token').length===${catalog.tokens.length})return true;await new Promise(r=>setTimeout(r,100))}throw Error('Token list not ready')})()`;
 call('eval',tokenReady);
 assert.equal(call('eval',"document.querySelectorAll('.ux-token input[type=color]').length").result,catalog.tokens.length);
 const unsaved=call('eval',`(()=>{const field=document.querySelector('.ux-token input[type=color]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(field,'#ff0000');field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));return field.value})()`).result;
 assert.equal(unsaved,'#ff0000');
 console.log('PASS all canonical tokens expose a native picker');
}finally{
 fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify({results},null,2)+'\n');
 try{call('close')}catch{}
}
