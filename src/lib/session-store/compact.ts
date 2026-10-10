import {createAgent,type AgentOptions,type SDKCompactMessage} from '@zerone-agent/agent-sdk';
import {createAppSessionRuntime} from './runtime';

export interface AppCompactResult {summary:string;compacted:boolean;error?:string}

/** The returned result is emitted only after SDK persistence and close settle. */
export async function* compactAppSession(
  appSessionId:string,generationId:string,options:AgentOptions,
  compactOptions?:{protectedQueries?:number;toolProtectedQueries?:number},
):AsyncGenerator<SDKCompactMessage,AppCompactResult>{
  const runtime=await createAppSessionRuntime(appSessionId,generationId);
  let finish!:()=>void;
  const lifetime=new Promise<void>(resolve=>{finish=resolve;});
  // Keep shutdown from closing the Agent between yielded progress events.
  const running=runtime.run(()=>lifetime);
  void running.catch(()=>{});
  const checkCancelled=()=>{
    if(options.abortController?.signal.aborted||options.abortSignal?.aborted) throw new DOMException('Compaction cancelled','AbortError');
  };
  try {
    checkCancelled();
    const agent=createAgent({...options,...runtime.agentOptions});
    runtime.attach(agent);
    const stream=agent.compactStream(compactOptions);
    let terminal:SDKCompactMessage|undefined;
    try {
      for(;;){
        checkCancelled();
        const next=await runtime.run(()=>stream.next());
        checkCancelled();
        if(next.done) break;
        if(next.value.phase==='end') terminal=next.value;
        yield next.value;
      }
    } finally {await stream.return(undefined);}
    const summary=terminal?.summary??'';
    return {summary,compacted:!terminal?.error&&summary.length>0,...(terminal?.error?{error:terminal.error}:{})};
  } finally {
    finish();
    try {await running;} finally {await runtime.close();}
  }
}
