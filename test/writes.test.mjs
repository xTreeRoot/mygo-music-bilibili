import test from 'node:test';
import assert from 'node:assert/strict';
let serial=0;
const response=data=>({ok:true,status:200,json:async()=>({code:0,data})});
async function load(handler){
 const storage=new Map([['session',{active:true,cookie:'SESSDATA=synthetic; DedeUserID=42; bili_jct=csrf'}]]);
 globalThis.host={t:x=>x,crypto:{md5:()=> 'signed'},storage:{get:k=>structuredClone(storage.get(k)),set:(k,v)=>storage.set(k,structuredClone(v))}};
 globalThis.fetch=handler;
 return import(`../index.js?writes=${++serial}`);
}
test('dedicated folder mutations preserve privacy and target only one requested folder',async t=>{
 t.mock.timers.enable({apis:['Date'],now:1000});
 const calls=[];
 const plugin=await load(async(address,init)=>{
  const url=new URL(address);calls.push({path:url.pathname,form:new URLSearchParams(init.body||'')});
  if(url.pathname==='/x/web-interface/nav')return response({isLogin:true,mid:42,uname:'Fixture'});
  if(url.pathname==='/x/v3/fav/folder/info')return response({id:8,title:'Test',upper:{mid:42},attr:2,intro:'Keep',cover:'https://i0.hdslb.com/keep'});
  if(url.pathname==='/x/web-interface/view')return response({aid:7,cid:9,bvid:'BVtest'});
  if(url.pathname==='/x/v3/fav/folder/add')return response({id:8});
  return response({});
 });
 assert.equal((await plugin.createPlaylist({name:'Test'})).id,'8');
 t.mock.timers.tick(7000);
 await plugin.renamePlaylist({id:'8',name:'Renamed'});
 t.mock.timers.tick(7000);
 await plugin.addToPlaylist({id:'8',trackIds:['BVtest','BVtest']});
 t.mock.timers.tick(7000);
 await plugin.removeFromPlaylist({id:'8',trackIds:['BVtest']});
 t.mock.timers.tick(7000);
 await plugin.deletePlaylist({id:'8'});
 const mutations=calls.filter(x=>x.form.size);
 assert.deepEqual(mutations.map(x=>x.path),['/x/v3/fav/folder/add','/x/v3/fav/folder/edit','/x/v3/fav/resource/deal','/x/v3/fav/resource/deal','/x/v3/fav/folder/del']);
 assert.equal(mutations[0].form.get('privacy'),'1');
 assert.equal(mutations[1].form.get('privacy'),'1');assert.equal(mutations[1].form.get('intro'),'Keep');
 assert.equal(mutations[2].form.get('add_media_ids'),'8');assert.equal(mutations[2].form.get('del_media_ids'),'');
 assert.equal(mutations[3].form.get('del_media_ids'),'8');assert.equal(mutations[3].form.get('add_media_ids'),'');
 assert.equal(mutations[4].form.get('media_ids'),'8');
 assert.ok(mutations.every(x=>x.form.get('csrf')==='csrf'));
});
test('foreign folders, invalid names and stale sessions do not produce writes',async()=>{
 let writes=0;
 const plugin=await load(async(address,init)=>{
  if(init.body)writes++;
  if(new URL(address).pathname==='/x/web-interface/nav')return response({isLogin:true,mid:42});
  return response({id:8,upper:{mid:99},attr:2});
 });
 await assert.rejects(plugin.renamePlaylist({id:'8',name:'No'}),{code:'unavailable'});
 await assert.rejects(plugin.deletePlaylist({id:'8'}),{code:'unavailable'});
 await assert.rejects(plugin.createPlaylist({name:'x\n'}),{code:'invalid'});
 assert.equal(writes,0);
});
test('video preferences choose different actual AVC tracks and retain default720',async()=>{
 const plugin=await load(async(address)=>{
  const url=new URL(address);
  if(url.pathname==='/x/web-interface/view')return response({aid:7,cid:9});
  if(url.pathname==='/x/web-interface/nav')return response({isLogin:true,mid:42,wbi_img:{img_url:'https://i/'+ 'a'.repeat(32)+'.png',sub_url:'https://i/'+ 'b'.repeat(32)+'.png'}});
  return response({dash:{video:[480,720,1080].map(height=>({height,width:height*16/9,id:height,codecid:7,base_url:`https://media.bilivideo.com/${height}`}))}});
 });
 assert.equal((await plugin.video({id:'BVtest'})).height,720);
 assert.equal((await plugin.video({id:'BVtest',quality:'standard'})).height,480);
 assert.equal((await plugin.video({id:'BVtest',quality:'high'})).height,1080);
});

test('web login is explicit, validates before storing, and canceled late results are ignored',async()=>{
 const oldFetch=globalThis.fetch;
 const storage=new Map();let finish;
 globalThis.host={t:x=>x,setting:()=> 'web',webSignIn:()=>new Promise(resolve=>{finish=resolve;}),crypto:{md5:()=> 'signed'},storage:{get:k=>structuredClone(storage.get(k)),set:(k,v)=>storage.set(k,structuredClone(v))}};
 globalThis.fetch=async()=>response({isLogin:true,mid:42,uname:'Fixture'});
 const p=await import('../index.js?web-explicit');
 const canceled=p.signIn();await Promise.resolve();p.cancelSignIn();finish({cookie:'SESSDATA=synthetic; DedeUserID=42; bili_jct=csrf'});
 await assert.rejects(canceled);assert.equal(storage.has('session'),false);
 host.webSignIn=async o=>{assert.equal(o.cookiesOf,'https://www.bilibili.com');assert.ok(o.until.includes('SESSDATA'));return {cookie:'SESSDATA=synthetic; DedeUserID=42; bili_jct=csrf'};};
 assert.equal((await p.signIn()).id,'42');assert.equal(storage.get('session').active,true);
 globalThis.fetch=oldFetch;
});
