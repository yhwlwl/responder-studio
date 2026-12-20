import { describe, expect, it } from 'vitest';
import { loadHostedAiPreference, saveHostedAiPreference } from '../src/web/api/hosted-ai-preferences.js';

function sampleStore() {
  const data = new Map<string,string>();
  return {data,getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);},removeItem:(k:string)=>{data.delete(k);}};
}
const config = { endpoint:'https://provider.example/v1', model:'test-model', apiKey:'synthetic-token' };
describe('hosted browser Key preferences', ()=>{
  it('stores the Key only after opt-in and clears it if disabled',()=>{
    const store=sampleStore();
    expect(saveHostedAiPreference(config,false,store)).toBe(true);
    expect([...store.data.values()].join(' ')).not.toContain(config.apiKey);
    expect(loadHostedAiPreference(store)).toEqual({config:{...config,apiKey:''},rememberKey:false});
    expect(saveHostedAiPreference(config,true,store)).toBe(true);
    expect(loadHostedAiPreference(store)).toEqual({config,rememberKey:true});
    expect(saveHostedAiPreference(config,false,store)).toBe(true);
    expect([...store.data.values()].join(' ')).not.toContain(config.apiKey);
  });
  it('never restores a Key for a changed destination or an unsafe URL',()=>{
    const store=sampleStore();
    saveHostedAiPreference(config,true,store);
    const key=[...store.data.keys()].find(k=>k.endsWith('preferences'))!;
    store.setItem(key,JSON.stringify({endpoint:'https://other.example/v1',model:config.model}));
    expect(loadHostedAiPreference(store).config?.apiKey).toBe('');
    store.setItem(key,JSON.stringify({endpoint:'http://other.example/v1',model:config.model}));
    expect(loadHostedAiPreference(store)).toEqual({config:null,rememberKey:false});
    expect(saveHostedAiPreference(null,false,store)).toBe(true);
    expect(store.data.size).toBe(0);
  });
  it('preserves endpoint and model when a legacy record has no remembered Key',()=>{
    const store=sampleStore();store.setItem('responder_studio_hosted_ai_preferences',JSON.stringify({endpoint:config.endpoint,model:config.model}));
    expect(loadHostedAiPreference(store)).toEqual({config:{...config,apiKey:''},rememberKey:false});
  });
});
