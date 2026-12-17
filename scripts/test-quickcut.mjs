import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const html = readFileSync(new URL('../public/local-studio/index.html',import.meta.url),'utf8');
const source = readFileSync(new URL('../public/local-studio/studio.js',import.meta.url),'utf8');

// Exercise the Quick Cut editor, including event wiring. These DOM stand-ins
// test state and data flow, not browser rendering or media codec support.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attrs = new Map();
    this.listeners = {};
    this.value = '';
    this.classList = {toggle(){}};
  }
  getContext() {
    return {
      fillRect(){}, drawImage(){}, fillText(){},
      createLinearGradient(){return {addColorStop(){}};},
      measureText(text){return {width:text.length*8};}
    };
  }
  getBoundingClientRect(){return {left:0,right:40};}
  get lastChild(){return this.children.at(-1);}
  append(...nodes) {this.children.push(...nodes);}
  replaceChildren(...nodes){this.children = nodes.flatMap(n => n.tag === 'fragment' ? n.children : [n]);}
  querySelectorAll(tag){return this.children.filter(n => n.tag === tag);}
  addEventListener(event,listener){this.listeners[event] = listener;}
  setAttribute(key,value){this.attrs.set(key,value);}
  getAttribute(key){return this.attrs.get(key);}
  removeAttribute(key){this.attrs.delete(key);}
  click(){if (!this.disabled) this.listeners.click?.();}
  focus(){}
  scrollIntoView(){}
  pause(){}
}
function setup(draft = null){
  const fields = new Map(Array.from(html.matchAll(/id="([^"]+)"/g), ([,id]) => [id,new Element(id)]));
  for(const [key,value] of Object.entries({title:'Untitled video',format:'vertical',theme:'midnight',seek:'0'})) {
    fields.get(key).value = value;
  }
  fields.get('captions').checked = true;
  const document = {
    getElementById(id){assert.ok(fields.has(id),id); return fields.get(id);},
    createElement:tag=>new Element(tag),createDocumentFragment:()=>new Element('fragment'),
    addEventListener(){}
  };
  const localStorage = { getItem:() => draft, setItem:(_,text)=>{ draft = text; } };
  const frames = new Map();
  let time = 0;
  const env = createContext({
    document,localStorage,window:{addEventListener(){}},confirm:()=>true,
    Blob,File,TextEncoder,URL,performance:{now:() => time},
    requestAnimationFrame(cb){frames.set(1,cb); return 1;},
    cancelAnimationFrame(id){frames.delete(id);}
  });
  const run = code => runInContext(code,env);
  run(source);
  return {run,draft:()=>draft,advance(ms){time += ms; frames.get(1)?.();}};
}

test('sample, cursor split, earlier/later and deletion preserve exact timing and script order', () => {
  const {run} = setup();
  run("$('example').click()");
  assert.equal(run('scenes.length'),3);
  const duration = run('total()');
  run("editScene('Split',0,8)");
  assert.equal(run('scenes[0].text'),'The Moon');
  assert.equal(run('scenes.length'),4);
  assert.equal(run('total()'),duration);
  run("editScene('Later',0);editScene('Earlier',1);editScene('Duplicate',0)");
  assert.equal(run("scenes[1].text"),'The Moon');
  assert.ok(run("$('script').value.startsWith('The Moon\\n\\nThe Moon')"));
  run("editScene('Delete',1)");
  assert.equal(run('total()'),duration);
  assert.equal(run('splitScene({text:"a b",seconds:1.9},1)'),null);
  assert.equal(run('splitScene({text:"single",seconds:3})'),null);
  assert.equal(run('splitScene({text:"a b c",seconds:2.1},2)[1].seconds'),1.1);
});

test('undo, redo, divergent edits and draft safety while a script needs rebuilding', () => {
  const {run,draft} = setup();
  run("$('example').click();editScene('Delete',1);$('undo').click()");
  assert.equal(run('scenes.length'),3);
  run("$('redo').click()");
  assert.equal(run('scenes.length'),2);
  run("$('undo').click();editScene('Duplicate',2)");
  assert.equal(run('redoList.length'),0);
  run("$('script').value='A new script';$('script').listeners.input();editScene('Delete',0)");
  assert.equal(run('scenes.length'),4);
  assert.equal(run("$('render').disabled"),true);
  const loaded = setup(draft());
  assert.equal(loaded.run('scriptNeedsBuild'),true);
  loaded.run("$('build').click()");
  assert.equal(loaded.run('scenes[0].text'),'A new script');
  assert.equal(loaded.run("$('render').disabled"),false);
  loaded.run("for(let i=0;i<45;i++){$('title').value=String(i);saveDraft()}");
  assert.equal(loaded.run('undoList.length'),30);
});

test('preview, scrub, square canvas, independent captions and blocked oversize renders', async () => {
  const {run,advance} = setup();
  run("$('example').click();$('format').value='square';$('format').listeners.input()");
  assert.equal(run('canvas.width === 1080 && canvas.height === 1080'),true);
  await run('playPreview()');
  advance(1250);
  assert.equal(run("$('seek').value"),1.25);
  run("$('seek').value=3;$('seek').listeners.input()");
  assert.equal(run('playback'),null);
  const srt = run('srt(timeline())');
  assert.ok(srt.startsWith('1\n00:00:00,000 --> '));
  assert.ok(srt.includes(run('timestamp(total())')));
  run("for(let i=0;i<32;i++)editScene('Duplicate',0)");
  assert.equal(run('scenes.length'),30);
  run('scenes.forEach(s=>s.seconds=60);refresh()');
  assert.equal(run("$('render').disabled"),true);
});

test('portable project stores original bytes once per asset and round trips Unicode and timing', async () => {
  const {run,draft} = setup();
  run(`
    decodeStill = async file => ({width:10,height:10,close(){},file});
    audioLength = async file => 2.7;
    $('example').click();
    $('title').value='Spring 🌱';
    scenes[0].imageName='α.png';
    scenes[0].imageFile = new File(['test-image-bytes'],'α.png',{type:'image/png'});
    scenes[0].image = {width:10,height:10,close(){}};
    audioFile = new File(['test-audio-bytes'],'audio.wav',{type:'audio/wav'});
    expectedAudio = 'audio.wav';
    audioDuration = 2.7;
    editScene('Duplicate',0);
    const packed=projectArchive(snapshot());
  `);
  const file = run('packed');
  assert.equal((await file.text()).split('test-image-bytes').length,2);
  const state = await run('unpackProject(packed)');
  assert.equal(state.title,'Spring 🌱');
  assert.equal(state.scenes[0].image,state.scenes[1].image);
  assert.equal(await state.scenes[1].imageFile.text(),'test-image-bytes');
  assert.equal(await state.audioFile.text(),'test-audio-bytes');
  assert.equal(state.audioDuration,2.7);
  assert.equal(state.scenes[0].seconds,run('scenes[0].seconds'));
  assert.ok(!draft().includes('test-image-bytes'));
  assert.equal(setup(draft()).run('$("render").disabled'),true);
  run("editScene('Delete',1)");
  await run("openProject(packed)");
  assert.equal(run('scenes.length'),4);
  run("$('undo').click()");
  assert.equal(run('scenes.length'),3);
});

test('invalid archives are rejected before changing the active project', async () => {
  const {run,draft} = setup();
  run("$('example').click();const packed=projectArchive(snapshot());");
  const saved = draft();
  for(const expr of [
    'new Blob(["invalid"])','packed.slice(0, packed.size-1)','new Blob([packed,"extra"])',
    'projectArchive({...snapshot(), format:"constructor"})',
    'projectArchive({...snapshot(),scenes:[{text:"hi",seconds:-2}]})',
    'projectArchive({...snapshot(),scenes:[{text:"hi",seconds:4,imageFile:new Blob([])}]})'
  ]){
    await assert.rejects(run('unpackProject('+expr+')'));
    await run('openProject('+expr+')');
    assert.equal(draft(),saved);
    assert.equal(run('pending'),false);
  }
});

test('legacy drafts stay readable and referenced bitmaps stay alive through undo', () => {
  const {run} = setup(JSON.stringify({title:'Old project',script:'A B',scenes:[{text:'A B',seconds:3}]}));
  assert.equal(run('scenes[0].text'),'A B');
  run(`
    let closed=0;
    scenes[0].image={width:10,height:10,close(){closed++}};
    bitmaps.add(scenes[0].image);saveDraft();
    editScene('Duplicate',0);editScene('Delete',1);editScene('Delete',0);
    $('undo').click();
  `);
  assert.equal(run('closed'),0);
  run("$('redo').click(); for(let i=0;i<32;i++)saveDraft()");
  assert.equal(run('closed'),1);
});
