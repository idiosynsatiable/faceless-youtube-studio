import { expect, it, vi, afterEach, beforeEach } from 'vitest';
import { POST } from '@/app/api/openai/pair/route';

const state = vi.hoisted(()=>({save:vi.fn(),exists:vi.fn()}));
vi.mock('@/lib/openai-connection',()=>({ saveStudioOpenAIKey:state.save,studioOpenAIConfigured:state.exists }));
vi.mock('@/lib/config',()=>({ config:{appUrl:'https://studio.example'} }));
const call = (payload: object, cookie='', overrides:Record<string,string>={}) => POST(
  new Request('https://studio.example/api/openai/pair', {method:'POST',headers:{
    cookie,origin:'https://studio.example','sec-fetch-site':'same-origin','content-type':'application/json',...overrides
  }, body:JSON.stringify(payload)}));
const check={action:'check'}, save={action:'save',key:'verification-test'};
async function pair(){
  const result=await call(check);
  const {id}=await result.json();
  expect(id).toMatch(/^[a-f0-9]{64}$/);
  const header=result.headers.get('set-cookie')!;
  expect(header).toMatch(/HttpOnly; Secure; SameSite=Strict/);
  expect(header).not.toContain(id);
  return { id, cookie:header.split(';')[0] };
}
beforeEach(()=>{
  vi.stubEnv('STUDIO_ACCESS_PASSWORD','unit-test-owner-login');
  vi.stubEnv('OPENAI_PAIR_APPROVAL','');
  state.exists.mockResolvedValue(false);
  state.save.mockResolvedValue('saved');
});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
it('does not send any key to storage before the correct device is approved',async()=>{
  const {id,cookie}=await pair();
  expect((await call(save,cookie)).status).toBe(403);
  for (const delta of [-1,1300000]) {
    vi.stubEnv('OPENAI_PAIR_APPROVAL',id+':'+(Date.now()+delta));
    expect((await call(save,cookie)).status).toBe(403);
  }
  vi.stubEnv('OPENAI_PAIR_APPROVAL',id+':'+(Date.now()+300000));
  for (const proof of ['',(await pair()).cookie,cookie.split('=')[0]+'='+id])
    expect((await call(save,proof)).status).toBe(403);
  expect((await call(save,cookie,{origin:'https://other.example'})).status).toBe(403);
  expect((await call(save,cookie,{'sec-fetch-site':'cross-site'})).status).toBe(403);
  expect((await call({...save,config:'override'},cookie)).status).toBe(400);
  expect(state.save).not.toHaveBeenCalled();
  expect(state.exists).not.toHaveBeenCalled();
});
it('confirms device readiness, hides credentials, and clears the device after save',async()=>{
  const {id,cookie}=await pair();
  vi.stubEnv('OPENAI_PAIR_APPROVAL',id+':'+(Date.now()+300000));
  expect(await (await call(check,cookie)).json()).toEqual({ok:true,state:'ready'});
  const saved=await call(save,cookie);
  expect(saved.status).toBe(201);
  expect(saved.headers.get('set-cookie')).toContain('Max-Age=0');
  expect(await saved.json()).toEqual({ok:true,state:'saved'});
  expect(state.save).toHaveBeenCalledWith(save.key);
  state.exists.mockResolvedValue(true);
  expect(await (await call(check,cookie)).json()).toEqual({ok:true,state:'occupied'});
  state.save.mockRejectedValue(new Error(save.key));
  expect(await (await call(save,cookie)).json()).toEqual({ok:false,error:'unavailable'});
});
